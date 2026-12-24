use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use russh_sftp::client::SftpSession;
use russh_sftp::protocol::FileAttributes;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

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
    /// Owner and group (names when the server sends them, else ids).
    owner: Option<String>,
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

fn owner_of(m: &FileAttributes) -> Option<String> {
    let user = m.user.clone().or_else(|| m.uid.map(|u| u.to_string()))?;
    let group = m.group.clone().or_else(|| m.gid.map(|g| g.to_string()));
    Some(match group {
        Some(g) if g != user => format!("{user}:{g}"),
        _ => user,
    })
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
            owner: owner_of(&meta),
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(Listing { path, entries })
}

// ---- Transfers (upload / download) with progress, cancel and safe writes ----

/// Cancel flags of running transfers, by transfer id (chosen by the UI).
#[derive(Default)]
pub struct Transfers(Mutex<HashMap<String, Arc<AtomicBool>>>);

const CANCELLED: &str = "Đã huỷ";
/// Suffix of a file being written; renamed to the real name once complete.
const PART: &str = ".aodesk-part";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    transfer: &'a str,
    /// File being copied (destination path).
    file: &'a str,
    files_done: u32,
    files_total: u32,
    bytes: u64,
    total: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferDone {
    files: u32,
    bytes: u64,
    /// Files left alone because they already existed (skip_existing).
    skipped: u32,
}

/// Running counters of a transfer; emits progress at most every 150 ms.
struct Meter<'a> {
    app: &'a AppHandle,
    transfer: &'a str,
    cancel: Arc<AtomicBool>,
    files_done: u32,
    files_total: u32,
    bytes: u64,
    total: u64,
    last: Instant,
    skipped: u32,
}

impl Meter<'_> {
    /// An existing file left alone: counted as done so progress still reaches 100%.
    fn skip(&mut self, size: u64) {
        self.skipped += 1;
        self.files_done += 1;
        self.bytes += size;
        self.emit("", false);
    }

    fn emit(&mut self, file: &str, force: bool) {
        if !force && self.last.elapsed() < Duration::from_millis(150) {
            return;
        }
        self.last = Instant::now();
        let _ = self.app.emit(
            "sftp-transfer",
            Progress {
                transfer: self.transfer,
                file,
                files_done: self.files_done,
                files_total: self.files_total,
                bytes: self.bytes,
                total: self.total,
            },
        );
    }

    fn check(&self) -> Result<(), String> {
        if self.cancel.load(Ordering::Relaxed) {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    }

    /// Copies `r` into `w` in chunks, counting bytes and stopping when cancelled.
    async fn pump<R, W>(&mut self, file: &str, r: &mut R, w: &mut W) -> Result<(), String>
    where
        R: AsyncRead + Unpin,
        W: AsyncWrite + Unpin,
    {
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            self.check()?;
            let n = r.read(&mut buf).await.map_err(err)?;
            if n == 0 {
                break;
            }
            w.write_all(&buf[..n]).await.map_err(err)?;
            self.bytes += n as u64;
            self.emit(file, false);
        }
        w.shutdown().await.map_err(err)
    }
}

fn split_remote(path: &str) -> (&str, &str) {
    match path.rfind('/') {
        Some(0) => ("/", &path[1..]),
        Some(i) => (&path[..i], &path[i + 1..]),
        None => (".", path),
    }
}

/// Temporary name next to `remote` (hidden, so it doesn't show up in listings).
fn remote_part(remote: &str) -> String {
    let (dir, name) = split_remote(remote);
    join(dir, &format!(".{name}{PART}"))
}

