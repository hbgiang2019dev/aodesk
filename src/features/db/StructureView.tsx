import { useEffect, useMemo, useState } from "react";
import { confirmDialog } from "../../ui/Confirm";
import { ColumnInfo, db, DbKind, ident } from "./dbApi";

interface Draft {
  /** Original column (undefined for a new one). */
  orig?: ColumnInfo;
  name: string;
  type: string;
  nullable: boolean;
  /** SQL expression as typed ("" = no default). */
  def: string;
  dropped: boolean;
}

const toDraft = (c: ColumnInfo): Draft => ({ orig: c, name: c.name, type: c.dataType, nullable: c.nullable, def: c.default ?? "", dropped: false });

const TYPES: Record<DbKind, string[]> = {
  postgres: ["integer", "bigint", "smallint", "numeric(18,4)", "real", "double precision", "boolean", "text", "character varying(255)", "char(1)", "date", "timestamp without time zone", "timestamp with time zone", "time", "uuid", "json", "jsonb", "bytea", "serial", "bigserial"],
  mysql: ["int", "bigint", "tinyint(1)", "smallint", "decimal(18,4)", "float", "double", "varchar(255)", "char(1)", "text", "longtext", "date", "datetime", "timestamp", "time", "json", "blob"],
  sqlite: ["INTEGER", "REAL", "TEXT", "BLOB", "NUMERIC"],
  oracle: ["NUMBER", "NUMBER(10)", "NUMBER(18,4)", "VARCHAR2(255)", "NVARCHAR2(255)", "CHAR(1)", "CLOB", "BLOB", "DATE", "TIMESTAMP", "FLOAT", "RAW(16)"],
  redis: [],
};

/** ALTER TABLE statements turning the original columns into the drafts. */
export function alterSql(kind: DbKind, ref: string, drafts: Draft[]): { sql: string[]; warn: string[] } {
  const q = (s: string) => ident(kind, s);
  const sql: string[] = [];
  const warn: string[] = [];
  const at = `ALTER TABLE ${ref}`;
  for (const d of drafts) {
    const name = d.name.trim();
    const type = d.type.trim();
    const def = d.def.trim();
    if (!d.orig) {
      if (d.dropped || !name) continue;
      if (!type) {
        warn.push(`Cột mới "${name}" chưa có kiểu`);
        continue;
      }
      const parts = [q(name), type, def ? `DEFAULT ${def}` : "", d.nullable ? "" : "NOT NULL"].filter(Boolean).join(" ");
      sql.push(kind === "oracle" ? `${at} ADD (${parts})` : `${at} ADD COLUMN ${parts}`);
      continue;
    }
    const o = d.orig;
    if (d.dropped) {
      sql.push(`${at} DROP COLUMN ${q(o.name)}`);
      continue;
    }
    const renamed = name && name !== o.name;
    const typeCh = type && type.toLowerCase() !== o.dataType.toLowerCase();
    const nullCh = d.nullable !== o.nullable;
    const defCh = def !== (o.default ?? "").trim();
    if (!renamed && !typeCh && !nullCh && !defCh) continue;
    if (kind === "mysql") {
      // CHANGE COLUMN restates the whole column; keep AUTO_INCREMENT etc.
      const extra = /auto_increment/i.test(o.extra) ? " AUTO_INCREMENT" : "";
      sql.push(`${at} CHANGE COLUMN ${q(o.name)} ${q(name || o.name)} ${type || o.dataType}${d.nullable ? " NULL" : " NOT NULL"}${def ? ` DEFAULT ${def}` : ""}${extra}`);
      continue;
    }
    if (kind === "sqlite") {
      if (renamed) sql.push(`${at} RENAME COLUMN ${q(o.name)} TO ${q(name)}`);
      if (typeCh || nullCh || defCh) warn.push(`SQLite không đổi được kiểu / NULL / mặc định của "${o.name}" (phải tạo lại bảng)`);
      continue;
    }
    const col = q(name || o.name);
    if (renamed) sql.push(`${at} RENAME COLUMN ${q(o.name)} TO ${col}`);
    if (kind === "postgres") {
      if (typeCh) sql.push(`${at} ALTER COLUMN ${col} TYPE ${type} USING ${col}::${type}`);
      if (nullCh) sql.push(`${at} ALTER COLUMN ${col} ${d.nullable ? "DROP" : "SET"} NOT NULL`);
      if (defCh) sql.push(def ? `${at} ALTER COLUMN ${col} SET DEFAULT ${def}` : `${at} ALTER COLUMN ${col} DROP DEFAULT`);
    } else {
      // Oracle MODIFY: only what changed.
      const m = [typeCh ? type : "", defCh ? `DEFAULT ${def || "NULL"}` : "", nullCh ? (d.nullable ? "NULL" : "NOT NULL") : ""].filter(Boolean).join(" ");
      if (m) sql.push(`${at} MODIFY (${col} ${m})`);
    }
  }
  return { sql: sql.map((s) => s + ";"), warn };
}

