//! Host key checking, like OpenSSH's known_hosts: the user confirms a server's key the first
//! time, and is warned (connection refused unless they accept) when it changes.
//! Keys accepted in AoDesk go to <config>/known_hosts; keys in ~/.ssh/known_hosts are trusted too.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use russh::keys::{HashAlg, PublicKey, PublicKeyOrCertificate};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

use crate::err;

static APP: OnceLock<AppHandle> = OnceLock::new();
static PENDING: Mutex<Option<HashMap<String, oneshot::Sender<bool>>>> = Mutex::new(None);
/// Why the last connection to a host was refused, so the error says it.
static REJECTED: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
/// One question at a time: a tunnel and a tab connecting to the same new server ask once.
static ASKING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// Hosts waiting for the user's answer (their connect timeout is paused).
static WAITING: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn is_waiting(host: &str, port: u16) -> bool {
    WAITING.lock().unwrap().contains(&pattern(host, port))
}

const FILE: &str = "known_hosts";

pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

fn file() -> Option<PathBuf> {
    let dir = APP.get()?.path().app_config_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join(FILE))
}

/// The host pattern of a known_hosts line: "host" on port 22, "[host]:port" otherwise.
fn pattern(host: &str, port: u16) -> String {
    if port == 22 { host.to_owned() } else { format!("[{host}]:{port}") }
}

fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

fn key_of(key: &PublicKeyOrCertificate) -> PublicKey {
    match key {
        PublicKeyOrCertificate::PublicKey { key, .. } => key.clone(),
        PublicKeyOrCertificate::Certificate(cert) => PublicKey::new(cert.public_key().clone(), ""),
    }
}

enum Known {
    Match,
    Changed(String),
    Unknown,
}

fn lookup(lines: &str, pat: &str, key: &PublicKey) -> Known {
    let mut changed = None;
    for line in lines.lines() {
        let mut parts = line.split_whitespace();
        let (Some(hosts), Some(_algo), Some(data)) = (parts.next(), parts.next(), parts.next()) else { continue };
        if !hosts.split(',').any(|h| h == pat) {
            continue;
        }
        match PublicKey::from_openssh(&format!("{_algo} {data}")) {
            Ok(k) if k.key_data() == key.key_data() => return Known::Match,
            // Several key types can be listed for one host; only a same-type mismatch is a change.
            Ok(k) if k.algorithm() == key.algorithm() => changed = Some(fingerprint(&k)),
            _ => {}
        }
    }
    changed.map(Known::Changed).unwrap_or(Known::Unknown)
}

fn check(host: &str, port: u16, key: &PublicKey) -> Known {
    // ~/.ssh/known_hosts (OpenSSH), read only. Hashed entries are handled by russh.
    if let Ok(true) = russh::keys::check_known_hosts(host, port, key) {
        return Known::Match;
    }
    let text = file().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
    lookup(&text, &pattern(host, port), key)
}

