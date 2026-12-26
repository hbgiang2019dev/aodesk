//! SSH: connecting (with jump hosts and agents), interactive shells, SFTP and tunnels.

pub mod hostkey;
pub mod keys;
pub mod sftp;
pub mod tunnel;

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail};
use russh::keys::{PrivateKeyWithHashAlg, PublicKeyOrCertificate, load_secret_key};
use std::borrow::Cow;

use russh::{Channel, ChannelMsg, Disconnect, Preferred, cipher, client, kex, mac};
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel as IpcChannel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};
use tokio::sync::mpsc::unbounded_channel;

use crate::config::sessions;
use crate::err;
use crate::terminal::{AppState, TermCmd, finish};
use std::future::Future;
use std::pin::Pin;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AuthMethod {
    Password,
    Key,
    /// Keys held by a running SSH agent: Windows OpenSSH agent or PuTTY's Pageant.
    Agent,
}

/// How to reach and log into an SSH server.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SshServer {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthMethod,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub passphrase: Option<String>,
}

#[derive(Default)]
pub struct Client {
    /// For remote (-R) tunnels: where connections forwarded by the server are sent.
    pub forward_to: Option<(String, u16)>,
    /// Jump host connection this one is tunnelled through; kept alive as long as this connection.
    pub jump: Option<client::Handle<Client>>,
    /// Tunnel traffic counters, for connections forwarded by the server (-R).
    pub stats: Option<Arc<tunnel::TunnelStats>>,
    /// Server being connected to, for the host key check.
    pub target: Option<(String, u16)>,
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        match &self.target {
            Some((host, port)) => Ok(hostkey::verify(host, *port, key).await),
            None => Ok(false),
        }
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: Channel<client::Msg>,
        _connected_address: &str,
        _connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let Some((host, port)) = self.forward_to.clone() else {
            return Ok(()); // dropping `reply` rejects the channel
        };
        reply.accept().await;
        let stats = self.stats.clone();
        tauri::async_runtime::spawn(async move {
            if let Ok(sock) = tokio::net::TcpStream::connect((host.as_str(), port)).await {
                let mut stream = channel.into_stream();
                match stats {
                    Some(stats) => {
                        let mut sock = tunnel::Counted::new(sock, stats);
                        let _ = tokio::io::copy_bidirectional(&mut sock, &mut stream).await;
                    }
                    None => {
                        let mut sock = sock;
                        let _ = tokio::io::copy_bidirectional(&mut sock, &mut stream).await;
                    }
                }
            }
        });
        Ok(())
    }
}

/// russh's secure defaults, followed by legacy SHA-1/CBC algorithms as a last resort so that
/// old servers (Dropbear on routers such as DD-WRT/OpenWrt) can still be reached.
/// Order matters: the client's first mutually supported choice wins, so modern servers
/// still negotiate the strong algorithms.
fn preferred_algorithms() -> Preferred {
    let d = Preferred::DEFAULT;
    let extend = |base: &[kex::Name], extra: &[kex::Name]| [base, extra].concat();
    Preferred {
        kex: Cow::Owned(extend(
            &d.kex,
            &[kex::DH_G14_SHA1, kex::DH_GEX_SHA1, kex::DH_G1_SHA1],
        )),
        cipher: Cow::Owned([&d.cipher[..], &[cipher::AES_128_CBC, cipher::AES_256_CBC]].concat()),
        mac: Cow::Owned([&d.mac[..], &[mac::HMAC_SHA1_ETM, mac::HMAC_SHA1]].concat()),
        ..d
    }
}

/// Opens an authenticated SSH connection. `password`/`passphrase` override the saved ones.
pub async fn connect(
    server: &SshServer,
    handler: Client,
    password: Option<String>,
    passphrase: Option<String>,
) -> anyhow::Result<client::Handle<Client>> {
    connect_via(server, None, handler, password, passphrase).await
}

