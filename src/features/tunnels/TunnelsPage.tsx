import { useEffect, useState } from "react";
import Icon from "../../ui/Icon";
import { confirmDialog } from "../../ui/Confirm";
import { listen } from "@tauri-apps/api/event";
import { api, describeTunnel, newTunnel, TunnelConfig, TunnelStats, TunnelStatus, TunnelStatusEvent } from "../../lib/api";
import TunnelDialog from "./TunnelDialog";
import TrafficChart, { RECEIVED_COLOR, SENT_COLOR } from "./TrafficChart";
import { formatBytes, history, sample } from "./tunnelStats";

const COLLAPSED_KEY = "aotun.tunnelGroupsCollapsed";

const KIND_LABEL = { local: "L", remote: "R", dynamic: "D" } as const;

const STATE_LABEL: Record<TunnelStatus["state"], string> = {
  stopped: "Đã dừng",
  connecting: "Đang kết nối…",
  running: "Đang chạy",
  error: "Lỗi",
};

export default function TunnelsPage() {
  const [tunnels, setTunnels] = useState<TunnelConfig[]>([]);
  const [statuses, setStatuses] = useState<Record<string, TunnelStatus>>({});
  const [editing, setEditing] = useState<TunnelConfig | null>(null);
  const [error, setError] = useState("");
  const [stats, setStats] = useState<Record<string, TunnelStats>>({});
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]"));
    } catch {
      return new Set();
    }
  });
  const toggleGroup = (g: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(g)) n.delete(g);
      else n.add(g);
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...n]));
      return n;
    });

  // Traffic: sample the counters every second while the page is open.
  useEffect(() => {
    const tick = () => sample().then(setStats).catch(() => {});
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, []);

  async function reload() {
    try {
      const [list, st] = await Promise.all([api.listTunnels(), api.tunnelStatuses()]);
      setTunnels(list);
      setStatuses(st);
    } catch (e) {
      setError(String(e));
    }
  }

  useEffect(() => {
    reload();
    const unlisten = listen<TunnelStatusEvent>("tunnel-status", (e) =>
      setStatuses((s) => ({ ...s, [e.payload.id]: e.payload.status })),
    );
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  async function run(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
    } catch (e) {
      setError(String(e));
    }
  }

  async function save(t: TunnelConfig) {
    await api.saveTunnel(t);
    setEditing(null);
    await reload();
  }

  async function remove(t: TunnelConfig) {
    if (!(await confirmDialog({ title: `Xoá tunnel "${t.name}"?`, danger: true }))) return;
    await run(() => api.deleteTunnel(t.id));
    await reload();
  }

  // Groups in name order; tunnels without a group last.
  const byGroup = new Map<string, TunnelConfig[]>();
  for (const t of tunnels) byGroup.set(t.group ?? "", [...(byGroup.get(t.group ?? "") ?? []), t]);
  const groups = [...byGroup.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));

  function row(t: TunnelConfig) {
    const st = statuses[t.id] ?? { state: "stopped" };
    const active = st.state !== "stopped";
    const s = stats[t.id];
    const h = history.get(t.id) ?? [];
    const now = h[h.length - 1];
    return (
      <tr key={t.id} onDoubleClick={() => setEditing(t)}>
        <td>
          <span className={"status " + st.state} title={st.state === "error" ? st.message : ""}>
            <span className="dot" />
            {STATE_LABEL[st.state]}
          </span>
          {st.state === "error" && <div className="status-msg">{st.message}</div>}
        </td>
        <td>
          {t.name}
          {t.autoStart && (
            <span className="tag" title="Tự chạy khi mở app">
              auto
            </span>
          )}
        </td>
        <td>
          <span className={"kind " + t.kind}>{KIND_LABEL[t.kind]}</span>
        </td>
        <td className="mono">{describeTunnel(t)}</td>
        <td className="mono">
          {t.ssh.username}@{t.ssh.host}:{t.ssh.port}
        </td>
        <td>
          {s ? (
            <div className="traffic">
              <TrafficChart data={h} />
              <div className="traffic-num">
                <div title="Kết nối đang mở / tổng số kết nối từ khi mở app">
                  {s.active} kết nối <span className="muted">/ {s.total}</span>
                </div>
                <div className="muted" title={`Tổng: gửi ${formatBytes(s.sent)}, nhận ${formatBytes(s.received)}`}>
                  ↑{formatBytes(now?.sent ?? 0)}/s ↓{formatBytes(now?.received ?? 0)}/s
                </div>
              </div>
            </div>
          ) : (
            <span className="muted">{active ? "chưa có kết nối" : "—"}</span>
          )}
        </td>
        <td className="actions">
          {active ? (
            <button onClick={() => run(() => api.stopTunnel(t.id))}>
              <Icon name="stop" size={13} /> Dừng
            </button>
          ) : (
            <button className="primary" onClick={() => run(() => api.startTunnel(t.id))}>
              <Icon name="play" size={13} /> Chạy
            </button>
          )}
          <button onClick={() => setEditing(t)}>Sửa</button>
          <button className="danger" onClick={() => remove(t)}>
            Xoá
          </button>
        </td>
      </tr>
    );
  }

  return (
    <div className="page">
      <header className="page-header">
        <h1>Tunnels</h1>
        <div className="toolbar">
          <button className="primary" onClick={() => setEditing(newTunnel())}>
            <Icon name="plus" size={14} /> Tunnel mới
          </button>
          <button onClick={() => run(api.startAllTunnels)}><Icon name="play" size={13} /> Chạy tất cả</button>
          <button onClick={() => run(api.stopAllTunnels)}><Icon name="stop" size={13} /> Dừng tất cả</button>
        </div>
      </header>

      {error && <div className="alert">{error}</div>}

      {tunnels.length === 0 ? (
        <div className="empty">
          Chưa có tunnel nào. Bấm <b>+ Tunnel mới</b> để tạo.
        </div>
      ) : (
        <table className="tunnels">
          <thead>
            <tr>
              <th>Trạng thái</th>
              <th>Tên</th>
              <th>Loại</th>
              <th>Chuyển tiếp</th>
              <th>SSH server</th>
              <th>
                Lưu lượng 60s{" "}
                <span className="traffic-legend">
                  <i style={{ background: SENT_COLOR }} /> gửi <i style={{ background: RECEIVED_COLOR }} /> nhận
                </span>
              </th>
              <th></th>
            </tr>
          </thead>
          {groups.map(([group, list]) => {
            const runningCount = list.filter((t) => (statuses[t.id]?.state ?? "stopped") === "running").length;
            const isCollapsed = collapsed.has(group);
            return (
              <tbody key={group || "-"}>
                {groups.length > 1 || group ? (
                  <tr className="tunnel-group">
                    <td colSpan={7}>
                      <div className="tunnel-group-row">
                        <button className="icon-btn" onClick={() => toggleGroup(group)} title={isCollapsed ? "Mở" : "Thu gọn"}>
                          <Icon name={isCollapsed ? "chevronRight" : "chevronDown"} size={14} />
                        </button>
                        <Icon name="folder" size={14} />
                        <b>{group || "Không nhóm"}</b>
                        <span className="muted">
                          {runningCount}/{list.length} đang chạy
                        </span>
                        <span className="spacer" />
                        <button onClick={() => run(() => Promise.all(list.map((t) => api.startTunnel(t.id))))}>
                          <Icon name="play" size={13} /> Chạy nhóm
                        </button>
                        <button onClick={() => run(() => Promise.all(list.map((t) => api.stopTunnel(t.id))))}>
                          <Icon name="stop" size={13} /> Dừng nhóm
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : null}
                {!isCollapsed && list.map((t) => row(t))}
              </tbody>
            );
          })}
        </table>
      )}

      {editing && (
        <TunnelDialog
          initial={editing}
          groups={groups.map(([g]) => g).filter(Boolean)}
          onSave={save}
          onCancel={() => setEditing(null)}
        />
      )}
    </div>
  );
}
