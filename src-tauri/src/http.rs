//! HTTP client for the API page (Postman-like). Requests run here rather than in the webview
//! so there is no CORS and self-signed certificates can be accepted.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;

use crate::config::store;
use crate::err;

const FILE: &str = "api_workspaces.json";

#[derive(Default)]
pub struct HttpState {
    /// Requests in flight, by request id: sending on the channel cancels.
    cancels: Mutex<HashMap<String, oneshot::Sender<()>>>,
    /// Last response body of each request, for "save to file".
    bodies: Mutex<HashMap<String, Vec<u8>>>,
    /// Cookie jar of each workspace (loaded from disk on first use).
    jars: Mutex<HashMap<String, Arc<Jar>>>,
}

/// A workspace's cookies: filled by Set-Cookie (redirects included), sent back like a browser.
#[derive(Default)]
pub struct Jar(Mutex<cookie_store::CookieStore>);

impl reqwest::cookie::CookieStore for Jar {
    fn set_cookies(&self, headers: &mut dyn Iterator<Item = &reqwest::header::HeaderValue>, url: &reqwest::Url) {
        let cookies = headers
            .filter_map(|v| v.to_str().ok())
            .filter_map(|s| cookie_store::RawCookie::parse(s.to_owned()).ok())
            .collect::<Vec<_>>();
        self.0.lock().unwrap().store_response_cookies(cookies.into_iter(), url);
    }

    fn cookies(&self, url: &reqwest::Url) -> Option<reqwest::header::HeaderValue> {
        let s = self
            .0
            .lock()
            .unwrap()
            .get_request_values(url)
            .map(|(n, v)| format!("{n}={v}"))
            .collect::<Vec<_>>()
            .join("; ");
        if s.is_empty() { None } else { reqwest::header::HeaderValue::from_str(&s).ok() }
    }
}

fn jar_file(app: &AppHandle, workspace: &str) -> Option<std::path::PathBuf> {
    // Workspace ids are UUIDs; anything else is not used as a file name.
    if workspace.is_empty() || !workspace.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return None;
    }
    Some(app.path().app_data_dir().ok()?.join("api_cookies").join(format!("{workspace}.json")))
}

fn jar_of(app: &AppHandle, state: &HttpState, workspace: &str) -> Arc<Jar> {
    let mut jars = state.jars.lock().unwrap();
    jars.entry(workspace.to_string())
        .or_insert_with(|| {
            let store = jar_file(app, workspace)
                .and_then(|p| std::fs::File::open(p).ok())
                .and_then(|f| cookie_store::serde::json::load_all(std::io::BufReader::new(f)).ok())
                .unwrap_or_default();
            Arc::new(Jar(Mutex::new(store)))
        })
        .clone()
}

