use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};

use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use russh::client::Handle;
use russh_sftp::client::SftpSession;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

use crate::err;
use crate::ssh::Client;

/// Messages sent from the UI to a running terminal (local PTY or SSH shell).
pub enum TermCmd {
    Data(Vec<u8>),
    Resize { cols: u32, rows: u32 },
    Close,
}

#[derive(Default)]
pub struct AppState {
    /// Input senders for every open terminal, keyed by tab id.
    pub terms: Mutex<HashMap<String, UnboundedSender<TermCmd>>>,
    /// SSH connections, keyed by tab id (used to open SFTP channels).
    pub ssh: Mutex<HashMap<String, Arc<Handle<Client>>>>,
    /// Lazily opened SFTP sessions, keyed by tab id.
    pub sftp: Mutex<HashMap<String, Arc<SftpSession>>>,
    /// PID of the remote login shell of each SSH tab (used to read its working directory).
    pub shell_pids: Mutex<HashMap<String, u32>>,
    /// Terminals whose output is being saved to a text file.
    pub logs: Mutex<HashMap<String, TermLog>>,
}

/// A terminal output log: plain text, with colours and cursor movements removed.
pub struct TermLog {
    file: std::fs::File,
    strip: AnsiStripper,
}

/// Turns terminal output into plain text lines: drops colours and other escape sequences and
/// applies carriage returns, backspaces and "erase line" so a line is logged as it was last shown.
#[derive(Default)]
pub struct AnsiStripper {
    state: u8, // 0 text, 1 after ESC, 2 CSI, 3 OSC/DCS, 4 OSC after ESC
    csi: Vec<u8>,
    line: Vec<char>,
    cursor: usize,
    utf8: Vec<u8>,
}

impl AnsiStripper {
    fn put(&mut self, c: char) {
        if self.cursor < self.line.len() {
            self.line[self.cursor] = c;
        } else {
            self.line.push(c);
        }
        self.cursor += 1;
    }

    /// Ends the current line, appending it to `out`.
    pub fn flush_line(&mut self, out: &mut Vec<u8>, newline: bool) {
        let text: String = self.line.iter().collect();
        out.extend_from_slice(text.trim_end().as_bytes());
        if newline {
            out.push(b'\n');
        }
        self.line.clear();
        self.cursor = 0;
    }

    fn csi_done(&mut self, fin: u8) {
        let n = std::str::from_utf8(&self.csi)
            .ok()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(1)
            .max(1);
        match fin {
            b'K' => {
                let mode = std::str::from_utf8(&self.csi).unwrap_or("");
                if mode.is_empty() || mode == "0" {
                    self.line.truncate(self.cursor);
                } else if mode == "2" {
                    self.line.clear();
                }
            }
            b'D' => self.cursor = self.cursor.saturating_sub(n),
            b'C' => self.cursor += n,
            b'P' => {
                let end = (self.cursor + n).min(self.line.len());
                if self.cursor < end {
                    self.line.drain(self.cursor..end);
                }
            }
            _ => {}
        }
        // Moving right past the end pads with spaces.
        while self.line.len() < self.cursor {
            self.line.push(' ');
        }
    }

    pub fn feed(&mut self, input: &[u8], out: &mut Vec<u8>) {
        for &b in input {
            match self.state {
                0 => match b {
                    0x1b => self.state = 1,
                    b'\n' => self.flush_line(out, true),
                    b'\r' => self.cursor = 0,
                    0x08 => self.cursor = self.cursor.saturating_sub(1),
                    b'\t' => self.put('\t'),
                    b if b < 0x20 || b == 0x7f => {}
                    b if b < 0x80 => self.put(b as char),
                    b => {
                        // UTF-8: collect the bytes of one character.
                        if b >= 0xc0 {
                            self.utf8.clear();
                        }
                        self.utf8.push(b);
                        if let Ok(s) = std::str::from_utf8(&self.utf8) {
                            if let Some(c) = s.chars().next() {
                                self.put(c);
                            }
                            self.utf8.clear();
                        } else if self.utf8.len() >= 4 {
                            self.utf8.clear();
                        }
                    }
                },
                1 => {
                    self.state = match b {
                        b'[' => {
                            self.csi.clear();
                            2
                        }
                        b']' | b'P' | b'_' | b'^' => 3,
                        _ => 0,
                    }
                }
                2 => {
                    if (0x40..=0x7e).contains(&b) {
                        self.state = 0;
                        self.csi_done(b);
                    } else {
                        self.csi.push(b);
                    }
                }
                3 => match b {
                    0x07 => self.state = 0,
                    0x1b => self.state = 4,
                    _ => {}
                },
                _ => self.state = if b == b'\\' { 0 } else { 3 },
            }
        }
    }
}

