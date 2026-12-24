use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::err;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEntry {
    name: String,
    is_dir: bool,
    size: u64,
    mtime: Option<u64>,
}

#[derive(Serialize)]
pub struct LocalListing {
    /// Empty string means "list of drives" (Windows).
    path: String,
    parent: Option<String>,
    entries: Vec<LocalEntry>,
}

fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
}

#[cfg(windows)]
fn drives() -> LocalListing {
    let entries = ('A'..='Z')
        .map(|c| format!("{c}:\\"))
        .filter(|d| Path::new(d).exists())
        .map(|name| LocalEntry {
            name,
            is_dir: true,
            size: 0,
            mtime: None,
        })
        .collect();
    LocalListing {
        path: String::new(),
        parent: None,
        entries,
    }
}

/// Lists a local folder (the home folder when `path` is None, the drive list when it is empty).
#[tauri::command]
pub fn local_list(path: Option<String>) -> Result<LocalListing, String> {
    let dir = match path {
        None => home(),
        #[cfg(windows)]
        Some(p) if p.is_empty() => return Ok(drives()),
        Some(p) => std::path::absolute(&p).map_err(err)?,
    };

    let mut entries = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let Ok(entry) = entry else { continue };
        // Follow symlinks/junctions; fall back to the link itself if the target is gone.
        let Ok(meta) = std::fs::metadata(entry.path()).or_else(|_| entry.metadata()) else {
            continue;
        };
        entries.push(LocalEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            mtime: meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs()),
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let parent = match dir.parent() {
        Some(p) => Some(p.display().to_string()),
        // At a drive root on Windows, "up" goes to the drive list.
        None if cfg!(windows) => Some(String::new()),
        None => None,
    };
    Ok(LocalListing {
        path: dir.display().to_string(),
        parent,
        entries,
    })
}

/// Deletes files/folders: to the Recycle Bin, or for good when `permanent` (Shift+Delete).
#[tauri::command]
pub fn local_remove(paths: Vec<String>, permanent: bool) -> Result<(), String> {
    if !permanent {
        return trash::delete_all(&paths)
            .map_err(|e| format!("Không chuyển vào Thùng rác được: {e}"));
    }
    for p in &paths {
        let path = Path::new(p);
        // symlink_metadata: a link/junction is removed itself, never what it points to.
        let meta = std::fs::symlink_metadata(path).map_err(|e| format!("{p}: {e}"))?;
        let result = if meta.is_dir() {
            std::fs::remove_dir_all(path)
        } else {
            std::fs::remove_file(path)
        };
        result.map_err(|e| format!("Không xoá được {p}: {e}"))?;
    }
    Ok(())
}

/// Renames (or moves) a local file or folder; refuses to overwrite an existing one.
#[tauri::command]
pub fn local_rename(from: String, to: String) -> Result<(), String> {
    if Path::new(&to).exists() && !from.eq_ignore_ascii_case(&to) {
        return Err(format!("\"{to}\" đã tồn tại"));
    }
    std::fs::rename(&from, &to).map_err(|e| format!("Không đổi tên được: {e}"))
}

/// Copies a file or folder (recursively). Symlinks inside folders are copied as the files they point to.
fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if std::fs::symlink_metadata(from)?.is_dir() {
        std::fs::create_dir(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            copy_tree(&entry.path(), &to.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(from, to).map(|_| ())
    }
}

/// Copies (or moves) each (source, destination) pair. Never overwrites: the UI picks free names.
#[tauri::command]
pub async fn local_copy(pairs: Vec<(String, String)>, mov: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        for (from, to) in pairs {
            let (from, to) = (PathBuf::from(&from), PathBuf::from(&to));
            if to.exists() {
                return Err(format!("Đã có {}", to.display()));
            }
            if to.starts_with(&from) {
                return Err(format!(
                    "Không thể chép thư mục {} vào chính nó",
                    from.display()
                ));
            }
            let res = if mov {
                // Same drive: rename. Another drive: copy, then delete the original.
                std::fs::rename(&from, &to).or_else(|_| {
                    copy_tree(&from, &to)?;
                    if from.is_dir() {
                        std::fs::remove_dir_all(&from)
                    } else {
                        std::fs::remove_file(&from)
                    }
                })
            } else {
                copy_tree(&from, &to)
            };
            res.map_err(|e| format!("{}: {e}", from.display()))?;
        }
        Ok(())
    })
    .await
    .map_err(err)?
}

/// Reads a text file chosen by the user (imports).
#[tauri::command]
pub fn local_read_text(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))
}

/// Writes a text file chosen by the user (exports).
#[tauri::command]
pub fn local_write_text(path: String, text: String) -> Result<(), String> {
    std::fs::write(&path, text).map_err(|e| format!("{path}: {e}"))
}

/// Files on the Windows clipboard (copied in Explorer or in This PC).
#[tauri::command]
pub fn clipboard_files() -> Vec<String> {
    #[cfg(windows)]
    {
        let mut list = Vec::new();
        if let Ok(_clip) = clipboard_win::Clipboard::new_attempts(10) {
            if clipboard_win::raw::get_file_list(&mut list).is_ok() {
                return list;
            }
        }
    }
    Vec::new()
}

