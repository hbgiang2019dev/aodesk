use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::config::store;
use crate::ssh::SshServer;

const FILE: &str = "sessions.json";
/// Folder paths ("a/b/c") that exist even when they contain no session.
const FOLDERS_FILE: &str = "folders.json";

/// A saved SSH terminal session.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SessionConfig {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub folder: String,
    #[serde(flatten)]
    pub server: SshServer,
    /// Track the shell's working directory (Unix servers) so reconnects return to it.
    #[serde(default = "default_true")]
    pub track_cwd: bool,
    /// SFTP panel follows the terminal's folder (needs `track_cwd`).
    #[serde(default)]
    pub sftp_follow: bool,
    /// Folder to open when the session starts (absolute, ~/…, or relative to home).
    #[serde(default)]
    pub start_dir: Option<String>,
    /// Folder of this PC shown in the SFTP "This PC" panel for this session.
    #[serde(default)]
    pub local_start_dir: Option<String>,
    /// Saved session to use as a jump host (SSH gateway), like `ssh -J`.
    #[serde(default)]
    pub jump_session: Option<String>,
    /// Saved tunnels started (and waited for) before connecting.
    #[serde(default)]
    pub tunnels: Vec<String>,
    /// Colour tag (CSS colour) shown on the session and its tabs, e.g. red for production.
    #[serde(default)]
    pub color: Option<String>,
    /// "ssh" (default), "rdp" (Windows Remote Desktop), "vnc" (installed VNC viewer), "telnet", "serial".
    #[serde(default)]
    pub protocol: Option<String>,
    /// RDP: full screen instead of a window.
    #[serde(default)]
    pub rdp_fullscreen: bool,
    /// Serial: "data=8&parity=n&stop=1&flow=none" (host = COM port, port = baud rate).
    #[serde(default)]
    pub serial_params: Option<String>,
}

fn default_true() -> bool {
    true
}

pub fn find(app: &AppHandle, id: &str) -> Result<SessionConfig, String> {
    store::load::<SessionConfig>(app, FILE)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or_else(|| format!("Không tìm thấy session {id}"))
}

#[tauri::command]
pub fn list_sessions(app: AppHandle) -> Result<Vec<SessionConfig>, String> {
    store::load(&app, FILE)
}

#[tauri::command]
pub fn save_session(app: AppHandle, mut session: SessionConfig) -> Result<SessionConfig, String> {
    let mut list: Vec<SessionConfig> = store::load(&app, FILE)?;
    if session.id.is_empty() {
        session.id = uuid::Uuid::new_v4().to_string();
    }
    session.folder = normalize(&session.folder);
    match list.iter_mut().find(|s| s.id == session.id) {
        Some(existing) => *existing = session.clone(),
        None => list.push(session.clone()),
    }
    store::save(&app, FILE, &list)?;
    Ok(session)
}

#[tauri::command]
pub fn delete_session(app: AppHandle, id: String) -> Result<(), String> {
    let mut list: Vec<SessionConfig> = store::load(&app, FILE)?;
    list.retain(|s| s.id != id);
    store::save(&app, FILE, &list)
}

// ---- Folders ----