impl Drop for TermLog {
    fn drop(&mut self) {
        let mut rest = Vec::new();
        self.strip.flush_line(&mut rest, true);
        if rest.len() > 1 {
            let _ = self.file.write_all(&rest);
        }
    }
}

/// Appends output of terminal `id` to its log, if it has one.
pub fn log_output(app: &AppHandle, id: &str, data: &[u8]) {
    let state = app.state::<AppState>();
    let mut logs = state.logs.lock().unwrap();
    if let Some(log) = logs.get_mut(id) {
        let mut text = Vec::with_capacity(data.len());
        log.strip.feed(data, &mut text);
        if !text.is_empty() && log.file.write_all(&text).is_err() {
            logs.remove(id);
        }
    }
}

/// Starts saving the output of a terminal to `path` (appended).
#[tauri::command]
pub fn term_log_start(
    state: State<'_, AppState>,
    id: String,
    path: String,
    title: String,
) -> Result<(), String> {
    let path = std::path::PathBuf::from(path);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(err)?;
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(err)?;
    let _ = writeln!(file, "\n===== {title} =====");
    state.logs.lock().unwrap().insert(
        id,
        TermLog {
            file,
            strip: AnsiStripper::default(),
        },
    );
    Ok(())
}

#[tauri::command]
pub fn term_log_stop(state: State<'_, AppState>, id: String) {
    state.logs.lock().unwrap().remove(&id);
}

#[derive(serde::Serialize)]
pub struct ShellInfo {
    pub id: String,
    pub label: String,
}

#[cfg(windows)]
fn quiet(cmd: &mut std::process::Command) -> &mut std::process::Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000)
}
#[cfg(not(windows))]
fn quiet(cmd: &mut std::process::Command) -> &mut std::process::Command {
    cmd
}

/// Finds an executable in PATH.
fn which(name: &str) -> Option<std::path::PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

fn git_bash() -> Option<std::path::PathBuf> {
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    for var in [
        "ProgramFiles",
        "ProgramW6432",
        "ProgramFiles(x86)",
        "LOCALAPPDATA",
    ] {
        if let Some(base) = std::env::var_os(var) {
            let base = std::path::PathBuf::from(base);
            candidates.push(base.join("Git").join("bin").join("bash.exe"));
            candidates.push(
                base.join("Programs")
                    .join("Git")
                    .join("bin")
                    .join("bash.exe"),
            );
        }
    }
    // git.exe lives in <Git>\cmd: bash is in <Git>\bin.
    if let Some(git) = which("git.exe") {
        if let Some(root) = git.parent().and_then(|p| p.parent()) {
            candidates.push(root.join("bin").join("bash.exe"));
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn pwsh() -> Option<std::path::PathBuf> {
    which("pwsh.exe").or_else(|| {
        let p = std::path::PathBuf::from(std::env::var_os("ProgramFiles")?)
            .join(r"PowerShell\7\pwsh.exe");
        p.is_file().then_some(p)
    })
}

/// Decodes `wsl -l -q` output (UTF-16LE on most Windows versions) into distro names.
pub fn parse_wsl_list(raw: &[u8]) -> Vec<String> {
    let text = if raw.len() >= 2 && raw.iter().skip(1).step_by(2).take(8).all(|&b| b == 0) {
        let units: Vec<u16> = raw
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(raw).into_owned()
    };
    text.lines()
        .map(|l| {
            l.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}' || c == '\0')
                .to_string()
        })
        .filter(|l| !l.is_empty())
        .collect()
}

fn wsl_distros() -> Vec<String> {
    if which("wsl.exe").is_none() {
        return Vec::new();
    }
    match quiet(std::process::Command::new("wsl.exe").args(["-l", "-q"])).output() {
        Ok(o) if o.status.success() => parse_wsl_list(&o.stdout),
        _ => Vec::new(),
    }
}

/// Local shells available on this machine.
#[tauri::command]
pub async fn list_shells() -> Vec<ShellInfo> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut out = vec![ShellInfo {
            id: "powershell.exe".into(),
            label: "PowerShell".into(),
        }];
        if pwsh().is_some() {
            out.push(ShellInfo {
                id: "pwsh".into(),
                label: "PowerShell 7".into(),
            });
        }
        out.push(ShellInfo {
            id: "cmd.exe".into(),
            label: "CMD".into(),
        });
        if git_bash().is_some() {
            out.push(ShellInfo {
                id: "gitbash".into(),
                label: "Git Bash".into(),
            });
        }
        for d in wsl_distros() {
            out.push(ShellInfo {
                id: format!("wsl:{d}"),
                label: format!("WSL: {d}"),
            });
        }
        out
    })
    .await
    .unwrap_or_default()
}