fn save_jar(app: &AppHandle, workspace: &str, jar: &Jar) {
    let Some(path) = jar_file(app, workspace) else { return };
    let _ = std::fs::create_dir_all(path.parent().unwrap());
    if let Ok(mut f) = std::fs::File::create(&path) {
        // Session cookies too: the app keeps them until they are cleared, like Postman.
        let _ = cookie_store::serde::json::save_incl_expired_and_nonpersistent(&jar.0.lock().unwrap(), &mut f);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CookieInfo {
    domain: String,
    path: String,
    name: String,
    value: String,
    /// Unix seconds; None: session cookie.
    expires: Option<i64>,
    secure: bool,
    http_only: bool,
}

#[tauri::command]
pub fn http_cookies(app: AppHandle, state: State<'_, HttpState>, workspace: String) -> Vec<CookieInfo> {
    let jar = jar_of(&app, &state, &workspace);
    let store = jar.0.lock().unwrap();
    let mut list: Vec<CookieInfo> = store
        .iter_unexpired()
        .map(|c| CookieInfo {
            domain: c.domain().unwrap_or_default().to_string(),
            path: c.path().unwrap_or("/").to_string(),
            name: c.name().to_string(),
            value: c.value().to_string(),
            expires: c.expires_datetime().map(|t| t.unix_timestamp()),
            secure: c.secure().unwrap_or(false),
            http_only: c.http_only().unwrap_or(false),
        })
        .collect();
    list.sort_by(|a, b| (&a.domain, &a.name).cmp(&(&b.domain, &b.name)));
    list
}

/// Deletes one cookie, or all of them when `name` is None.
#[tauri::command]
pub fn http_cookie_delete(
    app: AppHandle,
    state: State<'_, HttpState>,
    workspace: String,
    domain: String,
    path: String,
    name: Option<String>,
) {
    let jar = jar_of(&app, &state, &workspace);
    {
        let mut store = jar.0.lock().unwrap();
        match name {
            Some(n) => {
                store.remove(&domain, &path, &n);
            }
            None => store.clear(),
        }
    }
    save_jar(&app, &workspace, &jar);
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultipartField {
    name: String,
    value: String,
    /// `value` is a local file path.
    #[serde(default)]
    is_file: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum HttpBody {
    None,
    Text { text: String },
    Form { fields: Vec<(String, String)> },
    Multipart { fields: Vec<MultipartField> },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    id: String,
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: HttpBody,
    #[serde(default)]
    timeout_ms: Option<u64>,
    /// Accept invalid / self-signed TLS certificates.
    #[serde(default)]
    insecure: bool,
    #[serde(default = "default_true")]
    follow_redirects: bool,
    /// Workspace whose cookie jar is used; None: no cookies.
    #[serde(default)]
    cookie_jar: Option<String>,
    /// Proxy URL: socks5h://host:port (e.g. a SOCKS tunnel), http://host:port…
    #[serde(default)]
    proxy: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    status: u16,
    status_text: String,
    headers: Vec<(String, String)>,
    /// Body as text (lossy for binary bodies).
    body: String,
    binary: bool,
    size: usize,
    time_ms: u64,
    url: String,
}

/// Text content types, or any body that is valid UTF-8.
fn looks_textual(content_type: &str, bytes: &[u8]) -> bool {
    let ct = content_type.to_ascii_lowercase();
    let textual = [
        "text/",
        "json",
        "xml",
        "javascript",
        "html",
        "x-www-form-urlencoded",
        "yaml",
        "csv",
    ];
    textual.iter().any(|t| ct.contains(t)) || std::str::from_utf8(bytes).is_ok()
}

async fn send(req: HttpRequest, jar: Option<Arc<Jar>>) -> anyhow::Result<(HttpResponse, Vec<u8>)> {
    let mut url = req.url.trim().to_string();
    if !url.contains("://") {
        url = format!("http://{url}");
    }
    let mut client = reqwest::Client::builder();
    if let Some(jar) = jar {
        client = client.cookie_provider(jar);
    }
    if let Some(p) = req.proxy.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        client = client.proxy(reqwest::Proxy::all(p).map_err(|e| anyhow::anyhow!("Proxy không hợp lệ ({p}): {e}"))?);
    }
    let client = client
        .danger_accept_invalid_certs(req.insecure)
        .redirect(if req.follow_redirects {
            reqwest::redirect::Policy::limited(10)
        } else {
            reqwest::redirect::Policy::none()
        })
        .timeout(Duration::from_millis(
            req.timeout_ms.filter(|t| *t > 0).unwrap_or(120_000),
        ))
        .user_agent(concat!("AoDesk/", env!("CARGO_PKG_VERSION")))
        .build()?;

    let method = reqwest::Method::from_bytes(req.method.trim().to_uppercase().as_bytes())?;
    let mut builder = client.request(method, &url);
    for (k, v) in &req.headers {
        if !k.trim().is_empty() {
            builder = builder.header(k.trim(), v);
        }
    }
    builder = match req.body {
        HttpBody::None => builder,
        HttpBody::Text { text } => builder.body(text),
        HttpBody::Form { fields } => builder.form(&fields),
        HttpBody::Multipart { fields } => {
            let mut form = reqwest::multipart::Form::new();
            for f in fields {
                form = if f.is_file {
                    let bytes = tokio::fs::read(&f.value)
                        .await
                        .map_err(|e| anyhow::anyhow!("Không đọc được file {}: {e}", f.value))?;
                    let name = std::path::Path::new(&f.value)
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default();
                    form.part(
                        f.name,
                        reqwest::multipart::Part::bytes(bytes).file_name(name),
                    )
                } else {
                    form.text(f.name, f.value)
                };
            }
            builder.multipart(form)
        }
    };

    let started = Instant::now();
    let resp = builder.send().await?;
    let status = resp.status();
    let final_url = resp.url().to_string();
    let headers: Vec<(String, String)> = resp
        .headers()
        .iter()
        .map(|(k, v)| {
            (
                k.to_string(),
                String::from_utf8_lossy(v.as_bytes()).to_string(),
            )
        })
        .collect();
    let bytes = resp.bytes().await?.to_vec();
    let time_ms = started.elapsed().as_millis() as u64;

    let content_type = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("content-type"))
        .map(|(_, v)| v.as_str())
        .unwrap_or("");
    let binary = !looks_textual(content_type, &bytes);
    // Don't push megabytes of binary into the UI; it can be saved to a file instead.
    let body = if binary {
        String::new()
    } else {
        String::from_utf8_lossy(&bytes).to_string()
    };
    Ok((
        HttpResponse {
            status: status.as_u16(),
            status_text: status.canonical_reason().unwrap_or("").to_string(),
            headers,
            body,
            binary,
            size: bytes.len(),
            time_ms,
            url: final_url,
        },
        bytes,
    ))
}

#[tauri::command]
pub async fn http_send(
    app: AppHandle,
    state: State<'_, HttpState>,
    request: HttpRequest,
) -> Result<HttpResponse, String> {
    let id = request.id.clone();
    let workspace = request.cookie_jar.clone();
    let jar = workspace.as_deref().map(|w| jar_of(&app, &state, w));
    let (tx, rx) = oneshot::channel();
    state.cancels.lock().unwrap().insert(id.clone(), tx);
    let result = tokio::select! {
        r = send(request, jar.clone()) => r.map_err(|e| format!("{e:#}")),
        _ = rx => Err("Đã huỷ".to_string()),
    };
    state.cancels.lock().unwrap().remove(&id);
    if let (Some(w), Some(jar)) = (&workspace, &jar) {
        save_jar(&app, w, jar);
    }
    let (resp, bytes) = result?;
    state.bodies.lock().unwrap().insert(id, bytes);
    Ok(resp)
}

#[tauri::command]
pub fn http_cancel(state: State<'_, HttpState>, id: String) {
    if let Some(tx) = state.cancels.lock().unwrap().remove(&id) {
        let _ = tx.send(());
    }
}

/// Writes the last response body of request `id` to `path`.
#[tauri::command]
pub fn http_save_body(state: State<'_, HttpState>, id: String, path: String) -> Result<(), String> {
    let bodies = state.bodies.lock().unwrap();
    let bytes = bodies.get(&id).ok_or("Chưa có response")?;
    std::fs::write(path, bytes).map_err(err)
}

/// Workspaces are owned by the frontend; stored as-is.
#[tauri::command]
pub fn api_load_workspaces(app: AppHandle) -> Result<Vec<serde_json::Value>, String> {
    store::load(&app, FILE)
}

#[tauri::command]
pub fn api_save_workspaces(
    app: AppHandle,
    workspaces: Vec<serde_json::Value>,
) -> Result<(), String> {
    store::save(&app, FILE, &workspaces)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn sends_request_and_reads_response() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let mut got = Vec::new();
            // Read until the 7-byte body after the blank line has arrived.
            while !got.windows(4).any(|w| w == b"\r\n\r\n")
                || !String::from_utf8_lossy(&got).ends_with("{\"a\":1}")
            {
                let n = sock.read(&mut buf).await.unwrap();
                if n == 0 {
                    break;
                }
                got.extend_from_slice(&buf[..n]);
            }
            let body = r#"{"ok":true}"#;
            let resp = format!(
                "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nX-Test: yes\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
            String::from_utf8(got).unwrap()
        });

        let req = HttpRequest {
            id: "t".into(),
            method: "post".into(),
            url: format!("127.0.0.1:{port}/x?y=1"),
            headers: vec![
                ("Content-Type".into(), "application/json".into()),
                ("X-Key".into(), "k".into()),
            ],
            body: HttpBody::Text {
                text: r#"{"a":1}"#.into(),
            },
            timeout_ms: Some(5000),
            insecure: false,
            follow_redirects: true,
            cookie_jar: None,
            proxy: None,
        };
        let (resp, bytes) = send(req, None).await.unwrap();
        let seen = server.await.unwrap();
        assert!(seen.starts_with("POST /x?y=1 HTTP/1.1"), "{seen}");
        assert!(seen.to_ascii_lowercase().contains("x-key: k"));
        assert_eq!(resp.status, 201);
        assert_eq!(resp.status_text, "Created");
        assert_eq!(resp.body, r#"{"ok":true}"#);
        assert!(!resp.binary);
        assert_eq!(bytes.len(), resp.size);
        assert!(
            resp.headers
                .iter()
                .any(|(k, v)| k == "x-test" && v == "yes")
        );
    }

    #[test]
    fn jar_sends_cookies_back_to_the_same_site() {
        use reqwest::cookie::CookieStore as _;
        let jar = Jar::default();
        let url: reqwest::Url = "https://api.example.com/login".parse().unwrap();
        let set = [
            reqwest::header::HeaderValue::from_static("sid=abc; Path=/; HttpOnly"),
            reqwest::header::HeaderValue::from_static("theme=dark; Path=/settings"),
        ];
        jar.set_cookies(&mut set.iter(), &url);
        let other: reqwest::Url = "https://api.example.com/users".parse().unwrap();
        assert_eq!(jar.cookies(&other).unwrap().to_str().unwrap(), "sid=abc");
        let elsewhere: reqwest::Url = "https://evil.example.org/".parse().unwrap();
        assert!(jar.cookies(&elsewhere).is_none());
    }

    #[test]
    fn detects_binary() {
        assert!(looks_textual("application/json; charset=utf-8", b"{}"));
        assert!(!looks_textual("image/png", &[0x89, 0x50, 0xff, 0xfe]));
    }
}
