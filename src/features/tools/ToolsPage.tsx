import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";

type Tool = "ping" | "tracert" | "pathping" | "nslookup" | "ports";

const TOOLS: { id: Tool; label: string; help: string }[] = [
  { id: "ping", label: "Ping", help: "Kiểm tra máy có trả lời và độ trễ (ICMP)." },
  { id: "tracert", label: "Traceroute", help: "Các chặng router từ máy này tới đích." },
  { id: "pathping", label: "Pathping", help: "Như traceroute, đo thêm tỉ lệ mất gói ở từng chặng (chạy khá lâu)." },
  { id: "nslookup", label: "DNS", help: "Tra DNS: nslookup và địa chỉ hệ thống phân giải được." },
  { id: "ports", label: "Kiểm tra cổng", help: "Thử mở kết nối TCP tới từng cổng: biết dịch vụ có đang nghe và firewall có chặn không." },
];

const COMMON_PORTS = "22,80,443,3389,3306,5432,6379,8080,8443,27017";

interface PortResult {
  port: number;
  open: boolean;
  ms: number;
  error?: string | null;
}

const PORT_NAMES: Record<number, string> = {
  21: "FTP", 22: "SSH", 23: "Telnet", 25: "SMTP", 53: "DNS", 80: "HTTP", 110: "POP3", 143: "IMAP", 443: "HTTPS", 445: "SMB",
  1433: "SQL Server", 1521: "Oracle", 2375: "Docker", 3306: "MySQL", 3389: "RDP", 5432: "PostgreSQL", 5672: "RabbitMQ",
  5900: "VNC", 6379: "Redis", 8080: "HTTP alt", 8443: "HTTPS alt", 9200: "Elasticsearch", 27017: "MongoDB",
};

