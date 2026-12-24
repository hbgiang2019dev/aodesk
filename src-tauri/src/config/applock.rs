//! Master password of the app (screen lock). Only a PBKDF2 hash made by the UI is stored, in
//! <config>/app_lock.json; deleting that file removes the lock (if the password is forgotten).

use serde_json::Value;
use tauri::AppHandle;

use super::store;
use crate::err;

const FILE: &str = "app_lock.json";

#[tauri::command]
pub fn app_lock_get(app: AppHandle) -> Result<Option<Value>, String> {
    let p = store::path(&app, FILE)?;
    match std::fs::read_to_string(&p) {
        Ok(t) => Ok(serde_json::from_str(&t).ok()),
        Err(_) => Ok(None),
    }
}

#[tauri::command]
pub fn app_lock_set(app: AppHandle, lock: Option<Value>) -> Result<(), String> {
    let p = store::path(&app, FILE)?;
    match lock {
        Some(v) => std::fs::write(p, serde_json::to_string_pretty(&v).map_err(err)?).map_err(err),
        None => {
            let _ = std::fs::remove_file(p);
            Ok(())
        }
    }
}