/// Program and arguments for a shell id from [`list_shells`] (anything else is run as a program).
fn resolve_shell(id: &str) -> Result<(std::path::PathBuf, Vec<String>), String> {
    Ok(match id {
        "pwsh" => (
            pwsh().ok_or("Không tìm thấy PowerShell 7 (pwsh.exe)")?,
            vec!["-NoLogo".into()],
        ),
        "gitbash" => (
            git_bash().ok_or("Không tìm thấy Git Bash")?,
            vec!["--login".into(), "-i".into()],
        ),
        "wsl" => ("wsl.exe".into(), vec!["--cd".into(), "~".into()]),
        _ if id.starts_with("wsl:") => (
            "wsl.exe".into(),
            vec!["-d".into(), id[4..].to_string(), "--cd".into(), "~".into()],
        ),
        _ => (id.into(), Vec::new()),
    })
}

#[derive(serde::Serialize, Clone)]
struct TermExit<'a> {
    id: &'a str,
    /// True when the connection dropped, false when the shell exited or the tab was closed.
    lost: bool,
}

/// Forgets everything about a terminal and tells the UI it has ended.
pub fn finish(app: &AppHandle, id: &str, lost: bool) {
    let state = app.state::<AppState>();
    state.terms.lock().unwrap().remove(id);
    state.ssh.lock().unwrap().remove(id);
    state.sftp.lock().unwrap().remove(id);
    state.shell_pids.lock().unwrap().remove(id);
    state.logs.lock().unwrap().remove(id);
    let _ = app.emit("term-exit", TermExit { id, lost });
}

fn send(state: &AppState, id: &str, cmd: TermCmd) -> Result<(), String> {
    let terms = state.terms.lock().unwrap();
    let tx = terms.get(id).ok_or("Terminal không còn tồn tại")?;
    tx.send(cmd).map_err(err)
}

#[tauri::command]
pub fn term_write(state: State<'_, AppState>, id: String, data: String) -> Result<(), String> {
    send(&state, &id, TermCmd::Data(data.into_bytes()))
}

/// Raw bytes to a terminal (ZMODEM packets are binary).
#[tauri::command]
pub fn term_write_bytes(state: State<'_, AppState>, id: String, data: Vec<u8>) -> Result<(), String> {
    send(&state, &id, TermCmd::Data(data))
}

#[tauri::command]
pub fn term_resize(
    state: State<'_, AppState>,
    id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    send(&state, &id, TermCmd::Resize { cols, rows })
}

#[tauri::command]
pub fn term_close(state: State<'_, AppState>, id: String) -> Result<(), String> {
    // The terminal may already be gone; closing twice is fine.
    let _ = send(&state, &id, TermCmd::Close);
    Ok(())
}

fn default_shell() -> String {
    if cfg!(windows) {
        "powershell.exe".into()
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
    }
}

