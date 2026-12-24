use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

use super::secret;
use crate::err;

pub fn path(app: &AppHandle, file: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(err)?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.join(file))
}

/// Reads a JSON list from the app config directory (empty if the file doesn't exist yet).
/// Secret fields are decrypted (see [`secret`]).
pub fn load<T: DeserializeOwned>(app: &AppHandle, file: &str) -> Result<Vec<T>, String> {
    let path = path(app, file)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text = std::fs::read_to_string(path).map_err(err)?;
    let mut v: Value = serde_json::from_str(&text).map_err(err)?;
    secret::decrypt_all(&mut v);
    serde_json::from_value(v).map_err(err)
}

/// Writes a JSON list, secret fields encrypted. Written to a temp file first so a crash
/// can't leave a half-written file.
pub fn save<T: Serialize>(app: &AppHandle, file: &str, list: &[T]) -> Result<(), String> {
    let mut v = serde_json::to_value(list).map_err(err)?;
    secret::encrypt_all(&mut v);
    let text = serde_json::to_string_pretty(&v).map_err(err)?;
    let dest = path(app, file)?;
    let tmp = dest.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(err)?;
    std::fs::rename(&tmp, &dest).map_err(err)
}

/// Encrypts secrets still stored as plain text by older versions.
pub fn migrate_secrets(app: &AppHandle) {
    for file in ["sessions.json", "tunnels.json", "api_workspaces.json"] {
        let Ok(p) = path(app, file) else { continue };
        let Ok(text) = std::fs::read_to_string(&p) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        if secret::has_plain(&v) {
            if let Ok(list) = load::<Value>(app, file) {
                let _ = save(app, file, &list);
            }
        }
    }
}
