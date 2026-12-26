//! Minimal Redis client (RESP2) for the database page: one connection per saved connection,
//! optionally through SSH (same forward as the SQL databases).

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::sync::Mutex;

use crate::db::DbConn;
use crate::err;

struct Conn {
    stream: Mutex<BufReader<TcpStream>>,
    forward: Option<tauri::async_runtime::JoinHandle<()>>,
}

#[derive(Default)]
pub struct RedisConns(Mutex<HashMap<String, Arc<Conn>>>);

pub fn encode(args: &[String]) -> Vec<u8> {
    let mut out = format!("*{}\r\n", args.len()).into_bytes();
    for a in args {
        out.extend_from_slice(format!("${}\r\n", a.len()).as_bytes());
        out.extend_from_slice(a.as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    out
}

fn bulk(b: Vec<u8>) -> Value {
    match String::from_utf8(b) {
        Ok(s) => Value::String(s),
        Err(e) => {
            let b = e.into_bytes();
            let hex: String = b.iter().take(256).map(|x| format!("{x:02x}")).collect();
            json!({ "$binary": b.len(), "hex": hex })
        }
    }
}

/// Reads one reply. Errors from the server become {"error": "..."}.
pub fn read_reply<'a, R: tokio::io::AsyncBufRead + Unpin + Send>(r: &'a mut R) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + 'a>> {
    Box::pin(async move {
        let mut line = String::new();
        if r.read_line(&mut line).await.map_err(err)? == 0 {
            return Err("Redis đã đóng kết nối".into());
        }
        let line = line.trim_end_matches(['\r', '\n']);
        let (kind, rest) = line.split_at(1.min(line.len()));
        Ok(match kind {
            "+" => Value::String(rest.to_owned()),
            "-" => json!({ "error": rest }),
            ":" => rest.parse::<i64>().map(Value::from).unwrap_or(Value::String(rest.to_owned())),
            "$" => {
                let n: i64 = rest.parse().map_err(err)?;
                if n < 0 {
                    Value::Null
                } else {
                    let mut buf = vec![0u8; n as usize + 2];
                    r.read_exact(&mut buf).await.map_err(err)?;
                    buf.truncate(n as usize);
                    bulk(buf)
                }
            }
            "*" => {
                let n: i64 = rest.parse().map_err(err)?;
                if n < 0 {
                    Value::Null
                } else {
                    let mut items = Vec::with_capacity(n as usize);
                    for _ in 0..n {
                        items.push(read_reply(r).await?);
                    }
                    Value::Array(items)
                }
            }
            _ => return Err(format!("Trả lời Redis lạ: {line}")),
        })
    })
}

async fn call(c: &Conn, args: &[String]) -> Result<Value, String> {
    let mut s = c.stream.lock().await;
    s.get_mut().write_all(&encode(args)).await.map_err(err)?;
    tokio::time::timeout(Duration::from_secs(30), read_reply(&mut *s)).await.map_err(|_| "Redis không trả lời (30s)".to_string())?
}

fn check(v: Value) -> Result<Value, String> {
    if let Some(e) = v.get("error").and_then(Value::as_str) {
        return Err(e.to_owned());
    }
    Ok(v)
}

