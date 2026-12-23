//! Checking for and installing new versions. The update address is set by the user (Settings),
//! so the same build works with GitHub Releases, a company web server or a NAS.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::err;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

async fn find(app: &AppHandle, url: &str) -> Result<Option<Update>, String> {
    let url = url.trim();
    if url.is_empty() {
        return Err("Chưa đặt địa chỉ kiểm tra cập nhật (Cài đặt → Giới thiệu & cập nhật)".into());
    }
    let url = Url::parse(url).map_err(|e| format!("Địa chỉ cập nhật không hợp lệ: {e}"))?;
    app.updater_builder()
        .endpoints(vec![url])
        .map_err(err)?
        .build()
        .map_err(err)?
        .check()
        .await
        .map_err(|e| format!("Không kiểm tra được cập nhật: {e}"))
}

/// The newer version published at `url` (a latest.json), or None when this one is the latest.
#[tauri::command]
pub async fn update_check(app: AppHandle, url: String) -> Result<Option<UpdateInfo>, String> {
    Ok(find(&app, &url).await?.map(|u| UpdateInfo {
        version: u.version.clone(),
        current: u.current_version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    }))
}

/// Downloads (reporting `update-progress`), verifies the signature and installs, then restarts.
#[tauri::command]
pub async fn update_install(app: AppHandle, url: String) -> Result<(), String> {
    let update = find(&app, &url).await?.ok_or("Đang dùng bản mới nhất")?;
    let mut downloaded = 0u64;
    let emitter = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = emitter.emit("update-progress", Progress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|e| format!("Cập nhật thất bại: {e}"))?;
    app.restart();
}
