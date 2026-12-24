//! WebSocket connections of the API page. Events "ws-event": open / message / close / error.

use std::collections::HashMap;
use std::sync::Mutex;

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue};

use crate::err;

enum Out {
    Text(String),
    Binary(Vec<u8>),
    Close,
}

#[derive(Default)]
pub struct Sockets(Mutex<HashMap<String, UnboundedSender<Out>>>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WsEvent {
    id: String,
    kind: &'static str,
    data: String,
    binary: bool,
    at: u64,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[tauri::command]
pub async fn ws_connect(
    app: AppHandle,
    sockets: State<'_, Sockets>,
    id: String,
    url: String,
    headers: Vec<(String, String)>,
    insecure: Option<bool>,
) -> Result<(), String> {
    if let Some(tx) = sockets.0.lock().unwrap().remove(&id) {
        let _ = tx.send(Out::Close);
    }
    let mut req = url.as_str().into_client_request().map_err(|e| format!("URL không hợp lệ: {e}"))?;
    for (k, v) in headers {
        let name = HeaderName::from_bytes(k.trim().as_bytes()).map_err(|e| format!("Header {k}: {e}"))?;
        req.headers_mut().insert(name, HeaderValue::from_str(&v).map_err(|e| format!("Header {k}: {e}"))?);
    }
    let connector = if insecure.unwrap_or(false) {
        let tls = native_tls::TlsConnector::builder()
            .danger_accept_invalid_certs(true)
            .danger_accept_invalid_hostnames(true)
            .build()
            .map_err(err)?;
        Some(tokio_tungstenite::Connector::NativeTls(tls))
    } else {
        None
    };
    let (stream, resp) = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        tokio_tungstenite::connect_async_tls_with_config(req, None, false, connector),
    )
    .await
    .map_err(|_| "Hết thời gian chờ kết nối".to_string())?
    .map_err(|e| format!("Không kết nối được: {e}"))?;
    let (mut sink, mut source) = stream.split();
    let (tx, mut rx) = unbounded_channel::<Out>();
    sockets.0.lock().unwrap().insert(id.clone(), tx);
    let emit = {
        let app = app.clone();
        let id = id.clone();
        move |kind: &'static str, data: String, binary: bool| {
            let _ = app.emit("ws-event", WsEvent { id: id.clone(), kind, data, binary, at: now_ms() });
        }
    };
    emit("open", format!("{} {}", resp.status().as_u16(), resp.status().canonical_reason().unwrap_or("")), false);
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                m = source.next() => match m {
                    Some(Ok(Message::Text(t))) => emit("message", t.to_string(), false),
                    Some(Ok(Message::Binary(b))) => emit("message", b.iter().map(|x| format!("{x:02x}")).collect::<Vec<_>>().join(" "), true),
                    Some(Ok(Message::Close(c))) => {
                        emit("close", c.map(|c| format!("{} {}", u16::from(c.code), c.reason)).unwrap_or_default(), false);
                        break;
                    }
                    Some(Ok(_)) => {} // ping/pong handled by tungstenite
                    Some(Err(e)) => { emit("error", e.to_string(), false); break; }
                    None => { emit("close", String::new(), false); break; }
                },
                o = rx.recv() => match o {
                    Some(Out::Text(t)) => if let Err(e) = sink.send(Message::Text(t.into())).await { emit("error", e.to_string(), false); break; },
                    Some(Out::Binary(b)) => if let Err(e) = sink.send(Message::Binary(b.into())).await { emit("error", e.to_string(), false); break; },
                    Some(Out::Close) | None => { let _ = sink.send(Message::Close(None)).await; emit("close", "đóng bởi bạn".into(), false); break; }
                },
            }
        }
        app.state::<Sockets>().0.lock().unwrap().remove(&id);
    });
    Ok(())
}

/// Sends a text message, or binary when `hex` is set (bytes written as hex: "01 ff 7a").
#[tauri::command]
pub fn ws_send(sockets: State<'_, Sockets>, id: String, data: String, hex: Option<bool>) -> Result<(), String> {
    let map = sockets.0.lock().unwrap();
    let tx = map.get(&id).ok_or("Chưa kết nối")?;
    let msg = if hex.unwrap_or(false) {
        let clean: String = data.chars().filter(|c| c.is_ascii_hexdigit()).collect();
        if clean.len() % 2 != 0 {
            return Err("Chuỗi hex phải có số ký tự chẵn".into());
        }
        Out::Binary((0..clean.len()).step_by(2).map(|i| u8::from_str_radix(&clean[i..i + 2], 16).unwrap()).collect())
    } else {
        Out::Text(data)
    };
    tx.send(msg).map_err(err)
}

#[tauri::command]
pub fn ws_close(sockets: State<'_, Sockets>, id: String) {
    if let Some(tx) = sockets.0.lock().unwrap().remove(&id) {
        let _ = tx.send(Out::Close);
    }
}

use tauri::Manager;
