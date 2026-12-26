//! Importing sessions from other SSH clients, and exporting/importing AoDesk's whole configuration.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use crate::config::sessions::SessionConfig;
use crate::config::store;
use crate::err;
use crate::ssh::{AuthMethod, SshServer};

/// A session found in another client, offered to the user before importing.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
    pub session: SessionConfig,
    /// Name (alias) of the session to use as jump host, resolved when importing.
    #[serde(default)]
    pub jump: Option<String>,
    /// Something the user should know (unsupported option…).
    #[serde(default)]
    pub note: Option<String>,
}

fn session(
    name: &str,
    folder: &str,
    host: &str,
    port: u16,
    user: &str,
    key: Option<String>,
) -> SessionConfig {
    SessionConfig {
        id: String::new(),
        name: name.to_string(),
        folder: folder.to_string(),
        server: SshServer {
            host: host.to_string(),
            port,
            username: user.to_string(),
            auth: if key.is_some() {
                AuthMethod::Key
            } else {
                AuthMethod::Password
            },
            password: None,
            key_path: key,
            passphrase: None,
        },
        track_cwd: true,
        sftp_follow: false,
        start_dir: None,
        local_start_dir: None,
        jump_session: None,
        tunnels: Vec::new(),
        color: None,
        protocol: None,
        rdp_fullscreen: false,
        serial_params: None,
    }
}

fn home() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

fn current_user() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_default()
}

// ---------------- ~/.ssh/config ----------------

/// `*` and `?` wildcards, as in ssh_config Host patterns.
fn glob(pattern: &str, text: &str) -> bool {
    fn go(p: &[char], t: &[char]) -> bool {
        match p.first() {
            None => t.is_empty(),
            Some('*') => (0..=t.len()).any(|i| go(&p[1..], &t[i..])),
            Some('?') => !t.is_empty() && go(&p[1..], &t[1..]),
            Some(c) => t.first().is_some_and(|x| x.eq_ignore_ascii_case(c)) && go(&p[1..], &t[1..]),
        }
    }
    go(
        &pattern.chars().collect::<Vec<_>>(),
        &text.chars().collect::<Vec<_>>(),
    )
}

fn host_matches(patterns: &[String], alias: &str) -> bool {
    let mut hit = false;
    for p in patterns {
        if let Some(neg) = p.strip_prefix('!') {
            if glob(neg, alias) {
                return false;
            }
        } else if glob(p, alias) {
            hit = true;
        }
    }
    hit
}

fn expand_path(p: &str, home: &Path) -> String {
    let p = p.trim_matches('"');
    let p = p.replace("%d", &home.to_string_lossy());
    if let Some(rest) = p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) {
        home.join(rest).to_string_lossy().into_owned()
    } else {
        p
    }
}

