import { useEffect, useMemo, useRef, useState } from "react";
import { Cell, cellText, isBinary } from "./dbApi";
import { openMenu } from "../../ui/ContextMenu";

/** Fixed row height (px) so rows can be virtualized; must match .db-grid tbody tr in CSS. */
const ROW_H = 23;
/** Header height (two lines: name + type). */
const HEAD_H = 40;

export interface GridEdit {
  /** Edited values by row index (in `rows`) then column index. */
  changes: Map<number, Map<number, Cell>>;
  deleted: Set<number>;
}

interface Props {
  columns: string[];
  types?: string[];
  /** Primary-key column names (marked in the header). */
  keys?: string[];
  rows: Cell[][];
  /** Grid is editable when given. */
  edit?: GridEdit;
  onEdit?: (e: GridEdit) => void;
  /** Header click: sort on the server (table view). Without it, sorts locally. */
  onSort?: (col: string) => void;
  sort?: { col: string; desc: boolean } | null;
  /** Row numbers start here (paging). */
  offset?: number;
  /** Ctrl+S while editing a cell: gets the edits including that cell. */
  onSave?: (e: GridEdit) => void;
  /** Row indexes (in `rows`) covered by the selection. */
  onSelectRows?: (rows: number[]) => void;
  /** The last `added` rows are new (not in the database yet). */
  added?: number;
  /** Changing `n` selects this cell and starts editing it. */
  focus?: { r: number; c: number; n: number } | null;
  /** Pasted lines that go past the last row: the table view appends them as new rows. */
  onAppendRows?: (lines: string[][], startCol: number) => void;
  /** Right-click on the row numbers: menu for these rows. */
  rowMenu?: (e: React.MouseEvent, rows: number[]) => void;
}