/// Starts a local shell in a pseudo-terminal.
#[tauri::command]
pub fn open_local(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    shell: Option<String>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    // Telnet and serial tabs use a URL as their "shell".
    if let Some(s) = shell.as_deref() {
        if let Some(t) = s.strip_prefix("telnet://") {
            return crate::remote_term::open_telnet(app, &state, id, t.trim_end_matches('/'), cols, rows, on_data);
        }
        if let Some(t) = s.strip_prefix("serial://") {
            return crate::remote_term::open_serial(app, &state, id, t, on_data);
        }
    }
    let pair = native_pty_system()
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(err)?;

    let (program, args) = resolve_shell(
        &shell
            .filter(|s| !s.is_empty())
            .unwrap_or_else(default_shell),
    )?;
    let mut cmd = CommandBuilder::new(program);
    cmd.args(args);
    if let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        cmd.cwd(home);
    }
    cmd.env("TERM", "xterm-256color");

    let mut child = pair.slave.spawn_command(cmd).map_err(err)?;
    drop(pair.slave);
    let mut killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(err)?;
    let mut writer = pair.master.take_writer().map_err(err)?;
    let master = pair.master;

    let (tx, mut rx) = unbounded_channel::<TermCmd>();
    state.terms.lock().unwrap().insert(id.clone(), tx.clone());

    // Output: PTY -> UI. Ends when the master side is dropped or the shell exits.
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    log_output(&app, &id, &buf[..n]);
                    if on_data
                        .send(InvokeResponseBody::Raw(buf[..n].to_vec()))
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
        finish(&app, &id, false);
    });

    // When the shell exits on its own, shut down the input loop so the PTY is released.
    std::thread::spawn(move || {
        let _ = child.wait();
        let _ = tx.send(TermCmd::Close);
    });

    // Input: UI -> PTY. Owns the master; dropping it ends the output thread.
    std::thread::spawn(move || {
        while let Some(cmd) = rx.blocking_recv() {
            match cmd {
                TermCmd::Data(d) => {
                    let _ = writer.write_all(&d).and_then(|_| writer.flush());
                }
                TermCmd::Resize { cols, rows } => {
                    let _ = master.resize(PtySize {
                        rows: rows as u16,
                        cols: cols as u16,
                        pixel_width: 0,
                        pixel_height: 0,
                    });
                }
                TermCmd::Close => {
                    let _ = killer.kill();
                    break;
                }
            }
        }
        drop(writer);
        drop(master);
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strip(chunks: &[&[u8]]) -> String {
        let mut s = AnsiStripper::default();
        let mut out = Vec::new();
        for c in chunks {
            s.feed(c, &mut out);
        }
        s.flush_line(&mut out, false);
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn strips_escapes_across_chunks() {
        assert_eq!(
            strip(&[b"\x1b[01;32muser@h\x1b[0m:~$ ls\r\n"]),
            "user@h:~$ ls\n"
        );
        assert_eq!(strip(&[b"a\x1b[3", b"1mb\x1b]0;title\x07c"]), "abc");
        assert_eq!(strip(&[b"x\x1b]0;t\x1b", b"\\y"]), "xy");
        assert_eq!(strip(&[b"lsx\x08 \x08\n"]), "ls\n");
        assert_eq!(strip(&[b"10%\r50%\r100%\n"]), "100%\n");
        assert_eq!(strip(&[b"$ hello\x08\x08\x08\x1b[K\x1b[Kp\n"]), "$ hep\n");
        assert_eq!(
            strip(&[
                "Việt".as_bytes()[..2].as_ref(),
                &"Việt".as_bytes()[2..],
                b"\n"
            ]),
            "Việt\n"
        );
        assert_eq!(strip(&["Tiếng Việt\r\n".as_bytes()]), "Tiếng Việt\n");
    }

    #[test]
    fn parses_wsl_list() {
        let utf16: Vec<u8> = "Ubuntu\r\ndocker-desktop\r\n"
            .encode_utf16()
            .flat_map(|u| u.to_le_bytes())
            .collect();
        assert_eq!(parse_wsl_list(&utf16), vec!["Ubuntu", "docker-desktop"]);
        assert_eq!(parse_wsl_list(b"Debian\n"), vec!["Debian"]);
    }
}
