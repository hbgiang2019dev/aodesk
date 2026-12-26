import { useEffect, useMemo, useState } from "react";
import CodeEditor from "../api-client/CodeEditor";
import { ColumnInfo, db, DbKind, genSql, ident, SqlTemplate } from "./dbApi";

type Gen = SqlTemplate | "ddl";

const ITEMS: { id: Gen; label: string }[] = [
  { id: "select", label: "SELECT (liệt kê cột)" },
  { id: "selectAll", label: "SELECT * (tất cả dòng)" },
  { id: "selectN", label: "SELECT N dòng đầu" },
  { id: "count", label: "SELECT COUNT(*)" },
  { id: "insert", label: "INSERT" },
  { id: "update", label: "UPDATE" },
  { id: "delete", label: "DELETE" },
  { id: "view", label: "CREATE VIEW" },
  { id: "ddl", label: "DDL (CREATE TABLE)" },
];

interface Props {
  connId: string;
  kind: DbKind;
  database: string;
  schema: string;
  table: string;
  initial?: Gen;
  onOpenTab: (sql: string) => void;
  onClose: () => void;
}

/** IntelliJ-style SQL generator: pick a statement, see it, copy it or open it in a SQL tab. */
export default function SqlGenDialog({ connId, kind, database, schema, table, initial = "select", onOpenTab, onClose }: Props) {
  const [gen, setGen] = useState<Gen>(initial);
  const [cols, setCols] = useState<ColumnInfo[] | null>(null);
  const [ddl, setDdl] = useState<string | null>(null);
  const [qualified, setQualified] = useState(kind === "postgres" || kind === "oracle");
  const [n, setN] = useState(100);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    db.columns(connId, database, schema, table).then(setCols).catch((e) => setError(String(e)));
  }, [connId, database, schema, table]);
  useEffect(() => {
    if (gen === "ddl" && ddl === null) db.ddl(connId, database, schema, table).then(setDdl).catch((e) => setDdl("-- " + String(e)));
  }, [gen, ddl, connId, database, schema, table]);

  const ref = qualified && schema ? ident(kind, schema) + "." + ident(kind, table) : kind === "mysql" && qualified ? ident(kind, database) + "." + ident(kind, table) : ident(kind, table);
  const sql = useMemo(() => {
    if (gen === "ddl") return ddl ?? "-- đang tải…";
    if (!cols) return "-- đang đọc cột…";
    return genSql(kind, ref, cols, gen, n);
  }, [gen, ddl, cols, kind, ref, n]);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal sqlgen" onMouseDown={(e) => e.stopPropagation()}>
        <h2>SQL Generator · {table}</h2>
        <div className="sqlgen-body">
          <aside className="db-type-list">
            {ITEMS.map((it) => (
              <button key={it.id} type="button" className={"db-type" + (gen === it.id ? " active" : "")} onClick={() => (setGen(it.id), setCopied(false))}>
                {it.label}
              </button>
            ))}
          </aside>
          <div className="sqlgen-main">
            <div className="row sqlgen-opts">
              {(kind === "postgres" || kind === "oracle" || kind === "mysql") && gen !== "ddl" && (
                <label className="check">
                  <input type="checkbox" checked={qualified} onChange={(e) => setQualified(e.target.checked)} /> Tên đầy đủ ({kind === "mysql" ? "database" : "schema"}.bảng)
                </label>
              )}
              {gen === "selectN" && (
                <label className="check">
                  N = <input type="number" min={1} value={n} onChange={(e) => setN(Math.max(1, Number(e.target.value) || 1))} style={{ width: 90 }} />
                </label>
              )}
            </div>
            {error && <div className="alert small">{error}</div>}
            <CodeEditor className="sqlgen-code" lang="sql" value={sql} onChange={() => {}} readOnly />
          </div>
        </div>
        <div className="modal-actions">
          <span className="muted small">{cols ? cols.length + " cột" : ""}</span>
          <span className="spacer" />
          <button onClick={() => (navigator.clipboard.writeText(sql), setCopied(true))}>{copied ? "Đã chép ✓" : "Chép"}</button>
          <button className="primary" onClick={() => (onOpenTab(sql + "\n"), onClose())}>
            Mở trong tab SQL
          </button>
          <button onClick={onClose}>Đóng</button>
        </div>
      </div>
    </div>
  );
}