/// Writes a remote file safely: the data goes to a temporary file which then replaces `remote`
/// (keeping its permissions), so a broken connection never leaves a half-written file.
/// Symlinks are followed: the file they point to is replaced, not the link.
async fn put_remote<F, Fut>(sftp: &SftpSession, remote: &str, write: F) -> Result<(), String>
where
    F: FnOnce(russh_sftp::client::fs::File) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let mut target = remote.to_string();
    if sftp.symlink_metadata(remote).await.map(|m| m.is_symlink()).unwrap_or(false) {
        if let Ok(real) = sftp.canonicalize(remote).await {
            target = real;
        }
    }
    let old = sftp.metadata(target.as_str()).await.ok();
    let tmp = remote_part(&target);
    let file = match sftp.create(tmp.as_str()).await {
        Ok(f) => f,
        // Folder not writable (only the file is): write in place, as before.
        Err(_) => {
            let f = sftp
                .create(target.as_str())
                .await
                .map_err(|e| format!("Không tạo được {target}: {e}"))?;
            return write(f).await;
        }
    };
    if let Err(e) = write(file).await {
        let _ = sftp.remove_file(tmp.as_str()).await;
        return Err(e);
    }
    if let Some(old) = &old {
        let mut attrs = FileAttributes::empty();
        attrs.permissions = old.permissions.map(|p| p & 0o7777);
        let _ = sftp.set_metadata(tmp.as_str(), attrs).await;
        // Keep the owner when allowed (root); ignored otherwise.
        if old.uid.is_some() {
            let mut own = FileAttributes::empty();
            own.uid = old.uid;
            own.gid = old.gid;
            let _ = sftp.set_metadata(tmp.as_str(), own).await;
        }
    }
    let replaced = sftp.posix_rename(tmp.as_str(), target.as_str()).await.unwrap_or(false);
    if !replaced {
        // Plain SFTP rename refuses to overwrite.
        if old.is_some() {
            sftp.remove_file(target.as_str())
                .await
                .map_err(|e| format!("Không thay được {target}: {e}"))?;
        }
        if let Err(e) = sftp.rename(tmp.as_str(), target.as_str()).await {
            return Err(format!("Không đổi tên file tạm thành {target}: {e} (file mới nằm ở {tmp})"));
        }
    }
    Ok(())
}

/// Uploads one local file (used when an externally opened file is saved).
async fn upload_file(sftp: &SftpSession, local: &Path, remote: &str) -> Result<(), String> {
    let mut src = tokio::fs::File::open(local)
        .await
        .map_err(|e| format!("Không mở được {}: {e}", local.display()))?;
    put_remote(sftp, remote, |mut dst| async move {
        tokio::io::copy(&mut src, &mut dst).await.map_err(err)?;
        dst.shutdown().await.map_err(err)
    })
    .await
}

enum Item<S, D> {
    Dir(D),
    File(S, D, u64),
}

/// Lists everything to upload under `local` (folders first, parents before children).
async fn scan_local(local: &Path, remote: String) -> Result<Vec<Item<PathBuf, String>>, String> {
    let meta = tokio::fs::metadata(local)
        .await
        .map_err(|e| format!("Không đọc được {}: {e}", local.display()))?;
    if !meta.is_dir() {
        return Ok(vec![Item::File(local.to_path_buf(), remote, meta.len())]);
    }
    let mut items = Vec::new();
    let mut stack = vec![(local.to_path_buf(), remote)];
    while let Some((dir, remote)) = stack.pop() {
        items.push(Item::Dir(remote.clone()));
        let mut rd = tokio::fs::read_dir(&dir).await.map_err(err)?;
        while let Some(entry) = rd.next_entry().await.map_err(err)? {
            let path = entry.path();
            let target = join(&remote, &entry.file_name().to_string_lossy());
            // metadata() follows links: linked files/folders are copied as their targets.
            let Ok(m) = tokio::fs::metadata(&path).await else { continue };
            if m.is_dir() {
                stack.push((path, target));
            } else {
                items.push(Item::File(path, target, m.len()));
            }
        }
    }
    Ok(items)
}

/// Lists everything to download under `remote`.
async fn scan_remote(sftp: &SftpSession, remote: String, local: PathBuf) -> Result<Vec<Item<String, PathBuf>>, String> {
    let meta = sftp.metadata(remote.as_str()).await.map_err(|e| format!("{remote}: {e}"))?;
    if !meta.is_dir() {
        return Ok(vec![Item::File(remote, local, meta.len())]);
    }
    let mut items = Vec::new();
    let mut stack = vec![(remote, local)];
    while let Some((dir, target)) = stack.pop() {
        items.push(Item::Dir(target.clone()));
        for e in sftp.read_dir(dir.as_str()).await.map_err(err)? {
            let name = e.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let src = join(&dir, &name);
            let dst = target.join(&name);
            let mut meta = e.metadata();
            // Follow symlinks: a link to a folder is copied as a folder.
            if meta.is_symlink() {
                match sftp.metadata(src.as_str()).await {
                    Ok(m) => meta = m,
                    Err(_) => continue, // broken link
                }
            }
            if meta.is_dir() {
                stack.push((src, dst));
            } else {
                items.push(Item::File(src, dst, meta.len()));
            }
        }
    }
    Ok(items)
}

