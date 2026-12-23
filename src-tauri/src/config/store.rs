use serde::{Serialize, de::DeserializeOwned};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

use crate::err;

fn path(app: &AppHandle, file: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(err)?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.join(file))
}

/// Reads a JSON list from the app config directory (empty if the file doesn't exist yet).
pub fn load<T: DeserializeOwned>(app: &AppHandle, file: &str) -> Result<Vec<T>, String> {
    let path = path(app, file)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text = std::fs::read_to_string(path).map_err(err)?;
    serde_json::from_str(&text).map_err(err)
}

pub fn save<T: Serialize>(app: &AppHandle, file: &str, list: &[T]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(list).map_err(err)?;
    std::fs::write(path(app, file)?, text).map_err(err)
}
