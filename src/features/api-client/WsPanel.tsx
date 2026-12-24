import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ApiRequest, prepare, Workspace } from "./apiClient";
import CodeEditor from "./CodeEditor";

interface Msg {
  dir: "in" | "out" | "info" | "error";
  data: string;
  binary?: boolean;
  at: number;
}

/** Live messages per request, kept while switching tabs. */
const logs = new Map<string, Msg[]>();
const states = new Map<string, "closed" | "connecting" | "open">();
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());
const push = (id: string, m: Msg) => {
  const l = logs.get(id) ?? [];
  l.push(m);
  if (l.length > 2000) l.splice(0, l.length - 2000);
  logs.set(id, l);
  notify();
};

listen<{ id: string; kind: string; data: string; binary: boolean; at: number }>("ws-event", (e) => {
  const p = e.payload;
  if (p.kind === "open") {
    states.set(p.id, "open");
    push(p.id, { dir: "info", data: "Đã kết nối · " + p.data, at: p.at });
  } else if (p.kind === "message") push(p.id, { dir: "in", data: p.data, binary: p.binary, at: p.at });
  else if (p.kind === "close") {
    states.set(p.id, "closed");
    push(p.id, { dir: "info", data: "Đã đóng" + (p.data ? " · " + p.data : ""), at: p.at });
  } else if (p.kind === "error") {
    states.set(p.id, "closed");
    push(p.id, { dir: "error", data: p.data, at: p.at });
  }
});

const pretty = (s: string) => {
  const t = s.trimStart();
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      return JSON.stringify(JSON.parse(s), null, 2);
    } catch {
      /* not JSON */
    }
  }
  return s;
};

/** WebSocket request: connect with the request's headers, send messages, see what arrives. */
export default function WsPanel({ req, ws, onChange }: { req: ApiRequest; ws: Workspace; onChange: (p: Partial<ApiRequest>) => void }) {
  const [, setTick] = useState(0);
  const [hex, setHex] = useState(false);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const f = () => setTick((n) => n + 1);
    subs.add(f);
    return () => void subs.delete(f);
  }, []);
  const state = states.get(req.id) ?? "closed";
  const msgs = (logs.get(req.id) ?? []).filter((m) => !filter || m.data.toLowerCase().includes(filter.toLowerCase()));
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs.length]);

  const connect = async () => {
    setError("");
    const p = prepare(req, ws);
    states.set(req.id, "connecting");
    push(req.id, { dir: "info", data: "Đang kết nối " + p.url, at: Date.now() });
    try {
      // Headers the browser-style handshake sets itself are left out.
      const skip = new Set(["content-type", "content-length", "host", "connection", "upgrade", "sec-websocket-key", "sec-websocket-version"]);
      await invoke("ws_connect", { id: req.id, url: p.url, headers: p.headers.filter(([k]) => !skip.has(k.toLowerCase())), insecure: !!req.insecure });
    } catch (e) {
      states.set(req.id, "closed");
      push(req.id, { dir: "error", data: String(e), at: Date.now() });
    }
  };
  const send = async () => {
    const text = prepare({ ...req, bodyMode: "text" }, ws).body;
    const data = text.kind === "text" ? text.text : req.body;
    try {
      await invoke("ws_send", { id: req.id, data, hex });
      push(req.id, { dir: "out", data, binary: hex, at: Date.now() });
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="ws-panel">
      <div className="ws-bar">
        <span className={"ws-state " + state}>{state === "open" ? "● Đã kết nối" : state === "connecting" ? "◌ Đang kết nối" : "○ Chưa kết nối"}</span>
        <span className="spacer" />
        {state === "closed" ? (
          <button className="primary" onClick={connect}>
            Kết nối
          </button>
        ) : (
          <button className="danger" onClick={() => invoke("ws_close", { id: req.id })}>
            Ngắt
          </button>
        )}
      </div>
      <div className="ws-compose">
        <CodeEditor className="ws-input" lang={hex ? "text" : "json"} value={req.body} onChange={(body) => onChange({ body })} placeholder={hex ? "01 02 ff (hex)" : '{"type":"ping"}  · {{biến}} được thay'} />
        <div className="ws-compose-actions">
          <label className="check">
            <input type="checkbox" checked={hex} onChange={(e) => setHex(e.target.checked)} /> Gửi dạng nhị phân (hex)
          </label>
          <span className="spacer" />
          <button className="primary" disabled={state !== "open"} onClick={send} title="Gửi (Ctrl+Enter)">
            Gửi tin
          </button>
        </div>
      </div>
      {error && <div className="alert small">{error}</div>}
      <div className="ws-log-head">
        <span className="muted">{msgs.length} tin</span>
        <input className="ws-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Lọc…" />
        <button onClick={() => (logs.set(req.id, []), notify())}>Xoá</button>
      </div>
      <div className="ws-log" ref={listRef}>
        {msgs.map((m, i) => (
          <div key={i} className={"ws-msg " + m.dir}>
            <span className="ws-dir">{m.dir === "in" ? "↓" : m.dir === "out" ? "↑" : m.dir === "error" ? "✗" : "·"}</span>
            <span className="ws-time muted">{new Date(m.at).toLocaleTimeString("vi-VN")}</span>
            <pre className="mono">{m.binary ? "[bin] " + m.data : pretty(m.data)}</pre>
          </div>
        ))}
        {msgs.length === 0 && <div className="side-empty">Kết nối rồi gửi tin; tin nhận được hiện ở đây.</div>}
      </div>
    </div>
  );
}
