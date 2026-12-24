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
    if url.scheme() != "https" && !(url.scheme() == "http" && is_local(&url)) {
        return Err("Địa chỉ cập nhật phải là https:// (http:// chỉ được dùng trong mạng nội bộ)".into());
    }
    app.updater_builder()
        .endpoints(vec![url])
        .map_err(err)?
        .build()
        .map_err(err)?
        .check()
        .await
        .map_err(|e| format!("Không kiểm tra được cập nhật: {e}"))
}

/// Plain http is accepted inside the local network only: localhost, private IPv4/IPv6 ranges,
/// names without a dot (`nas`) and .local / .lan / .home / .internal / .corp names.
/// The installer is still checked against the signing key, whatever the transport.
fn is_local(url: &Url) -> bool {
    use std::net::IpAddr;
    let Some(host) = url.host_str() else { return false };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host.parse::<IpAddr>() {
        return is_private(ip);
    }
    let d = host.trim_end_matches('.').to_ascii_lowercase();
    d == "localhost"
        || !d.contains('.')
        || [".local", ".lan", ".home", ".internal", ".corp", ".localdomain", ".home.arpa"].iter().any(|s| d.ends_with(s))
}

fn is_private(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v) => {
            v.is_private() || v.is_loopback() || v.is_link_local() || (v.octets()[0] == 100 && (64..128).contains(&v.octets()[1]))
        }
        std::net::IpAddr::V6(v) => v.is_loopback() || (v.segments()[0] & 0xfe00) == 0xfc00 || (v.segments()[0] & 0xffc0) == 0xfe80,
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_only_on_local_network() {
        let ok = |u: &str| is_local(&Url::parse(u).unwrap());
        assert!(ok("http://192.168.1.5/latest.json"));
        assert!(ok("http://10.0.0.1:8080/x"));
        assert!(ok("http://nas/aodesk/latest.json"));
        assert!(ok("http://files.corp/x"));
        assert!(ok("http://localhost:8000/x"));
        assert!(ok("http://[fd00::1]/x"));
        assert!(!ok("http://example.com/x"));
        assert!(!ok("http://8.8.8.8/x"));
    }
}
