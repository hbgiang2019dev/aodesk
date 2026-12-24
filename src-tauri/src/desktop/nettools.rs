//! Network tools page: ping / tracert / nslookup / pathping (Windows commands, output streamed)
//! and a TCP port check.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::err;

#[derive(Default)]
pub struct NetRuns(Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Line<'a> {
    run_id: &'a str,
    line: Option<String>,
    /// Set on the last event: exit code (None when stopped).
    done: bool,
    code: Option<i32>,
}

/// Host names and addresses only: the value is passed as an argument, never through a shell.
fn valid_target(t: &str) -> bool {
    !t.is_empty() && t.len() <= 253 && t.chars().all(|c| c.is_ascii_alphanumeric() || ".-_:%[]".contains(c)) && !t.starts_with('-')
}

#[tauri::command]
pub async fn net_run(
    app: AppHandle,
    runs: State<'_, NetRuns>,
    run_id: String,
    tool: String,
    target: String,
    continuous: Option<bool>,
) -> Result<(), String> {
    let target = target.trim().trim_start_matches('[').trim_end_matches(']').to_owned();
    if !valid_target(&target) {
        return Err("Địa chỉ không hợp lệ".into());
    }
    let (exe, args): (&str, Vec<String>) = match tool.as_str() {
        "ping" => ("ping", if continuous.unwrap_or(false) { vec!["-t".into(), target] } else { vec!["-n".into(), "4".into(), target] }),
        "tracert" => ("tracert", vec!["-d".into(), "-w".into(), "1500".into(), target]),
        "pathping" => ("pathping", vec!["-n".into(), "-q".into(), "20".into(), target]),
        "nslookup" => ("nslookup", vec![target]),
        _ => return Err("Công cụ không hỗ trợ".into()),
    };
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(&args).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let mut child = cmd.spawn().map_err(|e| format!("Không chạy được {exe}: {e}"))?;
    let (tx, mut stop) = tokio::sync::oneshot::channel();
    runs.0.lock().unwrap().insert(run_id.clone(), tx);

    let emit = |line: Option<String>, done: bool, code: Option<i32>| {
        let _ = app.emit("net-output", Line { run_id: &run_id, line, done, code });
    };
    let mut out = BufReader::new(child.stdout.take().unwrap()).split(b'\n');
    let mut errs = BufReader::new(child.stderr.take().unwrap()).split(b'\n');
    let (mut out_done, mut err_done) = (false, false);
    let mut stopped = false;
    while !(out_done && err_done) {
        tokio::select! {
            _ = &mut stop => { stopped = true; let _ = child.kill().await; break; }
            l = out.next_segment(), if !out_done => match l { Ok(Some(b)) => emit(Some(decode(&b)), false, None), _ => out_done = true },
            l = errs.next_segment(), if !err_done => match l { Ok(Some(b)) => emit(Some(decode(&b)), false, None), _ => err_done = true },
        }
    }
    let code = if stopped { None } else { child.wait().await.ok().and_then(|s| s.code()) };
    runs.0.lock().unwrap().remove(&run_id);
    emit(None, true, code);
    Ok(())
}

/// Console programs write in the OEM code page; non-UTF-8 lines are decoded with it.
fn decode(b: &[u8]) -> String {
    let b = b.strip_suffix(b"\r").unwrap_or(b);
    if let Ok(s) = std::str::from_utf8(b) {
        return s.to_owned();
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Globalization::{CP_OEMCP, MultiByteToWideChar};
        unsafe {
            let n = MultiByteToWideChar(CP_OEMCP, 0, b.as_ptr(), b.len() as i32, std::ptr::null_mut(), 0);
            if n > 0 {
                let mut w = vec![0u16; n as usize];
                MultiByteToWideChar(CP_OEMCP, 0, b.as_ptr(), b.len() as i32, w.as_mut_ptr(), n);
                return String::from_utf16_lossy(&w);
            }
        }
    }
    String::from_utf8_lossy(b).into_owned()
}

#[tauri::command]
pub fn net_stop(runs: State<'_, NetRuns>, run_id: String) {
    if let Some(tx) = runs.0.lock().unwrap().remove(&run_id) {
        let _ = tx.send(());
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortResult {
    port: u16,
    open: bool,
    ms: u64,
    error: Option<String>,
}

/// Tries a TCP connection to each port (50 at a time).
#[tauri::command]
pub async fn net_ports(host: String, ports: Vec<u16>, timeout_ms: Option<u64>) -> Result<Vec<PortResult>, String> {
    let host = host.trim().trim_start_matches('[').trim_end_matches(']').to_owned();
    if !valid_target(&host) {
        return Err("Địa chỉ không hợp lệ".into());
    }
    if ports.len() > 5000 {
        return Err("Tối đa 5000 cổng mỗi lần".into());
    }
    let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), 0)).await.map_err(|e| format!("Không phân giải được {host}: {e}"))?.collect();
    let ip = addrs.iter().find(|a| a.is_ipv4()).or(addrs.first()).ok_or("Không có địa chỉ")?.ip();
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(1500).clamp(100, 10000));
    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(50));
    let tasks: Vec<_> = ports
        .into_iter()
        .map(|port| {
            let sem = sem.clone();
            tokio::spawn(async move {
                let _p = sem.acquire().await;
                let t0 = Instant::now();
                let r = tokio::time::timeout(timeout, tokio::net::TcpStream::connect((ip, port))).await;
                let ms = t0.elapsed().as_millis() as u64;
                match r {
                    Ok(Ok(_)) => PortResult { port, open: true, ms, error: None },
                    Ok(Err(e)) => PortResult { port, open: false, ms, error: Some(e.to_string()) },
                    Err(_) => PortResult { port, open: false, ms, error: Some("hết thời gian (có thể bị firewall chặn)".into()) },
                }
            })
        })
        .collect();
    let mut out = Vec::new();
    for t in tasks {
        out.push(t.await.map_err(err)?);
    }
    Ok(out)
}

/// A/AAAA records as the system resolver sees them.
#[tauri::command]
pub async fn net_resolve(host: String) -> Result<Vec<String>, String> {
    let host = host.trim().to_owned();
    if !valid_target(&host) {
        return Err("Địa chỉ không hợp lệ".into());
    }
    let mut ips: Vec<String> = tokio::net::lookup_host((host.as_str(), 0)).await.map_err(|e| format!("{e}"))?.map(|a| a.ip().to_string()).collect();
    ips.dedup();
    Ok(ips)
}

#[cfg(test)]
mod tests {
    #[test]
    fn targets() {
        assert!(super::valid_target("192.168.1.1"));
        assert!(super::valid_target("fe80::1%12"));
        assert!(super::valid_target("my-host.local"));
        assert!(!super::valid_target("-t"));
        assert!(!super::valid_target("a & calc"));
        assert!(!super::valid_target(""));
    }
}
