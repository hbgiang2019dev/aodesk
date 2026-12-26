import { useEffect, useState, useRef, useMemo } from "react";
import { confirmDialog } from "../../ui/Confirm";
import { openMenu } from "../../ui/ContextMenu";
import { ask } from "../../ui/Prompt";
import { Cell, cellText, ColumnInfo, db, DbKind, ident, literal, ResultSet, tableRef, toCsv, toInserts, toJson } from "./dbApi";
import ResultGrid, { GridEdit } from "./ResultGrid";
import StructureView from "./StructureView";
import Icon from "../../ui/Icon";
import CodeEditor from "../api-client/CodeEditor";
import { exportResult } from "./export";

interface Props {
  connId: string;
  kind: DbKind;
  database: string;
  schema: string;
  table: string;
  isView: boolean;
}

const emptyEdit = (): GridEdit => ({ changes: new Map(), deleted: new Set() });

/** One table: data (paged, filtered, sorted, editable when it has a primary key), structure, DDL. */
export default function TableView({ connId, kind, database, schema, table, isView }: Props) {
  const [sub, setSub] = useState<"data" | "structure" | "ddl">("data");
  const [cols, setCols] = useState<ColumnInfo[]>([]);
  const [rawRs, setRs] = useState<ResultSet | null>(null);
  const [rowIds, setRowIds] = useState<string[] | null>(null);
  const [saved, setSaved] = useState("");
  const [selRows, setSelRows] = useState<number[]>([]);
  /** New rows typed directly in the grid (appended after the loaded ones). */
  const [added, setAdded] = useState(0);
  const [focus, setFocus] = useState<{ r: number; c: number; n: number } | null>(null);
  const [lastSql, setLastSql] = useState("");
  const loadToken = useRef(0);
  const [colsReady, setColsReady] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [where, setWhere] = useState("");
  const [applied, setApplied] = useState("");
  const [sort, setSort] = useState<{ col: string; desc: boolean } | null>(null);
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(200);
  const [edit, setEdit] = useState<GridEdit>(emptyEdit);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ddl, setDdl] = useState("");
  const [adding, setAdding] = useState<Record<string, string> | null>(null);
  const ref = tableRef(kind, schema, table);
  // Empty table: still show its columns (some drivers return none without rows).
  const rs: ResultSet | null =
    rawRs && !rawRs.error && !rawRs.columns.length && cols.length ? { ...rawRs, columns: cols.map((c) => c.name), types: cols.map((c) => c.dataType) } : rawRs;
  const pk = cols.filter((c) => c.primary).map((c) => c.name);
  // No primary key: PostgreSQL ctid / SQLite rowid / Oracle ROWID identify the row instead.
  const rowIdKind = !isView && pk.length === 0 && cols.length > 0 && (kind === "postgres" || kind === "sqlite" || kind === "oracle");
  const byPk = !isView && pk.length > 0 && !!rs && pk.every((k) => rs.columns.includes(k));
  const editable = byPk || (rowIdKind && !!rowIds && !!rs && rowIds.length === rs.rows.length);
  const base = rs?.rows.length ?? 0;
  const gridRows = useMemo(() => (rs ? (added ? rs.rows.concat(Array.from({ length: added }, () => rs.columns.map(() => null))) : rs.rows) : []), [rs, added]);
  const dirty = [...edit.changes.keys()].filter((r) => !(r >= base && edit.deleted.has(r))).length + [...edit.deleted].filter((r) => r < base).length;
  const addRow = () => {
    if (!editable || !rs) return;
    setFocus({ r: base + added, c: 0, n: Date.now() });
    setAdded((a) => a + 1);
  };
  /** Appends new rows holding these values (paste past the end, duplicate). */
  const appendRows = (lines: Cell[][], startCol = 0) => {
    if (!editable || !rs || !lines.length) return;
    const start = base + added;
    setEdit((prev) => {
      const changes = new Map(prev.changes);
      lines.forEach((line, i) => {
        const row = new Map<number, Cell>();
        line.forEach((v, j) => v !== null && startCol + j < rs.columns.length && row.set(startCol + j, v));
        if (row.size) changes.set(start + i, row);
      });
      return { ...prev, changes };
    });
    setAdded((a) => a + lines.length);
  };
  const cellNow = (r: number, c: number): Cell => {
    const ch = edit.changes.get(r);
    return ch && ch.has(c) ? ch.get(c)! : gridRows[r]?.[c] ?? null;
  };
  /** Columns filled by the database (sequence, identity, auto increment): left out when duplicating. */
  const autoCol = (name: string) => {
    const c = cols.find((x) => x.name === name);
    return !!c && (/nextval|identity|auto_increment|autoincrement/i.test((c.default ?? "") + " " + c.extra) || (kind === "sqlite" && c.primary && /int/i.test(c.dataType)));
  };
  const duplicateRows = (rowsSel: number[]) =>
    appendRows(rowsSel.map((r) => rs!.columns.map((name, c) => (autoCol(name) ? null : cellNow(r, c)))));
  const setColumn = async (rowsSel: number[], c: number) => {
    const v = await ask({ title: `Đặt giá trị cho ${rs!.columns[c]}`, label: `${rowsSel.length} dòng · gõ NULL để đặt NULL`, okText: "Đặt" });
    if (v === null || v === undefined) return;
    const val: Cell = v === "NULL" ? null : v;
    setEdit((prev) => {
      const changes = new Map(prev.changes);
      for (const r of rowsSel) {
        const row = new Map(changes.get(r) ?? []);
        if (r < base && (val === rs!.rows[r][c] || (val !== null && rs!.rows[r][c] !== null && cellText(val) === cellText(rs!.rows[r][c])))) row.delete(c);
        else row.set(c, val);
        row.size ? changes.set(r, row) : changes.delete(r);
      }
      return { ...prev, changes };
    });
  };
  const toggleRowsDeleted = (rowsSel: number[]) => {
    const deleted = new Set(edit.deleted);
    const all = rowsSel.every((r) => deleted.has(r));
    rowsSel.forEach((r) => (all ? deleted.delete(r) : deleted.add(r)));
    setEdit({ ...edit, deleted });
  };
  const rowMenu = (e: React.MouseEvent, rowsSel: number[]) => {
    if (!rs) return;
    const n = rowsSel.length;
    const sub: ResultSet = { ...rs, rows: rowsSel.map((r) => rs.columns.map((_, c) => cellNow(r, c))) };
    const allDel = rowsSel.every((r) => edit.deleted.has(r));
    openMenu(e, [
      { label: `Chép ${n} dòng`, hint: "Ctrl+C", onClick: () => navigator.clipboard.writeText(sub.rows.map((r) => r.map((v) => (v === null ? "" : cellText(v))).join("\t")).join("\r\n")) },
      { label: "Chép kèm tên cột", onClick: () => navigator.clipboard.writeText([rs.columns.join("\t"), ...sub.rows.map((r) => r.map((v) => (v === null ? "" : cellText(v))).join("\t"))].join("\r\n")) },
      { label: "Chép dạng INSERT", onClick: () => navigator.clipboard.writeText(toInserts(kind, ref, sub)) },
      { label: "Chép dạng JSON", onClick: () => navigator.clipboard.writeText(toJson(sub)) },
      ...(editable
        ? [
            { label: `Nhân bản ${n} dòng (thành dòng mới)`, hint: "Ctrl+D", separator: true, onClick: () => duplicateRows(rowsSel) },
            { label: "Thêm dòng trống", hint: "Alt+Insert", onClick: addRow },
            {
              label: `Đặt giá trị cột cho ${n} dòng`,
              children: rs.columns.map((name, c) => ({ label: name, hint: cols.find((x) => x.name === name)?.dataType, onClick: () => void setColumn(rowsSel, c) })),
            },
            { label: allDel ? `Bỏ đánh dấu xoá ${n} dòng` : `Xoá ${n} dòng`, hint: "Ctrl+Del", separator: true, danger: !allDel, onClick: () => toggleRowsDeleted(rowsSel) },
          ]
        : []),
    ]);
  };
  const revert = () => {
    setEdit(emptyEdit());
    setAdded(0);
  };
  /** Ctrl+S: updates go straight away; deleting rows still asks first. */
  const saveNow = (e: GridEdit = edit) => {
    const sqls = changeSql(e);
    if (!sqls.length) return;
    runChanges(sqls, `Lưu ${sqls.length} thay đổi?`, e.deleted.size > 0);
  };

  const [colsVer, setColsVer] = useState(0);
  useEffect(() => {
    db.columns(connId, database, schema, table)
      .then(setCols)
      .catch((e) => setError(String(e)))
      .finally(() => setColsReady(true));
  }, [connId, database, schema, table, colsVer]);
  // Structure changed: data and DDL are stale too.
  useEffect(() => {
    if (colsVer) setDdl("");
  }, [colsVer]);

  const load = async () => {
    const token = ++loadToken.current;
    setBusy(true);
    setError("");
    const w = applied.trim() ? " WHERE " + applied : "";
    const pkNow = cols.filter((c) => c.primary).length > 0;
    const useRowId = !isView && !pkNow && cols.length > 0 && (kind === "postgres" || kind === "sqlite" || kind === "oracle");
    const from = useRowId
      ? kind === "postgres"
        ? `ctid::text AS aodesk_rowid, * FROM ${ref}`
        : kind === "sqlite"
          ? `rowid AS aodesk_rowid, * FROM ${ref}`
          : `ROWIDTOCHAR(t.ROWID) AS aodesk_rowid, t.* FROM ${ref} t`
      : `* FROM ${ref}`;
    const o = sort ? ` ORDER BY ${ident(kind, sort.col)}${sort.desc ? " DESC" : ""}` : "";
    try {
      const [data, count] = await Promise.all([
        db
          .query(
            connId,
            database,
            kind === "oracle" ? `SELECT ${from}${w}${o} OFFSET ${page * size} ROWS FETCH NEXT ${size} ROWS ONLY` : `SELECT ${from}${w}${o} LIMIT ${size} OFFSET ${page * size}`,
            size,
          )
          .then(async (r) =>
            // Oracle before 12c has no OFFSET … FETCH: ROWNUM paging instead.
            kind === "oracle" && /ORA-00933|ORA-00923/.test(r[0]?.error ?? "")
              ? db.query(connId, database, `SELECT * FROM (SELECT a.*, ROWNUM aodesk_rn FROM (SELECT ${from}${w}${o}) a WHERE ROWNUM <= ${(page + 1) * size}) WHERE aodesk_rn > ${page * size}`, size)
              : r,
          ),
        db.query(connId, database, `SELECT COUNT(*) FROM ${ref}${w}`, 1).catch(() => null),
      ]);
      if (token !== loadToken.current) return;
      setLastSql(data[0]?.sql ?? "");
      if (data[0]?.error) throw new Error(data[0].error);
      const res = data[0];
      // Hide the helper columns (row id, Oracle ROWNUM paging) from the grid.
      const ridAt = res.columns.findIndex((c) => c.toLowerCase() === "aodesk_rowid");
      const rnAt = res.columns.findIndex((c) => c.toLowerCase() === "aodesk_rn");
      const drop = new Set([ridAt, rnAt].filter((i) => i >= 0));
      setRowIds(ridAt >= 0 ? res.rows.map((r) => String(r[ridAt])) : null);
      setRs(drop.size ? { ...res, columns: res.columns.filter((_, i) => !drop.has(i)), types: res.types.filter((_, i) => !drop.has(i)), rows: res.rows.map((r) => r.filter((_, i) => !drop.has(i))) } : res);
      const n = count?.[0]?.rows?.[0]?.[0];
      setTotal(n === undefined || n === null ? null : Number(n));
      setEdit(emptyEdit());
      setAdded(0);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      if (token === loadToken.current) setBusy(false);
    }
  };
  /** Stops waiting for the current load (the server finishes the query on its own). */
  const stopLoad = () => {
    loadToken.current++;
    setBusy(false);
  };
  const markDeleted = () => {
    if (!selRows.length) return;
    const deleted = new Set(edit.deleted);
    const all = selRows.every((r) => deleted.has(r));
    selRows.forEach((r) => (all ? deleted.delete(r) : deleted.add(r)));
    setEdit({ ...edit, deleted });
  };
  useEffect(() => {
    // Wait for the columns: they decide primary key vs row-id editing.
    if (sub === "data" && colsReady) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applied, sort, page, size, sub, colsReady]);
  useEffect(() => {
    if (sub === "ddl") db.ddl(connId, database, schema, table).then(setDdl).catch((e) => setDdl("-- " + String(e)));
  }, [sub, connId, database, schema, table]);

  const rowIdWhere = (r: number) => {
    const id = rowIds![r];
    return kind === "postgres" ? `ctid = '${id}'::tid` : kind === "sqlite" ? `rowid = ${Number(id)}` : `ROWID = CHARTOROWID('${id.replace(/'/g, "")}')`;
  };
  const keyWhere = (row: Cell[]) =>
    !byPk && rowIds && rs ? rowIdWhere(rs.rows.indexOf(row)) : pk
      .map((k) => {
        const v = row[rs!.columns.indexOf(k)];
        return v === null ? `${ident(kind, k)} IS NULL` : `${ident(kind, k)} = ${literal(kind, v)}`;
      })
      .join(" AND ");

  const changeSql = (e: GridEdit = edit): string[] => {
    const edit = e;
    if (!rs) return [];
    const out: string[] = [];
    const base = rs.rows.length;
    for (const r of edit.deleted) if (r < base) out.push(`DELETE FROM ${ref} WHERE ${keyWhere(rs.rows[r])};`);
    for (const [r, ch] of edit.changes) {
      if (edit.deleted.has(r)) continue;
      if (r >= base) {
        // New row: only the typed columns, the rest take their defaults.
        const cs = [...ch].sort((a, b) => a[0] - b[0]);
        out.push(`INSERT INTO ${ref} (${cs.map(([c]) => ident(kind, rs.columns[c])).join(", ")}) VALUES (${cs.map(([, v]) => literal(kind, v)).join(", ")});`);
        continue;
      }
      const sets = [...ch].map(([c, v]) => `${ident(kind, rs.columns[c])} = ${literal(kind, v)}`).join(", ");
      out.push(`UPDATE ${ref} SET ${sets} WHERE ${keyWhere(rs.rows[r])};`);
    }
    return out;
  };

  const runChanges = async (sqls: string[], title: string, ask = true) => {
    if (!sqls.length) return;
    const ok = !ask || await confirmDialog({
      title,
      message:
        sqls.slice(0, 30).join("\n") + (sqls.length > 30 ? `\n… và ${sqls.length - 30} câu nữa` : "") + "\n\nChạy trong một transaction: lỗi một câu thì huỷ tất cả.",
      okText: "Chạy",
    });
    if (!ok) return;
    try {
      const res = await db.query(connId, database, sqls.join("\n"), 1, true);
      const bad = res.find((r) => r.error);
      if (bad) throw new Error(bad.error + "\n" + bad.sql);
      await load();
      setSaved(`Đã lưu ${sqls.length} câu ✓`);
      window.setTimeout(() => setSaved(""), 2500);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  };

  const insertRow = async () => {
    if (!adding) return;
    const entries = Object.entries(adding).filter(([, v]) => v !== "");
    const sql = entries.length
      ? `INSERT INTO ${ref} (${entries.map(([k]) => ident(kind, k)).join(", ")}) VALUES (${entries.map(([, v]) => literal(kind, v)).join(", ")});`
      : kind === "mysql"
        ? `INSERT INTO ${ref} () VALUES ();`
        : `INSERT INTO ${ref} DEFAULT VALUES;`;
    setAdding(null);
    await runChanges([sql], "Thêm dòng?");
  };

  const pages = total === null ? null : Math.max(1, Math.ceil(total / size));

  return (
    <div
      className="db-table"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (editable) saveNow();
        } else if (e.altKey && e.key === "Insert") {
          e.preventDefault();
          addRow();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d" && editable && selRows.length) {
          e.preventDefault();
          duplicateRows(selRows);
        }
      }}
    >
      {sub === "data" && <div className="db-toolbar">
        {(
          <>
            <input
              className="db-where mono"
              value={where}
              onChange={(e) => setWhere(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (setPage(0), setApplied(where))}
              placeholder="WHERE …  (vd: id > 100 AND status = 'active'), Enter để lọc"
            />
            <button onClick={load} disabled={busy} title="Tải lại">
              ⟳
            </button>
          </>
        )}
      </div>}
      <div className="db-subtabs">
          <div className="segmented db-seg">
            {(["data", "structure", "ddl"] as const).map((s) => (
              <button key={s} className={sub === s ? "active" : ""} onClick={() => setSub(s)}>
                {s === "data" ? "Dữ liệu" : s === "structure" ? "Cấu trúc" : "DDL"}
              </button>
            ))}
          </div>
        </div>
      {error && (
        <div className="alert small" onClick={() => setError("")}>
          {error}
        </div>
      )}
      {sub === "data" && (
        <>
          <div className="db-grid-area">
            {rs && (
              <ResultGrid
                columns={rs.columns}
                // Declared types (varchar(255), numeric(10,2)…) are more useful than the driver's.
                types={rs.columns.map((n, i) => cols.find((c) => c.name === n)?.dataType ?? rs.types[i])}
                keys={pk}
                onSave={saveNow}
                onSelectRows={setSelRows}
                rows={gridRows}
                added={added}
                focus={focus}
                onAppendRows={editable ? (lines, startCol) => appendRows(lines, startCol) : undefined}
                rowMenu={rowMenu}
                edit={editable ? edit : undefined}
                onEdit={setEdit}
                onSort={(c) => (setPage(0), setSort((s) => (s?.col === c ? (s.desc ? null : { col: c, desc: true }) : { col: c, desc: false })))}
                sort={sort}
                offset={page * size}
              />
            )}
          </div>
          <div className="db-status">
            <div className="db-actions">
              <button className="icon-btn" title="Thêm dòng (Alt+Insert)" disabled={!editable} onClick={addRow}>
                <Icon name="plus" size={15} />
              </button>
              <button className="icon-btn" title={`Xoá ${selRows.length || ""} dòng đang chọn (Ctrl+Del)`} disabled={!editable || !selRows.length} onClick={markDeleted}>
                <span className="glyph">−</span>
              </button>
              <button className="icon-btn" title="Nhân bản các dòng đang chọn thành dòng mới (Ctrl+D)" disabled={!editable || !selRows.length} onClick={() => duplicateRows(selRows)}>
                <Icon name="copy" size={14} />
              </button>
              <button className="icon-btn ok" title={"Lưu thay đổi (Ctrl+S)" + (dirty ? ` · ${dirty}` : "")} disabled={!editable || !dirty} onClick={() => saveNow()}>
                <Icon name="check" size={15} />
                {dirty > 0 && <span className="db-dirty">{dirty}</span>}
              </button>
              <button className="icon-btn" title="Bỏ các thay đổi" disabled={!dirty && !added} onClick={revert}>
                <Icon name="x" size={15} />
              </button>
              <span className="db-actions-sep" />
              <button className="icon-btn" title="Tải lại" disabled={busy} onClick={() => load()}>
                <Icon name="refresh" size={14} />
              </button>
              <button className="icon-btn danger" title="Dừng tải" disabled={!busy} onClick={stopLoad}>
                <Icon name="stop" size={13} />
              </button>
            </div>
            {saved ? (
              <span className="ok-msg small">{saved}</span>
            ) : !editable ? (
              <span className="muted small">{isView ? "View: chỉ xem" : rowIdKind ? "Đang tải…" : "Không có khoá chính: chỉ xem"}</span>
            ) : null}
            <span className="db-last-sql mono" title={lastSql} onDoubleClick={() => lastSql && navigator.clipboard.writeText(lastSql)}>
              {lastSql}
            </span>
            {rs && <button onClick={() => exportResult(table, (f) => (f === "csv" ? toCsv(rs) : f === "json" ? toJson(rs) : toInserts(kind, ref, rs)))}>Xuất…</button>}
            <span className="muted">{total !== null ? `${total.toLocaleString("vi-VN")} dòng` : ""}</span>
            <button disabled={page === 0} onClick={() => setPage(page - 1)}>
              ‹
            </button>
            <span className="muted">
              Trang {page + 1}
              {pages ? "/" + pages : ""}
            </span>
            <button disabled={pages !== null ? page + 1 >= pages : (rs?.rows.length ?? 0) < size} onClick={() => setPage(page + 1)}>
              ›
            </button>
            <select value={size} onChange={(e) => (setPage(0), setSize(Number(e.target.value)))}>
              {[100, 200, 500, 1000, 5000].map((n) => (
                <option key={n} value={n}>
                  {n}/trang
                </option>
              ))}
            </select>
          </div>
        </>
      )}
      {sub === "structure" && (
        <StructureView connId={connId} kind={kind} database={database} refName={ref} cols={cols} readOnly={isView} onChanged={() => setColsVer((v) => v + 1)} />
      )}
      {sub === "ddl" && <CodeEditor className="db-ddl" lang="sql" value={ddl} onChange={() => {}} readOnly />}
      {adding && (
        <div className="modal-backdrop" onMouseDown={() => setAdding(null)}>
          <form className="modal db-add" onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => (e.preventDefault(), insertRow())}>
            <h2>Thêm dòng vào {table}</h2>
            <div className="db-add-fields">
              {cols.map((c) => (
                <label key={c.name} className="field">
                  <span>
                    {c.name}{" "}
                    <span className="muted">
                      {c.dataType}
                      {c.primary ? " · PK" : ""}
                      {c.extra ? " · " + c.extra : ""}
                    </span>
                  </span>
                  <input
                    value={adding[c.name] ?? ""}
                    onChange={(e) => setAdding({ ...adding, [c.name]: e.target.value })}
                    placeholder={c.default ? "mặc định: " + c.default : c.nullable ? "trống = NULL / mặc định" : "bắt buộc"}
                  />
                </label>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setAdding(null)}>
                Huỷ
              </button>
              <button className="primary" type="submit">
                Thêm
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