/** "22,80,8000-8010" → port list. */
function parsePorts(s: string): number[] {
  const out = new Set<number>();
  for (const part of s.split(/[\s,;]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error(`Cổng không hợp lệ: ${part}`);
    const a = Number(m[1]), b = Number(m[2] ?? m[1]);
    if (a < 1 || b > 65535 || a > b) throw new Error(`Cổng không hợp lệ: ${part}`);
    for (let p = a; p <= b; p++) out.add(p);
  }
  return [...out];
}

const HIST_KEY = "aodesk.tools.hosts";

export default function ToolsPage() {
  const [tool, setTool] = useState<Tool>("ping");
  const [target, setTarget] = useState("");
  const [continuous, setContinuous] = useState(false);
  const [ports, setPorts] = useState(COMMON_PORTS);
  const [lines, setLines] = useState<string[]>([]);
  const [portResults, setPortResults] = useState<PortResult[] | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [recent, setRecent] = useState<string[]>(() => JSON.parse(localStorage.getItem(HIST_KEY) ?? "[]"));
  const outRef = useRef<HTMLPreElement>(null);
  const runRef = useRef<string | null>(null);

  useEffect(() => {
    const un = listen<{ runId: string; line?: string | null; done: boolean; code?: number | null }>("net-output", (e) => {
      const p = e.payload;
      if (p.runId !== runRef.current) return;
      if (p.line != null) setLines((l) => (l.length > 5000 ? [...l.slice(-4000), p.line!] : [...l, p.line!]));
      if (p.done) {
        setLines((l) => [...l, p.code == null ? "— đã dừng —" : `— xong (mã thoát ${p.code}) —`]);
        setRunning(null);
        runRef.current = null;
      }
    });
    return () => {
      un.then((f) => f());
    };
  }, []);
  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const remember = (h: string) => {
    const next = [h, ...recent.filter((x) => x !== h)].slice(0, 15);
    setRecent(next);
    localStorage.setItem(HIST_KEY, JSON.stringify(next));
  };

  const start = async () => {
    const host = target.trim();
    if (!host) return setError("Nhập địa chỉ hoặc tên máy");
    setError("");
    remember(host);
    setPortResults(null);
    if (tool === "ports") {
      let list: number[];
      try {
        list = parsePorts(ports);
      } catch (e) {
        return setError(String((e as Error).message));
      }
      setLines([]);
      setRunning("ports");
      try {
        const r = await invoke<PortResult[]>("net_ports", { host, ports: list, timeoutMs: 1500 });
        setPortResults(r);
      } catch (e) {
        setError(String(e));
      } finally {
        setRunning(null);
      }
      return;
    }
    const id = crypto.randomUUID();
    runRef.current = id;
    setRunning(id);
    setLines([]);
    if (tool === "nslookup") {
      invoke<string[]>("net_resolve", { host }).then(
        (ips) => setLines((l) => [`Hệ thống phân giải ${host} → ${ips.join(", ") || "(không có)"}`, "", ...l]),
        (e) => setLines((l) => [`Hệ thống không phân giải được ${host}: ${e}`, "", ...l]),
      );
    }
    invoke("net_run", { runId: id, tool, target: host, continuous: tool === "ping" && continuous }).catch((e) => {
      setError(String(e));
      setRunning(null);
      runRef.current = null;
    });
  };
  const stop = () => running && running !== "ports" && invoke("net_stop", { runId: running });

  const info = TOOLS.find((t) => t.id === tool)!;
  const open = portResults?.filter((p) => p.open) ?? [];
  return (
    <div className="tools-page">
      <div className="page-head">
        <h1>Công cụ mạng</h1>
      </div>
      <div className="segmented tools-tabs">
        {TOOLS.map((t) => (
          <button key={t.id} className={tool === t.id ? "active" : ""} onClick={() => !running && setTool(t.id)} disabled={!!running && tool !== t.id}>
            {t.label}
          </button>
        ))}
      </div>
      <p className="help">{info.help}</p>
      <form
        className="tools-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!running) start();
        }}
      >
        <input className="mono grow" list="tools-recent" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="Địa chỉ IP hoặc tên máy, vd 10.10.5.34 hoặc google.com" spellCheck={false} autoFocus />
        <datalist id="tools-recent">
          {recent.map((h) => (
            <option key={h} value={h} />
          ))}
        </datalist>
        {tool === "ports" && <input className="mono tools-ports" value={ports} onChange={(e) => setPorts(e.target.value)} placeholder="22,80,443,8000-8100" title="Danh sách cổng, có thể dùng khoảng 8000-8100" />}
        {tool === "ping" && (
          <label className="check">
            <input type="checkbox" checked={continuous} onChange={(e) => setContinuous(e.target.checked)} /> Liên tục
          </label>
        )}
        {running && running !== "ports" ? (
          <button type="button" className="danger" onClick={stop}>
            Dừng
          </button>
        ) : (
          <button type="submit" className="primary" disabled={!!running}>
            {running ? "Đang chạy…" : "Chạy"}
          </button>
        )}
      </form>
      {error && <div className="alert small">{error}</div>}
      {tool === "ports" ? (
        portResults && (
          <div className="tools-ports-result">
            <div className="muted">
              {open.length}/{portResults.length} cổng mở
            </div>
            <table className="cookie-table">
              <thead>
                <tr>
                  <th>Cổng</th>
                  <th>Dịch vụ thường gặp</th>
                  <th>Trạng thái</th>
                  <th>Thời gian</th>
                </tr>
              </thead>
              <tbody>
                {[...portResults].sort((a, b) => Number(b.open) - Number(a.open) || a.port - b.port).slice(0, 2000).map((p) => (
                  <tr key={p.port}>
                    <td className="mono">{p.port}</td>
                    <td className="muted">{PORT_NAMES[p.port] ?? ""}</td>
                    <td className={p.open ? "port-open" : "port-closed"}>{p.open ? "● Mở" : "○ Đóng · " + (p.error ?? "")}</td>
                    <td className="muted">{p.ms} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <pre ref={outRef} className="tools-out mono">
          {lines.length ? lines.join("\n") : <span className="muted">Kết quả hiện ở đây.</span>}
        </pre>
      )}
    </div>
  );
}
