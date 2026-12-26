import type { Page } from "./App";
import { useEffect, useMemo, useRef, useState } from "react";
import { loadMacros, Macro } from "../features/macros/macroScript";
import { runBackground } from "../features/macros/runner";
import { askVars } from "../features/macros/askVars";
import { confirmDialog } from "../ui/Confirm";
import { api, SessionConfig, TunnelConfig, TunnelStatus } from "../lib/api";
import { apiStore, Workspace } from "../features/api-client/apiClient";
import Icon, { IconName } from "../ui/Icon";

/** Events the pages listen to. */
export const OPEN_SESSION_EVENT = "aodesk-open-session";
export const OPEN_REQUEST_EVENT = "aodesk-open-request";

interface Item {
  key: string;
  icon: IconName;
  title: string;
  sub?: string;
  group: string;
  run: () => void;
}

/** Fuzzy score: every query character in order; earlier and adjacent matches score higher. */
function score(q: string, text: string): number {
  if (!q) return 1;
  const t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct >= 0) return 1000 - direct;
  let i = 0, s = 0, last = -2;
  for (const c of q) {
    const j = t.indexOf(c, i);
    if (j < 0) return 0;
    s += j === last + 1 ? 5 : 1;
    last = j;
    i = j + 1;
  }
  return s;
}

/** Ctrl+K (or Ctrl+P): jump to a page, connect a session, start/stop a tunnel, open an API request. */
export default function CommandPalette({ goto }: { goto: (page: Page) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [sessions, setSessions] = useState<SessionConfig[]>([]);
  const [tunnels, setTunnels] = useState<TunnelConfig[]>([]);
  const [statuses, setStatuses] = useState<Record<string, TunnelStatus>>({});
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [macros, setMacros] = useState<Macro[]>([]);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      // Ctrl+K / Ctrl+P are shell shortcuts inside a terminal (kill line, previous command):
      // there only Ctrl+Shift+P opens the palette.
      const inTerm = !!(document.activeElement as HTMLElement | null)?.closest(".xterm");
      if ((e.shiftKey && k === "p") || (!e.shiftKey && !inTerm && (k === "k" || k === "p"))) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!open) return;
    setQ("");
    setSel(0);
    api.listSessions().then(setSessions, () => {});
    api.listTunnels().then(setTunnels, () => {});
    api.tunnelStatuses().then(setStatuses, () => {});
    apiStore.load().then(setWorkspaces, () => {});
    loadMacros().then(setMacros, () => {});
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const close = () => setOpen(false);
    const pages: Item[] = (
      [
        ["terminal", "Terminal", "terminal"],
        ["tunnels", "Tunnels", "tunnel"],
        ["api", "API", "zap"],
        ["db", "Database", "database"],
        ["macro", "Macro", "play"],
        ["tools", "Công cụ mạng", "radio"],
        ["settings", "Cài đặt", "settings"],
      ] as const
    ).map(([id, title, icon]) => ({ key: "page:" + id, icon, title, sub: "Trang", group: "Trang", run: () => (goto(id), close()) }));
    const sess: Item[] = sessions.map((s) => ({
      key: "s:" + s.id,
      icon: (s.protocol === "rdp" || s.protocol === "vnc") ? "monitor" : "server",
      title: s.name,
      sub: (s.folder ? s.folder + " · " : "") + (s.protocol && s.protocol !== "ssh" ? s.protocol.toUpperCase() + " " : "") + (s.username ? s.username + "@" : "") + s.host,
      group: "Kết nối session",
      run: () => {
        if (s.protocol !== "rdp") goto("terminal");
        window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail: s.id }));
        close();
      },
    }));
    const tuns: Item[] = tunnels.map((t) => {
      const on = statuses[t.id]?.state === "running" || statuses[t.id]?.state === "connecting";
      return {
        key: "t:" + t.id,
        icon: "tunnel",
        title: (on ? "Tắt tunnel " : "Bật tunnel ") + t.name,
        sub: `${t.kind} · ${t.bindHost}:${t.bindPort} qua ${t.ssh.host}`,
        group: "Tunnel",
        run: () => {
          (on ? api.stopTunnel(t.id) : api.startTunnel(t.id)).catch(() => {});
          close();
        },
      };
    });
    const reqs: Item[] = workspaces.flatMap((w) =>
      w.requests.map((r) => ({
        key: "r:" + r.id,
        icon: "zap" as IconName,
        title: `${r.method} ${r.name}`,
        sub: w.name + (r.folder ? " / " + r.folder : "") + " · " + r.url,
        group: "Request API",
        run: () => {
          goto("api");
          window.dispatchEvent(new CustomEvent(OPEN_REQUEST_EVENT, { detail: { wsId: w.id, reqId: r.id } }));
          close();
        },
      })),
    );
    const macs: Item[] = macros.map((m) => ({
      key: "m:" + m.id,
      icon: "play" as IconName,
      title: "Chạy macro " + m.name,
      sub: m.targets.length + " server · chạy nền",
      group: "Macro",
      run: async () => {
        close();
        goto("macro");
        const v = await askVars(m);
        if (!v || !m.targets.length) return;
        runBackground(m, v.vars, v.secrets, (msg) => confirmDialog({ title: m.name, message: msg, okText: "Tiếp tục" }));
      },
    }));
    return [...pages, ...sess, ...tuns, ...reqs, ...macs];
  }, [sessions, tunnels, statuses, workspaces, macros, goto]);

  const shown = useMemo(() => {
    const query = q.trim().toLowerCase();
    if (!query) return items.filter((i) => i.group !== "Request API").slice(0, 60);
    return items
      .map((i) => ({ i, s: Math.max(score(query, i.title), score(query, i.sub ?? "") * 0.6) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 60)
      .map((x) => x.i);
  }, [items, q]);

  useEffect(() => {
    listRef.current?.querySelector(".palette-item.selected")?.scrollIntoView({ block: "nearest" });
  }, [sel, shown]);

  if (!open) return null;
  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={() => setOpen(false)}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="palette-input"
          value={q}
          placeholder="Tìm session, tunnel, request API, trang…"
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            else if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(shown.length - 1, s + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              shown[sel]?.run();
            }
          }}
        />
        <div className="palette-list" ref={listRef}>
          {shown.length === 0 && <div className="side-empty">Không tìm thấy.</div>}
          {shown.map((it, i) => (
            <div key={it.key} className={"palette-item" + (i === sel ? " selected" : "")} onMouseEnter={() => setSel(i)} onClick={() => it.run()}>
              <Icon name={it.icon} size={15} />
              <span className="palette-title">{it.title}</span>
              {it.sub && <span className="palette-sub">{it.sub}</span>}
              <span className="palette-group">{it.group}</span>
            </div>
          ))}
        </div>
        <div className="palette-foot muted">↑↓ chọn · Enter mở · Esc đóng · Ctrl+K hoặc Ctrl+Shift+P (trong terminal)</div>
      </div>
    </div>
  );
}