/// Like [`connect`], but reaches the server through `jump` (a direct-tcpip channel, as `ssh -J`).
pub async fn connect_via(
    server: &SshServer,
    jump: Option<client::Handle<Client>>,
    mut handler: Client,
    password: Option<String>,
    passphrase: Option<String>,
) -> anyhow::Result<client::Handle<Client>> {
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(10)),
        keepalive_max: 3,
        preferred: preferred_algorithms(),
        ..Default::default()
    });

    // Time for the user to answer the host key question is not counted (see hostkey::verify).
    let timeout = Duration::from_secs(15);
    handler.target = Some((server.host.clone(), server.port));
    let failed = || {
        hostkey::take_rejection(&server.host, server.port)
            .unwrap_or_else(|| format!("Không kết nối được tới {}:{}", server.host, server.port))
    };
    let mut handle = match jump {
        None => {
            let addr = (server.host.as_str(), server.port);
            handshake(server, timeout, client::connect(config, addr, handler))
                .await?
                .with_context(failed)?
        }
        Some(jump) => {
            let channel = tokio::time::timeout(
                timeout,
                jump.channel_open_direct_tcpip(
                    server.host.clone(),
                    server.port as u32,
                    "127.0.0.1",
                    0,
                ),
            )
            .await
            .context("Hết thời gian chờ jump host mở kết nối")?
            .with_context(|| {
                format!(
                    "Jump host không mở được kết nối tới {}:{}",
                    server.host, server.port
                )
            })?;
            handler.jump = Some(jump);
            handshake(server, timeout, client::connect_stream(config, channel.into_stream(), handler))
                .await?
                .with_context(failed)?
        }
    };

    let ok = match server.auth {
        AuthMethod::Password => {
            let pw = password
                .or_else(|| server.password.clone())
                .unwrap_or_default();
            handle
                .authenticate_password(&server.username, pw)
                .await?
                .success()
        }
        AuthMethod::Key => {
            let path = server
                .key_path
                .as_deref()
                .filter(|p| !p.is_empty())
                .context("Chưa chọn private key")?;
            let passphrase = passphrase
                .or_else(|| server.passphrase.clone())
                .filter(|p| !p.is_empty());
            let key = match load_secret_key(path, passphrase.as_deref()) {
                Ok(k) => k,
                Err(russh::keys::Error::KeyIsEncrypted) => bail!("KEY_ENCRYPTED"),
                Err(e) => return Err(e).context("Không đọc được private key"),
            };
            let hash = handle.best_supported_rsa_hash().await?.flatten();
            handle
                .authenticate_publickey(
                    &server.username,
                    PrivateKeyWithHashAlg::new(Arc::new(key), hash),
                )
                .await?
                .success()
        }
        AuthMethod::Agent => auth_agent(&mut handle, &server.username).await?,
    };
    if !ok {
        bail!("Xác thực thất bại ({}@{})", server.username, server.host);
    }
    Ok(handle)
}

/// Like a timeout, but paused while the user is being asked about the host key.
async fn handshake<T>(server: &SshServer, limit: Duration, fut: impl Future<Output = T>) -> anyhow::Result<T> {
    tokio::pin!(fut);
    let mut deadline = tokio::time::Instant::now() + limit;
    loop {
        tokio::select! {
            r = &mut fut => return Ok(r),
            _ = tokio::time::sleep_until(deadline) => {
                if !hostkey::is_waiting(&server.host, server.port) {
                    bail!("Hết thời gian chờ kết nối");
                }
                deadline = tokio::time::Instant::now() + limit;
            }
        }
    }
}

type DynAgent = russh::keys::agent::client::AgentClient<
    Box<dyn russh::keys::agent::client::AgentStream + Send + Unpin>,
>;

