//! HTTP client for the API page (Postman-like). Requests run here rather than in the webview
//! so there is no CORS and self-signed certificates can be accepted.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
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

async fn send(req: HttpRequest) -> anyhow::Result<(HttpResponse, Vec<u8>)> {
    let mut url = req.url.trim().to_string();
    if !url.contains("://") {
        url = format!("http://{url}");
    }
    let client = reqwest::Client::builder()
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
    state: State<'_, HttpState>,
    request: HttpRequest,
) -> Result<HttpResponse, String> {
    let id = request.id.clone();
    let (tx, rx) = oneshot::channel();
    state.cancels.lock().unwrap().insert(id.clone(), tx);
    let result = tokio::select! {
        r = send(request) => r.map_err(|e| format!("{e:#}")),
        _ = rx => Err("Đã huỷ".to_string()),
    };
    state.cancels.lock().unwrap().remove(&id);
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
        };
        let (resp, bytes) = send(req).await.unwrap();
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
    fn detects_binary() {
        assert!(looks_textual("application/json; charset=utf-8", b"{}"));
        assert!(!looks_textual("image/png", &[0x89, 0x50, 0xff, 0xfe]));
    }
}
