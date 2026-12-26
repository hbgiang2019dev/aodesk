//! Macros: saved command scripts run on one or many SSH sessions. The "background" runner keeps one
//! shell per server (state such as cd and exported variables carries over between lines) and finds
//! where each command ends, and its exit code, with a marker line printed after it.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use russh::ChannelMsg;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{Mutex, mpsc};

use crate::config::store;
use crate::err;

const FILE: &str = "macros.json";

#[tauri::command]
pub fn macros_load(app: AppHandle) -> Result<Vec<serde_json::Value>, String> {
    store::load(&app, FILE)
}

#[tauri::command]
pub fn macros_save(app: AppHandle, list: Vec<serde_json::Value>) -> Result<(), String> {
    store::save(&app, FILE, &list)
}

struct Shell {
    write: Arc<Mutex<russh::ChannelWriteHalf<russh::client::Msg>>>,
    output: Mutex<mpsc::UnboundedReceiver<Vec<u8>>>,
    /// Bytes read past the last marker (start of the next command's output).
    rest: Mutex<Vec<u8>>,
    task: tauri::async_runtime::JoinHandle<()>,
    seq: Mutex<u64>,
    nonce: String,
}

#[derive(Default)]
pub struct MacroShells(Mutex<HashMap<String, Arc<Shell>>>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct OutputEvent<'a> {
    run_id: &'a str,
    data: String,
}