/// Puts files on the Windows clipboard, so they can be pasted in Explorer.
#[tauri::command]
pub fn clipboard_set_files(paths: Vec<String>) -> Result<(), String> {
    #[cfg(windows)]
    {
        let _clip = clipboard_win::Clipboard::new_attempts(10).map_err(|e| e.to_string())?;
        clipboard_win::raw::set_file_list(&paths).map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    let _ = paths;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn copies_and_moves_folders() {
        let base = std::env::temp_dir().join(format!("aodesk-copy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("src/sub")).unwrap();
        std::fs::write(base.join("src/sub/a.txt"), "hi").unwrap();
        let s = |p: &str| base.join(p).to_string_lossy().into_owned();
        local_copy(vec![(s("src"), s("copy"))], false)
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(base.join("copy/sub/a.txt")).unwrap(),
            "hi"
        );
        assert!(
            local_copy(vec![(s("src"), s("copy"))], false)
                .await
                .is_err(),
            "no overwrite"
        );
        assert!(
            local_copy(vec![(s("src"), s("src/sub/in"))], false)
                .await
                .is_err(),
            "not into itself"
        );
        local_copy(vec![(s("copy"), s("moved"))], true)
            .await
            .unwrap();
        assert!(!base.join("copy").exists() && base.join("moved/sub/a.txt").exists());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn rename_and_delete() {
        let dir = std::env::temp_dir().join(format!("aotun-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("sub/a.txt"), "x").unwrap();
        std::fs::write(dir.join("b.txt"), "y").unwrap();
        let s = |p: &str| dir.join(p).display().to_string();
        assert!(
            local_rename(s("b.txt"), s("sub")).is_err(),
            "must not overwrite"
        );
        local_rename(s("b.txt"), s("c.txt")).unwrap();
        assert!(dir.join("c.txt").exists() && !dir.join("b.txt").exists());
        local_remove(vec![s("sub"), s("c.txt")], true).unwrap();
        assert!(!dir.join("sub").exists() && !dir.join("c.txt").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn lists_home_and_parent() {
        let home = local_list(None).unwrap();
        assert!(!home.path.is_empty());
        let up = local_list(home.parent.clone()).unwrap();
        let name = Path::new(&home.path)
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(
            up.entries.iter().any(|e| e.is_dir && e.name == name),
            "parent should contain home"
        );
    }

    #[cfg(windows)]
    #[test]
    fn drive_list_and_root_parent() {
        let drives = local_list(Some(String::new())).unwrap();
        assert!(drives.entries.iter().any(|e| e.name == "C:\\"));
        let root = local_list(Some("C:\\".into())).unwrap();
        assert_eq!(root.parent.as_deref(), Some(""));
    }
}

#[tauri::command]
pub fn local_mkdir(path: String) -> Result<(), String> {
    std::fs::create_dir(path).map_err(err)
}

/// Opens an http(s) link in the default browser.
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    let u = tauri::Url::parse(&url).map_err(err)?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return Err("Chỉ mở được liên kết http/https".into());
    }
    #[cfg(windows)]
    std::process::Command::new("rundll32.exe")
        .arg("url.dll,FileProtocolHandler")
        .arg(u.as_str())
        .spawn()
        .map_err(err)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTreeFile {
    rel: String,
    size: u64,
    mtime: Option<u64>,
}

/// Every file under a folder of this PC (at most 20000), for comparing folders.
#[tauri::command]
pub fn local_tree(path: String) -> Result<Vec<LocalTreeFile>, String> {
    let mut out = Vec::new();
    let mut stack = vec![(PathBuf::from(&path), String::new())];
    while let Some((dir, rel)) = stack.pop() {
        for e in std::fs::read_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))? {
            let Ok(e) = e else { continue };
            let name = e.file_name().to_string_lossy().into_owned();
            let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            let Ok(m) = std::fs::metadata(e.path()) else { continue };
            if m.is_dir() {
                stack.push((e.path(), r));
            } else {
                let mtime = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs());
                out.push(LocalTreeFile { rel: r, size: m.len(), mtime });
                if out.len() > 20000 {
                    return Err("Thư mục quá nhiều file để so sánh (trên 20000)".into());
                }
            }
        }
    }
    let _ = Path::new(&path);
    Ok(out)
}

/// A file of this PC as base64 (files sent with ZMODEM). At most 512 MB.
#[tauri::command]
pub fn local_read_base64(path: String) -> Result<(String, u64), String> {
    use base64::Engine;
    let meta = std::fs::metadata(&path).map_err(|e| format!("{path}: {e}"))?;
    if meta.len() > 512 * 1024 * 1024 {
        return Err(format!("{path}: file quá lớn để gửi qua ZMODEM (trên 512 MB), hãy dùng SFTP"));
    }
    let bytes = std::fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
    let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
    Ok((base64::engine::general_purpose::STANDARD.encode(bytes), mtime))
}

/// Saves base64 data into `dir` as `name`, adding " (1)", " (2)"… when the name is taken.
/// Returns the path written.
#[tauri::command]
pub fn local_save_base64(dir: String, name: String, data: String) -> Result<String, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(err)?;
    let safe: String = name.chars().map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '_' } else { c }).collect();
    let safe = if safe.trim().is_empty() { "file".to_owned() } else { safe };
    std::fs::create_dir_all(&dir).map_err(err)?;
    let base = Path::new(&dir);
    let (stem, ext) = match safe.rfind('.') {
        Some(i) if i > 0 => (safe[..i].to_owned(), safe[i..].to_owned()),
        _ => (safe.clone(), String::new()),
    };
    let mut target = base.join(&safe);
    let mut n = 1;
    while target.exists() {
        target = base.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    std::fs::write(&target, bytes).map_err(err)?;
    Ok(target.to_string_lossy().into_owned())
}
