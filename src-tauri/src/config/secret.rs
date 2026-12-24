//! Secrets (passwords, passphrases, tokens) are stored encrypted with Windows DPAPI, the
//! mechanism Credential Manager itself uses: only the same Windows user on the same machine
//! can decrypt them. Other platforms keep them as they are.

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use serde_json::Value;

/// Prefix of an encrypted value in the JSON files.
const PREFIX: &str = "dpapi:";
/// Fields holding secrets, at any depth (sessions, tunnels, jump hosts, API auth).
const SECRET_KEYS: [&str; 3] = ["password", "passphrase", "token"];
/// Extra entropy so other apps using DPAPI for the same user can't decrypt by accident.
const ENTROPY: &[u8] = b"AoDesk secrets v1";

#[cfg(windows)]
mod dpapi {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    };

    fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
    }

    unsafe fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        unsafe {
            let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
            LocalFree(out.pbData as _);
            v
        }
    }

    pub fn protect(data: &[u8]) -> Option<Vec<u8>> {
        let input = blob(data);
        let entropy = blob(super::ENTROPY);
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        let ok = unsafe {
            CryptProtectData(&input, std::ptr::null(), &entropy, std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        (ok != 0).then(|| unsafe { take(out) })
    }

    pub fn unprotect(data: &[u8]) -> Option<Vec<u8>> {
        let input = blob(data);
        let entropy = blob(super::ENTROPY);
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        let ok = unsafe {
            CryptUnprotectData(&input, std::ptr::null_mut(), &entropy, std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        (ok != 0).then(|| unsafe { take(out) })
    }
}

#[cfg(not(windows))]
mod dpapi {
    pub fn protect(_: &[u8]) -> Option<Vec<u8>> {
        None
    }
    pub fn unprotect(_: &[u8]) -> Option<Vec<u8>> {
        None
    }
}

pub fn encrypt(plain: &str) -> String {
    if plain.is_empty() || plain.starts_with(PREFIX) {
        return plain.to_owned();
    }
    match dpapi::protect(plain.as_bytes()) {
        Some(enc) => format!("{PREFIX}{}", B64.encode(enc)),
        None => plain.to_owned(),
    }
}

/// Plain values (files from older versions) pass through unchanged. A value that can't be
/// decrypted (copied from another PC or Windows user) becomes empty, so the app asks for it again.
pub fn decrypt(stored: &str) -> String {
    let Some(b64) = stored.strip_prefix(PREFIX) else {
        return stored.to_owned();
    };
    B64.decode(b64)
        .ok()
        .and_then(|enc| dpapi::unprotect(&enc))
        .and_then(|plain| String::from_utf8(plain).ok())
        .unwrap_or_default()
}

fn walk(v: &mut Value, f: &dyn Fn(&str) -> String) {
    match v {
        Value::Object(map) => {
            for (k, child) in map.iter_mut() {
                match child {
                    Value::String(s) if SECRET_KEYS.contains(&k.as_str()) => *s = f(s),
                    _ => walk(child, f),
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|c| walk(c, f)),
        _ => {}
    }
}

pub fn encrypt_all(v: &mut Value) {
    walk(v, &encrypt);
}

pub fn decrypt_all(v: &mut Value) {
    walk(v, &decrypt);
}

/// True when some secret field is still stored as plain text.
pub fn has_plain(v: &Value) -> bool {
    match v {
        Value::Object(map) => map.iter().any(|(k, c)| match c {
            Value::String(s) if SECRET_KEYS.contains(&k.as_str()) => !s.is_empty() && !s.starts_with(PREFIX),
            _ => has_plain(c),
        }),
        Value::Array(items) => items.iter().any(has_plain),
        _ => false,
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_nested_fields() {
        let mut v = serde_json::json!([{"name": "a", "password": "pw", "ssh": {"passphrase": "pp", "host": "h"},
            "auth": {"token": "t", "type": "bearer"}, "requests": [{"auth": {"password": "x"}}]}]);
        assert!(has_plain(&v));
        encrypt_all(&mut v);
        assert!(!has_plain(&v));
        let s = v.to_string();
        assert!(!s.contains("\"pw\"") && s.contains("dpapi:") && s.contains("\"h\""));
        decrypt_all(&mut v);
        assert_eq!(v[0]["password"], "pw");
        assert_eq!(v[0]["ssh"]["passphrase"], "pp");
        assert_eq!(v[0]["auth"]["token"], "t");
        assert_eq!(v[0]["requests"][0]["auth"]["password"], "x");
        assert_eq!(decrypt("plain"), "plain");
        assert_eq!(decrypt("dpapi:AAAA"), "");
    }
}