#[tauri::command]
pub async fn redis_open(app: AppHandle, conns: State<'_, RedisConns>, conn: DbConn) -> Result<String, String> {
    redis_close(conns.clone(), conn.id.clone()).await?;
    let port = if conn.port == 0 { 6379 } else { conn.port };
    let host = if conn.host.trim().is_empty() { "127.0.0.1".to_owned() } else { conn.host.trim().to_owned() };
    let (addr, forward) = match conn.ssh_session.as_deref().filter(|s| !s.is_empty()) {
        Some(s) => {
            let (local, task) = crate::db::ssh_forward(&app, s, host, port).await?;
            (("127.0.0.1".to_owned(), local), Some(task))
        }
        None => ((host, port), None),
    };
    let stream = tokio::time::timeout(Duration::from_secs(15), TcpStream::connect((addr.0.as_str(), addr.1)))
        .await
        .map_err(|_| "Hết thời gian kết nối Redis".to_string())?
        .map_err(|e| format!("Không kết nối được Redis: {e}"))?;
    let c = Conn { stream: Mutex::new(BufReader::new(stream)), forward };
    let fail = |e: String, c: &Conn| {
        if let Some(f) = &c.forward {
            f.abort();
        }
        e
    };
    if let Some(pw) = conn.password.as_deref().filter(|p| !p.is_empty()) {
        let mut args = vec!["AUTH".to_owned()];
        if !conn.user.trim().is_empty() {
            args.push(conn.user.trim().to_owned());
        }
        args.push(pw.to_owned());
        call(&c, &args).await.and_then(check).map_err(|e| fail(format!("Đăng nhập Redis lỗi: {e}"), &c))?;
    }
    if let Ok(n) = conn.database.trim().parse::<u32>() {
        call(&c, &["SELECT".into(), n.to_string()]).await.and_then(check).map_err(|e| fail(e, &c))?;
    }
    let info = call(&c, &["INFO".into(), "server".into()]).await.and_then(check).map_err(|e| fail(e, &c))?;
    let version = info.as_str().and_then(|s| s.lines().find_map(|l| l.strip_prefix("redis_version:"))).unwrap_or("?").trim().to_owned();
    conns.0.lock().await.insert(conn.id.clone(), Arc::new(c));
    Ok(format!("Redis {version}"))
}

#[tauri::command]
pub async fn redis_close(conns: State<'_, RedisConns>, id: String) -> Result<(), String> {
    if let Some(c) = conns.0.lock().await.remove(&id) {
        if let Some(f) = &c.forward {
            f.abort();
        }
    }
    Ok(())
}

/// Runs one command; the reply as JSON (server errors as {"error"}).
#[tauri::command]
pub async fn redis_cmd(conns: State<'_, RedisConns>, id: String, args: Vec<String>) -> Result<Value, String> {
    if args.is_empty() {
        return Err("Lệnh trống".into());
    }
    let c = conns.0.lock().await.get(&id).cloned().ok_or("Chưa kết nối Redis")?;
    if matches!(args[0].to_ascii_uppercase().as_str(), "SUBSCRIBE" | "PSUBSCRIBE" | "MONITOR") {
        return Err(format!("{} giữ kết nối mãi, chưa hỗ trợ ở đây (dùng redis-cli trong terminal)", args[0]));
    }
    call(&c, &args).await
}

/// Splits a redis-cli style line into arguments ("quotes" and 'quotes', \\ escapes in double quotes).
pub fn split_args(line: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_arg = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                in_arg = true;
                loop {
                    match chars.next() {
                        Some('"') => break,
                        Some('\\') => match chars.next() {
                            Some('n') => cur.push('\n'),
                            Some('t') => cur.push('\t'),
                            Some('r') => cur.push('\r'),
                            Some(x) => cur.push(x),
                            None => return Err("Thiếu dấu \"".into()),
                        },
                        Some(x) => cur.push(x),
                        None => return Err("Thiếu dấu \"".into()),
                    }
                }
            }
            '\'' => {
                in_arg = true;
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(x) => cur.push(x),
                        None => return Err("Thiếu dấu '".into()),
                    }
                }
            }
            c if c.is_whitespace() => {
                if in_arg {
                    out.push(std::mem::take(&mut cur));
                    in_arg = false;
                }
            }
            c => {
                in_arg = true;
                cur.push(c);
            }
        }
    }
    if in_arg {
        out.push(cur);
    }
    Ok(out)
}

#[tauri::command]
pub fn redis_split(line: String) -> Result<Vec<String>, String> {
    split_args(&line)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resp_and_args() {
        assert_eq!(encode(&["GET".into(), "a b".into()]), b"*2\r\n$3\r\nGET\r\n$3\r\na b\r\n");
        tauri::async_runtime::block_on(async {
            let data: &[u8] = b"*4\r\n+OK\r\n:42\r\n$5\r\nhello\r\n*2\r\n$-1\r\n-ERR bad\r\n";
            let mut r = BufReader::new(data);
            let v = read_reply(&mut r).await.unwrap();
            assert_eq!(v, json!(["OK", 42, "hello", [null, {"error": "ERR bad"}]]));
        });
        assert_eq!(split_args(r#"SET "a key" 'v 1' plain  "q\"x""#).unwrap(), vec!["SET", "a key", "v 1", "plain", "q\"x"]);
        assert_eq!(split_args(r#"SET k "line\nnext""#).unwrap()[2], "line\nnext");
    }
}
