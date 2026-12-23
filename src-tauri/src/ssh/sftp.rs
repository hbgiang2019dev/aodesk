use std::sync::Arc;

use russh_sftp::client::SftpSession;
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::AsyncWriteExt;

use crate::err;
use crate::terminal::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    is_dir: bool,
    is_link: bool,
    size: u64,
    mtime: Option<u32>,
    permissions: Option<u32>,
}

#[derive(Serialize)]
pub struct Listing {
    path: String,
    entries: Vec<Entry>,
}

/// Returns the SFTP session for an SSH tab, opening one on its connection if needed.
async fn session(state: &AppState, id: &str) -> Result<Arc<SftpSession>, String> {
    let cached = state.sftp.lock().unwrap().get(id).cloned();
    if let Some(s) = cached {
        return Ok(s);
    }
    let handle = state.ssh.lock().unwrap().get(id).cloned();
    let handle = handle.ok_or("Tab này không có kết nối SSH")?;
    let channel = handle.channel_open_session().await.map_err(err)?;
    channel.request_subsystem(true, "sftp").await.map_err(err)?;
    let sftp = Arc::new(SftpSession::new(channel.into_stream()).await.map_err(err)?);
    state
        .sftp
        .lock()
        .unwrap()
        .insert(id.to_string(), sftp.clone());
    Ok(sftp)
}

fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

