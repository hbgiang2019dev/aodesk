//! Dragging files out of the window (into Explorer, the desktop, other apps).

use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use crate::err;

/// A fresh temporary folder for files about to be dragged out (server files are downloaded there first).
#[tauri::command]
pub fn drag_temp_dir() -> Result<String, String> {
    let base = std::env::temp_dir().join("aodesk-drag");
    // Clear what earlier drags left (best effort: a file may still be in use).
    if let Ok(rd) = std::fs::read_dir(&base) {
        for e in rd.flatten() {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dir = base.join(stamp.to_string());
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Starts a native (OLE) drag of local files; Windows does the copy where they are dropped.
#[tauri::command]
pub fn start_file_drag(app: AppHandle, paths: Vec<String>) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("Không thấy cửa sổ chính")?;
    let files: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let icon = include_bytes!("../../icons/32x32.png").to_vec();
    // DoDragDrop must run on the UI thread.
    app.run_on_main_thread(move || {
        let _ = drag::start_drag(
            &window,
            drag::DragItem::Files(files),
            drag::Image::Raw(icon),
            |_, _| {},
            drag::Options::default(),
        );
    })
    .map_err(err)
}