/// Running SSH agents: the Windows OpenSSH agent service and Pageant (or $SSH_AUTH_SOCK elsewhere).
async fn find_agents() -> Vec<(&'static str, DynAgent)> {
    use russh::keys::agent::client::AgentClient;
    let mut agents: Vec<(&'static str, DynAgent)> = Vec::new();
    #[cfg(windows)]
    {
        if let Ok(a) = AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await {
            agents.push(("OpenSSH agent", a.dynamic()));
        }
        if let Ok(a) = AgentClient::connect_pageant().await {
            agents.push(("Pageant", a.dynamic()));
        }
    }
    #[cfg(not(windows))]
    if let Ok(a) = AgentClient::connect_env().await {
        agents.push(("ssh-agent", a.dynamic()));
    }
    agents
}

/// Tries every key of every running agent.
async fn auth_agent(handle: &mut client::Handle<Client>, user: &str) -> anyhow::Result<bool> {
    let agents = find_agents().await;
    if agents.is_empty() {
        bail!(
            "Không tìm thấy SSH agent đang chạy. Bật dịch vụ \"OpenSSH Authentication Agent\" của Windows hoặc mở Pageant."
        );
    }
    let mut keys = 0;
    for (_, mut agent) in agents {
        let Ok(ids) = agent.request_identities().await else {
            continue;
        };
        for id in ids {
            keys += 1;
            let key = id.public_key().into_owned();
            let hash = if key.algorithm().is_rsa() {
                handle.best_supported_rsa_hash().await?.flatten()
            } else {
                None
            };
            if let Ok(r) = handle
                .authenticate_publickey_with(user, key, hash, &mut agent)
                .await
            {
                if r.success() {
                    return Ok(true);
                }
            }
        }
    }
    if keys == 0 {
        bail!("SSH agent chưa có key nào. Thêm key bằng \"ssh-add\" hoặc nạp key vào Pageant.");
    }
    Ok(false)
}

/// Which agents are running and how many keys each holds (shown in the session dialog).
#[tauri::command]
pub async fn ssh_agent_status() -> Vec<String> {
    let mut out = Vec::new();
    for (name, mut agent) in find_agents().await {
        match agent.request_identities().await {
            Ok(ids) => out.push(format!("{name}: {} key", ids.len())),
            Err(_) => {}
        }
    }
    out
}

/// Marker printed (invisibly, as an unknown OSC sequence) by the shell wrapper with its PID.
const PID_MARKER: &[u8] = b"\x1b]1337;AotunPid=";

/// Quotes a string for a POSIX shell.
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// `cd` into `dir`: absolute, `~/…`, or relative to the home folder (where SSH starts).
/// Warns (instead of failing) when the folder can't be entered.
fn cd_command(dir: &str) -> String {
    let dir = dir.trim();
    let target = if dir.is_empty() || dir == "~" {
        return String::new();
    } else if let Some(rest) = dir.strip_prefix("~/") {
        format!("\"$HOME\"/{}", sh_quote(rest))
    } else {
        sh_quote(dir)
    };
    format!(
        "cd -- {target} 2>/dev/null || printf '\\033[33mAoDesk: không vào được thư mục %s\\033[0m\\r\\n' {}; ",
        sh_quote(dir)
    )
}

/// Command that optionally changes directory, optionally reports the shell's PID, then becomes
/// the login shell (`exec` keeps the PID).
fn shell_command(dir: Option<&str>, report_pid: bool) -> String {
    let cd = dir.map(cd_command).unwrap_or_default();
    let pid = if report_pid {
        "printf '\\033]1337;AotunPid=%s\\007' \"$$\"; "
    } else {
        ""
    };
    format!("{cd}{pid}exec \"${{SHELL:-/bin/sh}}\" -l")
}

/// Removes the PID marker from `data`, returning the PID if it was there.
fn take_pid_marker(data: &mut Vec<u8>) -> Option<u32> {
    let start = data
        .windows(PID_MARKER.len())
        .position(|w| w == PID_MARKER)?;
    let digits_at = start + PID_MARKER.len();
    let end = digits_at + data[digits_at..].iter().position(|&b| b == 0x07)?;
    let pid = std::str::from_utf8(&data[digits_at..end])
        .ok()?
        .parse()
        .ok();
    data.drain(start..=end);
    pid
}

/// Connects to a saved session and starts an interactive shell in tab `id`,
/// starting in `cwd` when given (used when reconnecting).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn open_ssh(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    session_id: String,
    password: Option<String>,
    passphrase: Option<String>,
    cwd: Option<String>,
    cols: u32,
    rows: u32,
    on_data: IpcChannel<InvokeResponseBody>,
) -> Result<(), String> {
    let cfg = sessions::find(&app, &session_id)?;
    for tunnel_id in &cfg.tunnels {
        tunnel::ensure_running(&app, tunnel_id).await?;
    }
    let jump = match cfg.jump_session.as_deref().filter(|j| !j.is_empty()) {
        Some(j) => Some(connect_jump(&app, j, vec![cfg.id.clone()]).await?),
        None => None,
    };
    let handle = Arc::new(
        connect_via(&cfg.server, jump, Client::default(), password, passphrase)
            .await
            .map_err(|e| format!("{e:#}"))?,
    );

    let channel = handle.channel_open_session().await.map_err(err)?;
    channel
        .request_pty(false, "xterm-256color", cols, rows, 0, 0, &[])
        .await
        .map_err(err)?;
    // Reconnects return to the last known folder; a fresh connection goes to the session's start folder.
    let dir = cwd
        .or_else(|| cfg.start_dir.clone())
        .filter(|d| !d.trim().is_empty());
    if cfg.track_cwd || dir.is_some() {
        channel
            .exec(false, shell_command(dir.as_deref(), cfg.track_cwd))
            .await
            .map_err(err)?;
    } else {
        channel.request_shell(false).await.map_err(err)?;
    }
    let (mut read, write) = channel.split();

    let (tx, mut rx) = unbounded_channel::<TermCmd>();
    state.terms.lock().unwrap().insert(id.clone(), tx);
    state.ssh.lock().unwrap().insert(id.clone(), handle.clone());

    tauri::async_runtime::spawn(async move {
        let mut want_pid = cfg.track_cwd;
        // The shell ended on its own (exit status) or the user closed the tab: not a lost connection.
        let mut clean_exit = false;
        loop {
            tokio::select! {
                msg = read.wait() => match msg {
                    Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                        let mut data = data.to_vec();
                        if want_pid {
                            if let Some(pid) = take_pid_marker(&mut data) {
                                want_pid = false;
                                app.state::<AppState>().shell_pids.lock().unwrap().insert(id.clone(), pid);
                            }
                        }
                        crate::terminal::log_output(&app, &id, &data);
                        if !data.is_empty() && on_data.send(InvokeResponseBody::Raw(data)).is_err() {
                            break;
                        }
                    }
                    Some(ChannelMsg::ExitStatus { .. }) | Some(ChannelMsg::ExitSignal { .. }) => clean_exit = true,
                    Some(ChannelMsg::Close) | None => break,
                    _ => {}
                },
                cmd = rx.recv() => match cmd {
                    Some(TermCmd::Data(d)) => {
                        if write.data(&d[..]).await.is_err() {
                            break;
                        }
                    }
                    Some(TermCmd::Resize { cols, rows }) => {
                        let _ = write.window_change(cols, rows, 0, 0).await;
                    }
                    Some(TermCmd::Close) | None => {
                        clean_exit = true;
                        break;
                    }
                },
            }
        }
        let _ = handle.disconnect(Disconnect::ByApplication, "", "en").await;
        finish(&app, &id, !clean_exit);
    });

    Ok(())
}