/// Replaces the host's keys of the same type with `key`.
fn remember(host: &str, port: u16, key: &PublicKey) -> Result<(), String> {
    let path = file().ok_or("không có thư mục cấu hình")?;
    let pat = pattern(host, port);
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let mut out: Vec<String> = text
        .lines()
        .filter(|l| {
            let mut p = l.split_whitespace();
            let same_host = p.next().is_some_and(|h| h.split(',').any(|h| h == pat));
            !(same_host && p.next() == Some(key.algorithm().as_str()))
        })
        .map(str::to_owned)
        .collect();
    out.push(format!("{pat} {}", key.to_openssh().map_err(err)?));
    std::fs::write(path, out.join("\n") + "\n").map_err(err)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Ask {
    id: String,
    host: String,
    port: u16,
    key_type: String,
    fingerprint: String,
    /// Fingerprint of the key known before, when the key changed.
    old_fingerprint: Option<String>,
}

/// Called during the SSH handshake. Asks the user (window brought forward) when needed.
pub async fn verify(host: &str, port: u16, key: &PublicKeyOrCertificate) -> bool {
    let key = key_of(key);
    if let Known::Match = check(host, port, &key) {
        return true;
    }
    WAITING.lock().unwrap().push(pattern(host, port));
    let accepted = ask(host, port, key).await;
    let mut w = WAITING.lock().unwrap();
    if let Some(i) = w.iter().position(|p| *p == pattern(host, port)) {
        w.remove(i);
    }
    accepted
}

async fn ask(host: &str, port: u16, key: PublicKey) -> bool {
    let _turn = ASKING.lock().await;
    let old = match check(host, port, &key) {
        Known::Match => return true, // accepted while we waited
        Known::Changed(old) => Some(old),
        Known::Unknown => None,
    };
    let Some(app) = APP.get() else { return false };
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    PENDING.lock().unwrap().get_or_insert_default().insert(id.clone(), tx);
    let ask = Ask {
        id: id.clone(),
        host: host.to_owned(),
        port,
        key_type: key.algorithm().as_str().to_owned(),
        fingerprint: fingerprint(&key),
        old_fingerprint: old.clone(),
    };
    crate::show_main(app);
    let _ = app.emit("hostkey-ask", ask);
    let accepted = matches!(tokio::time::timeout(Duration::from_secs(300), rx).await, Ok(Ok(true)));
    PENDING.lock().unwrap().get_or_insert_default().remove(&id);
    if accepted {
        let _ = remember(host, port, &key);
    } else {
        let why = if old.is_some() {
            format!("Host key của {host}:{port} đã THAY ĐỔI so với lần trước và chưa được chấp nhận. Nếu server không được cài lại, có thể có người đang chặn kết nối.")
        } else {
            format!("Chưa chấp nhận host key của {host}:{port}.")
        };
        REJECTED.lock().unwrap().get_or_insert_default().insert(pattern(host, port), why);
    }
    accepted
}

/// The reason the host key was refused, if that is why the connection failed.
pub fn take_rejection(host: &str, port: u16) -> Option<String> {
    REJECTED.lock().unwrap().get_or_insert_default().remove(&pattern(host, port))
}

#[tauri::command]
pub fn hostkey_answer(id: String, accept: bool) {
    if let Some(tx) = PENDING.lock().unwrap().get_or_insert_default().remove(&id) {
        let _ = tx.send(accept);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHost {
    host: String,
    key_type: String,
    fingerprint: String,
}

/// Keys accepted in AoDesk (not ~/.ssh/known_hosts).
#[tauri::command]
pub fn known_hosts_list() -> Vec<KnownHost> {
    let text = file().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
    text.lines()
        .filter_map(|l| {
            let mut p = l.split_whitespace();
            let (host, algo, data) = (p.next()?, p.next()?, p.next()?);
            let key = PublicKey::from_openssh(&format!("{algo} {data}")).ok()?;
            Some(KnownHost { host: host.to_owned(), key_type: algo.to_owned(), fingerprint: fingerprint(&key) })
        })
        .collect()
}

#[tauri::command]
pub fn known_hosts_remove(host: String, key_type: String) -> Result<(), String> {
    let path = file().ok_or("không có thư mục cấu hình")?;
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let kept: Vec<&str> = text
        .lines()
        .filter(|l| {
            let mut p = l.split_whitespace();
            !(p.next() == Some(host.as_str()) && p.next() == Some(key_type.as_str()))
        })
        .collect();
    std::fs::write(path, kept.join("\n") + if kept.is_empty() { "" } else { "\n" }).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    const K1: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";
    const K2: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHlj3i2hZ6B0Nqw+2QhIL5w5kUYyZW0pbE7ZPYVaUQi5";

    #[test]
    fn lookup_matches_changes_and_ports() {
        let k1 = PublicKey::from_openssh(K1).unwrap();
        let k2 = PublicKey::from_openssh(K2).unwrap();
        let file = format!("h1 {K1}\n[h2]:2222 {K1}\n");
        assert!(matches!(lookup(&file, &pattern("h1", 22), &k1), Known::Match));
        assert!(matches!(lookup(&file, &pattern("h1", 22), &k2), Known::Changed(_)));
        assert!(matches!(lookup(&file, &pattern("h2", 2222), &k1), Known::Match));
        assert!(matches!(lookup(&file, &pattern("h2", 22), &k1), Known::Unknown));
        assert!(matches!(lookup(&file, &pattern("h3", 22), &k1), Known::Unknown));
    }
}
