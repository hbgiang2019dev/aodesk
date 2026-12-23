use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, bail};
use russh::client::Handle;
use serde::{Deserialize, Serialize};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::task::{Context as TaskContext, Poll};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpListener;
use tokio::sync::watch;

use crate::config::store;
use crate::ssh::{self, Client, SshServer};

const FILE: &str = "tunnels.json";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TunnelKind {
    /// -L: listen on this machine, connect to target from the SSH server.
    Local,
    /// -R: the SSH server listens, connections are sent to target from this machine.
    Remote,
    /// -D: SOCKS5 proxy on this machine, exiting through the SSH server.
    Dynamic,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TunnelConfig {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub kind: TunnelKind,
    pub ssh: SshServer,
    pub bind_host: String,
    pub bind_port: u16,
    #[serde(default)]
    pub target_host: String,
    #[serde(default)]
    pub target_port: u16,
    /// Start this tunnel when the app starts.
    #[serde(default)]
    pub auto_start: bool,
    /// Group shown on the Tunnels page; a whole group can be started or stopped at once.
    #[serde(default)]
    pub group: String,
}

/// Traffic counters of a tunnel since the app started (kept across reconnects).
#[derive(Default)]
pub struct TunnelStats {
    pub active: AtomicU64,
    pub total: AtomicU64,
    /// Bytes read from local sockets (sent into the tunnel).
    pub sent: AtomicU64,
    /// Bytes written to local sockets (received from the tunnel).
    pub received: AtomicU64,
}

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct StatsSnapshot {
    pub active: u64,
    pub total: u64,
    pub sent: u64,
    pub received: u64,
}

/// A local socket of a tunnel connection: counts its bytes and the connection while it lives.
pub struct Counted<S> {
    inner: S,
    stats: Arc<TunnelStats>,
}

impl<S> Counted<S> {
    pub fn new(inner: S, stats: Arc<TunnelStats>) -> Self {
        stats.active.fetch_add(1, Ordering::Relaxed);
        stats.total.fetch_add(1, Ordering::Relaxed);
        Self { inner, stats }
    }
}

impl<S> Drop for Counted<S> {
    fn drop(&mut self) {
        self.stats.active.fetch_sub(1, Ordering::Relaxed);
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for Counted<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let this = self.get_mut();
        let before = buf.filled().len();
        let r = Pin::new(&mut this.inner).poll_read(cx, buf);
        if let Poll::Ready(Ok(())) = r {
            this.stats
                .sent
                .fetch_add((buf.filled().len() - before) as u64, Ordering::Relaxed);
        }
        r
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Counted<S> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        data: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        let this = self.get_mut();
        let r = Pin::new(&mut this.inner).poll_write(cx, data);
        if let Poll::Ready(Ok(n)) = r {
            this.stats.received.fetch_add(n as u64, Ordering::Relaxed);
        }
        r
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut TaskContext<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_flush(cx)
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut TaskContext<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_shutdown(cx)
    }
}

fn stats_for(app: &AppHandle, id: &str) -> Arc<TunnelStats> {
    app.state::<Tunnels>()
        .stats
        .lock()
        .unwrap()
        .entry(id.to_string())
        .or_default()
        .clone()
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum TunnelStatus {
    Stopped,
    Connecting,
    Running,
    Error { message: String },
}

#[derive(Serialize, Clone)]
struct StatusEvent<'a> {
    id: &'a str,
    status: &'a TunnelStatus,
}

/// Runtime state of all tunnels.
#[derive(Default)]
pub struct Tunnels {
    /// Running tunnels: generation number and the stop signal.
    running: Mutex<HashMap<String, (u64, watch::Sender<bool>)>>,
    status: Mutex<HashMap<String, TunnelStatus>>,
    next_gen: Mutex<u64>,
    stats: Mutex<HashMap<String, Arc<TunnelStats>>>,
}

/// Records a status change, ignoring reports from a tunnel run that has been replaced.
fn report(app: &AppHandle, id: &str, generation: u64, status: TunnelStatus) {
    let tunnels = app.state::<Tunnels>();
    let current = tunnels.running.lock().unwrap().get(id).map(|(g, _)| *g);
    let stale = match status {
        TunnelStatus::Stopped => current.is_some(),
        _ => current != Some(generation),
    };
    if stale {
        return;
    }
    tunnels
        .status
        .lock()
        .unwrap()
        .insert(id.to_string(), status.clone());
    let _ = app.emit(
        "tunnel-status",
        StatusEvent {
            id,
            status: &status,
        },
    );
}

pub fn load(app: &AppHandle) -> Result<Vec<TunnelConfig>, String> {
    store::load(app, FILE)
}

pub fn start(app: &AppHandle, cfg: TunnelConfig) {
    let tunnels = app.state::<Tunnels>();
    let mut running = tunnels.running.lock().unwrap();
    if running.contains_key(&cfg.id) {
        return;
    }
    let generation = {
        let mut next = tunnels.next_gen.lock().unwrap();
        *next += 1;
        *next
    };
    let (tx, rx) = watch::channel(false);
    running.insert(cfg.id.clone(), (generation, tx));
    tauri::async_runtime::spawn(supervise(app.clone(), cfg, generation, rx));
}

pub fn stop(app: &AppHandle, id: &str) {
    let tunnels = app.state::<Tunnels>();
    let entry = tunnels.running.lock().unwrap().remove(id);
    if let Some((_, tx)) = entry {
        let _ = tx.send(true);
    }
    report(app, id, 0, TunnelStatus::Stopped);
}

pub fn start_all(app: &AppHandle) {
    for t in load(app).unwrap_or_default() {
        start(app, t);
    }
}

pub fn start_auto(app: &AppHandle) {
    for t in load(app)
        .unwrap_or_default()
        .into_iter()
        .filter(|t| t.auto_start)
    {
        start(app, t);
    }
}

pub fn stop_all(app: &AppHandle) {
    let ids: Vec<String> = app
        .state::<Tunnels>()
        .running
        .lock()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    for id in ids {
        stop(app, &id);
    }
}

/// Keeps a tunnel up, reconnecting with backoff, until it is stopped.
async fn supervise(
    app: AppHandle,
    cfg: TunnelConfig,
    generation: u64,
    mut stop: watch::Receiver<bool>,
) {
    let mut delay = Duration::from_secs(2);
    loop {
        report(&app, &cfg.id, generation, TunnelStatus::Connecting);
        let started = Instant::now();
        let result = tokio::select! {
            r = run_once(&app, &cfg, generation) => r,
            _ = stop.changed() => break,
        };
        if started.elapsed() > Duration::from_secs(30) {
            delay = Duration::from_secs(2);
        }
        let reason = match result {
            Ok(()) => "Mất kết nối SSH".to_string(),
            Err(e) => format!("{e:#}"),
        };
        let message = format!("{reason}. Thử lại sau {}s", delay.as_secs());
        report(&app, &cfg.id, generation, TunnelStatus::Error { message });
        tokio::select! {
            _ = tokio::time::sleep(delay) => {}
            _ = stop.changed() => break,
        }
        delay = (delay * 2).min(Duration::from_secs(60));
    }
}

async fn wait_closed(handle: &Handle<Client>) {
    while !handle.is_closed() {
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

/// One connection's lifetime. Returns Ok when the SSH connection drops.
async fn run_once(app: &AppHandle, cfg: &TunnelConfig, generation: u64) -> anyhow::Result<()> {
    let forward_to =
        (cfg.kind == TunnelKind::Remote).then(|| (cfg.target_host.clone(), cfg.target_port));
    let handle = Arc::new(
        ssh::connect(
            &cfg.ssh,
            Client {
                forward_to,
                stats: Some(stats_for(app, &cfg.id)),
                ..Default::default()
            },
            None,
            None,
        )
        .await?,
    );

    if cfg.kind == TunnelKind::Remote {
        handle
            .tcpip_forward(cfg.bind_host.clone(), cfg.bind_port as u32)
            .await
            .context("Server từ chối remote forward")?;
        report(app, &cfg.id, generation, TunnelStatus::Running);
        wait_closed(&handle).await;
        return Ok(());
    }

    let listener = TcpListener::bind((cfg.bind_host.as_str(), cfg.bind_port))
        .await
        .with_context(|| format!("Không mở được cổng {}:{}", cfg.bind_host, cfg.bind_port))?;
    report(app, &cfg.id, generation, TunnelStatus::Running);

    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (sock, peer) = accepted?;
                let sock = Counted::new(sock, stats_for(app, &cfg.id));
                let handle = handle.clone();
                let kind = cfg.kind;
                let target = (cfg.target_host.clone(), cfg.target_port);
                tauri::async_runtime::spawn(async move {
                    let _ = match kind {
                        TunnelKind::Dynamic => socks5(&handle, sock, peer).await,
                        _ => forward(&handle, sock, peer, target.0, target.1).await,
                    };
                });
            }
            _ = wait_closed(&handle) => return Ok(()),
        }
    }
}