/// Cleans a folder path: trims segments, drops empty ones, joins with "/".
pub fn normalize(path: &str) -> String {
    path.split(['/', '\\'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

/// True when `path` is `folder` or inside it.
fn within(path: &str, folder: &str) -> bool {
    path == folder || path.starts_with(&format!("{folder}/"))
}

/// Replaces the `from` prefix of `path` with `to`.
fn reparent(path: &str, from: &str, to: &str) -> String {
    normalize(&format!("{to}/{}", &path[from.len()..]))
}

fn parent_of(path: &str) -> String {
    path.rsplit_once('/')
        .map(|(p, _)| p.to_string())
        .unwrap_or_default()
}

/// Every folder: saved ones, those used by sessions, and all their ancestors.
fn all_folders(app: &AppHandle) -> Result<Vec<String>, String> {
    let saved: Vec<String> = store::load(app, FOLDERS_FILE)?;
    let sessions: Vec<SessionConfig> = store::load(app, FILE)?;
    let mut set = std::collections::BTreeSet::new();
    for f in saved
        .iter()
        .map(|f| normalize(f))
        .chain(sessions.iter().map(|s| normalize(&s.folder)))
    {
        let mut cur = f.as_str();
        while !cur.is_empty() {
            set.insert(cur.to_string());
            cur = cur.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
        }
    }
    Ok(set.into_iter().collect())
}

#[tauri::command]
pub fn list_folders(app: AppHandle) -> Result<Vec<String>, String> {
    all_folders(&app)
}

#[tauri::command]
pub fn create_folder(app: AppHandle, path: String) -> Result<String, String> {
    let path = normalize(&path);
    if path.is_empty() {
        return Err("Tên thư mục trống".into());
    }
    let mut folders = all_folders(&app)?;
    if !folders.contains(&path) {
        folders.push(path.clone());
    }
    store::save(&app, FOLDERS_FILE, &folders)?;
    Ok(path)
}

/// Renames or moves a folder (with its sub-folders and sessions).
#[tauri::command]
pub fn move_folder(app: AppHandle, from: String, to: String) -> Result<String, String> {
    let (from, to) = (normalize(&from), normalize(&to));
    if from.is_empty() || to.is_empty() {
        return Err("Đường dẫn thư mục không hợp lệ".into());
    }
    if within(&to, &from) && to != from {
        return Err("Không thể chuyển thư mục vào chính nó".into());
    }
    let folders = all_folders(&app)?;
    if from != to && folders.contains(&to) {
        return Err(format!("Thư mục \"{to}\" đã tồn tại"));
    }
    let folders: Vec<String> = folders
        .into_iter()
        .map(|f| {
            if within(&f, &from) {
                reparent(&f, &from, &to)
            } else {
                f
            }
        })
        .collect();
    let mut sessions: Vec<SessionConfig> = store::load(&app, FILE)?;
    for s in sessions.iter_mut().filter(|s| within(&s.folder, &from)) {
        s.folder = reparent(&s.folder, &from, &to);
    }
    store::save(&app, FILE, &sessions)?;
    store::save(&app, FOLDERS_FILE, &folders)?;
    Ok(to)
}

/// Deletes a folder and its sub-folders; their sessions move up to the folder's parent.
#[tauri::command]
pub fn delete_folder(app: AppHandle, path: String) -> Result<(), String> {
    let path = normalize(&path);
    let parent = parent_of(&path);
    let folders: Vec<String> = all_folders(&app)?
        .into_iter()
        .filter(|f| !within(f, &path))
        .collect();
    let mut sessions: Vec<SessionConfig> = store::load(&app, FILE)?;
    for s in sessions.iter_mut().filter(|s| within(&s.folder, &path)) {
        s.folder = parent.clone();
    }
    store::save(&app, FILE, &sessions)?;
    store::save(&app, FOLDERS_FILE, &folders)
}

#[tauri::command]
pub fn move_session(app: AppHandle, id: String, folder: String) -> Result<(), String> {
    let mut sessions: Vec<SessionConfig> = store::load(&app, FILE)?;
    let s = sessions
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or("Không tìm thấy session")?;
    s.folder = normalize(&folder);
    store::save(&app, FILE, &sessions)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_paths() {
        assert_eq!(normalize(" a / /b\\c/ "), "a/b/c");
        assert!(within("a/b", "a") && within("a", "a") && !within("ab", "a"));
        assert_eq!(reparent("a/b/c", "a/b", "x"), "x/c");
        assert_eq!(reparent("a/b", "a/b", "x/y"), "x/y");
        assert_eq!(parent_of("a/b/c"), "a/b");
        assert_eq!(parent_of("a"), "");
    }
}