/// Copies a file or folder between this PC and the server. `dest` is the full destination path
/// (the UI picks the name). Folders are merged; existing files are replaced, or left alone with
/// `skip_existing` (counted as done). Emits `sftp-transfer`
/// progress; `sftp_transfer_cancel` stops it (the file being copied is removed, finished ones stay).
#[tauri::command]
pub async fn sftp_transfer(
    app: AppHandle,
    state: State<'_, AppState>,
    transfers: State<'_, Transfers>,
    transfer: String,
    id: String,
    upload: bool,
    src: String,
    dest: String,
    skip_existing: Option<bool>,
) -> Result<TransferDone, String> {
    let skip_existing = skip_existing.unwrap_or(false);
    let cancel = Arc::new(AtomicBool::new(false));
    transfers.0.lock().unwrap().insert(transfer.clone(), cancel.clone());
    let result = async {
        let sftp = session(&state, &id).await?;
        let mut m = Meter {
            app: &app,
            transfer: &transfer,
            cancel,
            files_done: 0,
            files_total: 0,
            bytes: 0,
            total: 0,
            last: Instant::now(),
            skipped: 0,
        };
        if upload {
            let items = scan_local(Path::new(&src), dest).await?;
            m.files_total = items.iter().filter(|i| matches!(i, Item::File(..))).count() as u32;
            m.total = items.iter().map(|i| if let Item::File(_, _, n) = i { *n } else { 0 }).sum();
            for item in items {
                m.check()?;
                match item {
                    Item::Dir(remote) => {
                        if !sftp.try_exists(remote.as_str()).await.unwrap_or(false) {
                            sftp.create_dir(remote.as_str())
                                .await
                                .map_err(|e| format!("Không tạo được thư mục {remote}: {e}"))?;
                        }
                    }
                    Item::File(local, remote, size) => {
                        if skip_existing && sftp.try_exists(remote.as_str()).await.unwrap_or(false) {
                            m.skip(size);
                            continue;
                        }
                        m.emit(&remote, true);
                        ensure_remote_parent(&sftp, &remote).await?;
                        let mut f = tokio::fs::File::open(&local)
                            .await
                            .map_err(|e| format!("Không mở được {}: {e}", local.display()))?;
                        let mref = &mut m;
                        let r = remote.clone();
                        put_remote(&sftp, &remote, |mut dst| async move { mref.pump(&r, &mut f, &mut dst).await }).await?;
                        m.files_done += 1;
                    }
                }
            }
        } else {
            let items = scan_remote(&sftp, src, PathBuf::from(&dest)).await?;
            m.files_total = items.iter().filter(|i| matches!(i, Item::File(..))).count() as u32;
            m.total = items.iter().map(|i| if let Item::File(_, _, n) = i { *n } else { 0 }).sum();
            for item in items {
                m.check()?;
                match item {
                    Item::Dir(local) => tokio::fs::create_dir_all(&local)
                        .await
                        .map_err(|e| format!("Không tạo được {}: {e}", local.display()))?,
                    Item::File(remote, local, size) => {
                        if skip_existing && tokio::fs::try_exists(&local).await.unwrap_or(false) {
                            m.skip(size);
                            continue;
                        }
                        let shown = local.to_string_lossy().into_owned();
                        m.emit(&shown, true);
                        let mut f = sftp
                            .open(remote.as_str())
                            .await
                            .map_err(|e| format!("Không mở được {remote}: {e}"))?;
                        // Write next to the destination, then replace it.
                        if let Some(dir) = local.parent() {
                            let _ = tokio::fs::create_dir_all(dir).await;
                        }
                        let mut part = local.clone().into_os_string();
                        part.push(PART);
                        let part = PathBuf::from(part);
                        let mut out = tokio::fs::File::create(&part)
                            .await
                            .map_err(|e| format!("Không tạo được {}: {e}", local.display()))?;
                        let copied = m.pump(&shown, &mut f, &mut out).await;
                        drop(out);
                        if let Err(e) = copied {
                            let _ = tokio::fs::remove_file(&part).await;
                            return Err(e);
                        }
                        tokio::fs::rename(&part, &local)
                            .await
                            .map_err(|e| format!("Không ghi được {}: {e}", local.display()))?;
                        m.files_done += 1;
                    }
                }
            }
        }
        m.emit("", true);
        Ok(TransferDone { files: m.files_done, bytes: m.bytes, skipped: m.skipped })
    }
    .await;
    transfers.0.lock().unwrap().remove(&transfer);
    result
}

#[tauri::command]
pub fn sftp_transfer_cancel(transfers: State<'_, Transfers>, transfer: String) {
    if let Some(flag) = transfers.0.lock().unwrap().get(&transfer) {
        flag.store(true, Ordering::Relaxed);
    }
}

