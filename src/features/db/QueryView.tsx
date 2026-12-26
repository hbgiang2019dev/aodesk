import { useEffect, useMemo, useRef, useState } from "react";
import CodeEditor from "../api-client/CodeEditor";
import { confirmDialog } from "../../ui/Confirm";
import { db, DbKind, ResultSet, toCsv, toInserts, toJson } from "./dbApi";
import ResultGrid from "./ResultGrid";
import { sqlCompletion } from "./sqlComplete";
import { exportResult } from "./export";

interface Props {
  connId: string;
  kind: DbKind;
  database: string;
  databases: string[];
  sql: string;
  /** PostgreSQL search_path for this tab ("" = server default). */
  schema?: string;
  onChange: (p: { sql?: string; database?: string; schema?: string }) => void;
}

/** UPDATE / DELETE without WHERE: asked before running. */
function risky(sql: string): string | null {
  for (const s of sql.split(";")) {
    const t = s.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").trim().toLowerCase();
    if (/^(update|delete)\b/.test(t) && !/\bwhere\b/.test(t)) return s.trim().slice(0, 200);
    if (/^(drop|truncate)\b/.test(t)) return s.trim().slice(0, 200);
  }
  return null;
}

/** SQL editor tab: Ctrl+Enter runs (the selection when there is one), one result tab per statement. */
export default function QueryView({ connId, kind, database, databases, sql, schema = "", onChange }: Props) {
  const [schemas, setSchemas] = useState<string[]>([]);
  useEffect(() => {
    if (kind !== "postgres") return;
    let live = true;
    db.schemas(connId, database).then((l) => live && setSchemas(l)).catch(() => live && setSchemas([]));
    return () => {
      live = false;
    };
  }, [connId, kind, database]);
  const [results, setResults] = useState<ResultSet[]>([]);
  const [shown, setShown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(1000);
  const [split, setSplit] = useState(40);
  const box = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const dbRef = useRef(database);
  dbRef.current = database;
  // Cache of tables/columns lives as long as the tab.
  const complete = useMemo(() => sqlCompletion(connId, kind, () => dbRef.current), [connId, kind]);

  const run = async (all = false) => {
    const ta = box.current?.querySelector("textarea");
    const sel = !all && ta && ta.selectionEnd > ta.selectionStart ? sql.slice(ta.selectionStart, ta.selectionEnd) : sql;
    if (!sel.trim() || busy) return;
    const r = risky(sel);
    if (r && !(await confirmDialog({ title: "Câu lệnh nguy hiểm", message: r + "\n\nCâu này thay đổi hoặc xoá dữ liệu của cả bảng. Vẫn chạy?", danger: true, okText: "Chạy" }))) return;
    setBusy(true);
    setError("");
    try {
      const res = await db.query(connId, database, sel, limit, false, kind === "postgres" ? schema : undefined);
      setResults(res);
      const firstErr = res.findIndex((x) => x.error);
      const lastRows = [...res].reverse().findIndex((x) => x.columns.length);
      setShown(firstErr >= 0 ? firstErr : lastRows >= 0 ? res.length - 1 - lastRows : res.length - 1);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        runRef.current(e.shiftKey);
      } else if (e.key === "F5") {
        e.preventDefault();
        runRef.current(true);
      }
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, []);

  const cur = results[shown];
  const dragSplit = (e: React.MouseEvent) => {
    const r = area.current?.getBoundingClientRect();
    if (!r) return;
    const move = (ev: MouseEvent) => setSplit(Math.min(85, Math.max(15, ((ev.clientY - r.top) / r.height) * 100)));
    const up = () => (window.removeEventListener("mousemove", move), window.removeEventListener("mouseup", up));
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    e.preventDefault();
  };

  return (
    <div className="db-query" ref={area}>
      <div className="db-toolbar">
        <button className="primary" onClick={() => run()} disabled={busy} title="Chạy câu đang chọn, hoặc cả tab (Ctrl+Enter)">
          {busy ? "Đang chạy…" : "▶ Chạy"}
        </button>
        <button onClick={() => run(true)} disabled={busy} title="Chạy cả tab (F5 / Ctrl+Shift+Enter)">
          Chạy tất cả
        </button>
        {kind !== "sqlite" && (
          <select value={database} onChange={(e) => onChange({ database: e.target.value })} title="Database">
            {!databases.includes(database) && <option value={database}>{database || "(mặc định)"}</option>}
            {databases.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        )}
        {kind === "postgres" && (
          <select value={schema} onChange={(e) => onChange({ schema: e.target.value })} title="Schema (search_path): tên bảng không ghi schema sẽ tìm ở đây trước">
            <option value="">schema: mặc định</option>
            {schema && !schemas.includes(schema) && <option value={schema}>{schema}</option>}
            {schemas.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        )}
        <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} title="Số dòng tối đa mỗi kết quả">
          {[100, 1000, 10000, 100000].map((n) => (
            <option key={n} value={n}>
              tối đa {n.toLocaleString("vi-VN")} dòng
            </option>
          ))}
        </select>
        <span className="spacer" />
        <span className="muted small">Ctrl+Enter: chạy đoạn chọn · F5: chạy hết</span>
      </div>
      <div ref={box} style={{ flex: `0 0 ${split}%`, minHeight: 0, display: "flex" }}>
        <CodeEditor className="db-sql" lang="sql" value={sql} onChange={(v) => onChange({ sql: v })} placeholder="SELECT * FROM ...;  (Ctrl+Space: gợi ý)" complete={complete} />
      </div>
      <div className="db-split" onMouseDown={dragSplit} />
      <div className="db-results">
        {error && <div className="alert small">{error}</div>}
        {results.length > 1 && (
          <div className="db-result-tabs">
            {results.map((r, i) => (
              <button key={i} className={(i === shown ? "active " : "") + (r.error ? "err" : "")} onClick={() => setShown(i)} title={r.sql}>
                {r.error ? "✗ " : ""}Kết quả {i + 1}
              </button>
            ))}
          </div>
        )}
        {cur &&
          (cur.error ? (
            <div className="alert small db-err">
              <b>Lỗi:</b> {cur.error}
              <pre className="mono">{cur.sql}</pre>
            </div>
          ) : cur.columns.length ? (
            <div className="db-grid-area">
              <ResultGrid columns={cur.columns} types={cur.types} rows={cur.rows} />
            </div>
          ) : (
            <div className="ok-msg">
              Xong · {cur.affected ?? 0} dòng bị ảnh hưởng · {cur.timeMs} ms
            </div>
          ))}
        {cur && !cur.error && (
          <div className="db-status">
            <span className="muted">
              {cur.columns.length ? `${cur.rows.length.toLocaleString("vi-VN")} dòng${cur.truncated ? " (đã cắt bớt, tăng giới hạn để xem thêm)" : ""}` : ""} · {cur.timeMs} ms
            </span>
            <span className="spacer" />
            {cur.columns.length > 0 && (
              <button onClick={() => exportResult("query", (f) => (f === "csv" ? toCsv(cur) : f === "json" ? toJson(cur) : toInserts(kind, "table_name", cur)))}>Xuất…</button>
            )}
          </div>
        )}
        {!cur && !error && <div className="side-empty">Viết SQL rồi bấm Chạy (Ctrl+Enter).</div>}
      </div>
    </div>
  );
}
