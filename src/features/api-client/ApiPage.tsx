import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Icon from "../../ui/Icon";
import { confirmDialog } from "../../ui/Confirm";
import { open as openFile, save } from "@tauri-apps/plugin-dialog";
import { api } from "../../lib/api";
import { runScript, ScriptOutcome, ScriptRequest, TestResult } from "./scripts";
import { exportEnvironment, exportPostman, importPostman } from "./postman";
import { addHistory, clearHistory, HISTORY_EVENT, HistoryEntry, loadHistory, removeHistory } from "./history";
import CookiesDialog from "./CookiesDialog";
import RunnerDialog from "./RunnerDialog";
import { OPEN_REQUEST_EVENT } from "../../app/CommandPalette";
import CodeDialog from "./CodeDialog";
import WsPanel from "./WsPanel";
import {
  ApiRequest,
  apiStore,
  KV,
  fromCurl,
  http,
  HttpResponse,
  newRequest,
  newWorkspace,
  paramsFromUrl,
  prepare,
  toCurl,
  uid,
  unresolved,
  urlWithParams,
  variablesOf,
  Workspace,
} from "./apiClient";
import { startPointerDrag } from "../../lib/drag";
import { openMenu } from "../../ui/ContextMenu";
import { closeTabItems } from "../../ui/tabMenu";
import { ask } from "../../ui/Prompt";
import WorkspaceDialog from "./WorkspaceDialog";
import CollapsibleSide, { SideCollapseButton } from "../../ui/CollapsibleSide";
import RequestEditor from "./RequestEditor";
import ResponseView from "./ResponseView";

export interface RunState {
  loading: boolean;
  response?: HttpResponse;
  error?: string;
  /** Results of pm.test(...) and console output of the scripts. */
  tests?: TestResult[];
  logs?: string[];
  scriptError?: string;
}

const WS_KEY = "aotun.api.workspace";
const COLLAPSED_KEY = "aotun.api.collapsed";
const tabsKey = (wsId: string) => `aotun.api.tabs.${wsId}`;

const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const within = (p: string, folder: string) => p === folder || p.startsWith(folder + "/");
const reparent = (p: string, from: string, to: string) => (within(p, from) ? to + p.slice(from.length) : p);

interface FolderNode {
  path: string;
  name: string;
  children: FolderNode[];
  requests: ApiRequest[];
}

function buildTree(ws: Workspace): FolderNode {
  const root: FolderNode = { path: "", name: "", children: [], requests: [] };
  const nodes = new Map<string, FolderNode>([["", root]]);
  const ensure = (path: string): FolderNode => {
    const found = nodes.get(path);
    if (found) return found;
    const node: FolderNode = { path, name: path.split("/").pop()!, children: [], requests: [] };
    ensure(parentOf(path)).children.push(node);
    nodes.set(path, node);
    return node;
  };
  ws.folders.forEach(ensure);
  ws.requests.forEach((r) => ensure(r.folder).requests.push(r));
  const sort = (n: FolderNode) => {
    n.children.sort((a, b) => a.name.localeCompare(b.name));
    n.children.forEach(sort);
  };
  sort(root);
  return root;
}

const countRequests = (n: FolderNode): number => n.requests.length + n.children.reduce((a, c) => a + countRequests(c), 0);

async function askName(title: string, initial = "", label = "Tên") {
  const name = (await ask({ title, label, initial }))?.trim();
  return name || null;
}

export function MethodBadge({ method }: { method: string }) {
  return <span className={"method m-" + method.toLowerCase()}>{method === "DELETE" ? "DEL" : method === "OPTIONS" ? "OPT" : method}</span>;
}

