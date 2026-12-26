import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { api } from "../../lib/api";
import { confirmDialog } from "../../ui/Confirm";
import { openMenu } from "../../ui/ContextMenu";

interface Container {
  ID: string;
  Names: string;
  Image: string;
  State: string;
  Status: string;
  Ports: string;
  CreatedAt?: string;
}
interface Image {
  ID: string;
  Repository: string;
  Tag: string;
  Size: string;
  CreatedSince: string;
}
interface Stat {
  Name: string;
  CPUPerc: string;
  MemUsage: string;
  MemPerc: string;
}

const q = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
const jsonLines = <T,>(out: string): T[] =>
  out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("{"))
    .map((l) => {
      try {
        return JSON.parse(l) as T;
      } catch {
        return null;
      }
    })
    .filter((x): x is T => !!x);

/** Docker on the server of an SSH tab (through the tab's connection): containers, images, logs, shell. */
export default function DockerPanel({ tabId, title, onClose }: { tabId: string; title: string; onClose: () => void }) {
  const [view, setView] = useState<"containers" | "images">("containers");
  const [sudo, setSudo] = useState(() => localStorage.getItem("aodesk.docker.sudo." + title) === "1");
  const [containers, setContainers] = useState<Container[] | null>(null);
  const [images, setImages] = useState<Image[] | null>(null);
  const [stats, setStats] = useState<Record<string, Stat>>({});
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [logs, setLogs] = useState<{ name: string; text: string; follow: boolean } | null>(null);
  const logRef = useRef<HTMLPreElement>(null);

  const docker = sudo ? "sudo -n docker" : "docker";
  const run = async (cmd: string, timeoutMs = 20000) => {
    const [out, code] = await invoke<[string, number]>("ssh_side_exec", { id: tabId, command: cmd, timeoutMs });
    if (code !== 0) {
      if (/permission denied.*docker.sock/i.test(out) && !sudo) throw new Error(out.trim() + "\n→ Bật \"Dùng sudo\" (cần sudo không hỏi mật khẩu), hoặc thêm user vào nhóm docker.");
      if (/command not found|not found/i.test(out) && /docker/.test(out)) throw new Error("Server không có lệnh docker.");
      throw new Error(out.trim() || "Mã thoát " + code);
    }
    return out;
  };

  const load = async () => {
    setError("");
    try {
      if (view === "containers") {
        const out = await run(`${docker} ps -a --no-trunc --format '{{json .}}'`);
        setContainers(jsonLines<Container>(out));
        run(`${docker} stats --no-stream --format '{{json .}}'`, 30000)
          .then((o) => setStats(Object.fromEntries(jsonLines<Stat>(o).map((s) => [s.Name, s]))))
          .catch(() => {});
      } else {
        setImages(jsonLines<Image>(await run(`${docker} images --format '{{json .}}'`)));
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, sudo]);

  const act = async (c: Container, action: string) => {
    if ((action === "rm" || action === "stop" || action === "kill") && !(await confirmDialog({ title: `${action} container ${c.Names}?`, danger: action !== "stop" })))
      return;
    setBusy(c.ID + action);
    try {
      await run(`${docker} ${action} ${action === "rm" ? "-f " : ""}${q(c.ID)}`, 60000);
      await load();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy("");
    }
  };

  const showLogs = async (name: string, follow = false) => {
    try {
      const out = await run(`${docker} logs --tail 500 --timestamps ${q(name)} 2>&1`, 30000);
      setLogs({ name, text: out, follow });
      requestAnimationFrame(() => logRef.current && (logRef.current.scrollTop = logRef.current.scrollHeight));
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  };
  // "Theo dõi": refresh the log every 3 s.
  useEffect(() => {
    if (!logs?.follow) return;
    const t = window.setInterval(() => showLogs(logs.name, true), 3000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logs?.follow, logs?.name]);

  const shell = (c: Container) => {
    // Typed into the tab itself, so the shell is fully interactive.
    api.termWrite(tabId, `${docker} exec -it ${q(c.Names)} sh -c 'command -v bash >/dev/null && exec bash || exec sh'\r`).catch(() => {});
    onClose();
  };
  const typeCmd = (cmd: string) => {
    api.termWrite(tabId, cmd + "\r").catch(() => {});
    onClose();
  };

  const f = filter.toLowerCase();
  const shown = (containers ?? []).filter((c) => !f || (c.Names + c.Image + c.Status).toLowerCase().includes(f));

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal docker-panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="docker-head">
          <h2>Docker · {title}</h2>
          <div className="segmented">
            <button className={view === "containers" ? "active" : ""} onClick={() => setView("containers")}>
              Container
            </button>
            <button className={view === "images" ? "active" : ""} onClick={() => setView("images")}>
              Image
            </button>
          </div>
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Lọc…" />
          <label className="check">
            <input
              type="checkbox"
              checked={sudo}
              onChange={(e) => (setSudo(e.target.checked), localStorage.setItem("aodesk.docker.sudo." + title, e.target.checked ? "1" : "0"))}
            />{" "}
            Dùng sudo
          </label>
          <span className="spacer" />
          <button onClick={load}>⟳</button>
          <button onClick={onClose}>Đóng</button>
        </div>
        {error && <div className="alert small docker-err">{error}</div>}
        {logs ? (
          <div className="docker-logs">
            <div className="row">
              <b>Log {logs.name}</b>
              <span className="muted small">500 dòng cuối</span>
              <span className="spacer" />
              <label className="check">
                <input type="checkbox" checked={logs.follow} onChange={(e) => setLogs({ ...logs, follow: e.target.checked })} /> Theo dõi (3s)
              </label>
              <button onClick={() => typeCmd(`${docker} logs -f --tail 100 ${q(logs.name)}`)}>Mở trong terminal (-f)</button>
              <button onClick={() => navigator.clipboard.writeText(logs.text)}>Chép</button>
              <button onClick={() => setLogs(null)}>‹ Quay lại</button>
            </div>
            <pre ref={logRef} className="mono">{logs.text}</pre>
          </div>
        ) : view === "containers" ? (
          <div className="docker-table-wrap">
            <table className="kh-table docker-table">
              <thead>
                <tr>
                  <th>Tên</th>
                  <th>Image</th>
                  <th>Trạng thái</th>
                  <th>CPU / RAM</th>
                  <th>Cổng</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => {
                  const st = stats[c.Names];
                  const up = c.State === "running";
                  return (
                    <tr key={c.ID} onDoubleClick={() => showLogs(c.Names)}>
                      <td>
                        <span className={"docker-dot " + c.State} /> {c.Names}
                      </td>
                      <td className="muted ellipsis" title={c.Image}>
                        {c.Image}
                      </td>
                      <td>{c.Status}</td>
                      <td className="mono small">{st ? `${st.CPUPerc} · ${st.MemUsage.split("/")[0].trim()}` : ""}</td>
                      <td className="mono small ellipsis" title={c.Ports}>
                        {c.Ports}
                      </td>
                      <td className="nowrap">
                        {up ? (
                          <>
                            <button onClick={() => shell(c)} title="Mở shell trong container (gõ vào tab)">
                              Shell
                            </button>{" "}
                            <button onClick={() => showLogs(c.Names)}>Log</button>{" "}
                            <button disabled={!!busy} onClick={() => act(c, "restart")}>
                              {busy === c.ID + "restart" ? "…" : "Restart"}
                            </button>{" "}
                            <button disabled={!!busy} onClick={() => act(c, "stop")}>
                              {busy === c.ID + "stop" ? "…" : "Stop"}
                            </button>
                          </>
                        ) : (
                          <>
                            <button onClick={() => showLogs(c.Names)}>Log</button>{" "}
                            <button className="primary" disabled={!!busy} onClick={() => act(c, "start")}>
                              {busy === c.ID + "start" ? "…" : "Start"}
                            </button>
                          </>
                        )}{" "}
                        <button
                          onClick={(e) =>
                            openMenu(e, [
                              { label: "Chép ID", onClick: () => navigator.clipboard.writeText(c.ID) },
                              { label: "Inspect (gõ vào terminal)", onClick: () => typeCmd(`${docker} inspect ${q(c.Names)} | less`) },
                              { label: "Top (tiến trình)", onClick: () => typeCmd(`${docker} top ${q(c.Names)}`) },
                              { label: "Kill", danger: true, disabled: !up, onClick: () => act(c, "kill") },
                              { label: "Xoá container", danger: true, separator: true, onClick: () => act(c, "rm") },
                            ])
                          }
                        >
                          ⋯
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {containers && shown.length === 0 && <div className="side-empty">Không có container.</div>}
            {!containers && !error && <div className="side-empty">Đang tải…</div>}
          </div>
        ) : (
          <div className="docker-table-wrap">
            <table className="kh-table docker-table">
              <thead>
                <tr>
                  <th>Repository</th>
                  <th>Tag</th>
                  <th>ID</th>
                  <th>Dung lượng</th>
                  <th>Tạo</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(images ?? [])
                  .filter((i) => !f || (i.Repository + i.Tag).toLowerCase().includes(f))
                  .map((i) => (
                    <tr key={i.ID + i.Tag}>
                      <td>{i.Repository}</td>
                      <td>{i.Tag}</td>
                      <td className="mono small">{i.ID.replace("sha256:", "").slice(0, 12)}</td>
                      <td>{i.Size}</td>
                      <td className="muted">{i.CreatedSince}</td>
                      <td className="nowrap">
                        <button onClick={() => typeCmd(`${docker} pull ${q(i.Repository + ":" + i.Tag)}`)} disabled={i.Repository === "<none>"}>
                          Pull
                        </button>{" "}
                        <button
                          className="danger"
                          onClick={async () => {
                            if (!(await confirmDialog({ title: `Xoá image ${i.Repository}:${i.Tag}?`, danger: true }))) return;
                            try {
                              await run(`${docker} rmi ${q(i.Repository !== "<none>" ? i.Repository + ":" + i.Tag : i.ID)}`, 60000);
                              load();
                            } catch (e) {
                              setError(String((e as Error).message ?? e));
                            }
                          }}
                        >
                          Xoá
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
            {!images && !error && <div className="side-empty">Đang tải…</div>}
          </div>
        )}
      </div>
    </div>
  );
}