/** Data grid: sticky header, row numbers, sort, copy, NULL shown dimmed, inline edit when enabled. */
export default function ResultGrid({ columns, types, keys, rows, edit, onEdit, onSort, sort, offset = 0, onSave, onSelectRows, added = 0, focus, onAppendRows, rowMenu }: Props) {
  const [local, setLocal] = useState<{ col: number; desc: boolean } | null>(null);
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const [editing, setEditing] = useState<{ r: number; c: number; v: string } | null>(null);
  const [view, setView] = useState<string | null>(null);

  // Fixed column widths: guessed from the content once, then only changed by the user (drag the header edge).
  const fit = (c: number, max = 360) => {
    // Name and type are on two lines: the wider of the two (type text is smaller).
    let chars = Math.max(columns[c].length + (keys?.includes(columns[c]) ? 2 : 0) + 2, types?.[c] ? Math.min(types[c].length * 0.85, 22) : 0);
    for (let r = 0; r < Math.min(rows.length, 60); r++) chars = Math.max(chars, cellText(rows[r][c]).slice(0, 120).length);
    return Math.round(Math.min(max, Math.max(60, chars * 7.4 + 22)));
  };
  const colKey = columns.join("|") + "#" + columns.length;
  const [widths, setWidths] = useState<number[]>([]);
  const widthsFor = useRef("");
  useEffect(() => {
    // New column set (another query / table): recompute. Same columns (paging, re-run): keep the user's widths.
    if (widthsFor.current === colKey && widths.length === columns.length) return;
    widthsFor.current = colKey;
    setWidths(columns.map((_, c) => fit(c)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colKey]);
  const startResize = (e: React.PointerEvent, c: number) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX, w0 = widths[c] ?? fit(c);
    const move = (ev: PointerEvent) => setWidths((w) => w.map((v, i) => (i === c ? Math.max(40, Math.round(w0 + ev.clientX - x0)) : v)));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("col-resizing");
    };
    document.body.classList.add("col-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const fixed = widths.length === columns.length;
  const totalWidth = 44 + widths.reduce((s, w) => s + w, 0);

  const order = useMemo(() => {
    const idx = rows.map((_, i) => i);
    if (onSort || !local) return idx;
    const { col, desc } = local;
    const cmp = (a: Cell, b: Cell) =>
      a === null ? -1 : b === null ? 1 : typeof a === "number" && typeof b === "number" ? a - b : cellText(a).localeCompare(cellText(b), undefined, { numeric: true });
    return idx.sort((x, y) => (desc ? -1 : 1) * cmp(rows[x][col], rows[y][col]));
  }, [rows, local, onSort]);

  const value = (r: number, c: number): Cell => {
    const ch = edit?.changes.get(r);
    return ch && ch.has(c) ? ch.get(c)! : rows[r][c];
  };
  /** Several cell edits at once (paste, clear range) so none overwrites another. */
  const setMany = (cells: [number, number, Cell][]): GridEdit | undefined => {
    if (!edit || !onEdit) return edit;
    if (!cells.length) return edit;
    const changes = new Map(edit.changes);
    for (const [r, c, v] of cells) {
      if (isBinary(rows[r][c])) continue;
      const row = new Map(changes.get(r) ?? []);
      if (v === rows[r][c] || (v !== null && rows[r][c] !== null && cellText(v) === cellText(rows[r][c]))) row.delete(c);
      else row.set(c, v);
      if (row.size) changes.set(r, row);
      else changes.delete(r);
    }
    const next = { ...edit, changes };
    onEdit(next);
    return next;
  };
  const set = (r: number, c: number, v: Cell) => setMany([[r, c, v]]);
  const toggleDelete = (r: number) => {
    if (!edit || !onEdit) return;
    const deleted = new Set(edit.deleted);
    if (deleted.has(r)) deleted.delete(r);
    else deleted.add(r);
    onEdit({ ...edit, deleted });
  };
  const copy = (s: string) => navigator.clipboard.writeText(s).catch(() => {});

  // ---- Excel-like range selection (positions are in display order) ----
  const wrap = useRef<HTMLDivElement>(null);
  // Row virtualization: only the rows in view (plus a margin) are in the DOM.
  const [view2, setView2] = useState({ top: 0, h: 800 });
  const raf = useRef(0);
  const onScroll = () => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const el = wrap.current;
      if (el) setView2((v) => (Math.abs(v.top - el.scrollTop) < ROW_H * 4 && v.h === el.clientHeight ? v : { top: el.scrollTop, h: el.clientHeight }));
    });
  };
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setView2({ top: el.scrollTop, h: el.clientHeight }));
    ro.observe(el);
    return () => (ro.disconnect(), cancelAnimationFrame(raf.current));
  }, []);
  const OVERSCAN = 30;
  const win = {
    start: Math.max(0, Math.floor((view2.top - HEAD_H) / ROW_H) - OVERSCAN),
    end: 0,
  };
  win.end = Math.min(rows.length, Math.ceil((view2.top + view2.h) / ROW_H) + OVERSCAN);
  const [anchor, setAnchor] = useState<{ r: number; c: number } | null>(null);
  const dragging = useRef(false);
  const rowDragging = useRef(false);
  /** Mouse selections don't scroll the grid (only keyboard moves do). */
  const noScroll = useRef(false);
  /** Rows added with Ctrl+click on the row numbers (besides the range). */
  const [extra, setExtra] = useState<Set<number>>(new Set());
  const posOf = useMemo(() => {
    const p: number[] = [];
    order.forEach((r, i) => (p[r] = i));
    return p;
  }, [order]);
  const range = sel
    ? (() => {
        const a = anchor ?? sel;
        const p1 = posOf[a.r] ?? 0, p2 = posOf[sel.r] ?? 0;
        return { p0: Math.min(p1, p2), p1: Math.max(p1, p2), c0: Math.min(a.c, sel.c), c1: Math.max(a.c, sel.c) };
      })()
    : null;
  const inRange = (r: number, c: number) => extra.has(r) || (!!range && c >= range.c0 && c <= range.c1 && posOf[r] >= range.p0 && posOf[r] <= range.p1);
  const fullRows = extra.size > 0 || (!!range && range.c0 === 0 && range.c1 === columns.length - 1);
  /** Every row touched by the selection (range rows + Ctrl+clicked rows), in display order. */
  const selRowList = () => {
    const s = new Set(extra);
    if (range) for (let p = range.p0; p <= range.p1; p++) s.add(order[p]);
    return order.filter((r) => s.has(r));
  };
  const rowOn = (r: number) => extra.has(r) || (!!range && fullRows && posOf[r] >= range.p0 && posOf[r] <= range.p1);
  const cellsOf = () => {
    if (!range) return [] as [number, number][];
    const out: [number, number][] = [];
    for (let p = range.p0; p <= range.p1; p++) for (let c = range.c0; c <= range.c1; c++) out.push([order[p], c]);
    return out;
  };
  const tsvCell = (v: Cell) => {
    const s = v === null ? "" : cellText(v);
    return /[\t\n\r"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const copyRange = (header = false) => {
    if (!range) return;
    if (extra.size) {
      const lines = header ? [columns.join("\t")] : [];
      for (const r of selRowList()) lines.push(columns.map((_, c) => tsvCell(value(r, c))).join("\t"));
      return copy(lines.join("\r\n"));
    }
    const lines: string[] = [];
    if (header) lines.push(columns.slice(range.c0, range.c1 + 1).join("\t"));
    for (let p = range.p0; p <= range.p1; p++) {
      const cells: string[] = [];
      for (let c = range.c0; c <= range.c1; c++) cells.push(tsvCell(value(order[p], c)));
      lines.push(cells.join("\t"));
    }
    copy(lines.join("\r\n"));
  };
  /** Tab-separated text (Excel, Sheets) into rows of cells; quoted fields may hold tabs / newlines. */
  const parseTsv = (text: string) => {
    const out: string[][] = [[]];
    let cur = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"' && text[i + 1] === '"') (cur += '"'), i++;
        else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"' && cur === "") q = true;
      else if (ch === "\t") out[out.length - 1].push(cur), (cur = "");
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        out[out.length - 1].push(cur);
        cur = "";
        out.push([]);
      } else cur += ch;
    }
    out[out.length - 1].push(cur);
    while (out.length > 1 && out[out.length - 1].length === 1 && out[out.length - 1][0] === "") out.pop();
    return out;
  };
  const paste = async () => {
    if (!edit || !range) return;
    const text = await navigator.clipboard.readText().catch(() => "");
    if (!text) return;
    const data = parseTsv(text);
    const cells: [number, number, Cell][] = [];
    if (data.length === 1 && data[0].length === 1) {
      // One value: fill the whole selection.
      for (const [r, c] of cellsOf()) cells.push([r, c, data[0][0]]);
    } else
      data.forEach((line, i) =>
        line.forEach((v, j) => {
          const p = range.p0 + i, c = range.c0 + j;
          if (p < order.length && c < columns.length) cells.push([order[p], c, v]);
        }),
      );
    setMany(cells);
    // More lines than rows left: they become new rows (INSERT on save).
    const overflow = data.length > 1 || data[0].length > 1 ? data.slice(Math.max(0, order.length - range.p0)) : [];
    if (overflow.length && onAppendRows) onAppendRows(overflow.map((l) => l.slice(0, columns.length - range.c0)), range.c0);
  };
  const selectAll = () => {
    if (!order.length || !columns.length) return;
    noScroll.current = true;
    setExtra(new Set());
    setAnchor({ r: order[0], c: 0 });
    setSel({ r: order[order.length - 1], c: columns.length - 1 });
  };
  const startEdit = (r: number, c: number, initial?: string) => {
    const v = value(r, c);
    if (!edit || isBinary(v)) return;
    setEditing({ r, c, v: initial ?? (v === null ? "" : cellText(v)) });
  };
  const moveTo = (p: number, c: number, extend: boolean) => {
    if (extra.size) setExtra(new Set());
    const np = Math.max(0, Math.min(order.length - 1, p));
    const nc = Math.max(0, Math.min(columns.length - 1, c));
    const next = { r: order[np], c: nc };
    if (!extend) setAnchor(next);
    else if (!anchor && sel) setAnchor(sel);
    setSel(next);
  };
  const finishEdit = (commit: boolean, move?: [number, number]) => {
    if (!editing) return;
    if (commit) set(editing.r, editing.c, editing.v);
    const { r, c } = editing;
    setEditing(null);
    if (move) moveTo((posOf[r] ?? 0) + move[0], c + move[1], false);
    requestAnimationFrame(() => wrap.current?.focus());
  };
  useEffect(() => {
    const up = () => (dragging.current = false);
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);
  useEffect(() => {
    if (noScroll.current) {
      noScroll.current = false;
      return;
    }
    const el = wrap.current;
    if (!el || !sel) return;
    const p = posOf[sel.r] ?? 0;
    const top = HEAD_H + p * ROW_H;
    if (top < el.scrollTop + HEAD_H) el.scrollTop = top - HEAD_H;
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
    requestAnimationFrame(() => el.querySelector("td.sel")?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  }, [sel?.r, sel?.c]);
  useEffect(() => {
    const up = () => (rowDragging.current = false);
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);
  useEffect(() => {
    if (!focus || focus.r >= rows.length) return;
    setAnchor({ r: focus.r, c: focus.c });
    setSel({ r: focus.r, c: focus.c });
    startEdit(focus.r, focus.c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.n]);
  useEffect(() => {
    onSelectRows?.(selRowList());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range?.p0, range?.p1, order, extra]);
  const stats = (() => {
    if (!range || (range.p0 === range.p1 && range.c0 === range.c1)) return null;
    let n = 0, sum = 0, nums = 0;
    for (let p = range.p0; p <= range.p1 && n < 200000; p++)
      for (let c = range.c0; c <= range.c1; c++) {
        n++;
        const v = value(order[p], c);
        const x = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && !isNaN(Number(v)) ? Number(v) : null;
        if (x !== null) (sum += x), nums++;
      }
    return { n, rows: range.p1 - range.p0 + 1, sum, nums };
  })();
  const rowText = (r: number) => columns.map((_, c) => cellText(value(r, c))).join("\t");

  const headerClick = (i: number) => {
    if (onSort) onSort(columns[i]);
    else setLocal((s) => (s?.col === i ? (s.desc ? null : { col: i, desc: true }) : { col: i, desc: false }));
  };
  const arrow = (i: number) => {
    if (onSort) return sort?.col === columns[i] ? (sort.desc ? " ▼" : " ▲") : "";
    return local?.col === i ? (local.desc ? " ▼" : " ▲") : "";
  };

  return (
    <div
      className="db-grid-wrap"
      tabIndex={0}
      ref={wrap}
      onScroll={onScroll}
      onKeyDown={(e) => {
        if (editing) return;
        const ctrl = e.ctrlKey || e.metaKey;
        if (ctrl && e.key.toLowerCase() === "a") {
          e.preventDefault();
          return selectAll();
        }
        if (!sel) {
          if (order.length && columns.length && /^(Arrow|Home|End|Page)/.test(e.key)) (e.preventDefault(), moveTo(0, 0, false));
          return;
        }
        const p = posOf[sel.r] ?? 0;
        const page = Math.max(1, Math.floor((wrap.current?.clientHeight ?? 400) / 24) - 2);
        if (ctrl && e.key.toLowerCase() === "c") return e.preventDefault(), copyRange(e.shiftKey);
        if (ctrl && e.key.toLowerCase() === "v") return e.preventDefault(), void paste();
        if (e.key === "F2" || (e.key === "Enter" && edit && !e.shiftKey)) return e.preventDefault(), startEdit(sel.r, sel.c);
        if (e.key === "Escape") return setAnchor(sel);
        if ((e.key === "Delete" || e.key === "Backspace") && edit) {
          e.preventDefault();
          // Whole rows selected (row numbers) or Ctrl+Del: mark rows deleted; otherwise clear the cells to NULL.
          if (fullRows || ctrl) {
            const ids = selRowList();
            const deleted = new Set(edit.deleted);
            const all = ids.every((r) => deleted.has(r));
            ids.forEach((r) => (all ? deleted.delete(r) : deleted.add(r)));
            onEdit?.({ ...edit, deleted });
          } else setMany(cellsOf().map(([r, c]) => [r, c, null]));
          return;
        }
        if (e.key === "Tab") return e.preventDefault(), moveTo(p, sel.c + (e.shiftKey ? -1 : 1), false);
        const last = order.length - 1, lastC = columns.length - 1;
        const nav: Record<string, [number, number] | undefined> = {
          ArrowUp: [ctrl ? 0 : p - 1, sel.c],
          ArrowDown: [ctrl ? last : p + 1, sel.c],
          ArrowLeft: [p, ctrl ? 0 : sel.c - 1],
          ArrowRight: [p, ctrl ? lastC : sel.c + 1],
          Home: [ctrl ? 0 : p, 0],
          End: [ctrl ? last : p, lastC],
          PageUp: [p - page, sel.c],
          PageDown: [p + page, sel.c],
        };
        const to = nav[e.key];
        if (to) return e.preventDefault(), moveTo(to[0], to[1], e.shiftKey);
        // Typing starts editing with that character (like Excel).
        if (edit && !ctrl && !e.altKey && e.key.length === 1) {
          e.preventDefault();
          setAnchor(sel);
          startEdit(sel.r, sel.c, e.key);
        }
      }}
    >
      <table className={"db-grid" + (fixed ? " fixed" : "")} style={fixed ? { tableLayout: "fixed", width: totalWidth } : undefined}>
        {fixed && (
          <colgroup>
            <col style={{ width: 44 }} />
            {widths.map((w, i) => (
              <col key={i} style={{ width: w }} />
            ))}
          </colgroup>
        )}
        <thead>
          <tr>
            <th className="db-rownum" title="Chọn tất cả (Ctrl+A)" onClick={selectAll}>
              #
            </th>
            {columns.map((c, i) => (
              <th key={i} onClick={(e) => (e.ctrlKey || e.metaKey ? order.length && (setAnchor({ r: order[0], c: i }), setSel({ r: order[order.length - 1], c: i })) : headerClick(i))} title={(keys?.includes(c) ? "Khoá chính · " : "") + (types?.[i] ? c + " · " + types[i] : c)}>
                <span className="db-th">
                  {keys?.includes(c) && <span className="db-pk">🔑</span>}
                  <span className="db-th-name">{c}</span>
                  {types?.[i] && <span className="db-th-type">{types[i].toLowerCase()}</span>}
                  <span className="db-sort">{arrow(i)}</span>
                </span>
                <span
                  className="col-resize"
                  title="Kéo để đổi độ rộng · bấm đúp: vừa nội dung"
                  onPointerDown={(e) => startResize(e, i)}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => (e.stopPropagation(), setWidths((w) => w.map((v, k) => (k === i ? fit(i, 900) : v))))}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {win.start > 0 && <tr className="db-spacer" style={{ height: win.start * ROW_H }} />}
          {order.slice(win.start, win.end).map((r, i) => {
            const n = win.start + i;
            const del = edit?.deleted.has(r);
            return (
              <tr key={r} className={(del ? "deleted " : "") + (r >= rows.length - added ? "added" : "")}>
                <td
                  className={"db-rownum" + (rowOn(r) ? " on" : range && n >= range.p0 && n <= range.p1 ? " part" : "")}
                  title="Bấm: chọn dòng · kéo / Shift: nhiều dòng liền · Ctrl: thêm dòng rời"
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    wrap.current?.focus();
                    noScroll.current = true;
                    // The focus cell stays in the first visible column so the grid doesn't jump sideways.
                    const keepC = sel?.c ?? 0;
                    if (e.ctrlKey || e.metaKey) {
                      // Toggle one row on top of the current selection.
                      const cur = new Set(extra);
                      if (range && fullRows) for (let p = range.p0; p <= range.p1; p++) cur.add(order[p]);
                      cur.has(r) ? cur.delete(r) : cur.add(r);
                      setExtra(cur);
                      setAnchor({ r, c: 0 });
                      setSel({ r, c: keepC });
                      return;
                    }
                    setExtra(new Set());
                    rowDragging.current = true;
                    if (e.shiftKey && anchor) setAnchor({ r: anchor.r, c: 0 }), setSel({ r, c: columns.length - 1 });
                    else setAnchor({ r, c: columns.length - 1 }), setSel({ r, c: 0 }), (noScroll.current = true);
                  }}
                  onMouseEnter={() => {
                    if (!rowDragging.current || !anchor) return;
                    noScroll.current = true;
                    setAnchor({ r: anchor.r, c: columns.length - 1 });
                    setSel({ r, c: 0 });
                  }}
                  onContextMenu={(e) => {
                    if (!rowOn(r)) {
                      setExtra(new Set());
                      noScroll.current = true;
                      setAnchor({ r, c: columns.length - 1 });
                      setSel({ r, c: 0 });
                    }
                    rowMenu?.(e, rowOn(r) ? selRowList() : [r]);
                  }}
                >
                  {offset + n + 1}
                </td>
                {columns.map((_, c) => {
                  const v = value(r, c);
                  const changed = edit?.changes.get(r)?.has(c);
                  const isSel = sel?.r === r && sel.c === c;
                  const inR = !isSel && inRange(r, c);
                  if (editing && editing.r === r && editing.c === c)
                    return (
                      <td key={c} className="editing">
                        <input
                          autoFocus
                          value={editing.v}
                          onChange={(e) => setEditing({ ...editing, v: e.target.value })}
                          onBlur={() => (set(r, c, editing.v), setEditing(null))}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                              // Commit this cell and save everything right away.
                              e.preventDefault();
                              const next = set(r, c, editing.v);
                              setEditing(null);
                              requestAnimationFrame(() => wrap.current?.focus());
                              if (next) onSave?.(next);
                            } else if (e.key === "Enter") (e.preventDefault(), finishEdit(true, [e.shiftKey ? -1 : 1, 0]));
                            else if (e.key === "Tab") (e.preventDefault(), finishEdit(true, [0, e.shiftKey ? -1 : 1]));
                            else if (e.key === "Escape") (e.preventDefault(), finishEdit(false));
                          }}
                        />
                      </td>
                    );
                  return (
                    <td
                      key={c}
                      className={(v === null ? "null " : "") + (changed ? "changed " : "") + (isSel ? "sel " : "") + (inR ? "in-range " : "") + (typeof v === "number" ? "num" : "")}
                      onMouseDown={(e) => {
                        if (e.button !== 0) {
                          // Right-click inside the selection keeps it.
                          if (!inRange(r, c)) setAnchor({ r, c }), setSel({ r, c });
                          return;
                        }
                        if (e.shiftKey) {
                          e.preventDefault();
                          wrap.current?.focus();
                          if (!anchor && sel) setAnchor(sel);
                          setSel({ r, c });
                          return;
                        }
                        dragging.current = true;
                        noScroll.current = true;
                        if (extra.size) setExtra(new Set());
                        setAnchor({ r, c });
                        setSel({ r, c });
                      }}
                      onMouseEnter={() => dragging.current && ((noScroll.current = true), setSel({ r, c }))}
                      onDoubleClick={() => {
                        // Only edits; the full value stays available from the right-click menu.
                        if (edit && !isBinary(v)) setEditing({ r, c, v: v === null ? "" : cellText(v) });
                      }}
                      onContextMenu={(e) => {
                        const multi = !!range && (range.p0 !== range.p1 || range.c0 !== range.c1) && inRange(r, c);
                        openMenu(e, [
                          ...(multi
                            ? [
                                { label: "Chép vùng chọn", hint: "Ctrl+C", onClick: () => copyRange() },
                                { label: "Chép kèm tên cột", hint: "Ctrl+Shift+C", onClick: () => copyRange(true) },
                              ]
                            : [{ label: "Chép ô", hint: "Ctrl+C", onClick: () => copy(cellText(v)) }]),
                          { label: "Chép cả dòng", onClick: () => copy(rowText(r)) },
                          { label: "Chép tên cột", onClick: () => copy(columns[c]) },
                          { label: "Xem giá trị đầy đủ", onClick: () => setView(cellText(v)) },
                          ...(edit
                            ? [
                                { label: "Sửa ô (F2)", onClick: () => setEditing({ r, c, v: v === null ? "" : cellText(v) }), disabled: isBinary(v), separator: true },
                                { label: "Dán", hint: "Ctrl+V", onClick: () => void paste() },
                                { label: multi ? "Đặt NULL cho vùng chọn" : "Đặt NULL", hint: "Del", onClick: () => (multi ? setMany(cellsOf().map(([a, b]) => [a, b, null])) : set(r, c, null)) },
                                { label: "Bỏ thay đổi ô này", onClick: () => set(r, c, rows[r][c]), disabled: !changed },
                                ...(rowMenu && selRowList().length > 1 && inRange(r, c)
                                  ? []
                                  : [{ label: del ? "Bỏ đánh dấu xoá" : "Xoá dòng", hint: "Ctrl+Del", onClick: () => toggleDelete(r), danger: !del }]),
                              ]
                            : []),
                        ]);
                      }}
                    >
                      {cellText(v).slice(0, 300)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {win.end < order.length && <tr className="db-spacer" style={{ height: (order.length - win.end) * ROW_H }} />}
        </tbody>
      </table>
      {rows.length === 0 && <div className="side-empty">Không có dòng nào.</div>}
      {stats && (
        <div className="db-sel-info">
          {stats.rows} dòng · {stats.n} ô
          {stats.nums > 0 && (
            <>
              {" "}· Tổng: {+stats.sum.toFixed(6)} · TB: {+(stats.sum / stats.nums).toFixed(6)}
            </>
          )}
        </div>
      )}
      {view !== null && (
        <div className="modal-backdrop" onMouseDown={() => setView(null)}>
          <div className="modal db-view" onMouseDown={(e) => e.stopPropagation()}>
            <pre className="mono">{view}</pre>
            <div className="modal-actions">
              <button onClick={() => copy(view)}>Chép</button>
              <button className="primary" onClick={() => setView(null)}>Đóng</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