export default function ApiPage() {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [wsId, setWsId] = useState<string>(() => localStorage.getItem(WS_KEY) ?? "");
  const [tabs, setTabs] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [runs, setRuns] = useState<Record<string, RunState>>({});
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]")));
  const [search, setSearch] = useState("");
  const [showWs, setShowWs] = useState(false);
  const [error, setError] = useState("");
  const [split, setSplit] = useState(0.5);
  const [sideView, setSideView] = useState<"tree" | "history">("tree");
  const [showCookies, setShowCookies] = useState(false);
  /** Runner open for this folder ("" = whole workspace). */
  const [runnerFolder, setRunnerFolder] = useState<string | null>(null);
  const [codeFor, setCodeFor] = useState<ApiRequest | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(""), 5000);
    return () => window.clearTimeout(t);
  }, [notice]);
  const [historyTick, setHistoryTick] = useState(0);
  useEffect(() => {
    const on = () => setHistoryTick((n) => n + 1);
    window.addEventListener(HISTORY_EVENT, on);
    return () => window.removeEventListener(HISTORY_EVENT, on);
  }, []);
  const saveTimer = useRef<number>(undefined);
  const mainRef = useRef<HTMLDivElement>(null);

  // ---- Load / save ----
  useEffect(() => {
    apiStore
      .load()
      .then((list) => {
        if (list.length === 0) list = [newWorkspace("Workspace của tôi")];
        setWorkspaces(list);
      })
      .catch((e) => setError(String(e)));
  }, []);

  const persist = useCallback((list: Workspace[]) => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => apiStore.save(list).catch((e) => setError("Không lưu được: " + e)), 400);
  }, []);

  const setAll = useCallback(
    (fn: (list: Workspace[]) => Workspace[]) =>
      setWorkspaces((cur) => {
        if (!cur) return cur;
        const next = fn(cur);
        persist(next);
        return next;
      }),
    [persist],
  );

  const ws = workspaces?.find((w) => w.id === wsId) ?? workspaces?.[0];

  const updateWs = useCallback(
    (fn: (w: Workspace) => Workspace) => setAll((list) => list.map((w) => (w.id === ws?.id ? fn(w) : w))),
    [setAll, ws?.id],
  );

  // Open tabs are remembered per workspace.
  useEffect(() => {
    if (!ws) return;
    localStorage.setItem(WS_KEY, ws.id);
    const saved: { tabs: string[]; active: string | null } = JSON.parse(localStorage.getItem(tabsKey(ws.id)) ?? '{"tabs":[],"active":null}');
    const exists = (id: string) => ws.requests.some((r) => r.id === id);
    setTabs(saved.tabs.filter(exists));
    setActiveId(saved.active && exists(saved.active) ? saved.active : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws?.id, workspaces === null]);

  useEffect(() => {
    if (ws) localStorage.setItem(tabsKey(ws.id), JSON.stringify({ tabs, active: activeId }));
  }, [ws, tabs, activeId]);

  const tree = useMemo(() => (ws ? buildTree(ws) : null), [ws]);

  // Command palette: open a request, switching workspace first if needed.
  const pendingOpen = useRef<string | null>(null);
  const openReqRef = useRef<(id: string) => void>(() => {});
  useEffect(() => {
    const on = (e: Event) => {
      const { wsId: w, reqId } = (e as CustomEvent<{ wsId: string; reqId: string }>).detail;
      if (w === ws?.id) openReqRef.current(reqId);
      else {
        pendingOpen.current = reqId;
        setWsId(w);
      }
    };
    window.addEventListener(OPEN_REQUEST_EVENT, on);
    return () => window.removeEventListener(OPEN_REQUEST_EVENT, on);
  });
  useEffect(() => {
    const id = pendingOpen.current;
    if (!id || !ws?.requests.some((r) => r.id === id)) return;
    pendingOpen.current = null;
    // After this workspace's saved tabs were restored.
    const t = window.setTimeout(() => openReqRef.current(id), 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws?.id]);


  if (!workspaces || !ws || !tree) {
    return <div className="api-page">{error ? <div className="alert">{error}</div> : <div className="side-empty">Đang tải…</div>}</div>;
  }

  const active = ws.requests.find((r) => r.id === activeId) ?? null;

  // ---- Request operations ----
  const openReq = (id: string) => {
    setTabs((t) => (t.includes(id) ? t : [...t, id]));
    setActiveId(id);
  };

  openReqRef.current = openReq;

  const closeTab = (id: string) => {
    const i = tabs.indexOf(id);
    const next = tabs.filter((t) => t !== id);
    setTabs(next);
    if (activeId === id) setActiveId(next[Math.min(i, next.length - 1)] ?? null);
  };

  const updateReq = (id: string, patch: Partial<ApiRequest>) =>
    updateWs((w) => ({ ...w, requests: w.requests.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));

  const addRequest = (req: ApiRequest) => {
    updateWs((w) => ({ ...w, requests: [...w.requests, req] }));
    if (req.folder) setCollapsed((c) => new Set([...c].filter((p) => !within(req.folder, p))));
    openReq(req.id);
  };

  const createRequest = async (folder: string) => {
    const name = await askName("Request mới", "Request mới");
    if (name) addRequest(newRequest(folder, name));
  };

  const importCurl = async (folder: string) => {
    const cmd = await ask({ title: "Import từ cURL", label: "Dán lệnh curl (Copy as cURL từ trình duyệt)", okText: "Import" });
    if (!cmd?.trim()) return;
    try {
      addRequest(fromCurl(cmd, folder));
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
  };

  const duplicateReq = (r: ApiRequest) => addRequest({ ...structuredClone(r), id: uid(), name: r.name + " copy" });

  const renameReq = async (r: ApiRequest) => {
    const name = await askName("Đổi tên request", r.name);
    if (name) updateReq(r.id, { name });
  };

  const deleteReq = async (r: ApiRequest) => {
    if (!(await confirmDialog({ title: `Xoá request "${r.name}"?`, danger: true }))) return;
    updateWs((w) => ({ ...w, requests: w.requests.filter((x) => x.id !== r.id) }));
    closeTab(r.id);
  };

  // ---- Folder operations ----
  const toggle = (path: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      return next;
    });

  const newFolder = async (parent: string) => {
    const name = await askName(parent ? `Thư mục con trong "${parent}"` : "Thư mục mới", "", "Tên thư mục");
    if (!name) return;
    if (/[/\\]/.test(name)) return setError("Tên thư mục không được chứa / hoặc \\");
    updateWs((w) => ({ ...w, folders: [...new Set([...w.folders, joinPath(parent, name)])] }));
    if (parent && collapsed.has(parent)) toggle(parent);
  };

  const moveFolder = (from: string, to: string) => {
    if (from === to) return;
    if (within(to, from)) return setError("Không thể chuyển thư mục vào chính nó");
    const all = new Set([...ws.folders, ...ws.requests.map((r) => r.folder)]);
    if ([...all].some((f) => within(f, to))) return setError(`Thư mục "${to}" đã tồn tại`);
    updateWs((w) => ({
      ...w,
      folders: [...new Set(w.folders.map((f) => reparent(f, from, to)).concat(to))],
      requests: w.requests.map((r) => ({ ...r, folder: reparent(r.folder, from, to) })),
    }));
  };

  const renameFolder = async (node: FolderNode) => {
    const name = await askName("Đổi tên thư mục", node.name, "Tên thư mục");
    if (name && name !== node.name) moveFolder(node.path, joinPath(parentOf(node.path), name));
  };

  const deleteFolder = async (node: FolderNode) => {
    const n = countRequests(node);
    const title = `Xoá thư mục "${node.path}"?`;
    if (!(await confirmDialog({ title, message: n ? `${n} request bên trong cũng bị xoá.` : undefined, danger: true }))) return;
    const removed = ws.requests.filter((r) => within(r.folder, node.path)).map((r) => r.id);
    updateWs((w) => ({
      ...w,
      folders: w.folders.filter((f) => !within(f, node.path)),
      requests: w.requests.filter((r) => !within(r.folder, node.path)),
    }));
    setTabs((t) => t.filter((id) => !removed.includes(id)));
    if (activeId && removed.includes(activeId)) setActiveId(null);
  };

  const dragRequest = (e: React.PointerEvent, r: ApiRequest) =>
    startPointerDrag(e, {
      label: `${r.method} ${r.name}`,
      selector: "[data-api-folder]",
      accept: (el) => (el.dataset.apiFolder !== r.folder ? el.dataset.apiFolder! : null),
      onDrop: (folder) => {
        // Keep the (possibly emptied) source folder visible.
        updateWs((w) => ({
          ...w,
          folders: [...new Set([...w.folders, ...(r.folder ? [r.folder] : [])])],
          requests: w.requests.map((x) => (x.id === r.id ? { ...x, folder } : x)),
        }));
      },
    });

  const dragFolder = (e: React.PointerEvent, node: FolderNode) =>
    startPointerDrag(e, {
      label: node.name,
      selector: "[data-api-folder]",
      accept: (el) => {
        const target = el.dataset.apiFolder!;
        return within(target, node.path) || target === parentOf(node.path) ? null : target;
      },
      onDrop: (target) => moveFolder(node.path, joinPath(target, node.name)),
    });

  // ---- Workspace operations ----
  const createWorkspace = async () => {
    const name = await askName("Workspace mới");
    if (!name) return;
    const w = newWorkspace(name);
    setAll((list) => [...list, w]);
    setWsId(w.id);
  };

  const renameWorkspace = async () => {
    const name = await askName("Đổi tên workspace", ws.name);
    if (name) updateWs((w) => ({ ...w, name }));
  };

  const deleteWorkspace = async () => {
    if (workspaces.length <= 1) return setError("Phải còn ít nhất một workspace");
    const message = `Gồm ${ws.requests.length} request và ${ws.envs.length} environment.`;
    if (!(await confirmDialog({ title: `Xoá workspace "${ws.name}"?`, message, danger: true }))) return;
    const rest = workspaces.filter((w) => w.id !== ws.id);
    setAll(() => rest);
    localStorage.removeItem(tabsKey(ws.id));
    setWsId(rest[0].id);
  };

  // ---- Sending ----
  /** Proxy URL for the workspace; a SOCKS tunnel is started when it isn't running. */
  const proxyUrl = async (w: Workspace): Promise<string | null> => {
    const p = w.proxy?.trim();
    if (!p) return null;
    if (!p.startsWith("tunnel:")) return p;
    const id = p.slice("tunnel:".length);
    const t = (await api.listTunnels()).find((x) => x.id === id);
    if (!t) throw new Error("Tunnel dùng làm proxy của workspace không còn: chọn lại trong Biến & environment → Kết nối");
    const st = (await api.tunnelStatuses())[id];
    if (st?.state !== "running") {
      await api.startTunnel(id);
      for (let i = 0; i < 40 && (await api.tunnelStatuses())[id]?.state === "connecting"; i++) await new Promise((r) => setTimeout(r, 250));
    }
    const host = !t.bindHost || t.bindHost === "0.0.0.0" ? "127.0.0.1" : t.bindHost;
    return `socks5h://${host}:${t.bindPort}`;
  };

  /** Keeps variables set by scripts (pm.environment.set…) in the workspace. */
  const applyVarChanges = (w: Workspace, changes: ScriptOutcome["changes"]): Workspace => {
    if (!changes.length) return w;
    const write = (list: KV[], key: string, value: string | null) =>
      value === null
        ? list.filter((v) => v.key !== key)
        : list.some((v) => v.key === key)
          ? list.map((v) => (v.key === key ? { ...v, value, enabled: true } : v))
          : [...list, { key, value, enabled: true }];
    let next = w;
    for (const c of changes) {
      const env = next.envs.find((e) => e.id === next.activeEnv);
      if (c.scope === "environment" && env) next = { ...next, envs: next.envs.map((e) => (e === env ? { ...e, vars: write(e.vars, c.key, c.value) } : e)) };
      else next = { ...next, vars: write(next.vars, c.key, c.value) };
    }
    return next;
  };

  /**
   * Runs one request with its scripts, starting from workspace state `wsIn`. Returns the result and
   * the workspace with the scripts' variable changes (the runner chains them from one request to the next).
   */
  const execute = async (r: ApiRequest, wsIn: Workspace): Promise<{ run: RunState; ws: Workspace }> => {
    const logs: string[] = [];
    const tests: TestResult[] = [];
    const scriptErrors: string[] = [];
    const enabledMap = (list: KV[]) => new Map(list.filter((v) => v.enabled && v.key.trim()).map((v) => [v.key.trim(), v.value]));
    const envMap = enabledMap(wsIn.envs.find((e) => e.id === wsIn.activeEnv)?.vars ?? []);
    const collMap = enabledMap(wsIn.vars);
    const local = new Map<string, string>();
    const sreq: ScriptRequest = { method: r.method, url: r.url, headers: [], body: r.body };
    let wsNow = wsIn;
    const conn = async () => ({ cookieJar: wsIn.cookies === false ? null : wsIn.id, proxy: await proxyUrl(wsNow) });
    let subId = 0;
    // pm.sendRequest: variables are already resolved by the script API.
    const sendRequest = async (q: ScriptRequest) =>
      http.send(`__pm_send_${subId++ % 4}`, { method: q.method || "GET", url: q.url, headers: q.headers, body: q.body ? { kind: "text", text: q.body } : { kind: "none" } }, r, await conn());
    const runAll = async (codes: (string | undefined)[], label: string, response?: HttpResponse) => {
      for (const code of codes) {
        if (!code?.trim()) continue;
        const o = await runScript(code, { env: envMap, collection: collMap, local, request: sreq, response, sendRequest });
        logs.push(...o.logs);
        tests.push(...o.tests);
        if (o.error) scriptErrors.push(`${label}: ${o.error}`);
        if (o.changes.length) {
          wsNow = applyVarChanges(wsNow, o.changes);
          const ch = o.changes;
          updateWs((w) => applyVarChanges(w, ch));
        }
      }
    };
    await runAll([wsIn.preScript, r.preScript], "Script trước khi gửi");
    // Variables set with pm.variables.set apply to this send only: they override everything.
    const localKv: KV[] = [...local].map(([key, value]) => ({ key, value, enabled: true }));
    const forSend: Workspace = localKv.length
      ? wsNow.activeEnv
        ? { ...wsNow, envs: wsNow.envs.map((e) => (e.id === wsNow.activeEnv ? { ...e, vars: [...e.vars, ...localKv] } : e)) }
        : { ...wsNow, vars: [...wsNow.vars, ...localKv] }
      : wsNow;
    const p = prepare({ ...r, method: (sreq.method.toUpperCase() as ApiRequest["method"]) || r.method, url: sreq.url, body: sreq.body }, forSend);
    for (const [k, v] of sreq.headers) {
      const i = p.headers.findIndex(([h]) => h.toLowerCase() === k.toLowerCase());
      if (i >= 0) p.headers[i] = [k, v];
      else p.headers.push([k, v]);
    }
    const entry: HistoryEntry = { id: uid(), at: Date.now(), reqId: r.id, name: r.name, method: p.method, url: p.url, request: structuredClone(r) };
    const finish = (run: RunState) => {
      const full: RunState = { ...run, tests, logs, scriptError: scriptErrors.join("\n") || undefined };
      const pass = tests.filter((t) => t.pass).length;
      addHistory(wsIn.id, { ...entry, status: run.response?.status, timeMs: run.response?.timeMs, error: run.error, tests: tests.length ? { pass, fail: tests.length - pass } : undefined });
      return { run: full, ws: wsNow };
    };
    if (!p.url) return finish({ loading: false, error: "Chưa nhập URL" });
    try {
      const response = await http.send(r.id, p, r, await conn());
      await runAll([wsIn.testScript, r.testScript], "Script test", response);
      return finish({ loading: false, response });
    } catch (e) {
      return finish({ loading: false, error: String(e instanceof Error ? e.message : e) });
    }
  };

  const send = async (r: ApiRequest) => {
    setRuns((s) => ({ ...s, [r.id]: { ...s[r.id], loading: true, error: undefined } }));
    const { run } = await execute(r, ws);
    setRuns((s) => ({ ...s, [r.id]: run }));
  };

  /** Opens a request from the history: the original when it still exists, else a copy. */
  const openHistory = (h: HistoryEntry) => {
    if (ws.requests.some((r) => r.id === h.reqId)) openReq(h.reqId);
    else addRequest({ ...structuredClone(h.request), id: uid(), name: h.name + " (lịch sử)" });
  };

  // ---- Postman ----
  const importFromPostman = async () => {
    const picked = await openFile({ multiple: true, title: "Chọn file collection / environment của Postman", filters: [{ name: "Postman JSON", extensions: ["json"] }] });
    const files = !picked ? [] : Array.isArray(picked) ? picked : [picked];
    const done: string[] = [];
    for (const f of files) {
      try {
        const res = importPostman(await api.readText(f));
        if (res.kind === "collection") {
          setAll((list) => [...list, res.workspace]);
          setWsId(res.workspace.id);
          done.push(`workspace "${res.workspace.name}" (${res.requests} request)`);
        } else {
          updateWs((w) => ({ ...w, envs: [...w.envs, res.env], activeEnv: w.activeEnv ?? res.env.id }));
          done.push(`environment "${res.env.name}"`);
        }
      } catch (e) {
        setError(`${f}: ${e instanceof Error ? e.message : e}`);
      }
    }
    if (done.length) setNotice("Đã import " + done.join(", "));
  };

  const exportToPostman = async () => {
    const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, "_");
    const path = await save({ title: "Export sang Postman (collection v2.1)", defaultPath: `${safe(ws.name)}.postman_collection.json`, filters: [{ name: "Postman collection", extensions: ["json"] }] });
    if (!path) return;
    try {
      await api.writeText(path, exportPostman(ws));
      const dir = path.slice(0, Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")) + 1);
      for (const env of ws.envs) await api.writeText(`${dir}${safe(ws.name)} - ${safe(env.name)}.postman_environment.json`, exportEnvironment(env));
      setNotice(`Đã export collection${ws.envs.length ? ` và ${ws.envs.length} environment` : ""} vào ${dir}`);
    } catch (e) {
      setError(String(e));
    }
  };

  const copyCurl = (r: ApiRequest) => navigator.clipboard.writeText(toCurl(prepare(r, ws)));

  const saveBody = async (r: ApiRequest) => {
    const path = await save({ title: "Lưu response", defaultPath: r.name.replace(/[\\/:*?"<>|]/g, "_") });
    if (path) await http.saveBody(r.id, path).catch((e) => setError(String(e)));
  };

  const requestMenu = (e: React.MouseEvent, r: ApiRequest) =>
    openMenu(e, [
      { label: "Mở", onClick: () => openReq(r.id) },
      { label: "Gửi", onClick: () => send(r) },
      { label: "Đổi tên", onClick: () => renameReq(r), separator: true },
      { label: "Nhân bản", onClick: () => duplicateReq(r) },
      { label: "Copy dạng cURL", onClick: () => copyCurl(r) },
      { label: "Xem code (curl, fetch, Python…)", onClick: () => setCodeFor(r) },
      { label: "Xoá", onClick: () => deleteReq(r), danger: true, separator: true },
    ]);

  const folderMenu = (e: React.MouseEvent, node: FolderNode) =>
    openMenu(e, [
      { label: "Request mới", onClick: () => createRequest(node.path) },
      { label: "Import cURL vào đây", onClick: () => importCurl(node.path) },
      { label: "Thư mục con", onClick: () => newFolder(node.path) },
      { label: "Chạy cả thư mục (Runner)…", onClick: () => setRunnerFolder(node.path) },
      { label: "Đổi tên", onClick: () => renameFolder(node), separator: true },
      { label: "Xoá thư mục", onClick: () => deleteFolder(node), danger: true },
    ]);

  // ---- Tree rendering ----
  const requestRow = (r: ApiRequest, depth: number, showFolder = false) => (
    <div
      key={r.id}
      className={"tree-row api-req" + (r.id === activeId ? " selected" : "")}
      style={{ paddingLeft: 8 + depth * 14 }}
      onClick={() => openReq(r.id)}
      onPointerDown={(e) => e.button === 0 && dragRequest(e, r)}
      onContextMenu={(e) => requestMenu(e, r)}
      title={r.url}
    >
      <MethodBadge method={r.method} />
      <span className="api-req-name">
        {r.name}
        {showFolder && r.folder && <span className="muted"> · {r.folder}</span>}
      </span>
      {runs[r.id]?.loading && <span className="spinner" />}
    </div>
  );

  const folderView = (node: FolderNode, depth: number) => {
    const open = !collapsed.has(node.path);
    return (
      <div key={node.path}>
        <div
          className="tree-row folder-row"
          data-api-folder={node.path}
          style={{ paddingLeft: 4 + depth * 14 }}
          onClick={() => toggle(node.path)}
          onPointerDown={(e) => e.button === 0 && dragFolder(e, node)}
          onContextMenu={(e) => folderMenu(e, node)}
        >
          <Icon name={open ? "chevronDown" : "chevronRight"} size={13} className="chevron" />
          <Icon name={open ? "folderOpen" : "folder"} size={15} className="folder-icon" />
          <span className="folder-name">{node.name}</span>
          <span className="folder-count">{countRequests(node)}</span>
          <div className="session-btns" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
            <button className="icon-btn" title="Request mới" onClick={() => createRequest(node.path)}><Icon name="plus" size={13} /></button>
            <button className="icon-btn" title="Thêm…" onClick={(e) => folderMenu(e, node)}><Icon name="more" size={13} /></button>
          </div>
        </div>
        {open && (
          <>
            {node.children.map((c) => folderView(c, depth + 1))}
            {node.requests.map((r) => requestRow(r, depth + 1))}
          </>
        )}
      </div>
    );
  };

  const q = search.trim().toLowerCase();
  const hits = q ? ws.requests.filter((r) => `${r.name} ${r.method} ${r.url} ${r.folder}`.toLowerCase().includes(q)) : [];

  const vars = variablesOf(ws);
  const activeEnv = ws.envs.find((e) => e.id === ws.activeEnv);

  const startSplit = (e: React.PointerEvent) => {
    e.preventDefault();
    const box = mainRef.current!.getBoundingClientRect();
    const move = (ev: PointerEvent) => setSplit(Math.min(0.85, Math.max(0.15, (ev.clientY - box.top) / box.height)));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div className="api-page">
      <CollapsibleSide id="api" className="api-side" defaultWidth={280} label={"API · " + ws.name}>
        <div className="api-ws">
          <SideCollapseButton className="api-side-toggle" />
          <select value={ws.id} onChange={(e) => setWsId(e.target.value)} title="Workspace">
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          <button
            title="Quản lý workspace"
            onClick={(e) =>
              openMenu(e, [
                { label: "Workspace mới", onClick: createWorkspace },
                { label: "Đổi tên workspace", onClick: renameWorkspace },
                { label: "Biến, environment, header, auth, script, proxy…", onClick: () => setShowWs(true) },
                { label: "Cookie đã lưu…", onClick: () => setShowCookies(true) },
                { label: "Chạy cả collection (Runner)…", onClick: () => setRunnerFolder(""), separator: true },
                { label: "Import từ Postman (collection / environment)…", onClick: importFromPostman, separator: true },
                { label: "Export sang Postman…", onClick: exportToPostman },
                { label: "Xoá workspace", onClick: deleteWorkspace, danger: true, separator: true },
              ])
            }
          ><Icon name="more" size={15} /></button>
        </div>
        <div className="sessions-actions">
          <button className="primary" onClick={() => createRequest("")}><Icon name="plus" size={14} /> Request</button>
          <button onClick={() => newFolder("")}><Icon name="folderPlus" size={14} /> Thư mục</button>
          <button onClick={() => importCurl("")} title="Import từ lệnh cURL">
            cURL
          </button>
        </div>
        <div className="segmented api-side-switch">
          <button className={sideView === "tree" ? "active" : ""} onClick={() => setSideView("tree")}>Collection</button>
          <button className={sideView === "history" ? "active" : ""} onClick={() => setSideView("history")}>Lịch sử</button>
        </div>
        {sideView === "history" ? (
          <HistoryList key={historyTick} wsId={ws.id} onOpen={openHistory} exists={(id) => ws.requests.some((r) => r.id === id)} />
        ) : (
        <>
        <div className="search-box">
          <Icon name="search" size={14} />
          <input className="search" placeholder="Tìm request…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="session-list" data-api-folder="">
          {q ? (
            <>
              {hits.map((r) => requestRow(r, 0, true))}
              {hits.length === 0 && <div className="side-empty">Không tìm thấy.</div>}
            </>
          ) : (
            <>
              {tree.children.map((c) => folderView(c, 0))}
              {tree.requests.map((r) => requestRow(r, 0))}
              {ws.requests.length === 0 && ws.folders.length === 0 && (
                <div className="side-empty">Chưa có request. Bấm + Request hoặc import từ cURL.</div>
              )}
            </>
          )}
        </div>
        </>
        )}
      </CollapsibleSide>

      <div className="api-main">
        <div className="api-topbar">
          <div className="tabbar api-tabs">
            {tabs.map((id) => {
              const r = ws.requests.find((x) => x.id === id);
              if (!r) return null;
              return (
                <div
                  key={id}
                  className={"tab" + (id === activeId ? " active" : "")}
                  onClick={() => setActiveId(id)}
                  onAuxClick={(e) => e.button === 1 && closeTab(id)}
                  onContextMenu={(e) =>
                    openMenu(
                      e,
                      closeTabItems(tabs, id, (ids) => {
                        const next = tabs.filter((t) => !ids.includes(t));
                        setTabs(next);
                        if (activeId && ids.includes(activeId)) setActiveId(ids.includes(id) ? next[Math.min(tabs.indexOf(id), next.length - 1)] ?? null : id);
                      }),
                    )
                  }
                  title={r.url}
                >
                  <MethodBadge method={r.method} />
                  <span className="tab-title">{r.name}</span>
                  <button
                    className="tab-close"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(id);
                    }}
                  ><Icon name="x" size={12} strokeWidth={2.2} /></button>
                </div>
              );
            })}
          </div>
          <div className="api-env">
            <select
              value={ws.activeEnv ?? ""}
              onChange={(e) => updateWs((w) => ({ ...w, activeEnv: e.target.value || null }))}
              title="Environment đang dùng"
            >
              <option value="">Không có environment</option>
              {ws.envs.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
            {ws.proxy?.trim() && <span className="api-proxy-pill" title={"Gửi qua proxy: " + ws.proxy}>proxy</span>}
            <button title="Cookie đã lưu của workspace" onClick={() => setShowCookies(true)}><Icon name="cookie" size={15} /></button>
            <button title="Biến & environment" onClick={() => setShowWs(true)}><Icon name="settings" size={15} /></button>
          </div>
        </div>

        {notice && (
          <div className="ok-msg api-notice" onClick={() => setNotice("")}>
            <Icon name="check" size={14} /> {notice}
          </div>
        )}
        {error && (
          <div className="alert api-alert" onClick={() => setError("")} title="Bấm để ẩn">
            {error}
          </div>
        )}

        {active ? (
          <div className="api-work" ref={mainRef}>
            <div className="api-req-pane" style={{ flex: `${split} 1 0` }}>
              <RequestEditor
                key={active.id}
                req={active}
                vars={vars}
                missing={unresolved(
                  [active.url, ...active.headers.map((h) => h.key + h.value), active.body, ...active.form.map((f) => f.value)].join(" "),
                  vars,
                )}
                running={!!runs[active.id]?.loading}
                onChange={(patch) => {
                  // Keep URL query and the params table in sync.
                  if (patch.url !== undefined && patch.params === undefined) patch.params = paramsFromUrl(patch.url, active.params);
                  else if (patch.params !== undefined && patch.url === undefined) patch.url = urlWithParams(active.url, patch.params);
                  updateReq(active.id, patch);
                }}
                onSend={() => (/^wss?:\/\//i.test(active.url.trim()) ? setNotice("Request WebSocket: dùng nút Kết nối / Gửi tin ở khung bên phải") : send(active))}
                onCancel={() => http.cancel(active.id)}
                onCopyCurl={() => copyCurl(active)}
                onShowCode={() => setCodeFor(active)}
                onPasteCurl={(cmd) => {
                  try {
                    const { id: _id, name: _name, folder: _folder, ...parsed } = fromCurl(cmd, active.folder);
                    updateReq(active.id, parsed);
                    setNotice("Đã điền request từ lệnh cURL");
                  } catch (e) {
                    setError(String(e instanceof Error ? e.message : e));
                  }
                }}
              />
            </div>
            <div className="api-gutter" onPointerDown={startSplit} />
            <div className="api-res-pane" style={{ flex: `${1 - split} 1 0` }}>
              {/^wss?:\/\//i.test(active.url.trim()) ? (
                <WsPanel req={active} ws={ws} onChange={(patch) => updateReq(active.id, patch)} />
              ) : (
                <ResponseView run={runs[active.id]} onSave={() => saveBody(active)} />
              )}
            </div>
          </div>
        ) : (
          <div className="welcome">
            <div>
              <h2>API client</h2>
              <p className="muted">
                Workspace <b>{ws.name}</b> · Environment <b>{activeEnv?.name ?? "không có"}</b> · {vars.size} biến
              </p>
              <div className="toolbar" style={{ justifyContent: "center" }}>
                <button className="primary" onClick={() => createRequest("")}><Icon name="plus" size={14} /> Request mới</button>
                <button onClick={() => importCurl("")}>Import cURL</button>
                <button onClick={importFromPostman}>Import Postman</button>
                <button onClick={() => setShowWs(true)}>Biến & environment</button>
              </div>
            </div>
          </div>
        )}
      </div>

      {runnerFolder !== null && (
        <RunnerDialog
          ws={ws}
          folder={runnerFolder}
          execute={execute}
          onResult={(id, run) => setRuns((s) => ({ ...s, [id]: run }))}
          onOpen={(id) => {
            setRunnerFolder(null);
            openReq(id);
          }}
          onClose={() => setRunnerFolder(null)}
        />
      )}
      {codeFor && <CodeDialog req={codeFor} ws={ws} onClose={() => setCodeFor(null)} />}
      {showCookies && <CookiesDialog wsId={ws.id} wsName={ws.name} onClose={() => setShowCookies(false)} />}
      {showWs && <WorkspaceDialog ws={ws} onChange={(next) => updateWs(() => next)} onClose={() => setShowWs(false)} />}
    </div>
  );
}

function ago(t: number) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "vừa xong";
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`;
  return new Date(t).toLocaleDateString("vi-VN");
}

/** Requests sent from this workspace, newest first. */
function HistoryList({ wsId, onOpen, exists }: { wsId: string; onOpen: (h: HistoryEntry) => void; exists: (reqId: string) => boolean }) {
  const [q, setQ] = useState("");
  const list = loadHistory(wsId).filter((h) => !q || (h.url + " " + h.name).toLowerCase().includes(q.toLowerCase()));
  const statusCls = (h: HistoryEntry) => (h.error ? "bad" : !h.status ? "" : h.status < 300 ? "ok" : h.status < 400 ? "warn" : "bad");
  return (
    <>
      <div className="search-box">
        <Icon name="search" size={14} />
        <input className="search" placeholder="Tìm trong lịch sử…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="session-list api-history">
        {list.map((h) => (
          <div
            key={h.id}
            className="api-hist-row"
            title={`${h.method} ${h.url}\n${new Date(h.at).toLocaleString("vi-VN")}${h.error ? "\n" + h.error : ""}${exists(h.reqId) ? "" : "\n(request gốc đã xoá: mở sẽ tạo bản sao)"}`}
            onClick={() => onOpen(h)}
            onContextMenu={(e) =>
              openMenu(e, [
                { label: "Mở", onClick: () => onOpen(h) },
                { label: "Copy URL", onClick: () => navigator.clipboard.writeText(h.url) },
                { label: "Xoá khỏi lịch sử", onClick: () => removeHistory(wsId, h.id), danger: true, separator: true },
              ])
            }
          >
            <div className="api-hist-line">
              <MethodBadge method={h.method} />
              <span className="api-hist-url">{h.url.replace(/^https?:\/\//, "")}</span>
            </div>
            <div className="api-hist-meta">
              <span className={"api-hist-status " + statusCls(h)}>{h.error ? "lỗi" : h.status ?? "—"}</span>
              {h.timeMs !== undefined && <span>{h.timeMs} ms</span>}
              {h.tests && <span className={h.tests.fail ? "bad" : "ok"}>test {h.tests.pass}/{h.tests.pass + h.tests.fail}</span>}
              <span className="spacer" />
              <span>{ago(h.at)}</span>
            </div>
          </div>
        ))}
        {list.length === 0 && <div className="side-empty">{q ? "Không tìm thấy." : "Chưa gửi request nào."}</div>}
      </div>
      {list.length > 0 && !q && (
        <button className="link-btn api-hist-clear" onClick={() => clearHistory(wsId)}>
          Xoá toàn bộ lịch sử
        </button>
      )}
    </>
  );
}
