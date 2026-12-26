//! SSH key manager: lists keys in ~/.ssh, generates new ones (ed25519 / RSA), installs a public key
//! on a server (like ssh-copy-id).

use std::path::{Path, PathBuf};

use russh::ChannelMsg;
use russh::keys::ssh_key::{self, Algorithm, HashAlg, LineEnding, PrivateKey, PublicKey};
use serde::Serialize;
use tauri::AppHandle;

use crate::err;

fn ssh_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).ok_or("Không tìm thấy thư mục người dùng")?;
    Ok(PathBuf::from(home).join(".ssh"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    path: String,
    /// Public key line ("ssh-ed25519 AAAA… comment"); empty when only the private key exists.
    public_key: String,
    algorithm: String,
    fingerprint: String,
    comment: String,
    encrypted: bool,
    has_private: bool,
}

fn info(private: &Path) -> Option<KeyInfo> {
    let pub_path = PathBuf::from(format!("{}.pub", private.display()));
    let text = std::fs::read_to_string(private).ok();
    let priv_key = text.as_deref().and_then(|t| PrivateKey::from_openssh(t).ok());
    let pub_key = std::fs::read_to_string(&pub_path).ok().and_then(|t| PublicKey::from_openssh(t.trim()).ok()).or_else(|| priv_key.as_ref().map(|k| k.public_key().clone()));
    let pub_key = pub_key?;
    Some(KeyInfo {
        path: private.to_string_lossy().into_owned(),
        public_key: pub_key.to_openssh().unwrap_or_default(),
        algorithm: pub_key.algorithm().as_str().to_owned(),
        fingerprint: pub_key.fingerprint(HashAlg::Sha256).to_string(),
        comment: pub_key.comment().to_string(),
        encrypted: priv_key.as_ref().map(|k| k.is_encrypted()).unwrap_or(false),
        has_private: priv_key.is_some(),
    })
}

/// Keys in ~/.ssh (private key files that parse, or have a .pub next to them).
#[tauri::command]
pub fn ssh_keys_list() -> Result<Vec<KeyInfo>, String> {
    let dir = ssh_dir()?;
    let Ok(rd) = std::fs::read_dir(&dir) else { return Ok(vec![]) };
    let mut out = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !p.is_file() || name.ends_with(".pub") || matches!(name, "known_hosts" | "known_hosts.old" | "config" | "authorized_keys") {
            continue;
        }
        if std::fs::metadata(&p).map(|m| m.len() > 64 * 1024).unwrap_or(true) {
            continue;
        }
        if let Some(i) = info(&p) {
            if i.has_private {
                out.push(i);
            }
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

/// Makes the private key readable only by the current user (Windows OpenSSH refuses keys others can read).
fn restrict(path: &Path) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        if let Ok(user) = std::env::var("USERNAME") {
            let _ = std::process::Command::new("icacls")
                .arg(path)
                .args(["/inheritance:r", "/grant:r", &format!("{user}:F")])
                .creation_flags(0x0800_0000)
                .output();
        }
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
}

/// Creates a key pair in ~/.ssh/<name> (+ .pub). `kind`: "ed25519" | "rsa".
#[tauri::command]
pub async fn ssh_key_generate(name: String, kind: String, comment: String, passphrase: Option<String>) -> Result<KeyInfo, String> {
    let name = name.trim().to_owned();
    if name.is_empty() || name.contains(['/', '\\', ':']) || name.ends_with(".pub") {
        return Err("Tên file khoá không hợp lệ".into());
    }
    let dir = ssh_dir()?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    let path = dir.join(&name);
    if path.exists() || dir.join(format!("{name}.pub")).exists() {
        return Err(format!("{} đã tồn tại, hãy đặt tên khác", path.display()));
    }
    let algorithm = match kind.as_str() {
        "rsa" => Algorithm::Rsa { hash: Some(ssh_key::HashAlg::Sha512) },
        _ => Algorithm::Ed25519,
    };
    let p2 = path.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut rng = ssh_key::rand_core::UnwrapErr(ssh_key::getrandom::SysRng);
        let mut key = PrivateKey::random(&mut rng, algorithm).map_err(err)?;
        key.set_comment(comment.trim());
        let public = key.public_key().to_openssh().map_err(err)?;
        let key = match passphrase.as_deref().filter(|p| !p.is_empty()) {
            Some(pw) => key.encrypt(&mut rng, pw).map_err(err)?,
            None => key,
        };
        let text = key.to_openssh(LineEnding::LF).map_err(err)?;
        std::fs::write(&p2, text.as_bytes()).map_err(err)?;
        restrict(&p2);
        std::fs::write(format!("{}.pub", p2.display()), public + "\n").map_err(err)?;
        Ok(())
    })
    .await
    .map_err(err)??;
    info(&path).ok_or_else(|| "Đã tạo khoá nhưng không đọc lại được".into())
}

/// Adds `public_key` to ~/.ssh/authorized_keys of saved session `session_id` (once).
/// Returns true when added, false when it was already there.
#[tauri::command]
pub async fn ssh_key_install(app: AppHandle, session_id: String, public_key: String) -> Result<bool, String> {
    let key = public_key.trim();
    PublicKey::from_openssh(key).map_err(|e| format!("Public key không hợp lệ: {e}"))?;
    if key.contains(['\'', '\n', '\r']) {
        return Err("Public key có ký tự không hợp lệ".into());
    }
    let cmd = format!(
        "umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys && \
         if grep -qxF '{key}' ~/.ssh/authorized_keys; then echo AODESK_EXISTS; else printf '%s\\n' '{key}' >> ~/.ssh/authorized_keys && echo AODESK_ADDED; fi"
    );
    let (out, code) = exec_saved(&app, &session_id, &cmd).await?;
    if out.contains("AODESK_ADDED") {
        Ok(true)
    } else if out.contains("AODESK_EXISTS") {
        Ok(false)
    } else {
        Err(format!("Không thêm được khoá (mã {code}): {}", out.trim()))
    }
}

/// Runs one command on a saved session; returns (stdout+stderr, exit code).
pub async fn exec_saved(app: &AppHandle, session_id: &str, cmd: &str) -> Result<(String, i32), String> {
    let handle = super::connect_saved(app, session_id).await?;
    let mut ch = handle.channel_open_session().await.map_err(err)?;
    ch.exec(true, cmd).await.map_err(err)?;
    let mut out = Vec::new();
    let mut code = -1;
    while let Some(msg) = ch.wait().await {
        match msg {
            ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => out.extend_from_slice(&data),
            ChannelMsg::ExitStatus { exit_status } => code = exit_status as i32,
            ChannelMsg::Close => break,
            _ => {}
        }
    }
    let _ = handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    Ok((String::from_utf8_lossy(&out).into_owned(), code))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generate_parse_roundtrip() {
        let mut rng = ssh_key::rand_core::UnwrapErr(ssh_key::getrandom::SysRng);
        let mut key = PrivateKey::random(&mut rng, Algorithm::Ed25519).unwrap();
        key.set_comment("test@aodesk");
        let enc = key.encrypt(&mut rng, "pw").unwrap();
        let text = enc.to_openssh(LineEnding::LF).unwrap();
        let back = PrivateKey::from_openssh(text.as_str()).unwrap();
        assert!(back.is_encrypted());
        assert_eq!(back.public_key().fingerprint(HashAlg::Sha256), key.public_key().fingerprint(HashAlg::Sha256));
        let line = key.public_key().to_openssh().unwrap();
        assert!(line.starts_with("ssh-ed25519 ") && line.ends_with(" test@aodesk"));
    }
}
