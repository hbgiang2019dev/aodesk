//! Oracle through Oracle Instant Client (OCI, loaded at run time by the `oracle` crate).

use std::path::PathBuf;
use std::time::Instant;

use oracle::sql_type::OracleType;
use oracle::Connection;
use serde_json::{Value, json};

use super::{ColumnInfo, DbConn, ResultSet, TableInfo, bytes_value, returns_rows, split_sql};

const CLIENT_HELP: &str = "Cần Oracle Instant Client 64-bit (gói Basic hoặc Basic Light): tải ở oracle.com → Instant Client for Windows x64, giải nén (vd C:\\oracle\\instantclient_23_6), rồi điền thư mục đó ở ô \"Thư mục Instant Client\" của kết nối, hoặc thêm vào PATH.";

/// Folders where Instant Client is usually unpacked.
fn find_client() -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = vec!["C:\\oracle".into(), "C:\\".into(), "D:\\oracle".into(), "C:\\Program Files\\Oracle".into()];
    if let Some(h) = std::env::var_os("USERPROFILE") {
        roots.push(PathBuf::from(&h));
        roots.push(PathBuf::from(h).join("oracle"));
    }
    for r in roots {
        let Ok(rd) = std::fs::read_dir(&r) else { continue };
        let mut found: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.to_ascii_lowercase().starts_with("instantclient")) && p.join("oci.dll").exists())
            .collect();
        found.sort();
        if let Some(p) = found.pop() {
            return Some(p);
        }
    }
    None
}

fn init(c: &DbConn) -> Result<(), String> {
    let mut p = oracle::InitParams::new();
    let dir = c.oracle_client.as_deref().map(str::trim).filter(|d| !d.is_empty()).map(PathBuf::from).or_else(find_client);
    if let Some(d) = dir {
        p.oracle_client_lib_dir(d.to_string_lossy().as_ref()).map_err(|e| e.to_string())?;
    }
    p.init().map(|_| ()).map_err(friendly)
}

fn friendly(e: impl std::fmt::Display) -> String {
    let s = e.to_string();
    if s.contains("DPI-1047") || s.contains("DPI-1072") || s.contains("oci.dll") {
        format!("{s}\n{CLIENT_HELP}")
    } else {
        s
    }
}

pub fn connect(c: &DbConn, host: &str, port: u16) -> Result<Connection, String> {
    init(c)?;
    let db = c.database.trim();
    let target = if db.starts_with('(') || db.contains('/') && !db.starts_with('/') {
        // Full descriptor or EZConnect given as is.
        db.to_owned()
    } else if c.oracle_sid {
        format!("(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST={host})(PORT={port}))(CONNECT_DATA=(SID={db})))")
    } else {
        format!("//{host}:{port}/{db}")
    };
    let mut conn = Connection::connect(c.user.trim(), c.password.as_deref().unwrap_or(""), target).map_err(friendly)?;
    conn.set_autocommit(true);
    Ok(conn)
}

pub fn version(c: &Connection) -> Result<String, String> {
    let (v, banner) = c.server_version().map_err(|e| e.to_string())?;
    let first = banner.lines().next().unwrap_or("").trim();
    Ok(if first.is_empty() { format!("Oracle {v}") } else { format!("{first} ({v})") })
}

/// Statements of an Oracle script: blocks separated by lines holding only "/" (SQL*Plus style),
/// a single PL/SQL block as is, otherwise split on ";".
pub fn split_oracle(sql: &str) -> Vec<String> {
    let is_plsql = |s: &str| {
        let u = s.trim_start().to_ascii_uppercase();
        u.starts_with("BEGIN") || u.starts_with("DECLARE") || {
            let w: Vec<&str> = u.split_whitespace().take(5).collect();
            w.first() == Some(&"CREATE")
                && w.iter().any(|x| matches!(*x, "PROCEDURE" | "FUNCTION" | "PACKAGE" | "TRIGGER" | "TYPE"))
        }
    };
    let clean = |s: &str| {
        let t = s.trim();
        if is_plsql(t) { t.to_owned() } else { t.trim_end_matches(';').trim().to_owned() }
    };
    if sql.lines().any(|l| l.trim() == "/") {
        let mut out = Vec::new();
        let mut cur = String::new();
        for l in sql.lines() {
            if l.trim() == "/" {
                let s = clean(&cur);
                if !s.is_empty() {
                    if is_plsql(&s) { out.push(s) } else { out.extend(split_sql(&s)) }
                }
                cur.clear();
            } else {
                cur.push_str(l);
                cur.push('\n');
            }
        }
        let s = clean(&cur);
        if !s.is_empty() {
            if is_plsql(&s) { out.push(s) } else { out.extend(split_sql(&s)) }
        }
        return out;
    }
    if is_plsql(sql) {
        return vec![sql.trim().to_owned()];
    }
    split_sql(sql)
}

