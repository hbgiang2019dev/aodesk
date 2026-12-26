import { useEffect, useRef, useState } from "react";
import CollapsibleSide, { SideCollapseButton } from "../../ui/CollapsibleSide";
import Icon from "../../ui/Icon";
import { openMenu } from "../../ui/ContextMenu";
import { closeTabItems } from "../../ui/tabMenu";
import { confirmDialog } from "../../ui/Confirm";
import { db, DbConn, genSql, ident, KINDS, limitClause, SqlTemplate, TableInfo, tableRef } from "./dbApi";
import ConnDialog, { flavorOf } from "./ConnDialog";
import DbLogo from "./DbLogo";
import QueryView from "./QueryView";
import TableView from "./TableView";
import SqlGenDialog from "./SqlGenDialog";
import RedisView from "./RedisView";

interface Tab {
  id: string;
  kind: "query" | "table" | "redis";
  connId: string;
  database: string;
  schema?: string;
  table?: string;
  isView?: boolean;
  title: string;
  sql?: string;
}

type ConnState = { status: "connecting" } | { status: "open"; version: string } | { status: "error"; error: string };

const TABS_KEY = "aodesk.db.tabs";
const uid = () => Math.random().toString(36).slice(2, 10);
/** Database a new tab starts in: SQLite "main", Oracle the user's schema, else the saved default. */
const defaultDb = (c: DbConn) => (c.kind === "sqlite" ? "main" : c.kind === "oracle" ? c.user.trim().toUpperCase() : c.database);

