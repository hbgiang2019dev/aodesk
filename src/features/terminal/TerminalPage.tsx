import { PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { OPEN_SESSION_EVENT } from "../../app/CommandPalette";
import Icon, { IconName, Logo } from "../../ui/Icon";
import { confirmDialog } from "../../ui/Confirm";
import { api, ImportCandidate, newSession, Secrets, SessionConfig, sessionShellUrl } from "../../lib/api";
import CollapsibleSide, { SideCollapseButton } from "../../ui/CollapsibleSide";
import SessionDialog from "../sessions/SessionDialog";
import SessionTree from "../sessions/SessionTree";
import SftpPanel, { SftpPanelApi } from "../files/SftpPanel";
import LocalPanel from "../files/LocalPanel";
import TerminalView from "./TerminalView";
import { ask } from "../../ui/Prompt";
import { openMenu } from "../../ui/ContextMenu";
import { closeTabItems } from "../../ui/tabMenu";
import { getSettings, parseDelay, saveSettings, Snippet, useSettings } from "../../lib/settings";
import { multiExec } from "./multiExec";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import SnippetsDialog from "./SnippetsDialog";
import DockerPanel from "./DockerPanel";
import { lineCapture, onTermInput, waitForOutput } from "./termBus";
import { addHistory } from "./history";
import HistoryDialog from "./HistoryDialog";
import { watchTriggers } from "./triggers";
import { fill, loadMacros, Macro, newMacro, parseScript, saveMacros } from "../macros/macroScript";
import { MACRO_TERMINAL_EVENT, MacroTerminalRequest } from "../macros/runner";
import { askVars } from "../macros/askVars";
import { ConfigDialog, ImportDialog } from "../sessions/SessionImport";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { DragState, DropTarget, PaneCtx, PaneLayout } from "./PaneLayout";
import {
  addTab,
  arrange,
  emptyLayout,
  groupOfTab,
  LayoutNode,
  listGroups,
  moveTab,
  Preset,
  removeTab,
  setActive,
  setSizes,
  SplitNode,
  Zone,
} from "./layout";

export type TabStatus = "connecting" | "connected" | "closed" | "error";

export interface Tab {
  id: string;
  kind: "ssh" | "local";
  title: string;
  sessionId?: string;
  shell?: string;
  status: TabStatus;
  /** Incremented to (re)connect. */
  attempt: number;
  secrets?: Secrets;
  needPassphrase?: boolean;
  /** Last known working directory of the remote shell. */
  cwd?: string;
  /** Why the shell's folder could not be read (shown by a following SFTP panel). */
  cwdError?: string;
  /** Reconnecting automatically after a lost connection. */
  autoRetry?: boolean;
  /** When the next automatic reconnect is due (ms timestamp). */
  retryAt?: number;
  /** The last failure needs the user (wrong password, encrypted key…). */
  authFailed?: boolean;
  /** Title set by the user; not overwritten when the session is renamed. */
  customTitle?: boolean;
  /** Restored from the last run but not connected yet (needs a password): connect on R. */
  deferred?: boolean;
  /** File the terminal output is being logged to. */
  logPath?: string;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
/** A log file name for a tab: <folder>\<title>_<date>_<time>.log */
function logFileName(dir: string, title: string) {
  const d = new Date();
  const stamp = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
  const safe = title.replace(/[\\/:*?"<>|]+/g, "_").trim() || "terminal";
  return `${dir.replace(/[\\/]+$/, "")}\\${safe}_${stamp}.log`;
}

/** What is remembered of the open tabs between runs (never secrets). */
const SNAPSHOT_KEY = "aotun.terminal.snapshot";
type SavedTab = Pick<Tab, "id" | "kind" | "title" | "sessionId" | "shell" | "cwd" | "customTitle">;
interface Snapshot {
  layout: LayoutNode;
  focusId: string | null;
  tabs: SavedTab[];
}

function loadSnapshot(): Snapshot | null {
  try {
    const s = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) ?? "null");
    return s && Array.isArray(s.tabs) && s.layout ? s : null;
  } catch {
    return null;
  }
}

/** Errors that retrying with the same credentials can't fix. */
const isAuthError = (msg?: string) =>
  !!msg && /KEY_ENCRYPTED|Xác thực thất bại|private key|Chưa chọn/.test(msg);

const PRESETS: { id: Preset; icon: IconName; label: string }[] = [
  { id: "single", icon: "layoutSingle", label: "Một khung" },
  { id: "columns", icon: "layoutColumns", label: "2 cột" },
  { id: "rows", icon: "layoutRows", label: "2 hàng" },
  { id: "grid", icon: "layoutGrid", label: "Lưới 2×2" },
];

/** Finds the pane and drop zone under the pointer while dragging a tab. */
function hitTest(x: number, y: number, layout: LayoutNode): DropTarget | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  const groupEl = el?.closest<HTMLElement>("[data-group-id]");
  if (!el || !groupEl) return null;
  const groupId = groupEl.dataset.groupId!;

  if (el.closest(".tabbar")) {
    const tabId = el.closest<HTMLElement>("[data-tab-id]")?.dataset.tabId;
    const group = listGroups(layout).find((g) => g.id === groupId);
    const index = tabId && group ? group.tabs.indexOf(tabId) : undefined;
    return { groupId, zone: "center", index };
  }

  const r = groupEl.querySelector(".group-body")!.getBoundingClientRect();
  const fx = (x - r.left) / r.width;
  const fy = (y - r.top) / r.height;
  const dist: [Zone, number][] = [
    ["left", fx],
    ["right", 1 - fx],
    ["top", fy],
    ["bottom", 1 - fy],
  ];
  const [zone, d] = dist.reduce((a, b) => (b[1] < a[1] ? b : a));
  return { groupId, zone: d < 0.3 ? zone : "center" };
}

/** Shown until the backend has listed what is installed (Git Bash, WSL…). */
const BASIC_SHELLS = [
  { id: "powershell.exe", label: "PowerShell" },
  { id: "cmd.exe", label: "CMD" },
];

/** A session's start folder as an SFTP path (SFTP paths are relative to home, so "~/x" is "x"). */
function sftpStartDir(dir?: string | null): string | undefined {
  const d = dir?.trim();
  if (!d || d === "~") return undefined;
  return d.startsWith("~/") ? d.slice(2) : d;
}

export default function TerminalPage() {
  const [sessions, setSessions] = useState<SessionConfig[]>([]);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [layout, setLayoutState] = useState<LayoutNode>(emptyLayout);
  const layoutRef = useRef(layout);
  const setLayout = (l: LayoutNode) => {
    layoutRef.current = l;
    setLayoutState(l);
  };
  const [focusId, setFocusIdState] = useState<string | null>(null);
  const focusRef = useRef<string | null>(null);
  const setFocusId = (id: string) => {
    focusRef.current = id;
    setFocusIdState(id);
  };
  const [slots, setSlots] = useState<Record<string, HTMLElement>>({});
  const [drag, setDrag] = useState<DragState | null>(null);
  const [localDir, setLocalDir] = useState<string>();
  const [localRefresh, setLocalRefresh] = useState(0);
  const [localGoTo, setLocalGoTo] = useState<{ path: string; seq: number }>();
  /** This PC folder last shown for each SSH tab, restored when switching back to it. */
  const localByTab = useRef(new Map<string, string>());
  const [sftpSplit, setSftpSplit] = useState(0.55);
  const sftpApis = useRef(new Map<string, SftpPanelApi>());
  const registerSftp = useCallback((tabId: string, panel: SftpPanelApi | null) => {
    if (panel) sftpApis.current.set(tabId, panel);
    else sftpApis.current.delete(tabId);
  }, []);
  const [side, setSide] = useState<"sessions" | "sftp">("sessions");
  const [editing, setEditing] = useState<SessionConfig | null>(null);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const settings = useSettings();
  const [shells, setShells] = useState(BASIC_SHELLS);
  useEffect(() => {
    api.listShells().then((s) => s.length && setShells(s)).catch(() => {});
  }, []);
  const shellLabel = (id: string) => shells.find((s) => s.id === id)?.label ?? id;

  // Multi-execution: what is typed in one tab goes to every tab taking part.
  const [multi, setMulti] = useState<{ on: boolean; ids: string[] }>({ on: false, ids: [] });
  multiExec.active = multi.on;
  multiExec.ids = new Set(multi.ids);
  const toggleMulti = () =>
    setMulti((m) => (m.on ? { on: false, ids: [] } : { on: true, ids: tabsRef.current.map((t) => t.id) }));
  const toggleMultiTab = (id: string) =>
    setMulti((m) => {
      const ids = m.ids.includes(id) ? m.ids.filter((x) => x !== id) : [...m.ids, id];
      return { on: true, ids };
    });
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [docker, setDocker] = useState<{ id: string; title: string } | null>(null);
  const [historyFor, setHistoryFor] = useState<{ id: string; key: string; title: string } | null>(null);
  const [macros, setMacros] = useState<Macro[]>([]);
  const [macroRun, setMacroRun] = useState<{ name: string; line: number; cancel: boolean } | null>(null);
  const macroRunRef = useRef(macroRun);
  macroRunRef.current = macroRun;
  const macroCancel = useRef(false);
  const [recording, setRecording] = useState<{ tabId: string; lines: string[] } | null>(null);
  const [importing, setImporting] = useState<{ title: string; folder: string; scan: () => Promise<ImportCandidate[]> } | null>(null);
  const [configMode, setConfigMode] = useState<"export" | "import" | null>(null);

  async function importMenu(e: React.MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const pick = async (title: string, ext: string[]) => {
      const p = await openFileDialog({ title, filters: [{ name: title, extensions: ext }, { name: "Tất cả", extensions: ["*"] }] });
      return typeof p === "string" ? p : null;
    };
    openMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault: () => {} }, [
      { label: "Import từ PuTTY", onClick: () => setImporting({ title: "Import từ PuTTY", folder: "PuTTY", scan: () => api.scanPutty("") }) },
      {
        label: "Import từ MobaXterm",
        onClick: () => setImporting({ title: "Import từ MobaXterm", folder: "MobaXterm", scan: () => api.scanMobaxterm("") }),
      },
      {
        label: "Import từ file MobaXterm (.ini, .mxtsessions)…",
        onClick: async () => {
          const p = await pick("MobaXterm", ["ini", "mxtsessions"]);
          if (p) setImporting({ title: "Import từ MobaXterm", folder: "MobaXterm", scan: () => api.scanMobaxterm("", p) });
        },
      },
      {
        label: "Import từ ~/.ssh/config",
        onClick: () => setImporting({ title: "Import từ ~/.ssh/config", folder: "ssh config", scan: () => api.scanSshConfig("") }),
      },
      {
        label: "Import từ file ssh config khác…",
        onClick: async () => {
          const p = await pick("ssh config", ["*"]);
          if (p) setImporting({ title: "Import từ ssh config", folder: "ssh config", scan: () => api.scanSshConfig("", p) });
        },
      },
      { label: "Export toàn bộ cấu hình AoDesk…", separator: true, onClick: () => setConfigMode("export") },
      { label: "Import cấu hình AoDesk…", onClick: () => setConfigMode("import") },
    ]);
  }

  const [folders, setFolders] = useState<string[]>([]);
  const reload = () =>
    Promise.all([api.listSessions(), api.listFolders()])
      .then(([s, f]) => {
        setSessions(s);
        setFolders(f);
        return s;
      })
      .catch((e) => {
        setError(String(e));
        return null;
      });

  // Start-up: load sessions, then reopen the tabs and layout of the last run.
  const restored = useRef(false);
  useEffect(() => {
    reload().then((list) => {
      if (list && getSettings().restoreTabs) restoreSnapshot(list);
      restored.current = true;
    });
  }, []);

  function restoreSnapshot(list: SessionConfig[]) {
    const snap = loadSnapshot();
    if (!snap || snap.tabs.length === 0) return;
    const byId = new Map(list.map((s) => [s.id, s]));
    const reopened: Tab[] = [];
    for (const t of snap.tabs) {
      if (t.kind === "ssh") {
        const s = t.sessionId ? byId.get(t.sessionId) : undefined;
        if (!s) continue; // session was deleted
        // Passwords that weren't saved aren't remembered either: wait for the user instead of prompting for every tab.
        const deferred = s.auth === "password" && !s.password;
        reopened.push({ ...t, status: deferred ? "closed" : "connecting", attempt: 0, deferred: deferred || undefined });
      } else if (t.kind === "local" && t.shell) {
        reopened.push({ ...t, status: "connecting", attempt: 0 });
      }
    }
    if (reopened.length === 0) return;

    // Keep the saved split layout, minus tabs that couldn't be reopened.
    let l: LayoutNode;
    try {
      l = snap.layout;
      const keep = new Set(reopened.map((t) => t.id));
      for (const g of listGroups(l)) for (const id of g.tabs) if (!keep.has(id)) l = removeTab(l, id);
      const placed = new Set(listGroups(l).flatMap((g) => g.tabs));
      for (const t of reopened) if (!placed.has(t.id)) l = addTab(l, listGroups(l)[0].id, t.id);
    } catch {
      l = emptyLayout();
      for (const t of reopened) l = addTab(l, listGroups(l)[0].id, t.id);
    }
    const groups = listGroups(l);
    setTabs(reopened);
    setLayout(l);
    setFocusId(groups.some((g) => g.id === snap.focusId) ? snap.focusId! : groups[0].id);
  }

  // Remember open tabs (folder, title, split layout) for the next run.
  useEffect(() => {
    if (!restored.current) return;
    const timer = window.setTimeout(() => {
      const snap: Snapshot = {
        layout,
        focusId,
        tabs: tabs.map(({ id, kind, title, sessionId, shell, cwd, customTitle }) => ({ id, kind, title, sessionId, shell, cwd, customTitle })),
      };
      localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snap));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [tabs, layout, focusId]);

  const paneGroups = listGroups(layout);
  const focused = paneGroups.find((g) => g.id === focusId) ?? paneGroups[0];
  const active = tabs.find((t) => t.id === focused.active) ?? null;
  const activeRef = useRef(active);
  activeRef.current = active;

  /** Adds a new tab to the focused pane. */
  function place(tabId: string, groupId?: string) {
    const l = layoutRef.current;
    const gs = listGroups(l);
    const g = gs.find((x) => x.id === (groupId ?? focusRef.current)) ?? gs[0];
    setLayout(addTab(l, g.id, tabId));
    setFocusId(g.id);
  }
  const patchTab = (id: string, patch: Partial<Tab>) =>
    setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  /** Asks for whatever secrets the session doesn't store. Returns null if the user cancelled. */
  async function collectSecrets(s: SessionConfig, needPassphrase = false): Promise<Secrets | null> {
    const secrets: Secrets = {};
    if (s.auth === "password" && !s.password) {
      const pw = await ask({ title: `Mật khẩu cho ${s.username}@${s.host}`, password: true, okText: "Kết nối" });
      if (pw === null) return null;
      secrets.password = pw;
    }
    if (s.auth === "key" && (needPassphrase || false) && !s.passphrase) {
      const pp = await ask({ title: "Passphrase của private key", label: s.keyPath ?? "", password: true, okText: "Kết nối" });
      if (pp === null) return null;
      secrets.passphrase = pp;
    }
    return secrets;
  }

  // Command palette: connect a session by id.
  const connectRef = useRef<(s: SessionConfig) => void>(() => {});
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      api.listSessions().then((list) => {
        const s = list.find((x) => x.id === id);
        if (s) connectRef.current(s);
      });
    };
    window.addEventListener(OPEN_SESSION_EVENT, on);
    return () => window.removeEventListener(OPEN_SESSION_EVENT, on);
  }, []);

  async function connect(s: SessionConfig) {
    if (s.protocol === "rdp" || s.protocol === "vnc") {
      (s.protocol === "rdp" ? api.openRdp(s.id) : api.openVnc(s.id)).catch((e) => setError(String(e)));
      return;
    }
    const url = sessionShellUrl(s);
    if (url) return openLocal(s.name, url);
    const secrets = await collectSecrets(s);
    if (!secrets) return;
    const tab: Tab = {
      id: crypto.randomUUID(),
      kind: "ssh",
      title: s.name,
      sessionId: s.id,
      status: "connecting",
      attempt: 0,
      secrets,
    };
    setTabs((ts) => [...ts, tab]);
    place(tab.id);
  }

  connectRef.current = connect;

  function openLocal(label: string, shell: string, groupId?: string) {
    const tab: Tab = { id: crypto.randomUUID(), kind: "local", title: label, shell, status: "connecting", attempt: 0 };
    setTabs((ts) => [...ts, tab]);
    place(tab.id, groupId);
  }

  const retryTimers = useRef(new Map<string, number>());
  const cancelRetry = (id: string) => {
    window.clearTimeout(retryTimers.current.get(id));
    retryTimers.current.delete(id);
  };

  /** Manual reconnect (R key). Asks for credentials again only when needed. */
  async function reconnect(id: string) {
    const tab = tabsRef.current.find((t) => t.id === id);
    if (!tab || tab.status === "connecting") return;
    cancelRetry(id);
    let secrets = tab.secrets;
    if (tab.kind === "ssh") {
      const s = sessions.find((x) => x.id === tab.sessionId);
      if (!s) return setError("Session đã bị xoá");
      // Reuse what the user typed before unless it was rejected.
      if (!secrets || tab.authFailed || tab.needPassphrase) {
        const fresh = await collectSecrets(s, tab.needPassphrase);
        if (!fresh) return;
        secrets = fresh;
      }
    }
    patchTab(id, { attempt: tab.attempt + 1, secrets, status: "connecting", retryAt: undefined, authFailed: false, deferred: false });
  }

  /** Schedules the next automatic reconnect of an SSH tab, if enabled. */
  function scheduleRetry(id: string) {
    const secs = getSettings().reconnectSeconds;
    cancelRetry(id);
    if (secs <= 0) return false;
    const retryAt = Date.now() + secs * 1000;
    patchTab(id, { retryAt });
    retryTimers.current.set(
      id,
      window.setTimeout(() => {
        retryTimers.current.delete(id);
        const t = tabsRef.current.find((x) => x.id === id);
        if (!t || t.status === "connected" || t.status === "connecting" || !t.autoRetry) return;
        patchTab(id, { attempt: t.attempt + 1, status: "connecting", retryAt: undefined });
      }, secs * 1000),
    );
    return true;
  }

  function onStatus(id: string, status: TabStatus, message?: string) {
    const prev = tabsRef.current.find((t) => t.id === id);
    if (!prev) return;
    const authFailed = status === "error" && isAuthError(message);
    // Retry after a dropped connection, and keep retrying failed attempts until it is back.
    const retrying =
      prev.kind === "ssh" &&
      !authFailed &&
      (message === "LOST" || (status === "error" && !!prev.autoRetry));

    let autoRetry = prev.autoRetry;
    if (status === "connected" || authFailed || (status !== "connecting" && !retrying)) autoRetry = false;
    if (retrying) autoRetry = true;

    patchTab(id, {
      status,
      autoRetry,
      authFailed,
      needPassphrase: message?.includes("KEY_ENCRYPTED") || undefined,
      retryAt: status === "connecting" || status === "connected" ? undefined : prev.retryAt,
    });
    tabsRef.current = tabsRef.current.map((t) => (t.id === id ? { ...t, status, autoRetry } : t));
    if (retrying && !scheduleRetry(id)) patchTab(id, { autoRetry: false });

    if (status === "connected") startLog(prev);

    // Like MobaXterm: show the SFTP browser when an SSH tab first connects.
    if (status === "connected" && prev.kind === "ssh" && prev.attempt === 0) setSide("sftp");
  }

  /** (Re)starts logging when a tab connects: same file as before, or a new one in the auto-log folder. */
  function startLog(tab: Tab) {
    const dir = getSettings().logDir.trim();
    const path = tab.logPath ?? (dir ? logFileName(dir, tab.title) : undefined);
    if (!path) return;
    api
      .termLogStart(tab.id, path, `${tab.title} | ${new Date().toLocaleString("vi-VN")}`)
      .then(() => patchTab(tab.id, { logPath: path }))
      .catch((e) => {
        setError(`Không ghi log được: ${e}`);
        patchTab(tab.id, { logPath: undefined });
      });
  }

  async function logToFile(id: string) {
    const tab = tabsRef.current.find((t) => t.id === id);
    if (!tab) return;
    const path = await saveDialog({
      title: "Ghi log terminal ra file",
      defaultPath: logFileName(getSettings().logDir.trim() || "", tab.title).replace(/^\\/, ""),
      filters: [{ name: "Log", extensions: ["log", "txt"] }],
    });
    if (!path) return;
    try {
      await api.termLogStart(id, path, `${tab.title} | ${new Date().toLocaleString("vi-VN")}`);
      patchTab(id, { logPath: path });
    } catch (e) {
      setError(`Không ghi log được: ${e}`);
    }
  }

  function stopLog(id: string) {
    api.termLogStop(id).catch(() => {});
    patchTab(id, { logPath: undefined });
  }

  /** Sends a snippet to the focused tab, or to every tab taking part in multi-execution. */
  async function sendSnippet(s: Snippet) {
    const ids = multi.on ? multi.ids : active ? [active.id] : [];
    const targets = tabsRef.current.filter((t) => ids.includes(t.id) && t.status === "connected");
    if (targets.length === 0) return setError("Chưa có tab nào đang kết nối để gửi snippet.");
    const write = (text: string) => targets.forEach((t) => api.termWrite(t.id, text).catch(() => {}));
    const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

    const lines = s.command.replace(/\r?\n$/, "").split(/\r?\n/);
    const between = Math.max(0, (s.lineDelay ?? 0) * 1000);
    let sentOne = false;
    for (let i = 0; i < lines.length; i++) {
      const pause = parseDelay(lines[i]);
      if (pause !== null) {
        await wait(pause);
        continue;
      }
      if (sentOne && between) await wait(between);
      const last = lines.slice(i + 1).every((l) => parseDelay(l) !== null);
      write(lines[i] + (!last || s.run ? "\r" : ""));
      sentOne = true;
    }
  }

  /** Types a macro into the focused tab (or the multi-exec tabs); # expect waits for their output. */
  async function runMacroInTabs(m: Macro, vars: Record<string, string>) {
    const ids = multi.on ? multi.ids : active ? [active.id] : [];
    const targets = tabsRef.current.filter((t) => ids.includes(t.id) && t.status === "connected");
    if (targets.length === 0) return setError("Chưa có tab nào đang kết nối để chạy macro. Mở session trước, hoặc dùng \"Chạy nền\" ở trang Macro.");
    if (macroRunRef.current) return setError("Đang chạy một macro khác trong terminal.");
    const { steps } = parseScript(m.script);
    const state = { name: m.name, line: 0, cancel: false };
    macroCancel.current = false;
    setMacroRun(state);
    const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
    try {
      for (const st of steps) {
        if (macroCancel.current) break;
        state.line = st.line;
        setMacroRun({ ...state });
        if (st.type === "cmd") {
          const text = fill(st.text, vars).replace(/\r?\n/g, "\r");
          targets.forEach((t) => api.termWrite(t.id, text + "\r").catch(() => {}));
          // Give the shell a moment between lines, like typing.
          await wait(150);
        } else if (st.type === "wait") await wait(st.ms);
        else if (st.type === "expect") {
          // Output may already be there: watch from the last command on, including what's arriving.
          await Promise.all(targets.map((t) => waitForOutput(t.id, new RegExp(st.pattern, "m"), st.timeoutMs, () => macroCancel.current)));
        } else if (st.type === "confirm") {
          if (!(await confirmDialog({ title: m.name, message: fill(st.message, vars), okText: "Tiếp tục" }))) break;
        }
      }
    } catch (e) {
      setError(`Macro "${m.name}" dừng ở dòng ${state.line}: ${String((e as Error)?.message ?? e)}`);
    } finally {
      setMacroRun(null);
    }
  }
  const runMacroRef = useRef(runMacroInTabs);
  runMacroRef.current = runMacroInTabs;
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<MacroTerminalRequest>).detail;
      // The page was just shown: let the focused tab settle first.
      window.setTimeout(() => runMacroRef.current(d.macro, d.vars), 100);
    };
    window.addEventListener(MACRO_TERMINAL_EVENT, on);
    return () => window.removeEventListener(MACRO_TERMINAL_EVENT, on);
  }, []);

  // Recording: lines typed in one tab become a macro.
  useEffect(() => {
    if (!recording) return;
    let buf = "";
    return onTermInput(recording.tabId, (data) => {
      if (data.startsWith("\x1b")) return; // arrows, function keys
      for (const ch of data) {
        if (ch === "\r") {
          const line = buf;
          buf = "";
          if (line.trim()) setRecording((r) => (r ? { ...r, lines: [...r.lines, line] } : r));
        } else if (ch === "\x7f" || ch === "\b") buf = buf.slice(0, -1);
        else if (ch === "\x03" || ch === "\x15") buf = "";
        else if (ch >= " ") buf += ch;
      }
    });
  }, [recording?.tabId]);

  // Command history per session, and output triggers, for every connected tab.
  const liveTabs = tabs.filter((t) => t.status === "connected").map((t) => t.id).join(",");
  useEffect(() => {
    const offs: (() => void)[] = [];
    for (const t of tabsRef.current.filter((x) => x.status === "connected")) {
      const key = t.sessionId ?? "local";
      offs.push(onTermInput(t.id, lineCapture((line) => addHistory(key, line))));
      offs.push(watchTriggers(t.id, () => tabsRef.current.find((x) => x.id === t.id)?.title ?? ""));
    }
    return () => offs.forEach((f) => f());
  }, [liveTabs]);
  const openHistory = () => {
    const a = activeRef.current;
    if (a) setHistoryFor({ id: a.id, key: a.sessionId ?? "local", title: a.title });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        openHistory();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function stopRecording() {
    const rec = recording;
    setRecording(null);
    if (!rec || !rec.lines.length) return;
    const tab = tabsRef.current.find((t) => t.id === rec.tabId);
    const name = await ask({ title: `Lưu macro (${rec.lines.length} lệnh)`, label: "Tên macro", initial: "Macro " + new Date().toLocaleString("vi-VN") });
    if (!name) return;
    const m: Macro = {
      ...newMacro(),
      name,
      script: "# Ghi từ terminal. Lệnh dùng Tab để gợi ý có thể chưa đúng, hãy kiểm tra lại.\n" + rec.lines.join("\n") + "\n",
      targets: tab?.sessionId ? [tab.sessionId] : [],
    };
    await saveMacros([...(await loadMacros()), m]);
    setError(`Đã lưu macro "${name}". Mở trang Macro để sửa hoặc chạy.`);
  }

  async function snippetMenu(e: React.MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const list = await loadMacros().catch(() => macros);
    setMacros(list);
    openMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault: () => {} }, [
      ...list.map((m, i) => ({
        label: "▶ Macro: " + m.name,
        separator: i === 0,
        onClick: async () => {
          const v = await askVars(m);
          if (v) runMacroInTabs(m, v.vars);
        },
      })),
      recording
        ? { label: `⏹ Dừng ghi macro (${recording.lines.length} lệnh)`, separator: true, onClick: stopRecording }
        : { label: "⏺ Ghi macro từ tab này", separator: true, disabled: !active || active.status !== "connected", onClick: () => active && setRecording({ tabId: active.id, lines: [] }) },
      ...settings.snippets.map((s) => ({ label: s.name || s.command, onClick: () => sendSnippet(s) })),
      ...(settings.snippets.length === 0 ? [{ label: "Chưa có snippet nào", disabled: true, onClick: () => {} }] : []),
      { label: "Quản lý snippets…", separator: true, onClick: () => setSnippetsOpen(true) },
    ]);
  }

  function shellMenu(e: React.MouseEvent, groupId?: string) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(
      { clientX: r.left, clientY: r.bottom + 4, preventDefault: () => {} },
      shells.map((s) => ({ label: s.label, onClick: () => openLocal(s.label, s.id, groupId) })),
    );
  }

  function onCwd(id: string, cwd: string | null, error?: string) {
    patchTab(id, cwd ? { cwd, cwdError: undefined } : { cwdError: error });
  }

  async function renameTab(id: string) {
    const tab = tabsRef.current.find((t) => t.id === id);
    if (!tab) return;
    const title = (await ask({ title: "Đổi tên tab", label: "Tên hiển thị", initial: tab.title, okText: "Đổi tên" }))?.trim();
    if (title && title !== tab.title) patchTab(id, { title, customTitle: true });
  }

  /** Opens another tab for the same session (in the same pane, same folder). */
  function duplicateTab(groupId: string, id: string) {
    const tab = tabsRef.current.find((t) => t.id === id);
    if (!tab) return;
    if (tab.kind === "local") return openLocal(tab.title, tab.shell!, groupId);
    const copy: Tab = {
      id: crypto.randomUUID(),
      kind: "ssh",
      title: tab.title,
      customTitle: tab.customTitle,
      sessionId: tab.sessionId,
      secrets: tab.secrets,
      cwd: tab.cwd,
      status: "connecting",
      attempt: 0,
    };
    setTabs((ts) => [...ts, copy]);
    place(copy.id, groupId);
  }

  function tabMenu(e: React.MouseEvent, groupId: string, id: string) {
    const tab = tabsRef.current.find((t) => t.id === id);
    if (!tab) return;
    const group = listGroups(layoutRef.current).find((g) => g.id === groupId);
    const session = sessions.find((s) => s.id === tab.sessionId);
    openMenu(e, [
      { label: "Đổi tên…", onClick: () => renameTab(id) },
      ...(tab.customTitle && session
        ? [{ label: "Dùng lại tên session", onClick: () => patchTab(id, { title: session.name, customTitle: false }) }]
        : []),
      { label: "⧉  Nhân bản", onClick: () => duplicateTab(groupId, id) },
      {
        label: "⟳  Kết nối lại",
        disabled: tab.status === "connected" || tab.status === "connecting",
        onClick: () => reconnect(id),
      },
      ...(session ? [{ label: "Sửa session…", onClick: () => setEditing(session) }] : []),
      tab.logPath
        ? { label: "■  Dừng ghi log", separator: true, onClick: () => stopLog(id) }
        : { label: "Ghi log ra file…", separator: true, onClick: () => logToFile(id) },
      {
        label: multi.on && multi.ids.includes(id) ? "Không gửi lệnh chung cho tab này" : "Gửi lệnh chung cho tab này",
        onClick: () => toggleMultiTab(id),
      },
      ...closeTabItems(group?.tabs ?? [id], id, (ids) => ids.forEach(closeTab), {
        label: "Đóng các tab đã ngắt kết nối",
        ids: (group?.tabs ?? []).filter((x) => {
          const s = tabsRef.current.find((t) => t.id === x)?.status;
          return s !== "connected" && s !== "connecting";
        }),
      }),
    ]);
  }

  function closeTab(id: string) {
    cancelRetry(id);
    setMulti((m) => (m.ids.includes(id) ? { ...m, ids: m.ids.filter((x) => x !== id) } : m));
    setTabs((ts) => ts.filter((t) => t.id !== id));
    setLayout(removeTab(layoutRef.current, id));
  }

  const registerSlot = useCallback((groupId: string, el: HTMLElement | null) => {
    setSlots((s) => {
      if (el) return s[groupId] === el ? s : { ...s, [groupId]: el };
      if (!(groupId in s)) return s;
      const next = { ...s };
      delete next[groupId];
      return next;
    });
  }, []);

  function startTabDrag(e: ReactPointerEvent, tabId: string) {
    const sx = e.clientX;
    const sy = e.clientY;
    let started = false;
    const move = (ev: PointerEvent) => {
      if (!started && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      if (!started) document.body.classList.add("dragging-tab");
      started = true;
      setDrag({ tabId, x: ev.clientX, y: ev.clientY, target: hitTest(ev.clientX, ev.clientY, layoutRef.current) });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      document.body.classList.remove("dragging-tab");
      setDrag(null);
      if (!started) return;
      const t = hitTest(ev.clientX, ev.clientY, layoutRef.current);
      if (!t) return;
      const r = moveTab(layoutRef.current, tabId, t.groupId, t.zone, t.index);
      setLayout(r.layout);
      setFocusId(r.groupId);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  }

  /** Drags the divider between the server and local file panels. */
  function startSftpResize(e: ReactPointerEvent) {
    e.preventDefault();
    const box = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
    const move = (ev: PointerEvent) => setSftpSplit(Math.min(0.85, Math.max(0.15, (ev.clientY - box.top) / box.height)));
    document.body.classList.add("resizing-column");
    window.addEventListener("pointermove", move);
    window.addEventListener(
      "pointerup",
      () => {
        window.removeEventListener("pointermove", move);
        document.body.classList.remove("resizing-column");
      },
      { once: true },
    );
  }

  function startResize(e: ReactPointerEvent, split: SplitNode, i: number) {
    e.preventDefault();
    const container = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
    const row = split.dir === "row";
    const total = row ? container.width : container.height;
    const start = row ? e.clientX : e.clientY;
    const s0 = [...split.sizes];
    const sum = s0.reduce((a, b) => a + b, 0);
    const pair = s0[i - 1] + s0[i];
    const min = sum * 0.08;
    const move = (ev: PointerEvent) => {
      const d = (((row ? ev.clientX : ev.clientY) - start) / total) * sum;
      const a = Math.min(Math.max(s0[i - 1] + d, min), pair - min);
      const sizes = [...s0];
      sizes[i - 1] = a;
      sizes[i] = pair - a;
      setLayout(setSizes(layoutRef.current, split.id, sizes));
    };
    const cls = row ? "resizing-row" : "resizing-column";
    document.body.classList.add(cls);
    window.addEventListener("pointermove", move);
    window.addEventListener(
      "pointerup",
      () => {
        window.removeEventListener("pointermove", move);
        document.body.classList.remove(cls);
      },
      { once: true },
    );
  }

  async function saveSession(s: SessionConfig) {
    const saved = await api.saveSession(s);
    setEditing(null);
    await reload();
    // Keep open tab titles in sync with renamed sessions.
    setTabs((ts) => ts.map((t) => (t.sessionId === saved.id && !t.customTitle ? { ...t, title: saved.name } : t)));
  }

  async function deleteSession(s: SessionConfig) {
    if (!(await confirmDialog({ title: `Xoá session "${s.name}"?`, danger: true }))) return;
    await api.deleteSession(s.id).catch((e) => setError(String(e)));
    reload();
  }


  const sftpTabs = tabs.filter((t) => t.kind === "ssh" && t.status === "connected");
  const showSftpFor = side === "sftp" && active?.kind === "ssh" && active.status === "connected" ? active.id : null;

  // Switching SSH tabs: This PC goes back to that tab's folder, or to its session's default folder.
  useEffect(() => {
    if (!showSftpFor) return;
    const tab = tabsRef.current.find((t) => t.id === showSftpFor);
    const target =
      localByTab.current.get(showSftpFor) ?? sessions.find((s) => s.id === tab?.sessionId)?.localStartDir?.trim();
    if (target && target !== localDir) setLocalGoTo((g) => ({ path: target, seq: (g?.seq ?? 0) + 1 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSftpFor]);

  const welcome = (
    <div className="welcome">
      <Logo size={56} />
      <h2>AoDesk</h2>
      <p>Double-click một session bên trái để mở SSH, hoặc mở terminal trên máy này.</p>
      <div className="row">
        <button className="primary" onClick={() => setEditing(newSession())}>
          <Icon name="plus" size={15} /> Session SSH mới
        </button>
        {shells.map((l) => (
          <button key={l.id} onClick={() => openLocal(l.label, l.id)}>
            <Icon name="powershell" size={15} /> {l.label}
          </button>
        ))}
      </div>
    </div>
  );

  const ctx: PaneCtx = {
    tabs: new Map(tabs.map((t) => [t.id, t])),
    focusedGroupId: focused.id,
    drag,
    registerSlot,
    focusGroup: (id) => focusRef.current !== id && setFocusId(id),
    selectTab: (groupId, tabId) => {
      setLayout(setActive(layoutRef.current, groupId, tabId));
      setFocusId(groupId);
    },
    closeTab,
    tabMenu,
    startTabDrag,
    startResize,
    newLocal: (groupId) => openLocal(shellLabel(settings.defaultShell), settings.defaultShell, groupId),
    newLocalLabel: shellLabel(settings.defaultShell),
    shellMenu,
    multi: multi.on ? new Set(multi.ids) : null,
    tabColor: (id) => {
      const t = tabs.find((x) => x.id === id);
      return t?.sessionId ? sessions.find((s) => s.id === t.sessionId)?.color ?? undefined : undefined;
    },
    welcome,
  };

  return (
    <div className="term-page">
      <CollapsibleSide id="terminal" className="side" defaultWidth={300} label={side === "sftp" ? "SFTP" : "Sessions"}>
        <div className="side-tabs">
          <button className={side === "sessions" ? "active" : ""} onClick={() => setSide("sessions")}>
            <Icon name="server" size={14} /> Sessions
          </button>
          <button className={side === "sftp" ? "active" : ""} onClick={() => setSide("sftp")}>
            <Icon name="folder" size={14} /> SFTP
          </button>
          <SideCollapseButton />
        </div>

        {side === "sessions" && (
          <div className="sessions">
            <div className="sessions-actions">
              <button className="primary" onClick={() => setEditing(newSession())}>
                <Icon name="plus" size={14} /> Session
              </button>
              {BASIC_SHELLS.map((l) => (
                <button key={l.id} onClick={() => openLocal(l.label, l.id)} title={`Mở ${l.label} trên máy này`}>
                  <Icon name="powershell" size={14} /> {l.label}
                </button>
              ))}
              <button className="icon-btn" title="Terminal khác: PowerShell 7, Git Bash, WSL…" onClick={(e) => shellMenu(e)}>
                <Icon name="chevronDown" size={14} />
              </button>
            </div>
            <div className="search-row">
              <div className="search-box">
                <Icon name="search" size={14} />
                <input className="search" placeholder="Tìm session…" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              <button className="icon-btn" title="Import từ PuTTY / MobaXterm / ssh config, export cấu hình" onClick={importMenu}>
                <Icon name="download" size={15} />
              </button>
            </div>
            {error && (
              <div className="alert small" onClick={() => setError("")} title="Bấm để ẩn">
                {error}
              </div>
            )}
            <SessionTree
              sessions={sessions}
              folders={folders}
              search={search}
              onConnect={connect}
              onEdit={setEditing}
              onDuplicate={(s) => setEditing({ ...s, id: "", name: `${s.name} (bản sao)` })}
              onDelete={deleteSession}
              onNewSession={(folder) => setEditing({ ...newSession(), folder })}
              onChanged={reload}
              onError={setError}
            />
          </div>
        )}

        <div className="sftp-split" style={{ display: side === "sftp" ? "flex" : "none" }}>
          <div className="sftp-half" style={{ flex: `${sftpSplit} 1 0` }}>
            {sftpTabs.map((t) => (
              <SftpPanel
                key={`${t.id}-${t.attempt}`}
                tabId={t.id}
                visible={showSftpFor === t.id}
                initialPath={t.cwd ?? sftpStartDir(sessions.find((s) => s.id === t.sessionId)?.startDir)}
                follow={sessions.find((s) => s.id === t.sessionId)?.sftpFollow ? { path: t.cwd, error: t.cwdError } : undefined}
                localDir={localDir}
                onLocalChanged={() => setLocalRefresh((n) => n + 1)}
                register={registerSftp}
                bookmarkKey={t.sessionId}
              />
            ))}
            {!showSftpFor && (
              <div className="side-empty" data-file-drop="remote">
                Chọn một tab SSH đang kết nối để duyệt file trên server.
              </div>
            )}
          </div>
          <div className="gutter sftp-gutter" onPointerDown={startSftpResize} />
          <div className="sftp-half" style={{ flex: `${1 - sftpSplit} 1 0` }}>
            <LocalPanel
              visible={side === "sftp"}
              refreshKey={localRefresh}
              onPathChange={(p) => {
                setLocalDir(p);
                if (showSftpFor) localByTab.current.set(showSftpFor, p);
              }}
              goTo={localGoTo}
              onUpload={showSftpFor ? (paths) => sftpApis.current.get(showSftpFor)?.upload(paths) : undefined}
              onPasteRemote={async (clip, dest, taken) => {
                const panel = sftpApis.current.get(clip.tabId);
                if (!panel) throw new Error("Tab SSH chứa file đã copy không còn mở");
                await panel.downloadTo(clip.dir, clip.names, dest, taken);
              }}
            />
          </div>
        </div>
      </CollapsibleSide>

      <section className="term-main">
        <div className="layout-bar">
          {multi.on ? (
            <span className="multi-banner">
              <Icon name="radio" size={14} /> Đang gửi lệnh chung tới {multi.ids.length} tab. Chuột phải tab để thêm/bớt.
            </span>
          ) : (
            <span className="help">Kéo tab vào cạnh khung để chia màn hình · Ctrl+Shift+F tìm trong terminal</span>
          )}
          <span className="spacer" />
          <button
            className={"icon-btn" + (multi.on ? " on warn" : "")}
            title="Gửi lệnh chung: gõ ở một tab, mọi tab cùng nhận (multi-execution)"
            onClick={toggleMulti}
          >
            <Icon name="radio" size={15} />
          </button>
          <button className={"icon-btn" + (recording ? " recording" : "")} title={recording ? `Đang ghi macro (${recording.lines.length} lệnh): bấm để dừng` : "Snippets & macro"} onClick={snippetMenu}>
            <Icon name="code" size={15} />
          </button>
          <button className="icon-btn" title="Lịch sử lệnh của session (Ctrl+Shift+H)" disabled={!active} onClick={openHistory}>
            ⟲
          </button>
          <button
            className="icon-btn docker-btn"
            title="Docker trên server của tab đang chọn"
            disabled={!active || active.kind !== "ssh" || active.status !== "connected"}
            onClick={() => active && setDocker({ id: active.id, title: active.title })}
          >
            🐳
          </button>
          {macroRun && (
            <button className="macro-running" title="Bấm để dừng macro" onClick={() => (macroCancel.current = true)}>
              ▶ {macroRun.name} · dòng {macroRun.line} ■
            </button>
          )}
          <span className="tb-sep" />
          {PRESETS.map((p) => (
            <button key={p.id} className="icon-btn" title={p.label} onClick={() => setLayout(arrange(layoutRef.current, p.id))}>
              <Icon name={p.icon} size={15} />
            </button>
          ))}
        </div>
        <div className="layout-root">
          <PaneLayout node={layout} ctx={ctx} />
        </div>
      </section>
      {tabs.map((t) => {
        const g = groupOfTab(layout, t.id);
        const shown = g && g.active === t.id ? (slots[g.id] ?? null) : null;
        return (
          <TerminalView
            key={t.id}
            tab={t}
            slot={shown}
            focused={t.id === focused.active}
            onStatus={onStatus}
            onReconnect={reconnect}
            onCwd={onCwd}
          />
        );
      })}
      {drag && (
        <div className="drag-ghost" style={{ left: drag.x + 14, top: drag.y + 10 }}>
          {tabs.find((t) => t.id === drag.tabId)?.title}
        </div>
      )}

      {importing && (
        <ImportDialog
          title={importing.title}
          defaultFolder={importing.folder}
          scan={importing.scan}
          existing={sessions}
          onClose={() => setImporting(null)}
          onDone={(n) => {
            setImporting(null);
            reload();
            setError(n ? `Đã import ${n} session.` : "");
          }}
        />
      )}
      {configMode && <ConfigDialog mode={configMode} onClose={() => setConfigMode(null)} onImported={reload} />}
      {historyFor && (
        <HistoryDialog
          hkey={historyFor.key}
          title={historyFor.title}
          onClose={() => setHistoryFor(null)}
          onPick={(cmd, run) => {
            api.termWrite(historyFor.id, cmd + (run ? "\r" : "")).catch(() => {});
            setHistoryFor(null);
          }}
        />
      )}
      {docker && <DockerPanel tabId={docker.id} title={docker.title} onClose={() => setDocker(null)} />}
      {snippetsOpen && (
        <SnippetsDialog
          snippets={settings.snippets}
          onChange={(snippets) => saveSettings({ snippets })}
          onSend={sendSnippet}
          onClose={() => setSnippetsOpen(false)}
        />
      )}
      {editing && <SessionDialog initial={editing} folders={folders} onSave={saveSession} onCancel={() => setEditing(null)} />}
    </div>
  );
}