async fn forward<S: AsyncRead + AsyncWrite + Unpin>(
    handle: &Handle<Client>,
    mut sock: S,
    peer: SocketAddr,
    host: String,
    port: u16,
) -> anyhow::Result<()> {
    let channel = handle
        .channel_open_direct_tcpip(host, port as u32, peer.ip().to_string(), peer.port() as u32)
        .await?;
    let mut stream = channel.into_stream();
    tokio::io::copy_bidirectional(&mut sock, &mut stream).await?;
    Ok(())
}

/// Minimal SOCKS5 server (no auth, CONNECT only).
async fn socks5<S: AsyncRead + AsyncWrite + Unpin>(
    handle: &Handle<Client>,
    mut sock: S,
    peer: SocketAddr,
) -> anyhow::Result<()> {
    let mut head = [0u8; 2];
    sock.read_exact(&mut head).await?;
    if head[0] != 5 {
        bail!("Không phải SOCKS5");
    }
    let mut methods = vec![0u8; head[1] as usize];
    sock.read_exact(&mut methods).await?;
    sock.write_all(&[5, 0]).await?;

    let mut req = [0u8; 4];
    sock.read_exact(&mut req).await?;
    if req[1] != 1 {
        sock.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
        bail!("Chỉ hỗ trợ lệnh CONNECT");
    }
    let host = match req[3] {
        1 => {
            let mut a = [0u8; 4];
            sock.read_exact(&mut a).await?;
            Ipv4Addr::from(a).to_string()
        }
        3 => {
            let len = sock.read_u8().await? as usize;
            let mut name = vec![0u8; len];
            sock.read_exact(&mut name).await?;
            String::from_utf8(name)?
        }
        4 => {
            let mut a = [0u8; 16];
            sock.read_exact(&mut a).await?;
            Ipv6Addr::from(a).to_string()
        }
        _ => bail!("Kiểu địa chỉ không hỗ trợ"),
    };
    let port = sock.read_u16().await?;

    match handle
        .channel_open_direct_tcpip(host, port as u32, peer.ip().to_string(), peer.port() as u32)
        .await
    {
        Ok(channel) => {
            sock.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
            let mut stream = channel.into_stream();
            tokio::io::copy_bidirectional(&mut sock, &mut stream).await?;
            Ok(())
        }
        Err(e) => {
            sock.write_all(&[5, 5, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
            Err(e.into())
        }
    }
}

/// Starts saved tunnel `id` if needed and waits until it is up (used before opening a session that needs it).
pub async fn ensure_running(app: &AppHandle, id: &str) -> Result<(), String> {
    let cfg = load(app)?.into_iter().find(|t| t.id == id);
    let Some(cfg) = cfg else {
        return Ok(()); // tunnel was deleted: nothing to wait for
    };
    let name = cfg.name.clone();
    start(app, cfg);
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let status = app
            .state::<Tunnels>()
            .status
            .lock()
            .unwrap()
            .get(id)
            .cloned();
        match status {
            Some(TunnelStatus::Running) => return Ok(()),
            Some(TunnelStatus::Error { message }) if Instant::now() > deadline => {
                return Err(format!("Tunnel «{name}» chưa chạy: {message}"));
            }
            _ if Instant::now() > deadline => {
                return Err(format!("Tunnel «{name}» chưa chạy được"));
            }
            _ => tokio::time::sleep(Duration::from_millis(200)).await,
        }
    }
}

// ---- Commands ----

#[tauri::command]
pub fn list_tunnels(app: AppHandle) -> Result<Vec<TunnelConfig>, String> {
    load(&app)
}

/// Saves a tunnel; a running tunnel is restarted with the new settings.
#[tauri::command]
pub fn save_tunnel(app: AppHandle, mut tunnel: TunnelConfig) -> Result<TunnelConfig, String> {
    let mut list = load(&app)?;
    if tunnel.id.is_empty() {
        tunnel.id = uuid::Uuid::new_v4().to_string();
    }
    match list.iter_mut().find(|t| t.id == tunnel.id) {
        Some(existing) => *existing = tunnel.clone(),
        None => list.push(tunnel.clone()),
    }
    store::save(&app, FILE, &list)?;

    let was_running = app
        .state::<Tunnels>()
        .running
        .lock()
        .unwrap()
        .contains_key(&tunnel.id);
    if was_running {
        stop(&app, &tunnel.id);
        start(&app, tunnel.clone());
    }
    Ok(tunnel)
}

#[tauri::command]
pub fn delete_tunnel(app: AppHandle, id: String) -> Result<(), String> {
    stop(&app, &id);
    app.state::<Tunnels>().status.lock().unwrap().remove(&id);
    let mut list = load(&app)?;
    list.retain(|t| t.id != id);
    store::save(&app, FILE, &list)
}

#[tauri::command]
pub fn start_tunnel(app: AppHandle, id: String) -> Result<(), String> {
    let cfg = load(&app)?
        .into_iter()
        .find(|t| t.id == id)
        .ok_or("Không tìm thấy tunnel")?;
    start(&app, cfg);
    Ok(())
}

#[tauri::command]
pub fn stop_tunnel(app: AppHandle, id: String) {
    stop(&app, &id);
}

#[tauri::command]
pub fn start_all_tunnels(app: AppHandle) {
    start_all(&app);
}

#[tauri::command]
pub fn stop_all_tunnels(app: AppHandle) {
    stop_all(&app);
}

/// Traffic counters of every tunnel that has carried a connection since the app started.
#[tauri::command]
pub fn tunnel_stats(app: AppHandle) -> HashMap<String, StatsSnapshot> {
    let state = app.state::<Tunnels>();
    let stats = state.stats.lock().unwrap();
    stats
        .iter()
        .map(|(id, s)| {
            let snap = StatsSnapshot {
                active: s.active.load(Ordering::Relaxed),
                total: s.total.load(Ordering::Relaxed),
                sent: s.sent.load(Ordering::Relaxed),
                received: s.received.load(Ordering::Relaxed),
            };
            (id.clone(), snap)
        })
        .collect()
}

#[tauri::command]
pub fn tunnel_statuses(app: AppHandle) -> HashMap<String, TunnelStatus> {
    app.state::<Tunnels>().status.lock().unwrap().clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn counts_traffic_and_connections() {
        let stats = Arc::new(TunnelStats::default());
        let (a, mut b) = tokio::io::duplex(64);
        {
            let mut c = Counted::new(a, stats.clone());
            assert_eq!(stats.active.load(Ordering::Relaxed), 1);
            c.write_all(b"hello").await.unwrap();
            b.write_all(b"abc").await.unwrap();
            let mut buf = [0u8; 3];
            c.read_exact(&mut buf).await.unwrap();
        }
        assert_eq!(stats.active.load(Ordering::Relaxed), 0);
        assert_eq!(stats.total.load(Ordering::Relaxed), 1);
        assert_eq!(stats.received.load(Ordering::Relaxed), 5);
        assert_eq!(stats.sent.load(Ordering::Relaxed), 3);
    }
}
