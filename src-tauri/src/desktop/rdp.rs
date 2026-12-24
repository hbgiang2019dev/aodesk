//! RDP sessions: opened with Windows' Remote Desktop client (mstsc) from a generated .rdp file.
//! A saved password is handed to Windows Credential Manager (TERMSRV/<host>), where mstsc
//! reads it, so it never goes into the .rdp file.

use tauri::{AppHandle, Manager};

use crate::config::sessions;
use crate::err;

#[tauri::command]
pub fn open_rdp(app: AppHandle, id: String) -> Result<(), String> {
    let s = sessions::find(&app, &id)?;
    let host = s.server.host.trim();
    if host.is_empty() {
        return Err("Chưa nhập địa chỉ máy".into());
    }
    let addr = if s.server.port == 3389 || s.server.port == 0 { host.to_owned() } else { format!("{host}:{}", s.server.port) };
    let mut lines = vec![
        format!("full address:s:{addr}"),
        format!("screen mode id:i:{}", if s.rdp_fullscreen { 2 } else { 1 }),
        "use multimon:i:0".into(),
        "authentication level:i:2".into(),
        "prompt for credentials:i:0".into(),
        "redirectclipboard:i:1".into(),
        "autoreconnection enabled:i:1".into(),
    ];
    if !s.server.username.trim().is_empty() {
        lines.push(format!("username:s:{}", s.server.username.trim()));
    }
    let dir = app.path().app_cache_dir().map_err(err)?.join("rdp");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let file = dir.join(format!("{safe}.rdp"));
    std::fs::write(&file, lines.join("\r\n") + "\r\n").map_err(err)?;

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const NO_WINDOW: u32 = 0x0800_0000;
        if let Some(pw) = s.server.password.as_deref().filter(|p| !p.is_empty()) {
            let user = s.server.username.trim();
            let _ = std::process::Command::new("cmdkey")
                .arg(format!("/generic:TERMSRV/{host}"))
                .arg(format!("/user:{user}"))
                .arg(format!("/pass:{pw}"))
                .creation_flags(NO_WINDOW)
                .output();
        }
        std::process::Command::new("mstsc.exe")
            .arg(&file)
            .spawn()
            .map_err(|e| format!("Không mở được Remote Desktop (mstsc): {e}"))?;
    }
    Ok(())
}

/// VNC viewers looked for, in order: (path under Program Files, how to pass host::port).
const VNC_VIEWERS: [&str; 6] = [
    r"RealVNC\VNC Viewer\vncviewer.exe",
    r"TightVNC\tvnviewer.exe",
    r"uvnc bvba\UltraVNC\vncviewer.exe",
    r"UltraVNC\vncviewer.exe",
    r"TigerVNC\vncviewer.exe",
    r"TurboVNC\vncviewer.exe",
];

/// Opens a VNC session with an installed viewer (RealVNC, TightVNC, UltraVNC, TigerVNC, TurboVNC),
/// or the app registered for vnc:// links.
#[tauri::command]
pub fn open_vnc(app: AppHandle, id: String) -> Result<(), String> {
    let s = sessions::find(&app, &id)?;
    let host = s.server.host.trim().to_owned();
    if host.is_empty() {
        return Err("Chưa nhập địa chỉ máy".into());
    }
    let port = if s.server.port == 0 { 5900 } else { s.server.port };
    let target = format!("{host}::{port}");
    let roots: Vec<String> = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"].iter().filter_map(|v| std::env::var(v).ok()).collect();
    for rel in VNC_VIEWERS {
        for root in &roots {
            let exe = std::path::Path::new(root).join(rel);
            if exe.exists() {
                let mut c = std::process::Command::new(&exe);
                if rel.starts_with("TightVNC") {
                    c.arg(&target);
                    if let Some(pw) = s.server.password.as_deref().filter(|p| !p.is_empty()) {
                        c.arg(format!("-password={pw}"));
                    }
                } else {
                    c.arg(&target);
                }
                c.spawn().map_err(|e| format!("Không mở được {}: {e}", exe.display()))?;
                return Ok(());
            }
        }
    }
    // A viewer that registered the vnc:// protocol.
    #[cfg(windows)]
    {
        let registered = std::process::Command::new("reg")
            .args(["query", r"HKCR\vnc\shell\open\command"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if registered {
            std::process::Command::new("rundll32.exe")
                .arg("url.dll,FileProtocolHandler")
                .arg(format!("vnc://{host}:{port}"))
                .spawn()
                .map_err(err)?;
            return Ok(());
        }
    }
    Err("Chưa có phần mềm xem VNC. Cài một trong: RealVNC Viewer, TightVNC, UltraVNC, TigerVNC rồi thử lại.".into())
}