/// Connects to a saved session with its saved credentials (its tunnels started first), for
/// connections that can't ask for a password (database client).
pub async fn connect_saved(app: &AppHandle, id: &str) -> Result<client::Handle<Client>, String> {
    let cfg = sessions::find(app, id)?;
    for t in &cfg.tunnels {
        tunnel::ensure_running(app, t).await?;
    }
    connect_jump(app, id, Vec::new()).await.map_err(|e| e.replacen("Jump host", "Session SSH", 1))
}

/// Connects to saved session `id` as a jump host (itself possibly behind another jump host),
/// using its saved credentials. `chain` holds the sessions already on the path, to catch loops.
fn connect_jump<'a>(
    app: &'a AppHandle,
    id: &str,
    mut chain: Vec<String>,
) -> Pin<Box<dyn Future<Output = Result<client::Handle<Client>, String>> + Send + 'a>> {
    let id = id.to_string();
    Box::pin(async move {
        if chain.contains(&id) || chain.len() > 8 {
            return Err("Jump host bị lặp vòng (session đi qua chính nó)".to_string());
        }
        // "tunnel:<id>": go through the SSH server a saved tunnel logs into.
        if let Some(tid) = id.strip_prefix("tunnel:") {
            let t = tunnel::load(app)?
                .into_iter()
                .find(|t| t.id == tid)
                .ok_or("Tunnel dùng làm jump host đã bị xoá")?;
            return connect_via(&t.ssh, None, Client::default(), None, None)
                .await
                .map_err(|e| format!("SSH server của tunnel «{}»: {e:#}", t.name));
        }
        let cfg = sessions::find(app, &id)?;
        chain.push(id);
        let parent = match cfg.jump_session.as_deref().filter(|j| !j.is_empty()) {
            Some(j) => Some(connect_jump(app, j, chain).await?),
            None => None,
        };
        connect_via(&cfg.server, parent, Client::default(), None, None)
            .await
            .map_err(|e| {
                // Rephrase so the UI doesn't ask for this tab's passphrase: the secret belongs to the jump host.
                let msg = format!("{e:#}").replace(
                    "KEY_ENCRYPTED",
                    "private key cần passphrase, hãy lưu passphrase trong session này",
                );
                format!("Jump host «{}»: {msg}", cfg.name)
            })
    })
}