/** Structure tab: edit columns (add, rename, type, NULL, default, drop) and apply as ALTER TABLE. */
export default function StructureView({
  connId,
  kind,
  database,
  refName,
  cols,
  readOnly,
  onChanged,
}: {
  connId: string;
  kind: DbKind;
  database: string;
  refName: string;
  cols: ColumnInfo[];
  readOnly?: boolean;
  onChanged: () => void;
}) {
  const [drafts, setDrafts] = useState<Draft[]>(() => cols.map(toDraft));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setDrafts(cols.map(toDraft)), [cols]);
  const { sql, warn } = useMemo(() => alterSql(kind, refName, drafts), [kind, refName, drafts]);
  const patch = (i: number, p: Partial<Draft>) => setDrafts((l) => l.map((d, k) => (k === i ? { ...d, ...p } : d)));

  const apply = async () => {
    if (!sql.length) return;
    const ok = await confirmDialog({
      title: `Chạy ${sql.length} câu ALTER TABLE?`,
      message: sql.join("\n") + (warn.length ? "\n\nBỏ qua:\n" + warn.join("\n") : "") + (kind === "mysql" || kind === "oracle" ? "\n\nLưu ý: MySQL / Oracle không hoàn tác được câu DDL." : ""),
      okText: "Chạy",
      danger: drafts.some((d) => d.dropped && d.orig),
    });
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      // PostgreSQL / SQLite: all or nothing. MySQL / Oracle commit each DDL anyway.
      const res = await db.query(connId, database, sql.join("\n"), 1, kind === "postgres" || kind === "sqlite");
      const bad = res.find((r) => r.error);
      if (bad) throw new Error(bad.error + "\n" + bad.sql);
      onChanged();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const listId = "db-types-" + kind;
  return (
    <div className="db-struct">
      <datalist id={listId}>
        {TYPES[kind].map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <div className="db-struct-scroll">
        <table className="db-struct-table">
          <thead>
            <tr>
              <th style={{ width: 34 }}>#</th>
              <th>Tên cột</th>
              <th>Kiểu dữ liệu</th>
              <th style={{ width: 70 }}>Cho NULL</th>
              <th>Mặc định (biểu thức SQL)</th>
              <th style={{ width: 60 }}>Khoá</th>
              <th>Thêm</th>
              <th style={{ width: 40 }} />
            </tr>
          </thead>
          <tbody>
            {drafts.map((d, i) => {
              const o = d.orig;
              const ch = (k: "name" | "type" | "nullable" | "def") =>
                !o ? "" : k === "name" ? (d.name !== o.name ? " changed" : "") : k === "type" ? (d.type.toLowerCase() !== o.dataType.toLowerCase() ? " changed" : "") : k === "nullable" ? (d.nullable !== o.nullable ? " changed" : "") : d.def.trim() !== (o.default ?? "").trim() ? " changed" : "";
              return (
                <tr key={i} className={(d.dropped ? "dropped " : "") + (!o ? "new" : "")}>
                  <td className="muted">{i + 1}</td>
                  <td className={ch("name")}>
                    <input className="mono" value={d.name} disabled={readOnly || d.dropped} onChange={(e) => patch(i, { name: e.target.value })} placeholder="ten_cot" />
                  </td>
                  <td className={ch("type")}>
                    <input className="mono" list={listId} value={d.type} disabled={readOnly || d.dropped} onChange={(e) => patch(i, { type: e.target.value })} placeholder="kiểu" />
                  </td>
                  <td className={"center" + ch("nullable")}>
                    <input type="checkbox" checked={d.nullable} disabled={readOnly || d.dropped} onChange={(e) => patch(i, { nullable: e.target.checked })} />
                  </td>
                  <td className={ch("def")}>
                    <input className="mono" value={d.def} disabled={readOnly || d.dropped} onChange={(e) => patch(i, { def: e.target.value })} placeholder="vd: 0, 'abc', now()" />
                  </td>
                  <td className="center">{o?.primary ? "🔑 PK" : ""}</td>
                  <td className="muted small">{o?.extra}</td>
                  <td className="center">
                    {!readOnly && (
                      <button
                        className="icon-btn"
                        title={!o ? "Bỏ cột mới" : d.dropped ? "Giữ lại cột" : "Xoá cột"}
                        onClick={() => (!o ? setDrafts((l) => l.filter((_, k) => k !== i)) : patch(i, { dropped: !d.dropped }))}
                      >
                        {d.dropped ? "↺" : "✕"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {error && (
        <div className="alert small" onClick={() => setError("")}>
          {error}
        </div>
      )}
      {warn.length > 0 && <div className="alert small">{warn.join(" · ")}</div>}
      <div className="db-status">
        {readOnly ? (
          <span className="muted small">View: chỉ xem cấu trúc</span>
        ) : (
          <>
            <button onClick={() => setDrafts((l) => [...l, { name: "", type: TYPES[kind][0] ?? "", nullable: true, def: "", dropped: false }])}>+ Cột</button>
            <button className="primary" disabled={!sql.length || busy} onClick={apply}>
              {busy ? "Đang chạy…" : `Áp dụng${sql.length ? ` (${sql.length})` : ""}`}
            </button>
            <button disabled={!sql.length && !drafts.some((d) => !d.orig)} onClick={() => setDrafts(cols.map(toDraft))}>
              Bỏ
            </button>
            <button disabled={!sql.length} onClick={() => navigator.clipboard.writeText(sql.join("\n"))} title="Chép các câu ALTER TABLE">
              Chép SQL
            </button>
          </>
        )}
        <span className="db-last-sql mono" title={sql.join("\n")}>
          {sql.join("  ")}
        </span>
      </div>
    </div>
  );
}