/// Reads ssh_config text: one candidate per concrete Host alias, with options from every
/// matching block (first value wins, as in OpenSSH).
pub fn parse_ssh_config(text: &str, home: &Path, folder: &str) -> Vec<ImportCandidate> {
    struct Block {
        patterns: Vec<String>,
        opts: Vec<(String, String)>,
    }
    let mut blocks: Vec<Block> = Vec::new();
    let mut skipped = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, value) = match line.find(|c: char| c.is_whitespace() || c == '=') {
            Some(i) => (
                &line[..i],
                line[i..]
                    .trim_start_matches(|c: char| c.is_whitespace() || c == '=')
                    .trim(),
            ),
            None => (line, ""),
        };
        let key = key.to_ascii_lowercase();
        match key.as_str() {
            "host" => blocks.push(Block {
                patterns: value.split_whitespace().map(String::from).collect(),
                opts: Vec::new(),
            }),
            // Match blocks can't be evaluated here: ignore their options.
            "match" => blocks.push(Block {
                patterns: Vec::new(),
                opts: Vec::new(),
            }),
            "include" => skipped.push(format!("Include {value}")),
            _ => match blocks.last_mut() {
                Some(b) => b.opts.push((key, value.to_string())),
                None => blocks.push(Block {
                    patterns: vec!["*".into()],
                    opts: vec![(key, value.to_string())],
                }),
            },
        }
    }

    let mut aliases: Vec<String> = Vec::new();
    for b in &blocks {
        for p in &b.patterns {
            if !p.contains(['*', '?', '!']) && !aliases.contains(p) {
                aliases.push(p.clone());
            }
        }
    }

    aliases
        .into_iter()
        .map(|alias| {
            let mut get = std::collections::HashMap::<String, String>::new();
            for b in blocks.iter().filter(|b| host_matches(&b.patterns, &alias)) {
                for (k, v) in &b.opts {
                    get.entry(k.clone()).or_insert_with(|| v.clone());
                }
            }
            let host = get
                .get("hostname")
                .cloned()
                .unwrap_or_else(|| alias.clone())
                .replace("%h", &alias);
            let port = get.get("port").and_then(|p| p.parse().ok()).unwrap_or(22);
            let user = get.get("user").cloned().unwrap_or_else(current_user);
            let key = get
                .get("identityfile")
                .map(|k| expand_path(k, home))
                .or_else(|| {
                    ["id_ed25519", "id_ecdsa", "id_rsa"]
                        .iter()
                        .map(|n| home.join(".ssh").join(n))
                        .find(|p| p.is_file())
                        .map(|p| p.to_string_lossy().into_owned())
                });
            let mut notes = Vec::new();
            let jump = get
                .get("proxyjump")
                .filter(|j| !j.eq_ignore_ascii_case("none"))
                .map(|j| {
                    if j.contains(',') {
                        notes.push(format!("ProxyJump nhiều chặng ({j}): chỉ dùng chặng đầu"));
                    }
                    let first = j.split(',').next().unwrap_or("").trim();
                    let host = first.rsplit('@').next().unwrap_or(first);
                    host.split(':').next().unwrap_or(host).to_string()
                });
            if get.contains_key("proxycommand") {
                notes.push("ProxyCommand chưa được hỗ trợ".into());
            }
            if !skipped.is_empty() {
                notes.push(format!("Bỏ qua: {}", skipped.join(", ")));
            }
            ImportCandidate {
                session: session(&alias, folder, &host, port, &user, key),
                jump,
                note: (!notes.is_empty()).then(|| notes.join("; ")),
            }
        })
        .collect()
}

#[tauri::command]
pub fn scan_ssh_config(
    path: Option<String>,
    folder: String,
) -> Result<Vec<ImportCandidate>, String> {
    let home = home();
    let path = path
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".ssh").join("config"));
    let text = std::fs::read_to_string(&path)
        .map_err(|e| format!("Không đọc được {}: {e}", path.display()))?;
    Ok(parse_ssh_config(&text, &home, &folder))
}

// ---------------- PuTTY ----------------

/// PuTTY stores session names URL-encoded (%20 for space…).
pub fn putty_decode(name: &str) -> String {
    let b = name.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok())
            {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(windows)]
#[tauri::command]
pub fn scan_putty(folder: String) -> Result<Vec<ImportCandidate>, String> {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;
    let root = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\SimonTatham\PuTTY\Sessions")
        .map_err(|_| "Không thấy session PuTTY nào trên máy này".to_string())?;
    let mut out = Vec::new();
    for raw in root.enum_keys().flatten() {
        let Ok(k) = root.open_subkey(&raw) else {
            continue;
        };
        let proto: String = k.get_value("Protocol").unwrap_or_default();
        let mut host: String = k.get_value("HostName").unwrap_or_default();
        if !proto.eq_ignore_ascii_case("ssh") || host.trim().is_empty() {
            continue;
        }
        let mut user: String = k.get_value("UserName").unwrap_or_default();
        if let Some((u, h)) = host.clone().rsplit_once('@') {
            if user.is_empty() {
                user = u.to_string();
            }
            host = h.to_string();
        }
        let port: u32 = k.get_value("PortNumber").unwrap_or(22);
        let key: String = k.get_value("PublicKeyFile").unwrap_or_default();
        let key = (!key.trim().is_empty()).then(|| key.trim().to_string());
        let proxy_host: String = k.get_value("ProxyHost").unwrap_or_default();
        let proxy_method: u32 = k.get_value("ProxyMethod").unwrap_or(0);
        let note = (proxy_method != 0 && !proxy_host.is_empty())
            .then(|| format!("Proxy {proxy_host} chưa được nhập, cần đặt lại"));
        let name = putty_decode(&raw);
        out.push(ImportCandidate {
            session: session(&name, &folder, host.trim(), port as u16, user.trim(), key),
            jump: None,
            note,
        });
    }
    Ok(out)
}