/** Database client (MySQL, PostgreSQL, SQLite): connection tree on the left, SQL and table tabs on the right. */
export default function DbPage() {
  const [conns, setConns] = useState<DbConn[] | null>(null);
  const [state, setState] = useState<Record<string, ConnState>>({});
  const [dbs, setDbs] = useState<Record<string, string[]>>({});
  const [tables, setTables] = useState<Record<string, TableInfo[]>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<DbConn | null>(null);
  const [routines, setRoutines] = useState<Record<string, TableInfo[]>>({});
  /** Tree groups toggled away from their default (tables open, views / routines closed). */
  const [groups, setGroups] = useState<Set<string>>(new Set());
  const [genFor, setGenFor] = useState<{ c: DbConn; database: string; t: TableInfo } | null>(null);
  const [tabs, setTabs] = useState<Tab[]>(() => {
    try {
      return (JSON.parse(localStorage.getItem(TABS_KEY) ?? "[]") as Tab[]).filter((t) => t.kind !== "table");
    } catch {
      return [];
    }
  });
  const [active, setActive] = useState<string | null>(() => tabs[0]?.id ?? null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    db.load().then(setConns).catch((e) => (setConns([]), setError(String(e))));
  }, []);
  useEffect(() => {
    localStorage.setItem(TABS_KEY, JSON.stringify(tabs.filter((t) => t.kind !== "table")));
  }, [tabs]);

  const persist = (list: DbConn[]) => {
    setConns(list);
    db.save(list).catch((e) => setError(String(e)));
  };
  const connOf = (id: string) => conns?.find((c) => c.id === id);

  const connect = async (c: DbConn): Promise<boolean> => {
    const s = stateRef.current[c.id];
    if (s?.status === "open") return true;
    setState((m) => ({ ...m, [c.id]: { status: "connecting" } }));
    try {
      const version = c.kind === "redis" ? await db.redisOpen(c) : await db.open(c);
      setState((m) => ({ ...m, [c.id]: { status: "open", version } }));
      if (c.kind === "redis") {
        // nothing to list in the tree
      } else if (c.kind === "sqlite") {
        setTables((m) => ({ ...m, [c.id + "/main"]: [] }));
        loadTables(c.id, "main");
      } else loadDbs(c);
      return true;
    } catch (e) {
      setState((m) => ({ ...m, [c.id]: { status: "error", error: String(e) } }));
      return false;
    }
  };
  const loadDbs = async (c: DbConn) => {
    try {
      const list = await db.databases(c.id);
      setDbs((m) => ({ ...m, [c.id]: list }));
      const def = defaultDb(c);
      if (def && list.includes(def)) {
        setOpen((o) => new Set(o).add(c.id + "/" + def));
        loadTables(c.id, def);
      }
    } catch (e) {
      setError(String(e));
    }
  };
  const loadTables = async (connId: string, database: string) => {
    try {
      const [list, rts] = await Promise.all([db.tables(connId, database), db.routines(connId, database).catch(() => [] as TableInfo[])]);
      setTables((m) => ({ ...m, [connId + "/" + database]: list }));
      setRoutines((m) => ({ ...m, [connId + "/" + database]: rts }));
    } catch (e) {
      setError(String(e));
    }
  };
  const disconnect = async (c: DbConn) => {
    await (c.kind === "redis" ? db.redisClose(c.id) : db.close(c.id)).catch(() => {});
    setState((m) => {
      const n = { ...m };
      delete n[c.id];
      return n;
    });
    setOpen((o) => new Set([...o].filter((k) => k !== c.id && !k.startsWith(c.id + "/"))));
  };

  const toggle = (key: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const addTab = (t: Omit<Tab, "id">) => {
    const same = tabs.find(
      (x) =>
        (x.kind === "table" && t.kind === "table" && x.connId === t.connId && x.database === t.database && x.schema === t.schema && x.table === t.table) ||
        (x.kind === "redis" && t.kind === "redis" && x.connId === t.connId),
    );
    if (same) return setActive(same.id);
    const id = uid();
    setTabs((l) => [...l, { ...t, id }]);
    setActive(id);
  };
  const newQuery = async (c: DbConn, database?: string, sql = "") => {
    if (!(await connect(c))) return;
    if (c.kind === "redis") return addTab({ kind: "redis", connId: c.id, database: c.database, title: c.name });
    addTab({ kind: "query", connId: c.id, database: database ?? defaultDb(c), title: c.name + (database ? " · " + database : ""), sql });
  };
  const closeTabs = (ids: string[]) => {
    setTabs((l) => {
      const n = l.filter((t) => !ids.includes(t.id));
      if (active && ids.includes(active)) {
        const i = l.findIndex((t) => t.id === active);
        // Prefer the nearest surviving tab to the right, then to the left.
        const pick = l.slice(i + 1).find((t) => !ids.includes(t.id)) ?? [...l.slice(0, i)].reverse().find((t) => !ids.includes(t.id));
        setActive(pick?.id ?? null);
      }
      return n;
    });
  };
  const closeTab = (id: string) => {
    setTabs((l) => {
      const i = l.findIndex((t) => t.id === id);
      const n = l.filter((t) => t.id !== id);
      if (active === id) setActive(n[Math.min(i, n.length - 1)]?.id ?? null);
      return n;
    });
  };
  const patchTab = (id: string, p: Partial<Tab>) => setTabs((l) => l.map((t) => (t.id === id ? { ...t, ...p } : t)));

  const newConn = (): DbConn => ({ id: uid(), name: "", kind: "mysql", host: "", port: 3306, user: "", password: "", database: "", sshSession: null, ssl: "prefer", folder: "", color: null });

  const connMenu = (e: React.MouseEvent, c: DbConn) => {
    const s = state[c.id];
    openMenu(e, [
      { label: c.kind === "redis" ? "Mở Redis" : "Tab SQL mới", onClick: () => newQuery(c) },
      { label: s?.status === "open" ? "Làm mới" : "Kết nối", onClick: () => (s?.status === "open" ? (c.kind === "sqlite" ? loadTables(c.id, "main") : loadDbs(c)) : connect(c)) },
      { label: "Ngắt kết nối", onClick: () => disconnect(c), disabled: s?.status !== "open" },
      { label: "Sửa…", onClick: () => setEditing(c), separator: true },
      { label: "Nhân bản", onClick: () => persist([...(conns ?? []), { ...c, id: uid(), name: c.name + " copy" }]) },
      {
        label: "Xoá",
        danger: true,
        onClick: async () => {
          if (!(await confirmDialog({ title: `Xoá kết nối "${c.name}"?`, message: "Chỉ xoá kết nối đã lưu, không đụng tới dữ liệu.", danger: true }))) return;
          await disconnect(c);
          persist((conns ?? []).filter((x) => x.id !== c.id));
        },
      },
    ]);
  };

  const tableMenu = (e: React.MouseEvent, c: DbConn, database: string, t: TableInfo) => {
    const ref = tableRef(c.kind, t.schema, t.name);
    const isView = t.kind === "view";
    const colsText = async () => (await db.columns(c.id, database, t.schema, t.name)).map((x) => x.name).join(", ");
    openMenu(e, [
      { label: "Mở dữ liệu", onClick: () => openTable(c, database, t) },
      { label: "Tab SQL mới (console)", onClick: () => newQuery(c, database, `SELECT * FROM ${ref} ${limitClause(c.kind, 100)};`) },
      {
        label: "SQL Scripts",
        separator: true,
        children: [
          { label: "SQL Generator…", onClick: () => setGenFor({ c, database, t }) },
          { label: "Chép DDL", separator: true, onClick: async () => navigator.clipboard.writeText(await db.ddl(c.id, database, t.schema, t.name).catch((x) => "-- " + String(x))) },
          { label: "DDL → tab SQL", onClick: () => ddlTab(c, database, t) },
          { label: "Select tất cả dòng", separator: true, onClick: () => genTab(c, database, t, "selectAll") },
          { label: "Select N dòng đầu", onClick: () => genTab(c, database, t, "selectN") },
          { label: "Select (liệt kê cột)", onClick: () => genTab(c, database, t, "select") },
          { label: "Insert dòng vào bảng", disabled: isView, onClick: () => genTab(c, database, t, "insert") },
          { label: "Update giá trị", disabled: isView, onClick: () => genTab(c, database, t, "update") },
          { label: "Delete dòng", disabled: isView, onClick: () => genTab(c, database, t, "delete") },
          { label: "Tạo view từ bảng", onClick: () => genTab(c, database, t, "view") },
          {
            label: "Truncate…",
            separator: true,
            danger: true,
            disabled: isView,
            onClick: () => dangerous(c, database, c.kind === "sqlite" ? `DELETE FROM ${ref};` : `TRUNCATE TABLE ${ref};`, `Xoá toàn bộ dữ liệu của bảng ${t.name}?`),
          },
        ],
      },
      {
        label: "Sao chép",
        children: [
          { label: "Tên bảng", hint: t.name, onClick: () => navigator.clipboard.writeText(t.name) },
          { label: "Tên đầy đủ", hint: ref.replace(/[`"]/g, ""), onClick: () => navigator.clipboard.writeText(ref) },
          { label: "Danh sách cột", onClick: async () => navigator.clipboard.writeText(await colsText()) },
          { label: "Câu SELECT", onClick: async () => navigator.clipboard.writeText(`SELECT ${await colsText()} FROM ${ref};`) },
        ],
      },
      { label: "Làm mới", onClick: () => loadTables(c.id, database) },
      {
        label: isView ? "Xoá view…" : "Xoá bảng (DROP)…",
        separator: true,
        danger: true,
        onClick: () => dangerous(c, database, `DROP ${isView ? "VIEW" : "TABLE"} ${ref};`, `Xoá hẳn ${isView ? "view" : "bảng"} ${t.name}?`),
      },
    ]);
  };
  /** New SQL tab holding a generated statement for table `t`. */
  const genTab = async (c: DbConn, database: string, t: TableInfo, tpl: SqlTemplate) => {
    try {
      const cols = await db.columns(c.id, database, t.schema, t.name);
      newQuery(c, database, genSql(c.kind, tableRef(c.kind, t.schema, t.name), cols, tpl) + "\n");
    } catch (e) {
      setError(String(e));
    }
  };
  const ddlTab = async (c: DbConn, database: string, t: TableInfo) => {
    try {
      newQuery(c, database, (await db.ddl(c.id, database, t.schema, t.name)) + "\n");
    } catch (e) {
      setError(String(e));
    }
  };
  const dangerous = async (c: DbConn, database: string, sql: string, title: string) => {
    if (!(await confirmDialog({ title, message: sql + "\n\nKhông hoàn tác được.", danger: true, okText: "Chạy" }))) return;
    const r = await db.query(c.id, database, sql).catch((e) => [{ error: String(e) }] as { error: string }[]);
    const bad = r.find((x) => x.error);
    if (bad) setError(bad.error!);
    loadTables(c.id, database);
  };
  const openTable = (c: DbConn, database: string, t: TableInfo) =>
    addTab({ kind: "table", connId: c.id, database, schema: t.schema, table: t.name, isView: t.kind === "view", title: t.name });

  const routineTab = async (c: DbConn, database: string, r: TableInfo) => {
    try {
      newQuery(c, database, (await db.routineDdl(c.id, database, r.schema, r.name, r.kind)) + "\n");
    } catch (e) {
      setError(String(e));
    }
  };
  const routineMenu = (e: React.MouseEvent, c: DbConn, database: string, r: TableInfo) => {
    const ref = tableRef(c.kind, r.schema, r.name);
    const what = r.kind === "procedure" ? "PROCEDURE" : r.kind === "package" ? "PACKAGE" : "FUNCTION";
    openMenu(e, [
      { label: "Xem mã nguồn (tab SQL)", onClick: () => routineTab(c, database, r) },
      { label: "Chép mã nguồn", onClick: async () => navigator.clipboard.writeText(await db.routineDdl(c.id, database, r.schema, r.name, r.kind).catch((x) => "-- " + String(x))) },
      {
        label: "Tạo câu gọi",
        onClick: () => newQuery(c, database, r.kind === "procedure" ? (c.kind === "oracle" ? `BEGIN\n  ${ref}();\nEND;\n` : `CALL ${ref}();\n`) : `SELECT ${ref}()${c.kind === "oracle" ? " FROM dual" : ""};\n`),
      },
      { label: "Chép tên", onClick: () => navigator.clipboard.writeText(r.name) },
      { label: "Làm mới", onClick: () => loadTables(c.id, database) },
      { label: `Xoá ${r.kind}…`, separator: true, danger: true, onClick: () => dangerous(c, database, `DROP ${what} ${ref};`, `Xoá ${r.kind} ${r.name}?`) },
    ]);
  };

  const q = filter.trim().toLowerCase();
  const tableList = (c: DbConn, database: string) => {
    const key = c.id + "/" + database;
    const list = tables[key];
    if (!list) return <div className="db-node muted db-l2">Đang tải…</div>;
    const match = (t: TableInfo) => !q || t.name.toLowerCase().includes(q);
    const sections: { id: string; label: string; items: TableInfo[]; def: boolean }[] = [
      { id: "tables", label: "Bảng", items: list.filter((t) => t.kind !== "view" && match(t)), def: true },
      { id: "views", label: "View", items: list.filter((t) => t.kind === "view" && match(t)), def: false },
      { id: "routines", label: c.kind === "oracle" ? "Function / Procedure / Package" : "Function / Procedure", items: (routines[key] ?? []).filter(match), def: false },
    ];
    const visible = sections.filter((s) => s.items.length || (!q && s.id === "tables"));
    if (!visible.length) return <div className="db-node muted db-l2">{q ? "Không khớp" : "Trống"}</div>;
    return visible.map((s) => {
      const gk = key + "#" + s.id;
      const isOpen = q ? true : s.def !== groups.has(gk);
      return (
        <div key={s.id}>
          <div
            className="db-node db-l2 db-group"
            onClick={() =>
              setGroups((g) => {
                const n = new Set(g);
                n.has(gk) ? n.delete(gk) : n.add(gk);
                return n;
              })
            }
          >
            <span className="db-caret">{isOpen ? "▾" : "▸"}</span>
            {s.label}
            <span className="db-count">{s.items.length}</span>
          </div>
          {isOpen && (s.items.length ? (s.id === "routines" ? routineNodes(c, database, s.items) : tableNodes(c, database, s.items)) : <div className="db-node muted db-l3">Không có</div>)}
        </div>
      );
    });
  };
  const routineNodes = (c: DbConn, database: string, items: TableInfo[]) =>
    items.map((r) => (
      <div
        key={r.schema + "." + r.name + r.kind}
        className="db-node db-l3"
        onClick={() => routineTab(c, database, r)}
        onContextMenu={(e) => routineMenu(e, c, database, r)}
        title={(r.schema ? r.schema + "." : "") + r.name + " · " + r.kind}
      >
        <span className={"db-ico rt " + r.kind}>{r.kind === "procedure" ? "P" : r.kind === "package" ? "▣" : "ƒ"}</span>
        {r.schema && r.schema !== "public" && c.kind === "postgres" ? <span className="muted">{r.schema}.</span> : null}
        {r.name}
      </div>
    ));
  const tableNodes = (c: DbConn, database: string, shown: TableInfo[]) => {
    return shown.map((t) => (
      <div
        key={t.schema + "." + t.name}
        className="db-node db-l3"
        onDoubleClick={() => openTable(c, database, t)}
        onClick={() => openTable(c, database, t)}
        onContextMenu={(e) => tableMenu(e, c, database, t)}
        title={(t.schema ? t.schema + "." : "") + t.name}
      >
        <span className="db-ico">{t.kind === "view" ? "◇" : "▦"}</span>
        {t.schema && t.schema !== "public" ? <span className="muted">{t.schema}.</span> : null}
        {t.name}
      </div>
    ));
  };

  const cur = tabs.find((t) => t.id === active);
  const curConn = cur && connOf(cur.connId);

  return (
    <div className="db-page">
      <CollapsibleSide id="db" className="db-side" defaultWidth={270} label="Cơ sở dữ liệu">
        <div className="db-side-head">
          <b>Cơ sở dữ liệu</b>
          <span className="spacer" />
          <button title="Kết nối mới" onClick={() => setEditing(newConn())}>
            <Icon name="plus" size={15} />
          </button>
          <SideCollapseButton />
        </div>
        <input className="db-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Lọc bảng…" />
        <div className="db-tree">
          {conns?.length === 0 && <div className="side-empty">Chưa có kết nối. Bấm + để thêm MySQL, PostgreSQL, Oracle, SQLite hoặc Redis.</div>}
          {conns?.map((c) => {
            const s = state[c.id];
            const isOpen = open.has(c.id) && s?.status === "open";
            return (
              <div key={c.id}>
                <div
                  className={"db-node db-conn" + (s?.status === "open" ? " on" : "")}
                  onClick={async () => {
                    if (c.kind === "redis") newQuery(c);
                    else if (s?.status === "open") toggle(c.id);
                    else if (await connect(c)) setOpen((o) => new Set(o).add(c.id));
                  }}
                  onContextMenu={(e) => connMenu(e, c)}
                  title={s?.status === "open" ? s.version : s?.status === "error" ? s.error : KINDS.find((k) => k.id === c.kind)?.label}
                >
                  <span className="db-caret">{isOpen ? "▾" : "▸"}</span>
                  <span className={"db-logo" + (s?.status === "open" ? "" : " off")}>
                    <DbLogo kind={flavorOf(c)} size={16} />
                  </span>
                  <span className="grow ellipsis">{c.name}</span>
                  {c.sshSession && <span className="muted small" title="Qua SSH">ssh</span>}
                  {s?.status === "connecting" && <span className="muted small">…</span>}
                  {s?.status === "error" && <span className="db-err-dot" title={s.error}>!</span>}
                </div>
                {s?.status === "error" && open.has(c.id) === false && <div className="db-node db-l1 db-errline" title={s.error}>{s.error}</div>}
                {isOpen &&
                  c.kind !== "redis" &&
                  (c.kind === "sqlite"
                    ? tableList(c, "main")
                    : (dbs[c.id] ?? []).map((d) => {
                        const key = c.id + "/" + d;
                        return (
                          <div key={d}>
                            <div
                              className="db-node db-l1"
                              onClick={() => {
                                toggle(key);
                                if (!tables[key]) loadTables(c.id, d);
                              }}
                              onContextMenu={(e) =>
                                openMenu(e, [
                                  { label: "Tab SQL mới", onClick: () => newQuery(c, d) },
                                  { label: "Làm mới", onClick: () => loadTables(c.id, d) },
                                  { label: "Chép tên", onClick: () => navigator.clipboard.writeText(d) },
                                ])
                              }
                            >
                              <span className="db-caret">{open.has(key) ? "▾" : "▸"}</span>
                              <span className="db-ico">⛁</span>
                              {d}
                            </div>
                            {open.has(key) && tableList(c, d)}
                          </div>
                        );
                      }))}
              </div>
            );
          })}
        </div>
      </CollapsibleSide>
      <div className="db-main">
        <div className="db-tabs">
          {tabs.map((t) => (
            <div
              key={t.id}
              className={"db-tab" + (t.id === active ? " active" : "")}
              onClick={() => setActive(t.id)}
              onMouseDown={(e) => e.button === 1 && (e.preventDefault(), closeTab(t.id))}
              onContextMenu={(e) =>
                openMenu(
                  e,
                  closeTabItems(
                    tabs.map((x) => x.id),
                    t.id,
                    closeTabs,
                    { label: "Đóng các tab xem bảng", ids: tabs.filter((x) => x.kind === "table").map((x) => x.id) },
                  ),
                )
              }
              title={(connOf(t.connId)?.name ?? "") + " · " + t.database}
            >
              <span className="db-ico">{t.kind === "query" ? "⌘" : t.kind === "redis" ? "◆" : "▦"}</span>
              <span className="ellipsis">{t.title}</span>
              <button className="db-tab-x" onClick={(e) => (e.stopPropagation(), closeTab(t.id))}>
                ×
              </button>
            </div>
          ))}
          {conns && conns.length > 0 && (
            <button
              className="db-tab-add"
              title="Tab SQL mới"
              onClick={() => {
                const c = curConn ?? conns.find((x) => state[x.id]?.status === "open") ?? conns[0];
                newQuery(c, cur?.database);
              }}
            >
              +
            </button>
          )}
        </div>
        {error && (
          <div className="alert small" onClick={() => setError("")} title="Bấm để ẩn">
            {error}
          </div>
        )}
        {tabs.map((t) => {
          const c = connOf(t.connId);
          if (!c) return null;
          const s = state[c.id];
          return (
            <div key={t.id} className="db-tab-body" style={{ display: t.id === active ? "flex" : "none" }}>
              {s?.status !== "open" ? (
                <div className="side-empty">
                  {s?.status === "connecting" ? "Đang kết nối…" : s?.status === "error" ? s.error : "Chưa kết nối " + c.name}
                  {s?.status !== "connecting" && (
                    <div>
                      <button className="primary" onClick={() => connect(c)}>
                        Kết nối
                      </button>
                    </div>
                  )}
                </div>
              ) : t.kind === "redis" ? (
                <RedisView connId={c.id} />
              ) : t.kind === "query" ? (
                <QueryView connId={c.id} kind={c.kind} database={t.database} databases={dbs[c.id] ?? []} sql={t.sql ?? ""} schema={t.schema ?? ""} onChange={(p) => patchTab(t.id, p)} />
              ) : (
                <TableView connId={c.id} kind={c.kind} database={t.database} schema={t.schema ?? ""} table={t.table!} isView={!!t.isView} />
              )}
            </div>
          );
        })}
        {!cur && (
          <div className="side-empty db-welcome">
            Chọn một bảng ở bên trái, hoặc mở tab SQL mới.
            <br />
            <span className="muted">Hỗ trợ MySQL / MariaDB, PostgreSQL, Oracle, SQLite, Redis; đi qua session SSH đã lưu được.</span>
          </div>
        )}
      </div>
      {genFor && (
        <SqlGenDialog
          connId={genFor.c.id}
          kind={genFor.c.kind}
          database={genFor.database}
          schema={genFor.t.schema}
          table={genFor.t.name}
          onOpenTab={(sql) => newQuery(genFor.c, genFor.database, sql)}
          onClose={() => setGenFor(null)}
        />
      )}
      {editing && (
        <ConnDialog
          initial={editing}
          onCancel={() => setEditing(null)}
          onSave={async (c) => {
            const list = conns ?? [];
            persist(list.some((x) => x.id === c.id) ? list.map((x) => (x.id === c.id ? c : x)) : [...list, c]);
            setEditing(null);
            if (state[c.id]) await disconnect(c);
          }}
        />
      )}
    </div>
  );
}
// keep ident import used for future helpers
void ident;
