//! Database client (like Navicat): MySQL / MariaDB, PostgreSQL and SQLite, optionally reached
//! through a saved SSH session (a local port forwarded over SSH). Values come back as JSON.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Column, Row, TypeInfo, ValueRef};
use tauri::{AppHandle, State};
use tokio::sync::Mutex;

use crate::config::store;
use crate::err;

const FILE: &str = "db_connections.json";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DbConn {
    pub id: String,
    pub name: String,
    /// "mysql" | "postgres" | "sqlite"
    pub kind: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub password: Option<String>,
    /// Default database (MySQL / PostgreSQL), file path (SQLite).
    #[serde(default)]
    pub database: String,
    /// Saved SSH session to connect through.
    #[serde(default)]
    pub ssh_session: Option<String>,
    /// PostgreSQL / MySQL: "disable" | "prefer" | "require".
    #[serde(default)]
    pub ssl: Option<String>,
    /// Oracle: `database` is a SID instead of a service name.
    #[serde(default)]
    pub oracle_sid: bool,
    /// Oracle: folder of Oracle Instant Client (else PATH / auto-detected).
    #[serde(default)]
    pub oracle_client: Option<String>,
    /// "mariadb": a MySQL connection shown as MariaDB.
    #[serde(default)]
    pub flavor: Option<String>,
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub color: Option<String>,
}

#[tauri::command]
pub fn db_load(app: AppHandle) -> Result<Vec<DbConn>, String> {
    store::load(&app, FILE)
}

#[tauri::command]
pub fn db_save(app: AppHandle, list: Vec<DbConn>) -> Result<(), String> {
    store::save(&app, FILE, &list)
}

enum Pool {
    My(sqlx::MySqlPool),
    Pg(sqlx::PgPool),
    Lite(sqlx::SqlitePool),
    Ora(Arc<std::sync::Mutex<oracle::Connection>>),
}

#[path = "db_oracle.rs"]
mod ora;

fn default_port(kind: &str) -> u16 {
    match kind {
        "mysql" => 3306,
        "oracle" => 1521,
        _ => 5432,
    }
}

struct Open {
    conn: DbConn,
    /// PostgreSQL: one pool per database. Others: key "".
    pools: HashMap<String, Arc<Pool>>,
    /// Local end of the SSH forward (host, port) when going through SSH.
    via: Option<(String, u16)>,
    forward: Option<tauri::async_runtime::JoinHandle<()>>,
}

#[derive(Default)]
pub struct Databases(Mutex<HashMap<String, Open>>);