fn cell(row: &oracle::Row, i: usize, t: &OracleType) -> Value {
    let v = &row.sql_values()[i];
    if v.is_null().unwrap_or(true) {
        return Value::Null;
    }
    match t {
        OracleType::Number(_, 0) | OracleType::Int64 | OracleType::UInt64 => {
            if let Ok(n) = v.get::<i64>() {
                return json!(n);
            }
        }
        OracleType::BinaryFloat | OracleType::BinaryDouble | OracleType::Float(_) => {
            if let Ok(n) = v.get::<f64>() {
                return json!(n);
            }
        }
        OracleType::Raw(_) | OracleType::BLOB | OracleType::LongRaw => {
            if let Ok(b) = v.get::<Vec<u8>>() {
                return bytes_value(&b);
            }
        }
        _ => {}
    }
    match v.get::<String>() {
        Ok(s) => Value::String(s),
        Err(_) => Value::String(format!("<{t}>")),
    }
}

pub fn run_script(conn: &mut Connection, schema: &str, sql: &str, limit: usize, tx: bool) -> Vec<ResultSet> {
    let mut out = Vec::new();
    if !schema.is_empty() {
        let s = format!("ALTER SESSION SET CURRENT_SCHEMA = \"{}\"", schema.replace('"', ""));
        if let Err(e) = conn.execute(&s, &[]) {
            return vec![ResultSet { sql: s, error: Some(e.to_string()), ..Default::default() }];
        }
    }
    if tx {
        conn.set_autocommit(false);
    }
    for stmt in split_oracle(sql) {
        let t0 = Instant::now();
        let mut rs = ResultSet { sql: stmt.clone(), ..Default::default() };
        if returns_rows(&stmt) {
            match conn.query(&stmt, &[]) {
                Ok(rows) => {
                    let info = rows.column_info().to_vec();
                    rs.columns = info.iter().map(|c| c.name().to_owned()).collect();
                    rs.types = info.iter().map(|c| c.oracle_type().to_string()).collect();
                    for row in rows {
                        match row {
                            Ok(row) => {
                                if rs.rows.len() >= limit {
                                    rs.truncated = true;
                                    break;
                                }
                                rs.rows.push(info.iter().enumerate().map(|(i, c)| cell(&row, i, c.oracle_type())).collect());
                            }
                            Err(e) => {
                                rs.error = Some(e.to_string());
                                break;
                            }
                        }
                    }
                }
                Err(e) => rs.error = Some(e.to_string()),
            }
        } else {
            match conn.execute(&stmt, &[]) {
                Ok(st) => rs.affected = st.row_count().ok(),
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
        let failed = out.iter().any(|r| r.error.is_some());
        let r = if failed { conn.rollback() } else { conn.commit() };
        if let Err(e) = r {
            out.push(ResultSet { sql: if failed { "ROLLBACK" } else { "COMMIT" }.into(), error: Some(e.to_string()), ..Default::default() });
        }
        conn.set_autocommit(true);
    }
    out
}

pub fn schemas(c: &Connection) -> Result<Vec<String>, String> {
    let rows = c.query_as::<String>("SELECT username FROM all_users ORDER BY username", &[]).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn tables(c: &Connection, schema: &str) -> Result<Vec<TableInfo>, String> {
    let rows = c
        .query_as::<(String, String)>(
            "SELECT table_name, 'table' FROM all_tables WHERE owner = :1 UNION ALL SELECT view_name, 'view' FROM all_views WHERE owner = :2 ORDER BY 1",
            &[&schema, &schema],
        )
        .map_err(|e| e.to_string())?;
    rows.map(|r| r.map(|(name, kind)| TableInfo { name, kind, schema: schema.to_owned() }))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn columns(c: &Connection, schema: &str, table: &str) -> Result<Vec<ColumnInfo>, String> {
    let rows = c
        .query_as::<(String, String, String, Option<String>, i64)>(
            "SELECT c.column_name, \
               c.data_type || CASE WHEN c.data_type IN ('VARCHAR2','NVARCHAR2','CHAR','NCHAR') THEN '(' || c.char_length || ')' \
                 WHEN c.data_type = 'RAW' THEN '(' || c.data_length || ')' \
                 WHEN c.data_type = 'NUMBER' AND c.data_precision IS NOT NULL THEN '(' || c.data_precision || ',' || c.data_scale || ')' END, \
               c.nullable, c.data_default, \
               CASE WHEN EXISTS (SELECT 1 FROM all_constraints k JOIN all_cons_columns kc ON kc.owner = k.owner AND kc.constraint_name = k.constraint_name \
                 WHERE k.constraint_type = 'P' AND k.owner = c.owner AND k.table_name = c.table_name AND kc.column_name = c.column_name) THEN 1 ELSE 0 END \
             FROM all_tab_columns c WHERE c.owner = :1 AND c.table_name = :2 ORDER BY c.column_id",
            &[&schema, &table],
        )
        .map_err(|e| e.to_string())?;
    rows.map(|r| {
        r.map(|(name, data_type, nullable, default, pk)| ColumnInfo {
            name,
            data_type,
            nullable: nullable == "Y",
            default: default.map(|d| d.trim().to_owned()),
            primary: pk == 1,
            extra: String::new(),
        })
    })
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| e.to_string())
}

pub fn ddl(c: &Connection, schema: &str, table: &str) -> Result<String, String> {
    let mut last = String::new();
    for kind in ["TABLE", "VIEW"] {
        match c.query_row_as::<String>("SELECT DBMS_METADATA.GET_DDL(:1, :2, :3) FROM dual", &[&kind, &table, &schema]) {
            Ok(s) => return Ok(s.trim().to_owned()),
            Err(e) => last = e.to_string(),
        }
    }
    Err(last)
}

pub fn routines(c: &Connection, schema: &str) -> Result<Vec<TableInfo>, String> {
    let rows = c
        .query_as::<(String, String)>(
            "SELECT object_name, LOWER(object_type) FROM all_objects WHERE owner = :1 AND object_type IN ('FUNCTION','PROCEDURE','PACKAGE') ORDER BY object_name",
            &[&schema],
        )
        .map_err(|e| e.to_string())?;
    rows.map(|r| r.map(|(name, kind)| TableInfo { name, kind, schema: schema.to_owned() }))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn routine_ddl(c: &Connection, schema: &str, name: &str, kind: &str) -> Result<String, String> {
    let t = kind.to_ascii_uppercase();
    c.query_row_as::<String>("SELECT DBMS_METADATA.GET_DDL(:1, :2, :3) FROM dual", &[&t, &name, &schema])
        .map(|s| s.trim().to_owned())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_oracle_scripts() {
        assert_eq!(split_oracle("select 1 from dual; select 2 from dual;"), vec!["select 1 from dual", "select 2 from dual"]);
        let b = split_oracle("BEGIN\n  x := 1;\n  y := 2;\nEND;");
        assert_eq!(b.len(), 1);
        assert!(b[0].ends_with("END;"));
        let m = split_oracle("CREATE OR REPLACE PROCEDURE p AS\nBEGIN\n  NULL;\nEND;\n/\nselect 1 from dual;\nselect 2 from dual\n/\n");
        assert_eq!(m.len(), 3, "{m:?}");
        assert!(m[0].starts_with("CREATE OR REPLACE PROCEDURE") && m[0].ends_with("END;"));
        assert_eq!(m[2], "select 2 from dual");
    }
}