#[cfg(not(windows))]
#[tauri::command]
pub fn scan_putty(_folder: String) -> Result<Vec<ImportCandidate>, String> {
    Err("Chỉ có trên Windows".into())
}

// ---------------- MobaXterm ----------------

/// Reads MobaXterm.ini or an exported .mxtsessions file: SSH bookmarks with their folders.
pub fn parse_mobaxterm(text: &str, folder: &str, home: &Path) -> Vec<ImportCandidate> {
    let mut out = Vec::new();
    let mut in_bookmarks = false;
    let mut sub = String::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        let t = line.trim();
        if t.starts_with('[') {
            in_bookmarks = t.to_ascii_lowercase().starts_with("[bookmarks");
            sub.clear();
            continue;
        }
        if !in_bookmarks {
            continue;
        }
        let Some((name, value)) = line.split_once('=') else {
            continue;
        };
        let name = name.trim();
        if name == "SubRep" {
            sub = value.trim().replace('\\', "/");
            continue;
        }
        if name == "ImgNum" {
            continue;
        }
        // "#<icon>#<type>%host%port%user%…#<font settings>#…"; type 0 is SSH.
        let mut parts = value.trim_start().split('#');
        let (Some(""), Some(_icon), Some(spec)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let f: Vec<&str> = spec.split('%').collect();
        if f.first() != Some(&"0") || f.len() < 4 || f[1].trim().is_empty() {
            continue;
        }
        let port = f[2].trim().parse().unwrap_or(22);
        let fix = |p: &str| {
            p.replace("_ProfileDir_", &home.to_string_lossy()).replace(
                "_CurrentDrive_",
                &std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()),
            )
        };
        let looks_like_key = |p: &&str| {
            let l = p.to_ascii_lowercase();
            (l.contains('\\') || l.contains('/'))
                && (l.ends_with(".ppk")
                    || l.ends_with(".pem")
                    || l.ends_with(".key")
                    || l.contains("id_"))
        };
        let key = f
            .get(14)
            .copied()
            .filter(|p| !p.trim().is_empty() && looks_like_key(p))
            .or_else(|| f.iter().skip(4).copied().find(|p| looks_like_key(p)))
            .map(|p| fix(p.trim()));
        let full_folder = [folder, sub.as_str()]
            .iter()
            .filter(|s| !s.is_empty())
            .cloned()
            .collect::<Vec<_>>()
            .join("/");
        out.push(ImportCandidate {
            session: session(name, &full_folder, f[1].trim(), port, f[3].trim(), key),
            jump: None,
            note: None,
        });
    }
    out
}

/// MobaXterm files are usually in the Windows ANSI code page, sometimes UTF-8.
fn decode_text(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.trim_start_matches('\u{feff}').to_string(),
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    }
}

#[tauri::command]
pub fn scan_mobaxterm(
    path: Option<String>,
    folder: String,
) -> Result<Vec<ImportCandidate>, String> {
    let home = home();
    let path = match path {
        Some(p) => PathBuf::from(p),
        None => {
            let appdata = std::env::var_os("APPDATA")
                .map(PathBuf::from)
                .unwrap_or_default();
            let found = [
                appdata.join("MobaXterm").join("MobaXterm.ini"),
                home.join("Documents")
                    .join("MobaXterm")
                    .join("MobaXterm.ini"),
            ]
            .into_iter()
            .find(|p| p.is_file());
            found.ok_or("Không tìm thấy MobaXterm.ini. Hãy chọn file MobaXterm.ini hoặc file .mxtsessions đã export.")?
        }
    };
    let bytes =
        std::fs::read(&path).map_err(|e| format!("Không đọc được {}: {e}", path.display()))?;
    Ok(parse_mobaxterm(&decode_text(&bytes), &folder, &home))
}

// ---------------- Saving imported sessions ----------------