/// Opens a non-interactive shell on saved session `session_id` for run `run_id`.
#[tauri::command]
pub async fn macro_shell_open(app: AppHandle, shells: State<'_, MacroShells>, run_id: String, session_id: String) -> Result<(), String> {
    let handle = crate::ssh::connect_saved(&app, &session_id).await?;
    let channel = handle.channel_open_session().await.map_err(err)?;
    // A plain sh reading commands from stdin; LANG so tools print UTF-8.
    channel.exec(true, "LANG=C.UTF-8 exec sh").await.map_err(err)?;
    let (mut read, write) = channel.split();
    let (tx, rx) = mpsc::unbounded_channel();
    let task = tauri::async_runtime::spawn(async move {
        let _keep = handle;
        loop {
            match read.wait().await {
                Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                    if tx.send(data.to_vec()).is_err() {
                        break;
                    }
                }
                Some(ChannelMsg::Close) | Some(ChannelMsg::Eof) | None => break,
                _ => {}
            }
        }
    });
    let shell = Shell { write: Arc::new(Mutex::new(write)), output: Mutex::new(rx), rest: Mutex::new(Vec::new()), task, seq: Mutex::new(0), nonce: nonce() };
    if let Some(old) = shells.0.lock().await.insert(run_id, Arc::new(shell)) {
        old.task.abort();
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CmdResult {
    output: String,
    code: Option<i32>,
    timed_out: bool,
    /// The shell ended (exit, connection lost).
    closed: bool,
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// Splits `buf` at a complete end marker: (output before it, exit code, bytes after it).
fn take_marker(buf: &[u8], marker: &str) -> Option<(Vec<u8>, Option<i32>, Vec<u8>)> {
    let i = find(buf, marker.as_bytes())?;
    let tail = &buf[i + marker.len()..];
    let j = find(tail, b"__")?;
    let code = std::str::from_utf8(&tail[..j]).ok().and_then(|s| s.parse::<i32>().ok());
    let after = tail[j + 2..].strip_prefix(b"\n").unwrap_or(&tail[j + 2..]).to_vec();
    // Drop the newline printf put before the marker.
    let mut body = buf[..i].to_vec();
    if body.last() == Some(&b'\n') {
        body.pop();
    }
    Some((body, code, after))
}

/// The text sent for a command; `tag` (shell nonce + number) makes the marker unguessable.
fn command_script(command: &str, tag: &str) -> String {
    format!("{}\nprintf '\\n__AODESK_%s_{tag}_%d__\\n' END $?\n", command.trim_end())
}

fn nonce() -> String {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let x = (t as u64) ^ ((&t as *const u128 as u64).rotate_left(17)) ^ 0x9e37_79b9_7f4a_7c15;
    format!("{:x}", x.wrapping_mul(0x2545_f491_4f6c_dd1d))
}

/// Runs one command (may be several lines) in the run's shell and waits for it to finish.
/// Output is also streamed as `macro-output` events.
#[tauri::command]
pub async fn macro_shell_run(app: AppHandle, shells: State<'_, MacroShells>, run_id: String, command: String, timeout_ms: Option<u64>) -> Result<CmdResult, String> {
    let shell = shells.0.lock().await.get(&run_id).cloned().ok_or("Shell của macro đã đóng")?;
    let n = {
        let mut s = shell.seq.lock().await;
        *s += 1;
        *s
    };
    let tag = format!("{}_{n}", shell.nonce);
    let marker = format!("__AODESK_END_{tag}_");
    // The marker is printed in two pieces so the echo of the command text can't match it.
    let script = command_script(&command, &tag);
    shell.write.lock().await.data(script.as_bytes()).await.map_err(|_| "Không gửi được lệnh: shell đã đóng".to_string())?;

    let mut buf = std::mem::take(&mut *shell.rest.lock().await);
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms.unwrap_or(600_000).max(100));
    let mut out_rx = shell.output.lock().await;
    let mut streamed = 0usize;
    let mut closed = false;
    let mut timed_out = false;
    let code = loop {
        if let Some((body, code, after)) = take_marker(&buf, &marker) {
            *shell.rest.lock().await = after;
            buf = body;
            break code;
        }
        // Stream what is surely output (not a partial marker).
        let safe = buf.len().saturating_sub(marker.len() + 16);
        if safe > streamed {
            let _ = app.emit("macro-output", OutputEvent { run_id: &run_id, data: String::from_utf8_lossy(&buf[streamed..safe]).into_owned() });
            streamed = safe;
        }
        match tokio::time::timeout_at(deadline, out_rx.recv()).await {
            Ok(Some(d)) => buf.extend_from_slice(&d),
            Ok(None) => {
                closed = true;
                break None;
            }
            Err(_) => {
                timed_out = true;
                break None;
            }
        }
    };
    if buf.len() > streamed {
        let _ = app.emit("macro-output", OutputEvent { run_id: &run_id, data: String::from_utf8_lossy(&buf[streamed..]).into_owned() });
    }
    Ok(CmdResult { output: String::from_utf8_lossy(&buf).into_owned(), code, timed_out, closed })
}

/// Sends Ctrl+C-like interruption is not possible without a terminal: closing ends the shell.
#[tauri::command]
pub async fn macro_shell_close(shells: State<'_, MacroShells>, run_id: String) -> Result<(), String> {
    if let Some(s) = shells.0.lock().await.remove(&run_id) {
        let _ = s.write.lock().await.eof().await;
        s.task.abort();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marker_with_real_sh() {
        // Feed the generated script to a real sh (Git Bash on Windows) and parse what it prints.
        let Ok(mut child) = std::process::Command::new("sh")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
        else {
            return; // no sh on this machine
        };
        use std::io::Write;
        let input = command_script("echo hello; echo 'x __AODESK_END_1_9__'", "ab1_1") + &command_script("cd /nonexistent-dir-xyz", "ab1_2") + &command_script("printf 'no newline'", "ab1_3");
        child.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        let mut all = out.stdout.clone();
        let (body, code, rest) = take_marker(&all, "__AODESK_END_ab1_1_").unwrap();
        // Output that looks like a marker without the shell's nonce is kept as output.
        assert_eq!(String::from_utf8_lossy(&body), "hello\nx __AODESK_END_1_9__\n");
        assert_eq!(code, Some(0));
        all = rest;
        let (_, code2, rest2) = take_marker(&all, "__AODESK_END_ab1_2_").unwrap();
        assert_ne!(code2, Some(0));
        let (body3, code3, _) = take_marker(&rest2, "__AODESK_END_ab1_3_").unwrap();
        assert_eq!(String::from_utf8_lossy(&body3), "no newline");
        assert_eq!(code3, Some(0));
    }
}