/// Listens on 127.0.0.1:<free port> and forwards every connection to host:port over SSH.
pub(crate) async fn ssh_forward(app: &AppHandle, session: &str, host: String, port: u16) -> Result<(u16, tauri::async_runtime::JoinHandle<()>), String> {
    let handle = Arc::new(crate::ssh::connect_saved(app, session).await?);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.map_err(err)?;
    let local = listener.local_addr().map_err(err)?.port();
    let task = tauri::async_runtime::spawn(async move {
        while let Ok((mut sock, peer)) = listener.accept().await {
            let h = handle.clone();
            let (host, port) = (host.clone(), port);
            tokio::spawn(async move {
                if let Ok(ch) = h.channel_open_direct_tcpip(host, port as u32, peer.ip().to_string(), peer.port() as u32).await {
                    let mut stream = ch.into_stream();
                    let _ = tokio::io::copy_bidirectional(&mut sock, &mut stream).await;
                }
            });
        }
    });
    Ok((local, task))
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

async fn make_pool(c: &DbConn, via: &Option<(String, u16)>, database: &str) -> Result<Pool, String> {
    let (host, port) = via.clone().unwrap_or((c.host.trim().to_owned(), c.port));
    let auth = format!("{}:{}@", enc(&c.user), enc(c.password.as_deref().unwrap_or("")));
    match c.kind.as_str() {
        "mysql" => {
            let ssl = match c.ssl.as_deref() { Some("require") => "required", Some("disable") => "disabled", _ => "preferred" };
            let url = format!("mysql://{auth}{host}:{}/{}?ssl-mode={ssl}", if port == 0 { 3306 } else { port }, enc(database));
            let o = sqlx::pool::PoolOptions::<sqlx::MySql>::new().max_connections(3).idle_timeout(Duration::from_secs(300)).acquire_timeout(Duration::from_secs(20));
            Ok(Pool::My(o.connect(&url).await.map_err(|e| format!("{e}"))?))
        }
        "postgres" => {
            let ssl = c.ssl.as_deref().unwrap_or("prefer");
            let db = if database.is_empty() { "postgres" } else { database };
            let url = format!("postgres://{auth}{host}:{}/{}?sslmode={ssl}", if port == 0 { 5432 } else { port }, enc(db));
            let o = sqlx::pool::PoolOptions::<sqlx::Postgres>::new().max_connections(3).idle_timeout(Duration::from_secs(300)).acquire_timeout(Duration::from_secs(20));
            Ok(Pool::Pg(o.connect(&url).await.map_err(|e| format!("{e}"))?))
        }
        "sqlite" => {
            let o = sqlx::sqlite::SqliteConnectOptions::new().filename(&c.database).create_if_missing(false);
            let p = sqlx::pool::PoolOptions::<sqlx::Sqlite>::new().max_connections(2).connect_with(o).await.map_err(|e| format!("{e}"))?;
            Ok(Pool::Lite(p))
        }
        "oracle" => {
            let c2 = c.clone();
            let conn = tauri::async_runtime::spawn_blocking(move || ora::connect(&c2, &host, if port == 0 { 1521 } else { port }))
                .await
                .map_err(err)??;
            Ok(Pool::Ora(Arc::new(std::sync::Mutex::new(conn))))
        }
        k => Err(format!("Loại cơ sở dữ liệu không hỗ trợ: {k}")),
    }
}

async fn version_of(p: &Pool) -> Result<String, String> {
    match p {
        Pool::My(p) => sqlx::query_scalar::<_, String>("SELECT VERSION()").fetch_one(p).await.map(|v| format!("MySQL {v}")).map_err(|e| e.to_string()),
        Pool::Pg(p) => sqlx::query_scalar::<_, String>("SHOW server_version").fetch_one(p).await.map(|v| format!("PostgreSQL {v}")).map_err(|e| e.to_string()),
        Pool::Lite(p) => sqlx::query_scalar::<_, String>("SELECT sqlite_version()").fetch_one(p).await.map(|v| format!("SQLite {v}")).map_err(|e| e.to_string()),
        Pool::Ora(c) => {
            let c = c.clone();
            tauri::async_runtime::spawn_blocking(move || ora::version(&c.lock().unwrap())).await.map_err(err)?
        }
    }
}

async fn pool(dbs: &Databases, id: &str, database: &str) -> Result<Arc<Pool>, String> {
    let mut map = dbs.0.lock().await;
    let o = map.get_mut(id).ok_or("Chưa kết nối")?;
    let key = if o.conn.kind == "postgres" { database.to_owned() } else { String::new() };
    if let Some(p) = o.pools.get(&key) {
        return Ok(p.clone());
    }
    let p = Arc::new(make_pool(&o.conn, &o.via, database).await?);
    o.pools.insert(key, p.clone());
    Ok(p)
}

/// Connects (through SSH when set) and returns the server version.
#[tauri::command]
pub async fn db_open(app: AppHandle, dbs: State<'_, Databases>, conn: DbConn) -> Result<String, String> {
    db_close(dbs.clone(), conn.id.clone()).await?;
    let mut via = None;
    let mut forward = None;
    if let Some(s) = conn.ssh_session.as_deref().filter(|s| !s.is_empty()) {
        if conn.kind == "sqlite" {
            return Err("SQLite là file trên máy này, không đi qua SSH được".into());
        }
        let port = if conn.port == 0 { default_port(&conn.kind) } else { conn.port };
        let host = if conn.host.trim().is_empty() { "127.0.0.1".to_owned() } else { conn.host.trim().to_owned() };
        let (local, task) = ssh_forward(&app, s, host, port).await?;
        via = Some(("127.0.0.1".to_owned(), local));
        forward = Some(task);
    }
    let first = match make_pool(&conn, &via, &conn.database).await {
        Ok(p) => Arc::new(p),
        Err(e) => {
            if let Some(f) = forward {
                f.abort();
            }
            return Err(e);
        }
    };
    let version = version_of(&first).await?;
    let key = if conn.kind == "postgres" { conn.database.clone() } else { String::new() };
    let mut pools = HashMap::new();
    pools.insert(key, first);
    dbs.0.lock().await.insert(conn.id.clone(), Open { conn, pools, via, forward });
    Ok(version)
}

#[tauri::command]
pub async fn db_close(dbs: State<'_, Databases>, id: String) -> Result<(), String> {
    let o = dbs.0.lock().await.remove(&id);
    if let Some(o) = o {
        for p in o.pools.values() {
            match &**p {
                Pool::My(p) => p.close().await,
                Pool::Pg(p) => p.close().await,
                Pool::Lite(p) => p.close().await,
                Pool::Ora(_) => {}
            }
        }
        if let Some(f) = o.forward {
            f.abort();
        }
    }
    Ok(())
}

/// Tries a connection without keeping it.
#[tauri::command]
pub async fn db_test(app: AppHandle, conn: DbConn) -> Result<String, String> {
    let dbs = Databases::default();
    let mut c = conn;
    c.id = format!("test-{}", c.id);
    // Same path as db_open, on a throw-away state.
    let mut via = None;
    let mut forward = None;
    if let Some(s) = c.ssh_session.as_deref().filter(|s| !s.is_empty()) {
        let port = if c.port == 0 { default_port(&c.kind) } else { c.port };
        let host = if c.host.trim().is_empty() { "127.0.0.1".to_owned() } else { c.host.trim().to_owned() };
        let (local, task) = ssh_forward(&app, s, host, port).await?;
        via = Some(("127.0.0.1".to_owned(), local));
        forward = Some(task);
    }
    let r = make_pool(&c, &via, &c.database).await;
    let out = match r {
        Ok(p) => version_of(&p).await,
        Err(e) => Err(e),
    };
    if let Some(f) = forward {
        f.abort();
    }
    drop(dbs);
    out
}

// ---- Values ----

fn bytes_value(b: &[u8]) -> Value {
    if let Ok(s) = std::str::from_utf8(b) {
        if !s.contains('\0') {
            return Value::String(s.to_owned());
        }
    }
    let hex: String = b.iter().take(64).map(|x| format!("{x:02x}")).collect();
    json!({ "$binary": b.len(), "hex": hex })
}

macro_rules! try_types {
    ($row:expr, $i:expr, [$($t:ty => $f:expr),* $(,)?]) => {{
        $( if let Ok(v) = $row.try_get::<$t, _>($i) { return $f(v); } )*
    }};
}

fn my_value(row: &sqlx::mysql::MySqlRow, i: usize) -> Value {
    use sqlx::types::chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
    if row.try_get_raw(i).map(|v| v.is_null()).unwrap_or(true) {
        return Value::Null;
    }
    try_types!(row, i, [
        i64 => |v: i64| json!(v),
        u64 => |v: u64| json!(v),
        f64 => |v: f64| json!(v),
        f32 => |v: f32| json!(v),
        sqlx::types::Decimal => |v: sqlx::types::Decimal| Value::String(v.to_string()),
        NaiveDateTime => |v: NaiveDateTime| Value::String(v.to_string()),
        DateTime<Utc> => |v: DateTime<Utc>| Value::String(v.naive_utc().to_string()),
        NaiveDate => |v: NaiveDate| Value::String(v.to_string()),
        NaiveTime => |v: NaiveTime| Value::String(v.to_string()),
        serde_json::Value => |v: Value| Value::String(v.to_string()),
        String => |v: String| Value::String(v),
        Vec<u8> => |v: Vec<u8>| bytes_value(&v),
    ]);
    Value::String(format!("<{}>", row.column(i).type_info().name()))
}

fn pg_value(row: &sqlx::postgres::PgRow, i: usize) -> Value {
    use sqlx::types::chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
    if row.try_get_raw(i).map(|v| v.is_null()).unwrap_or(true) {
        return Value::Null;
    }
    try_types!(row, i, [
        i64 => |v: i64| json!(v),
        i32 => |v: i32| json!(v),
        i16 => |v: i16| json!(v),
        f64 => |v: f64| json!(v),
        f32 => |v: f32| json!(v),
        bool => |v: bool| json!(v),
        sqlx::types::Decimal => |v: sqlx::types::Decimal| Value::String(v.to_string()),
        NaiveDateTime => |v: NaiveDateTime| Value::String(v.to_string()),
        DateTime<Utc> => |v: DateTime<Utc>| Value::String(v.to_rfc3339()),
        NaiveDate => |v: NaiveDate| Value::String(v.to_string()),
        NaiveTime => |v: NaiveTime| Value::String(v.to_string()),
        sqlx::types::Uuid => |v: sqlx::types::Uuid| Value::String(v.to_string()),
        serde_json::Value => |v: Value| Value::String(v.to_string()),
        String => |v: String| Value::String(v),
        Vec<String> => |v: Vec<String>| Value::String(format!("{{{}}}", v.join(","))),
        Vec<i64> => |v: Vec<i64>| json!(v),
        Vec<i32> => |v: Vec<i32>| json!(v),
        Vec<u8> => |v: Vec<u8>| bytes_value(&v),
    ]);
    Value::String(format!("<{}>", row.column(i).type_info().name()))
}

fn lite_value(row: &sqlx::sqlite::SqliteRow, i: usize) -> Value {
    if row.try_get_raw(i).map(|v| v.is_null()).unwrap_or(true) {
        return Value::Null;
    }
    try_types!(row, i, [
        i64 => |v: i64| json!(v),
        f64 => |v: f64| json!(v),
        String => |v: String| Value::String(v),
        Vec<u8> => |v: Vec<u8>| bytes_value(&v),
    ]);
    Value::Null
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResultSet {
    sql: String,
    columns: Vec<String>,
    types: Vec<String>,
    rows: Vec<Vec<Value>>,
    affected: Option<u64>,
    time_ms: u64,
    truncated: bool,
    error: Option<String>,
}

/// Splits a script into statements on ";" outside quotes and comments.
pub fn split_sql(sql: &str) -> Vec<String> {
    let (mut out, mut cur) = (Vec::new(), String::new());
    let chars: Vec<char> = sql.chars().collect();
    let mut i = 0;
    let mut quote: Option<char> = None;
    while i < chars.len() {
        let c = chars[i];
        if let Some(q) = quote {
            cur.push(c);
            if c == '\\' && q != '`' && i + 1 < chars.len() {
                cur.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == q {
                quote = None;
            }
        } else if c == '\'' || c == '"' || c == '`' {
            quote = Some(c);
            cur.push(c);
        } else if c == '-' && chars.get(i + 1) == Some(&'-') {
            while i < chars.len() && chars[i] != '\n' {
                cur.push(chars[i]);
                i += 1;
            }
            continue;
        } else if c == '/' && chars.get(i + 1) == Some(&'*') {
            while i < chars.len() && !(chars[i] == '*' && chars.get(i + 1) == Some(&'/')) {
                cur.push(chars[i]);
                i += 1;
            }
            cur.push_str("*/");
            i += 2;
            continue;
        } else if c == ';' {
            if !strip_comments(&cur).trim().is_empty() {
                out.push(cur.trim().to_owned());
            }
            cur.clear();
        } else {
            cur.push(c);
        }
        i += 1;
    }
    if !strip_comments(&cur).trim().is_empty() {
        out.push(cur.trim().to_owned());
    }
    out
}

fn strip_comments(s: &str) -> String {
    s.lines().filter(|l| !l.trim_start().starts_with("--")).collect::<Vec<_>>().join("\n")
}

fn returns_rows(sql: &str) -> bool {
    let s = strip_comments(sql);
    let w = s.trim_start().trim_start_matches('(').split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    matches!(w.as_str(), "select" | "show" | "describe" | "desc" | "explain" | "with" | "pragma" | "values" | "table" | "call")
        || s.to_ascii_lowercase().contains(" returning ")
}

/// Runs a script; one result per statement. Stops at the first error. `limit`: rows kept per result.
#[tauri::command]
pub async fn db_query(
    dbs: State<'_, Databases>,
    id: String,
    database: String,
    sql: String,
    limit: Option<usize>,
    transaction: Option<bool>,
    schema: Option<String>,
) -> Result<Vec<ResultSet>, String> {
    query(&dbs, &id, &database, &sql, limit, transaction.unwrap_or(false), schema.as_deref()).await
}

/// PostgreSQL schemas of a database (for the SQL tab's schema picker).
#[tauri::command]
pub async fn db_schemas(dbs: State<'_, Databases>, id: String, database: String) -> Result<Vec<String>, String> {
    let p = pool(&dbs, &id, &database).await?;
    match &*p {
        Pool::Pg(p) => sqlx::query_scalar(
            "SELECT nspname::text FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' ORDER BY nspname <> 'public', nspname",
        )
        .fetch_all(p)
        .await
        .map_err(|e| e.to_string()),
        _ => Ok(Vec::new()),
    }
}

async fn query(dbs: &Databases, id: &str, database: &str, sql: &str, limit: Option<usize>, tx: bool, schema: Option<&str>) -> Result<Vec<ResultSet>, String> {
    let (database, sql) = (database.to_owned(), sql.to_owned());
    let search_path = schema.map(str::trim).filter(|s| !s.is_empty()).map(|s| format!("SET search_path TO \"{}\", public", s.replace('"', "\"\"")));
    let limit = limit.unwrap_or(1000).clamp(1, 100_000);
    let p = pool(dbs, id, &database).await?;
    // One connection for the whole script, so USE / SET / transactions carry over. Each driver gets
    // its own boxed future over an owned connection (sqlx streams trip the Send check otherwise).
    macro_rules! run {
        ($conn:ident, $val:ident) => {{
            let mut out: Vec<ResultSet> = Vec::new();
            if tx {
                if let Err(e) = sqlx::raw_sql("BEGIN").execute(&mut *$conn).await {
                    return vec![ResultSet { sql: "BEGIN".into(), error: Some(e.to_string()), ..Default::default() }];
                }
            }
            for stmt in split_sql(&sql) {
                let t0 = Instant::now();
                let mut rs = ResultSet { sql: stmt.clone(), ..Default::default() };
                if returns_rows(&stmt) {
                    use futures_util::TryStreamExt;
                    let mut stream = sqlx::raw_sql(&stmt).fetch(&mut *$conn);
                    let mut failed = None;
                    loop {
                        match stream.try_next().await {
                            Ok(Some(row)) => {
                                if rs.columns.is_empty() {
                                    rs.columns = row.columns().iter().map(|c| c.name().to_owned()).collect();
                                    rs.types = row.columns().iter().map(|c| c.type_info().name().to_owned()).collect();
                                }
                                if rs.rows.len() >= limit {
                                    rs.truncated = true;
                                    break;
                                }
                                rs.rows.push((0..row.len()).map(|i| $val(&row, i)).collect());
                            }
                            Ok(None) => break,
                            Err(e) => {
                                failed = Some(e.to_string());
                                break;
                            }
                        }
                    }
                    drop(stream);
                    rs.error = failed;
                    // No rows: column names still come from preparing the statement.
                    if rs.columns.is_empty() && rs.error.is_none() {
                        use sqlx::Executor;
                        if let Ok(d) = (&mut *$conn).describe(&stmt).await {
                            rs.columns = d.columns().iter().map(|c| c.name().to_owned()).collect();
                            rs.types = d.columns().iter().map(|c| c.type_info().name().to_owned()).collect();
                        }
                    }
                } else {
                    match sqlx::raw_sql(&stmt).execute(&mut *$conn).await {
                        Ok(r) => rs.affected = Some(r.rows_affected()),
                        Err(e) => rs.error = Some(e.to_string()),
                    }
                }
                rs.time_ms = t0.elapsed().as_millis() as u64;
                let stop = rs.error.is_some();
                out.push(rs);
                if stop {
                    break;
                }
            }
            if tx {
                // All or nothing: one failed statement undoes the others.
                let failed = out.iter().any(|r| r.error.is_some());
                let end = if failed { "ROLLBACK" } else { "COMMIT" };
                if let Err(e) = sqlx::raw_sql(end).execute(&mut *$conn).await {
                    out.push(ResultSet { sql: end.into(), error: Some(e.to_string()), ..Default::default() });
                }
            }
            out
        }};
    }
    // Runs on a blocking thread: only the (owned) connection crosses threads, not the future.
    let job: Box<dyn FnOnce() -> Vec<ResultSet> + Send> = match &*p {
        Pool::Ora(c) => {
            let c = c.clone();
            Box::new(move || ora::run_script(&mut c.lock().unwrap(), &database, &sql, limit, tx))
        }
        Pool::My(p) => {
            let c = p.acquire().await.map_err(|e| e.to_string())?;
            let use_db = (!database.is_empty()).then(|| format!("USE `{}`", database.replace('`', "``")));
            Box::new(move || {
                tauri::async_runtime::block_on(async move {
                    let mut c = c;
                    let c = &mut *c;
                    if let Some(u) = use_db {
                        if let Err(e) = sqlx::raw_sql(&u).execute(&mut *c).await {
                            return vec![ResultSet { sql: u, error: Some(e.to_string()), ..Default::default() }];
                        }
                    }
                    run!(c, my_value)
                })
            })
        }
        Pool::Pg(p) => {
            let c = p.acquire().await.map_err(|e| e.to_string())?;
            Box::new(move || {
                tauri::async_runtime::block_on(async move {
                    let mut c = c;
                    let c = &mut *c;
                    // Schema picked in the SQL tab; reset afterwards since the connection goes back to the pool.
                    if let Some(sp) = &search_path {
                        if let Err(e) = sqlx::raw_sql(sp).execute(&mut *c).await {
                            return vec![ResultSet { sql: sp.clone(), error: Some(e.to_string()), ..Default::default() }];
                        }
                    }
                    let out = run!(c, pg_value);
                    if search_path.is_some() {
                        let _ = sqlx::raw_sql("RESET search_path").execute(&mut *c).await;
                    }
                    out
                })
            })
        }
        Pool::Lite(p) => {
            let c = p.acquire().await.map_err(|e| e.to_string())?;
            Box::new(move || tauri::async_runtime::block_on(async move { let mut c = c; let c = &mut *c; run!(c, lite_value) }))
        }
    };
    tokio::task::spawn_blocking(job).await.map_err(err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableInfo {
    name: String,
    /// "table" | "view"
    kind: String,
    /// PostgreSQL schema ("" elsewhere).
    schema: String,
}

/// Databases of the server (PostgreSQL: of the cluster; SQLite: "main").
#[tauri::command]
pub async fn db_databases(dbs: State<'_, Databases>, id: String) -> Result<Vec<String>, String> {
    let (kind, default) = {
        let m = dbs.0.lock().await;
        let o = m.get(&id).ok_or("Chưa kết nối")?;
        (o.conn.kind.clone(), o.conn.database.clone())
    };
    let p = pool(&dbs, &id, &default).await?;
    if let Pool::Ora(c) = &*p {
        let c = c.clone();
        return tauri::async_runtime::spawn_blocking(move || ora::schemas(&c.lock().unwrap())).await.map_err(err)?;
    }
    let v: Vec<String> = match &*p {
        Pool::Ora(_) => unreachable!("Oracle handled above"),
        Pool::My(p) => sqlx::query_scalar("SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME").fetch_all(p).await,
        Pool::Pg(p) => sqlx::query_scalar("SELECT datname::text FROM pg_database WHERE NOT datistemplate ORDER BY datname").fetch_all(p).await,
        Pool::Lite(_) => Ok(vec!["main".to_owned()]),
    }
    .map_err(|e| e.to_string())?;
    let _ = kind;
    Ok(v)
}

#[tauri::command]
pub async fn db_tables(dbs: State<'_, Databases>, id: String, database: String) -> Result<Vec<TableInfo>, String> {
    let p = pool(&dbs, &id, &database).await?;
    if let Pool::Ora(c) = &*p {
        let c = c.clone();
        return tauri::async_runtime::spawn_blocking(move || ora::tables(&c.lock().unwrap(), &database)).await.map_err(err)?;
    }
    let rows: Vec<(String, String, String)> = match &*p {
        Pool::Ora(_) => unreachable!("Oracle handled above"),
        Pool::My(p) => sqlx::query_as(
            "SELECT TABLE_NAME, IF(TABLE_TYPE='VIEW','view','table'), '' FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
        )
        .bind(&database)
        .fetch_all(p)
        .await,
        Pool::Pg(p) => {
            // pg_matviews is missing on some PostgreSQL-compatible servers (Redshift, CockroachDB, very old versions).
            let with_mat = sqlx::query_as(
                "SELECT name, kind, sch FROM (\
                   SELECT table_name::text AS name, CASE WHEN table_type='VIEW' THEN 'view' ELSE 'table' END AS kind, table_schema::text AS sch FROM information_schema.tables \
                   WHERE table_schema NOT IN ('pg_catalog','information_schema') \
                   UNION ALL SELECT matviewname::text, 'view', schemaname::text FROM pg_matviews) t \
                 ORDER BY sch <> 'public', sch, name",
            )
            .fetch_all(p)
            .await;
            match with_mat {
                Ok(r) => Ok(r),
                Err(_) => sqlx::query_as(
                    "SELECT table_name::text, CASE WHEN table_type='VIEW' THEN 'view' ELSE 'table' END, table_schema::text FROM information_schema.tables \
                     WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema <> 'public', table_schema, table_name",
                )
                .fetch_all(p)
                .await,
            }
        }
        Pool::Lite(p) => sqlx::query_as("SELECT name, type, '' FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name").fetch_all(p).await,
    }
    .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(|(name, kind, schema)| TableInfo { name, kind, schema }).collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnInfo {
    name: String,
    data_type: String,
    nullable: bool,
    default: Option<String>,
    primary: bool,
    extra: String,
}

#[tauri::command]
pub async fn db_columns(dbs: State<'_, Databases>, id: String, database: String, schema: String, table: String) -> Result<Vec<ColumnInfo>, String> {
    let p = pool(&dbs, &id, &database).await?;
    if let Pool::Ora(c) = &*p {
        let c = c.clone();
        return tauri::async_runtime::spawn_blocking(move || ora::columns(&c.lock().unwrap(), &schema, &table)).await.map_err(err)?;
    }
    let cols: Vec<ColumnInfo> = match &*p {
        Pool::Ora(_) => unreachable!("Oracle handled above"),
        Pool::My(p) => {
            let rows: Vec<(String, String, String, Option<String>, String, String)> = sqlx::query_as(
                "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY, EXTRA FROM information_schema.COLUMNS \
                 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
            )
            .bind(&database)
            .bind(&table)
            .fetch_all(p)
            .await
            .map_err(|e| e.to_string())?;
            rows.into_iter()
                .map(|(name, t, n, d, k, e)| ColumnInfo { name, data_type: t, nullable: n == "YES", default: d, primary: k == "PRI", extra: e })
                .collect()
        }
        Pool::Pg(p) => {
            let schema = if schema.is_empty() { "public".to_owned() } else { schema };
            let rows: Vec<(String, String, String, Option<String>, bool)> = sqlx::query_as(
                "SELECT c.column_name::text, \
                 COALESCE((SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a \
                   WHERE a.attrelid = format('%I.%I', c.table_schema, c.table_name)::regclass AND a.attname = c.column_name), c.data_type::text), \
                 c.is_nullable::text, c.column_default::text, \
                 EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) \
                   WHERE i.indrelid = format('%I.%I', c.table_schema, c.table_name)::regclass AND i.indisprimary AND a.attname = c.column_name) \
                 FROM information_schema.columns c WHERE c.table_schema = $1 AND c.table_name = $2 ORDER BY c.ordinal_position",
            )
            .bind(&schema)
            .bind(&table)
            .fetch_all(p)
            .await
            .map_err(|e| e.to_string())?;
            rows.into_iter()
                .map(|(name, t, n, d, pk)| ColumnInfo { name, data_type: t, nullable: n == "YES", default: d, primary: pk, extra: String::new() })
                .collect()
        }
        Pool::Lite(p) => {
            let rows: Vec<(i64, String, String, i64, Option<String>, i64)> =
                sqlx::query_as(&format!("PRAGMA table_info(\"{}\")", table.replace('"', "\"\""))).fetch_all(p).await.map_err(|e| e.to_string())?;
            rows.into_iter()
                .map(|(_, name, t, notnull, d, pk)| ColumnInfo { name, data_type: t, nullable: notnull == 0, default: d, primary: pk > 0, extra: String::new() })
                .collect()
        }
    };
    Ok(cols)
}

/// CREATE statement of a table or view.
#[tauri::command]
pub async fn db_ddl(dbs: State<'_, Databases>, id: String, database: String, schema: String, table: String) -> Result<String, String> {
    let p = pool(&dbs, &id, &database).await?;
    if let Pool::Ora(c) = &*p {
        let c = c.clone();
        return tauri::async_runtime::spawn_blocking(move || ora::ddl(&c.lock().unwrap(), &schema, &table)).await.map_err(err)?;
    }
    match &*p {
        Pool::Ora(_) => unreachable!("Oracle handled above"),
        Pool::My(p) => {
            let q = format!("SHOW CREATE TABLE `{}`.`{}`", database.replace('`', "``"), table.replace('`', "``"));
            let row = sqlx::raw_sql(&q).fetch_one(p).await.map_err(|e| e.to_string())?;
            row.try_get::<String, _>(1).map_err(|e| e.to_string())
        }
        Pool::Pg(p) => {
            let schema = if schema.is_empty() { "public".to_owned() } else { schema };
            let view: Option<String> = sqlx::query_scalar("SELECT pg_get_viewdef(format('%I.%I', $1::text, $2::text)::regclass, true)")
                .bind(&schema)
                .bind(&table)
                .fetch_one(p)
                .await
                .ok()
                .flatten();
            if let Some(v) = view {
                return Ok(format!("CREATE VIEW \"{schema}\".\"{table}\" AS\n{v}"));
            }
            let cols: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
                "SELECT column_name::text, format_type(a.atttypid, a.atttypmod), is_nullable::text, column_default::text FROM information_schema.columns c \
                 JOIN pg_attribute a ON a.attrelid = format('%I.%I', c.table_schema, c.table_name)::regclass AND a.attname = c.column_name \
                 WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position",
            )
            .bind(&schema)
            .bind(&table)
            .fetch_all(p)
            .await
            .map_err(|e| e.to_string())?;
            let body: Vec<String> = cols
                .into_iter()
                .map(|(n, t, nl, d)| format!("  \"{n}\" {t}{}{}", if nl == "NO" { " NOT NULL" } else { "" }, d.map(|d| format!(" DEFAULT {d}")).unwrap_or_default()))
                .collect();
            Ok(format!("CREATE TABLE \"{schema}\".\"{table}\" (\n{}\n);", body.join(",\n")))
        }
        Pool::Lite(p) => sqlx::query_scalar::<_, String>("SELECT sql FROM sqlite_master WHERE name = ?").bind(&table).fetch_one(p).await.map_err(|e| e.to_string()),
    }
}

/// Functions and procedures of a database / schema (kind "function" or "procedure").
#[tauri::command]
pub async fn db_routines(dbs: State<'_, Databases>, id: String, database: String) -> Result<Vec<TableInfo>, String> {
    let p = pool(&dbs, &id, &database).await?;
    if let Pool::Ora(c) = &*p {
        let c = c.clone();
        return tauri::async_runtime::spawn_blocking(move || ora::routines(&c.lock().unwrap(), &database)).await.map_err(err)?;
    }
    let rows: Vec<(String, String, String)> = match &*p {
        Pool::Ora(_) => unreachable!("Oracle handled above"),
        Pool::My(p) => sqlx::query_as(
            "SELECT CAST(ROUTINE_NAME AS CHAR), CAST(LOWER(ROUTINE_TYPE) AS CHAR), '' FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME",
        )
        .bind(&database)
        .fetch_all(p)
        .await,
        Pool::Pg(p) => {
            let modern = sqlx::query_as(
                "SELECT DISTINCT p.proname::text, CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END, n.nspname::text \
                 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
                 WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' AND p.prokind IN ('f','p') \
                   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') \
                 ORDER BY 3 <> 'public', 3, 1",
            )
            .fetch_all(p)
            .await;
            match modern {
                Ok(r) => Ok(r),
                // Before PostgreSQL 11 / compatible servers: information_schema only.
                Err(_) => Ok(sqlx::query_as(
                    "SELECT DISTINCT routine_name::text, LOWER(routine_type::text), routine_schema::text FROM information_schema.routines \
                     WHERE routine_schema NOT IN ('pg_catalog','information_schema') ORDER BY 3, 1",
                )
                .fetch_all(p)
                .await
                .unwrap_or_default()),
            }
        }
        Pool::Lite(_) => Ok(Vec::new()),
    }
    .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(|(name, kind, schema)| TableInfo { name, kind, schema }).collect())
}

/// Source (CREATE …) of a function / procedure.
#[tauri::command]
pub async fn db_routine_ddl(dbs: State<'_, Databases>, id: String, database: String, schema: String, name: String, kind: String) -> Result<String, String> {
    let p = pool(&dbs, &id, &database).await?;
    if let Pool::Ora(c) = &*p {
        let c = c.clone();
        return tauri::async_runtime::spawn_blocking(move || ora::routine_ddl(&c.lock().unwrap(), &schema, &name, &kind)).await.map_err(err)?;
    }
    match &*p {
        Pool::Ora(_) => unreachable!("Oracle handled above"),
        Pool::My(p) => {
            let what = if kind == "procedure" { "PROCEDURE" } else { "FUNCTION" };
            let q = format!("SHOW CREATE {what} `{}`.`{}`", database.replace('`', "``"), name.replace('`', "``"));
            let row = sqlx::raw_sql(&q).fetch_one(p).await.map_err(|e| e.to_string())?;
            let body: Option<String> = row.try_get(2).map_err(|e| e.to_string())?;
            body.ok_or_else(|| "Không đủ quyền xem mã nguồn (cần quyền SHOW_ROUTINE hoặc là owner)".into())
        }
        Pool::Pg(p) => {
            let schema = if schema.is_empty() { "public".to_owned() } else { schema };
            let defs: Vec<String> = sqlx::query_scalar(
                "SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname = $2 ORDER BY p.oid",
            )
            .bind(&schema)
            .bind(&name)
            .fetch_all(p)
            .await
            .map_err(|e| e.to_string())?;
            if defs.is_empty() {
                return Err("Không tìm thấy".into());
            }
            Ok(defs.iter().map(|d| d.trim_end().to_owned() + ";").collect::<Vec<_>>().join("\n\n"))
        }
        Pool::Lite(_) => Err("SQLite không có function / procedure".into()),
    }
}