/// Changes permissions (chmod), optionally for everything inside a folder too.
#[tauri::command]
pub async fn sftp_chmod(
    state: State<'_, AppState>,
    id: String,
    path: String,
    mode: u32,
    recursive: bool,
) -> Result<u32, String> {
    let sftp = session(&state, &id).await?;
    let set = |p: String| {
        let sftp = sftp.clone();
        async move {
            let mut attrs = FileAttributes::empty();
            attrs.permissions = Some(mode & 0o7777);
            sftp.set_metadata(p.as_str(), attrs).await.map_err(|e| format!("{p}: {e}"))
        }
    };
    set(path.clone()).await?;
    let mut changed = 1;
    if recursive && sftp.metadata(path.as_str()).await.map(|m| m.is_dir()).unwrap_or(false) {
        let mut stack = vec![path];
        while let Some(dir) = stack.pop() {
            for e in sftp.read_dir(dir.as_str()).await.map_err(err)? {
                let name = e.file_name();
                if name == "." || name == ".." || e.metadata().is_symlink() {
                    continue;
                }
                let p = join(&dir, &name);
                if e.metadata().is_dir() {
                    stack.push(p.clone());
                }
                set(p).await?;
                changed += 1;
            }
        }
    }
    Ok(changed)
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
    put_remote(&sftp, &path, |mut f| async move {
        f.write_all(text.as_bytes()).await.map_err(err)?;
        f.shutdown().await.map_err(err)
    })
    .await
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temp_names_stay_in_the_same_folder() {
        assert_eq!(remote_part("/etc/nginx/nginx.conf"), "/etc/nginx/.nginx.conf.aodesk-part");
        assert_eq!(remote_part("/top.txt"), "/.top.txt.aodesk-part");
        assert_eq!(remote_part("rel.txt"), "./.rel.txt.aodesk-part");
    }
}

/// A small file as base64 (image preview). At most 25 MB.
#[tauri::command]
pub async fn sftp_read_base64(state: State<'_, AppState>, id: String, path: String) -> Result<String, String> {
    use base64::Engine;
    let sftp = session(&state, &id).await?;
    let size = sftp.metadata(path.as_str()).await.map_err(err)?.len();
    if size > 25 * 1024 * 1024 {
        return Err("Ảnh quá lớn để xem trước (trên 25 MB)".into());
    }
    let mut f = sftp.open(path.as_str()).await.map_err(err)?;
    let mut bytes = Vec::with_capacity(size as usize);
    f.read_to_end(&mut bytes).await.map_err(err)?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeFile {
    /// Path relative to the folder compared, with "/".
    rel: String,
    size: u64,
    mtime: Option<u64>,
}

/// Every file under a remote folder (links followed, at most 20000 files), for comparing folders.
#[tauri::command]
pub async fn sftp_tree(state: State<'_, AppState>, id: String, path: String) -> Result<Vec<TreeFile>, String> {
    let sftp = session(&state, &id).await?;
    let mut out = Vec::new();
    let mut stack = vec![(path.trim_end_matches('/').to_owned(), String::new())];
    while let Some((dir, rel)) = stack.pop() {
        for e in sftp.read_dir(if dir.is_empty() { "/" } else { dir.as_str() }).await.map_err(|e| format!("{dir}: {e}"))? {
            let name = e.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let full = join(&dir, &name);
            let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            let mut meta = e.metadata();
            if meta.is_symlink() {
                match sftp.metadata(full.as_str()).await {
                    Ok(m) => meta = m,
                    Err(_) => continue,
                }
            }
            if meta.is_dir() {
                stack.push((full, r));
            } else {
                out.push(TreeFile { rel: r, size: meta.len(), mtime: meta.mtime.map(|t| t as u64) });
                if out.len() > 20000 {
                    return Err("Thư mục quá nhiều file để so sánh (trên 20000)".into());
                }
            }
        }
    }
    Ok(out)
}

/// Creates the missing folders above `remote` (a single file copied into a new subfolder).
async fn ensure_remote_parent(sftp: &SftpSession, remote: &str) -> Result<(), String> {
    let Some((parent, _)) = remote.rsplit_once('/') else { return Ok(()) };
    if parent.is_empty() || sftp.try_exists(parent).await.unwrap_or(false) {
        return Ok(());
    }
    let mut cur = String::new();
    for part in parent.split('/') {
        if part.is_empty() {
            if cur.is_empty() {
                cur.push('/');
            }
            continue;
        }
        if !cur.is_empty() && !cur.ends_with('/') {
            cur.push('/');
        }
        cur.push_str(part);
        if !sftp.try_exists(cur.as_str()).await.unwrap_or(false) {
            sftp.create_dir(cur.as_str()).await.map_err(|e| format!("Không tạo được thư mục {cur}: {e}"))?;
        }
    }
    Ok(())
}