/// Script printing the current folder of shell `pid`. When a program runs in the foreground of its
/// terminal (a nested bash/zsh, sudo-less shells…), that process's folder is preferred.
/// Wrapped in `sh -c` so it works whatever the user's login shell is (fish, csh…).
fn cwd_script(pid: u32) -> String {
    let script = format!(
        "fg=$(ps -o tpgid= -p {pid} 2>/dev/null | tr -d ' '); \
         for p in $fg {pid}; do d=$(readlink /proc/$p/cwd 2>/dev/null) && [ -n \"$d\" ] && {{ echo \"$d\"; exit 0; }}; done; \
         d=$(lsof -a -p {pid} -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'); [ -n \"$d\" ] && {{ echo \"$d\"; exit 0; }}; \
         echo 'không đọc được /proc/{pid}/cwd (server không phải Linux, hoặc thiếu readlink/lsof)' >&2; exit 1"
    );
    format!("sh -c {}", sh_quote(&script))
}

/// Runs `command` on a side channel of SSH tab `id` (server stats, Docker…): (output, exit code).
#[tauri::command]
pub async fn ssh_side_exec(state: State<'_, AppState>, id: String, command: String, timeout_ms: Option<u64>) -> Result<(String, i32), String> {
    let handle = state.ssh.lock().unwrap().get(&id).cloned().ok_or("Tab chưa kết nối SSH")?;
    let query = async {
        let mut channel = handle.channel_open_session().await?;
        channel.exec(true, command.as_bytes()).await?;
        let mut out = Vec::new();
        let mut code = -1;
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => out.extend_from_slice(&data),
                ChannelMsg::ExitStatus { exit_status } => code = exit_status as i32,
                ChannelMsg::Close => break,
                _ => {}
            }
        }
        let _ = channel.close().await;
        Ok::<_, russh::Error>((out, code))
    };
    let (out, code) = tokio::time::timeout(Duration::from_millis(timeout_ms.unwrap_or(15000)), query)
        .await
        .map_err(|_| "hết thời gian chờ server trả lời".to_string())?
        .map_err(|e| format!("không mở được kênh phụ: {e}"))?;
    Ok((String::from_utf8_lossy(&out).into_owned(), code))
}

/// Current working directory of the shell in SSH tab `id`, read on a side channel.
/// Ok(None): not an SSH tab (yet). Err: why the folder could not be read.
#[tauri::command]
pub async fn ssh_cwd(state: State<'_, AppState>, id: String) -> Result<Option<String>, String> {
    let handle = state.ssh.lock().unwrap().get(&id).cloned();
    let Some(handle) = handle else {
        return Ok(None);
    };
    let pid = state.shell_pids.lock().unwrap().get(&id).copied();
    let Some(pid) = pid else {
        return Err("chưa nhận được PID của shell (session có bật \"Theo dõi thư mục\" không? cần kết nối lại sau khi bật)".into());
    };

    let query = async {
        let mut channel = handle.channel_open_session().await?;
        channel.exec(true, cwd_script(pid)).await?;
        let (mut out, mut errs) = (Vec::new(), Vec::new());
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => out.extend_from_slice(&data),
                ChannelMsg::ExtendedData { data, .. } => errs.extend_from_slice(&data),
                ChannelMsg::Close => break,
                _ => {}
            }
        }
        let _ = channel.close().await;
        Ok::<_, russh::Error>((out, errs))
    };
    let (out, errs) = tokio::time::timeout(Duration::from_secs(5), query)
        .await
        .map_err(|_| "hết thời gian chờ server trả lời".to_string())?
        .map_err(|e| format!("không mở được kênh phụ: {e}"))?;
    let path = String::from_utf8_lossy(&out).trim().to_string();
    if path.starts_with('/') {
        Ok(Some(path))
    } else {
        let why = String::from_utf8_lossy(&errs).trim().to_string();
        Err(if why.is_empty() {
            format!("kết quả lạ: {path:?}")
        } else {
            why
        })
    }
}