/// Saves the chosen candidates as new sessions; jump hosts are matched by name, first among
/// the imported ones, then among existing sessions. Returns how many were added.
#[tauri::command]
pub fn import_sessions(app: AppHandle, candidates: Vec<ImportCandidate>) -> Result<usize, String> {
    let mut list: Vec<SessionConfig> = store::load(&app, "sessions.json")?;
    let mut added: Vec<(SessionConfig, Option<String>)> = Vec::new();
    for mut c in candidates {
        c.session.id = uuid::Uuid::new_v4().to_string();
        c.session.folder = crate::config::sessions::normalize(&c.session.folder);
        added.push((c.session, c.jump));
    }
    let find = |name: &str, pool: &[SessionConfig]| {
        pool.iter()
            .find(|s| s.name == name || s.server.host == name)
            .map(|s| s.id.clone())
    };
    let new_ones: Vec<SessionConfig> = added.iter().map(|(s, _)| s.clone()).collect();
    for (s, jump) in added.iter_mut() {
        if let Some(j) = jump {
            s.jump_session = find(j, &new_ones)
                .filter(|id| *id != s.id)
                .or_else(|| find(j, &list));
        }
    }
    let n = added.len();
    list.extend(added.into_iter().map(|(s, _)| s));
    store::save(&app, "sessions.json", &list)?;
    Ok(n)
}

// ---------------- Whole configuration ----------------

const FILES: [(&str, &str); 6] = [
    ("sessions", "sessions.json"),
    ("folders", "folders.json"),
    ("tunnels", "tunnels.json"),
    ("apiWorkspaces", "api_workspaces.json"),
    ("dbConnections", "db_connections.json"),
    ("macros", "macros.json"),
];

fn strip_secrets(v: &mut Value) {
    if let Some(o) = v.as_object_mut() {
        o.remove("password");
        o.remove("passphrase");
        if let Some(ssh) = o.get_mut("ssh") {
            strip_secrets(ssh);
        }
    }
}

/// Writes sessions, folders, tunnels, API workspaces and the app settings (`frontend`) to one file.
#[tauri::command]
pub fn export_config(
    app: AppHandle,
    path: String,
    include_secrets: bool,
    frontend: Value,
) -> Result<(), String> {
    let mut doc = serde_json::Map::new();
    doc.insert("app".into(), "AoDesk".into());
    doc.insert("format".into(), 1.into());
    doc.insert(
        "version".into(),
        app.package_info().version.to_string().into(),
    );
    for (key, file) in FILES {
        let mut items: Vec<Value> = store::load(&app, file)?;
        if !include_secrets && (key == "sessions" || key == "tunnels" || key == "dbConnections") {
            items.iter_mut().for_each(strip_secrets);
        }
        doc.insert(key.into(), Value::Array(items));
    }
    doc.insert("frontend".into(), frontend);
    let text = serde_json::to_string_pretty(&Value::Object(doc)).map_err(err)?;
    std::fs::write(path, text).map_err(err)
}

/// Merges two lists of objects by "id" (strings: by value). Secrets missing from an incoming
/// item are kept from the existing one, so importing an export without passwords loses none.
pub fn merge(existing: Vec<Value>, incoming: Vec<Value>) -> Vec<Value> {
    let mut out = existing;
    for mut item in incoming {
        let id = item.get("id").and_then(Value::as_str).map(String::from);
        let pos = match &id {
            Some(id) => out
                .iter()
                .position(|e| e.get("id").and_then(Value::as_str) == Some(id)),
            None => out.iter().position(|e| *e == item),
        };
        match pos {
            Some(i) => {
                keep_secrets(&out[i], &mut item);
                out[i] = item;
            }
            None => out.push(item),
        }
    }
    out
}