#[tauri::command]
pub async fn sftp_list(
    state: State<'_, AppState>,
    id: String,
    path: Option<String>,
) -> Result<Listing, String> {
    let sftp = session(&state, &id).await?;
    let path = sftp
        .canonicalize(path.unwrap_or_else(|| ".".into()))
        .await
        .map_err(err)?;

    let mut entries = Vec::new();
    for e in sftp.read_dir(path.as_str()).await.map_err(err)? {
        let name = e.file_name();
        if name == "." || name == ".." {
            continue;
        }
        let meta = e.metadata();
        let is_link = meta.is_symlink();
        // Follow symlinks so links to directories can be opened.
        let is_dir = if is_link {
            sftp.metadata(join(&path, &name))
                .await
                .map(|m| m.is_dir())
                .unwrap_or(false)
        } else {
            meta.is_dir()
        };
        entries.push(Entry {
            name,
            is_dir,
            is_link,
            size: meta.len(),
            mtime: meta.mtime,
            permissions: meta.permissions,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(Listing { path, entries })
}

/// Downloads a remote file, or a whole folder recursively, to `local` (the full destination path).
/// Emits `sftp-progress` per file. Returns the number of files downloaded.
#[tauri::command]
pub async fn sftp_download(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    remote: String,
    local: String,
) -> Result<u32, String> {
    let sftp = session(&state, &id).await?;
    let is_dir = sftp.metadata(remote.as_str()).await.map_err(err)?.is_dir();
    let progress = |file: &str, done: u32| {
        let _ = app.emit(
            "sftp-progress",
            UploadProgress {
                id: &id,
                file,
                done,
            },
        );
    };
    if !is_dir {
        progress(&remote, 0);
        download_file(&sftp, &remote, std::path::Path::new(&local)).await?;
        return Ok(1);
    }
    let mut done = 0u32;
    let mut stack = vec![(remote, PathBuf::from(&local))];
    while let Some((dir, target)) = stack.pop() {
        tokio::fs::create_dir_all(&target)
            .await
            .map_err(|e| format!("Không tạo được {}: {e}", target.display()))?;
        for e in sftp.read_dir(dir.as_str()).await.map_err(err)? {
            let name = e.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let src = join(&dir, &name);
            let dst = target.join(&name);
            let meta = e.metadata();
            // Follow symlinks: a link to a folder is copied as a folder.
            let is_dir = if meta.is_symlink() {
                sftp.metadata(src.as_str())
                    .await
                    .map(|m| m.is_dir())
                    .unwrap_or(false)
            } else {
                meta.is_dir()
            };
            if is_dir {
                stack.push((src, dst));
            } else {
                progress(&src, done);
                download_file(&sftp, &src, &dst).await?;
                done += 1;
            }
        }
    }
    Ok(done)
}

async fn download_file(
    sftp: &SftpSession,
    remote: &str,
    local: &std::path::Path,
) -> Result<u64, String> {
    let mut src = sftp
        .open(remote)
        .await
        .map_err(|e| format!("Không mở được {remote}: {e}"))?;
    let mut dst = tokio::fs::File::create(local)
        .await
        .map_err(|e| format!("Không tạo được {}: {e}", local.display()))?;
    let n = tokio::io::copy(&mut src, &mut dst).await.map_err(err)?;
    dst.shutdown().await.map_err(err)?;
    Ok(n)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UploadProgress<'a> {
    id: &'a str,
    /// Remote path of the file just started.
    file: &'a str,
    /// Files finished so far in this upload.
    done: u32,
}

async fn upload_file(
    sftp: &SftpSession,
    local: &std::path::Path,
    remote: &str,
) -> Result<u64, String> {
    let mut src = tokio::fs::File::open(local)
        .await
        .map_err(|e| format!("Không mở được {}: {e}", local.display()))?;
    let mut dst = sftp
        .create(remote)
        .await
        .map_err(|e| format!("Không tạo được {remote}: {e}"))?;
    let n = tokio::io::copy(&mut src, &mut dst).await.map_err(err)?;
    dst.shutdown().await.map_err(err)?;
    Ok(n)
}

/// Uploads a local file, or a whole folder recursively, into `remote_dir` keeping its name.
/// Emits `sftp-progress` for each file. Returns the number of files uploaded.
#[tauri::command]
pub async fn sftp_upload(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    local: String,
    remote_dir: String,
) -> Result<u32, String> {
    let root = PathBuf::from(&local);
    let name = root
        .file_name()
        .ok_or("Đường dẫn không hợp lệ")?
        .to_string_lossy()
        .into_owned();
    let sftp = session(&state, &id).await?;
    let meta = tokio::fs::metadata(&root)
        .await
        .map_err(|e| format!("Không đọc được {local}: {e}"))?;

    let mut done = 0u32;
    let progress = |file: &str, done: u32| {
        let _ = app.emit(
            "sftp-progress",
            UploadProgress {
                id: &id,
                file,
                done,
            },
        );
    };

    if !meta.is_dir() {
        let remote = join(&remote_dir, &name);
        progress(&remote, 0);
        upload_file(&sftp, &root, &remote).await?;
        return Ok(1);
    }

    // Folder: walk it depth-first, creating remote folders as we go.
    let mut stack = vec![(root, join(&remote_dir, &name))];
    while let Some((dir, remote)) = stack.pop() {
        if !sftp.try_exists(remote.as_str()).await.unwrap_or(false) {
            sftp.create_dir(remote.as_str())
                .await
                .map_err(|e| format!("Không tạo được thư mục {remote}: {e}"))?;
        }
        let mut rd = tokio::fs::read_dir(&dir).await.map_err(err)?;
        while let Some(entry) = rd.next_entry().await.map_err(err)? {
            let path = entry.path();
            let target = join(&remote, &entry.file_name().to_string_lossy());
            // metadata() follows links, so linked files/folders are copied as their targets.
            let Ok(m) = tokio::fs::metadata(&path).await else {
                continue;
            };
            if m.is_dir() {
                stack.push((path, target));
            } else {
                progress(&target, done);
                upload_file(&sftp, &path, &target).await?;
                done += 1;
            }
        }
    }
    Ok(done)
}

#[tauri::command]
pub async fn sftp_mkdir(
    state: State<'_, AppState>,
    id: String,
    path: String,
) -> Result<(), String> {
    session(&state, &id)
        .await?
        .create_dir(path)
        .await
        .map_err(err)
}

/// Deletes a file, or a folder with everything inside it.
#[tauri::command]
pub async fn sftp_remove(
    state: State<'_, AppState>,
    id: String,
    path: String,
    is_dir: bool,
) -> Result<(), String> {
    let sftp = session(&state, &id).await?;
    if !is_dir {
        return sftp.remove_file(path).await.map_err(err);
    }
    // Depth-first: collect folders, delete files on the way, then folders deepest first.
    let mut dirs = Vec::new();
    let mut stack = vec![path];
    while let Some(dir) = stack.pop() {
        for e in sftp.read_dir(dir.as_str()).await.map_err(err)? {
            let name = e.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let p = join(&dir, &name);
            // Symlinks are removed as links, never followed.
            if e.metadata().is_dir() && !e.metadata().is_symlink() {
                stack.push(p);
            } else {
                sftp.remove_file(p.as_str())
                    .await
                    .map_err(|e| format!("Không xoá được {p}: {e}"))?;
            }
        }
        dirs.push(dir);
    }
    for dir in dirs.into_iter().rev() {
        sftp.remove_dir(dir.as_str())
            .await
            .map_err(|e| format!("Không xoá được thư mục {dir}: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    id: String,
    from: String,
    to: String,
) -> Result<(), String> {
    session(&state, &id)
        .await?
        .rename(from, to)
        .await
        .map_err(err)
}

// ---- Editing remote files ----

/// Largest file opened in the built-in editor.
const MAX_EDIT: u64 = 10 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFile {
    text: String,
    size: u64,
}

/// Reads a remote text file for the built-in editor.
#[tauri::command]
pub async fn sftp_read_text(
    state: State<'_, AppState>,
    id: String,
    path: String,
) -> Result<TextFile, String> {
    use tokio::io::AsyncReadExt;
    let sftp = session(&state, &id).await?;
    let size = sftp.metadata(path.as_str()).await.map_err(err)?.len();
    if size > MAX_EDIT {
        return Err(format!(
            "File quá lớn để sửa trong app ({} MB). Hãy dùng \"Mở bằng ứng dụng\".",
            size / 1024 / 1024
        ));
    }
    let mut f = sftp.open(path.as_str()).await.map_err(err)?;
    let mut bytes = Vec::with_capacity(size as usize);
    f.read_to_end(&mut bytes).await.map_err(err)?;
    if bytes.contains(&0) {
        return Err(
            "File nhị phân, không sửa được trong app. Hãy dùng \"Mở bằng ứng dụng\".".into(),
        );
    }
    let text = String::from_utf8(bytes).map_err(|_| {
        "File không phải UTF-8, không sửa được trong app. Hãy dùng \"Mở bằng ứng dụng\"."
            .to_string()
    })?;
    Ok(TextFile { text, size })
}

/// Overwrites a remote file with `text` (the file keeps its permissions).
#[tauri::command]
pub async fn sftp_write_text(
    state: State<'_, AppState>,
    id: String,
    path: String,
    text: String,
) -> Result<(), String> {
    let sftp = session(&state, &id).await?;
    let mut f = sftp.create(path.as_str()).await.map_err(err)?;
    f.write_all(text.as_bytes()).await.map_err(err)?;
    f.shutdown().await.map_err(err)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SyncEvent {
    id: String,
    remote: String,
    /// None: uploaded fine.
    error: Option<String>,
}

fn mtime(path: &std::path::Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// Downloads a remote file to a temp folder, opens it with a Windows application (the default one,
/// or the "Open with" chooser) and uploads it back every time it is saved there, like MobaXterm.
/// Watching stops when the tab's connection closes.
#[tauri::command]
pub async fn sftp_open_external(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    remote: String,
    choose_app: bool,
) -> Result<String, String> {
    let sftp = session(&state, &id).await?;
    let name = remote
        .rsplit('/')
        .next()
        .filter(|n| !n.is_empty())
        .ok_or("Đường dẫn không hợp lệ")?;
    // One folder per remote file, so files with the same name don't collide.
    let key = {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (&id, &remote).hash(&mut h);
        format!("{:016x}", h.finish())
    };
    let dir = std::env::temp_dir().join("aotun-edit").join(key);
    tokio::fs::create_dir_all(&dir).await.map_err(err)?;
    let local = dir.join(name);

    let mut src = sftp.open(remote.as_str()).await.map_err(err)?;
    let mut dst = tokio::fs::File::create(&local).await.map_err(err)?;
    tokio::io::copy(&mut src, &mut dst).await.map_err(err)?;
    dst.shutdown().await.map_err(err)?;
    drop(dst);

    let mut cmd = if choose_app {
        let mut c = std::process::Command::new("rundll32.exe");
        c.arg("shell32.dll,OpenAs_RunDLL").arg(&local);
        c
    } else {
        let mut c = std::process::Command::new("explorer.exe");
        c.arg(&local);
        c
    };
    cmd.spawn()
        .map_err(|e| format!("Không mở được ứng dụng: {e}"))?;

    let local_str = local.to_string_lossy().into_owned();
    tauri::async_runtime::spawn(async move {
        let mut last = mtime(&local);
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
            let state = app.state::<AppState>();
            if !state.ssh.lock().unwrap().contains_key(&id) {
                break; // tab closed or connection lost
            }
            if !local.exists() {
                break;
            }
            let now = mtime(&local);
            if now == last {
                continue;
            }
            // Let the editor finish writing before reading the file.
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            last = mtime(&local);
            let result = match session(&state, &id).await {
                Ok(sftp) => upload_file(&sftp, &local, &remote).await.err(),
                Err(e) => Some(e),
            };
            let _ = app.emit(
                "sftp-sync",
                SyncEvent {
                    id: id.clone(),
                    remote: remote.clone(),
                    error: result,
                },
            );
        }
    });
    Ok(local_str)
}