/// Runs a command on the server of SSH tab `id` (side channel). Returns stdout or an error with stderr.
async fn exec_on(
    state: &AppState,
    id: &str,
    command: String,
    timeout: Duration,
) -> Result<String, String> {
    let handle = state
        .ssh
        .lock()
        .unwrap()
        .get(id)
        .cloned()
        .ok_or("Tab SSH chưa kết nối")?;
    let run = async {
        let mut channel = handle.channel_open_session().await?;
        channel.exec(true, command).await?;
        let (mut out, mut errs, mut code) = (Vec::new(), Vec::new(), None);
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => out.extend_from_slice(&data),
                ChannelMsg::ExtendedData { data, .. } => errs.extend_from_slice(&data),
                ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                ChannelMsg::Close => break,
                _ => {}
            }
        }
        let _ = channel.close().await;
        Ok::<_, russh::Error>((out, errs, code))
    };
    let (out, errs, code) = tokio::time::timeout(timeout, run)
        .await
        .map_err(|_| "hết thời gian chờ server".to_string())?
        .map_err(|e| format!("không mở được kênh phụ: {e}"))?;
    if code.unwrap_or(0) != 0 {
        let why = String::from_utf8_lossy(&errs).trim().to_string();
        return Err(if why.is_empty() {
            format!("lệnh lỗi (mã {})", code.unwrap_or(0))
        } else {
            why
        });
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

/// Shell command copying each (source, destination) pair on the server, keeping attributes.
fn copy_command(pairs: &[(String, String)]) -> String {
    pairs
        .iter()
        .map(|(s, d)| format!("cp -pR -- {} {}", sh_quote(s), sh_quote(d)))
        .collect::<Vec<_>>()
        .join(" && ")
}

/// Copies files/folders on the server (SFTP has no copy: done with `cp` over SSH).
#[tauri::command]
pub async fn sftp_copy_remote(
    state: State<'_, AppState>,
    id: String,
    pairs: Vec<(String, String)>,
) -> Result<(), String> {
    if pairs.is_empty() {
        return Ok(());
    }
    exec_on(&state, &id, copy_command(&pairs), Duration::from_secs(600))
        .await
        .map(|_| ())
        .map_err(|e| format!("Không copy được trên server: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_copy_command() {
        let c = copy_command(&[
            ("/a/x y".into(), "/b/x y".into()),
            ("/a/it's".into(), "/b/it's - Copy".into()),
        ]);
        assert_eq!(
            c,
            "cp -pR -- '/a/x y' '/b/x y' && cp -pR -- '/a/it'\\''s' '/b/it'\\''s - Copy'"
        );
    }

    #[test]
    fn cwd_script_is_valid_sh() {
        // Prints the script so it can be tried by hand; just checks the quoting shape here.
        let s = cwd_script(42);
        println!("{s}");
        assert!(s.starts_with("sh -c '") && s.ends_with('\''));
        assert!(s.contains("/proc/$p/cwd") && s.contains("-p 42"));
    }

    #[test]
    fn strips_pid_marker() {
        let mut data = b"abc\x1b]1337;AotunPid=4242\x07Last login".to_vec();
        assert_eq!(take_pid_marker(&mut data), Some(4242));
        assert_eq!(data, b"abcLast login");
        let mut none = b"hello".to_vec();
        assert_eq!(take_pid_marker(&mut none), None);
    }

    #[test]
    fn builds_shell_command() {
        let warn = |d: &str| {
            format!(
                "printf '\\033[33mAoDesk: không vào được thư mục %s\\033[0m\\r\\n' {}; ",
                sh_quote(d)
            )
        };
        assert_eq!(
            shell_command(Some("/home/a b/it's"), true),
            format!(
                r#"cd -- '/home/a b/it'\''s' 2>/dev/null || {}printf '\033]1337;AotunPid=%s\007' "$$"; exec "${{SHELL:-/bin/sh}}" -l"#,
                warn("/home/a b/it's")
            )
        );
        assert_eq!(
            shell_command(Some("~/app"), false),
            format!(
                r#"cd -- "$HOME"/'app' 2>/dev/null || {}exec "${{SHELL:-/bin/sh}}" -l"#,
                warn("~/app")
            )
        );
        assert!(shell_command(Some("srv/www"), false).starts_with("cd -- 'srv/www' "));
        assert!(shell_command(None, true).starts_with("printf"));
        assert!(shell_command(Some("~"), true).starts_with("printf"));
    }
}