fn keep_secrets(old: &Value, new: &mut Value) {
    let (Some(o), Some(n)) = (old.as_object(), new.as_object_mut()) else {
        return;
    };
    for k in ["password", "passphrase"] {
        let missing = n
            .get(k)
            .is_none_or(|v| v.is_null() || v.as_str() == Some(""));
        if missing {
            if let Some(v) = o.get(k) {
                n.insert(k.into(), v.clone());
            }
        }
    }
    if let (Some(os), Some(ns)) = (o.get("ssh"), n.get_mut("ssh")) {
        keep_secrets(os, ns);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigImport {
    pub counts: Vec<(String, usize)>,
    pub frontend: Value,
}

/// Reads an export. `replace`: the file replaces the current lists; otherwise items are merged.
#[tauri::command]
pub fn import_config(app: AppHandle, path: String, replace: bool) -> Result<ConfigImport, String> {
    let text = std::fs::read_to_string(&path).map_err(err)?;
    let doc: Value = serde_json::from_str(&text).map_err(|e| format!("File không hợp lệ: {e}"))?;
    if doc.get("app").and_then(Value::as_str) != Some("AoDesk") {
        return Err("Đây không phải file cấu hình AoDesk".into());
    }
    let mut counts = Vec::new();
    for (key, file) in FILES {
        let Some(items) = doc.get(key).and_then(Value::as_array) else {
            continue;
        };
        let list = if replace {
            items.clone()
        } else {
            merge(store::load(&app, file)?, items.clone())
        };
        // Validate sessions/tunnels before writing them.
        if key == "sessions" {
            serde_json::from_value::<Vec<SessionConfig>>(Value::Array(list.clone()))
                .map_err(|e| format!("Session lỗi: {e}"))?;
        }
        store::save(&app, file, &list)?;
        counts.push((key.to_string(), items.len()));
    }
    Ok(ConfigImport {
        counts,
        frontend: doc.get("frontend").cloned().unwrap_or(Value::Null),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_ssh_config() {
        let text = "
# comment
Host web prod-*
  User deploy
Host web
  HostName 10.0.0.5
  Port 2222
  IdentityFile ~/.ssh/web_key
  ProxyJump admin@bastion:22
Host bastion
  HostName bastion.example.com
Host *
  User fallback
  Port 22
";
        let home = Path::new("C:/Users/me");
        let c = parse_ssh_config(text, home, "Import");
        let names: Vec<_> = c.iter().map(|c| c.session.name.as_str()).collect();
        assert_eq!(names, ["web", "bastion"]);
        let web = &c[0].session;
        assert_eq!(
            (
                web.server.host.as_str(),
                web.server.port,
                web.server.username.as_str()
            ),
            ("10.0.0.5", 2222, "deploy")
        );
        assert_eq!(web.server.auth, AuthMethod::Key);
        assert!(web.server.key_path.as_deref().unwrap().ends_with("web_key"));
        assert_eq!(c[0].jump.as_deref(), Some("bastion"));
        assert_eq!(c[1].session.server.username, "fallback");
        assert_eq!(c[1].session.folder, "Import");
    }

    #[test]
    fn reads_mobaxterm_bookmarks() {
        let text = "[Bookmarks]\r\nSubRep=\r\nImgNum=42\r\nrouter= #109#0%192.168.1.1%22%root%%-1%-1%%%22%%0%0%0%_ProfileDir_\\.ssh\\id_rsa%%-1%0#MobaFont%10#0# #-1\r\nrdp= #91#4%10.0.0.9%3389%admin%0#MobaFont#0# #-1\r\n[Bookmarks_1]\r\nSubRep=Khach hang\\Site A\r\nImgNum=41\r\nweb 1= #109#0%web.local%2200%ubuntu%%-1%-1%#MobaFont#0# #-1\r\n";
        let c = parse_mobaxterm(text, "Moba", Path::new("C:\\Users\\me"));
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].session.name, "router");
        assert_eq!(c[0].session.folder, "Moba");
        assert_eq!(
            c[0].session.server.key_path.as_deref(),
            Some("C:\\Users\\me\\.ssh\\id_rsa")
        );
        assert_eq!(
            (c[1].session.name.as_str(), c[1].session.server.port),
            ("web 1", 2200)
        );
        assert_eq!(c[1].session.folder, "Moba/Khach hang/Site A");
        assert_eq!(c[1].session.server.auth, AuthMethod::Password);
    }

    #[test]
    fn decodes_putty_names() {
        assert_eq!(putty_decode("my%20server%2Fprod"), "my server/prod");
        assert_eq!(putty_decode("100%"), "100%");
    }

    #[test]
    fn merges_and_keeps_secrets() {
        let old = vec![
            serde_json::json!({"id": "a", "name": "A", "password": "pw", "ssh": {"passphrase": "pp"}}),
        ];
        let new = vec![
            serde_json::json!({"id": "a", "name": "A2", "ssh": {}}),
            serde_json::json!({"id": "b"}),
        ];
        let m = merge(old, new);
        assert_eq!(m.len(), 2);
        assert_eq!(m[0]["name"], "A2");
        assert_eq!(m[0]["password"], "pw");
        assert_eq!(m[0]["ssh"]["passphrase"], "pp");
    }
}
