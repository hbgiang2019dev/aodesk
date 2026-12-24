import { FormEvent, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, describeTunnel, SessionConfig, SessionProtocol, SshServer, TunnelConfig } from "../../lib/api";

const PROTOCOLS: { id: SessionProtocol; label: string; port: number }[] = [
  { id: "ssh", label: "SSH", port: 22 },
  { id: "rdp", label: "RDP", port: 3389 },
  { id: "vnc", label: "VNC", port: 5900 },
  { id: "telnet", label: "Telnet", port: 23 },
  { id: "serial", label: "Serial (COM)", port: 115200 },
];
const BAUDS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];
const serialParam = (params: string | null | undefined, key: string, def: string) =>
  new URLSearchParams(params ?? "").get(key) ?? def;
const withParam = (params: string | null | undefined, key: string, value: string) => {
  const p = new URLSearchParams(params ?? "");
  p.set(key, value);
  return p.toString();
};
import SshServerFields from "./SshServerFields";

const SESSION_COLORS = [
  { value: "", label: "Không" },
  { value: "#ff5d6c", label: "Đỏ (production)" },
  { value: "#ffa94d", label: "Cam" },
  { value: "#f5c451", label: "Vàng" },
  { value: "#3fd68b", label: "Xanh lá" },
  { value: "#38d9c0", label: "Ngọc" },
  { value: "#6d8dff", label: "Xanh dương" },
  { value: "#c792ea", label: "Tím" },
];

interface Props {
  initial: SessionConfig;
  folders: string[];
  onSave: (s: SessionConfig) => Promise<void>;
  onCancel: () => void;
}

export default function SessionDialog({ initial, folders, onSave, onCancel }: Props) {
  const [s, setS] = useState<SessionConfig>(initial);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const [sessions, setSessions] = useState<SessionConfig[]>([]);
  const [tunnels, setTunnels] = useState<TunnelConfig[]>([]);

  useEffect(() => {
    api.listSessions().then(setSessions).catch(() => {});
    api.listTunnels().then(setTunnels).catch(() => {});
  }, []);

  const set = (patch: Partial<SessionConfig>) => setS((x) => ({ ...x, ...patch }));
  const selectedTunnels = s.tunnels ?? [];
  const toggleTunnel = (id: string, on: boolean) =>
    set({ tunnels: on ? [...selectedTunnels, id] : selectedTunnels.filter((t) => t !== id) });
  const jumpChoices = sessions.filter((x) => x.id !== s.id && (x.protocol ?? "ssh") === "ssh");
  const proto: SessionProtocol = s.protocol ?? "ssh";
  const rdp = proto !== "ssh";
  const [ports, setPorts] = useState<[string, string][]>([]);
  useEffect(() => {
    if (proto === "serial") api.serialPorts().then(setPorts, () => setPorts([]));
  }, [proto]);
  const switchTo = (p: SessionProtocol) => {
    const oldDefault = PROTOCOLS.find((x) => x.id === proto)?.port;
    const port = !s.port || s.port === oldDefault ? PROTOCOLS.find((x) => x.id === p)!.port : s.port;
    set({ protocol: p, port, ...(p === "serial" && proto !== "serial" ? { host: "" } : {}) });
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (rdp) {
      if (!s.host.trim()) return setError(proto === "serial" ? "Chọn cổng COM" : "Thiếu địa chỉ máy");
    } else {
      if (!s.host.trim() || !s.username.trim()) return setError("Thiếu host hoặc username");
      if (s.auth === "key" && !s.keyPath) return setError("Hãy chọn private key");
    }
    setSaving(true);
    try {
      const fallback = proto === "serial" ? `${s.host.trim()} ${s.port}` : rdp ? s.host.trim() : `${s.username}@${s.host}`;
      await onSave({ ...s, ...(rdp ? { auth: "password" as const } : {}), name: s.name.trim() || fallback });
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <form className="modal" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{initial.id ? "Sửa session" : initial.host ? "Nhân bản session" : `Session ${PROTOCOLS.find((p) => p.id === proto)!.label} mới`}</h2>
        <div className="segmented" style={{ alignSelf: "flex-start" }}>
          {PROTOCOLS.map((p) => (
            <button key={p.id} type="button" className={proto === p.id ? "active" : ""} onClick={() => switchTo(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="row">
          <label className="field grow">
            <span>Tên hiển thị</span>
            <input autoFocus value={s.name} onChange={(e) => set({ name: e.target.value })} placeholder="Để trống: user@host" />
          </label>
          <label className="field grow">
            <span>Thư mục</span>
            <input list="session-folders" value={s.folder} onChange={(e) => set({ folder: e.target.value })} placeholder="(gốc) · VD: Khách hàng/Router" />
            <datalist id="session-folders">
              {folders.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </label>
        </div>

        <div className="field">
          <span>Màu đánh dấu</span>
          <div className="color-pick">
            {SESSION_COLORS.map((c) => (
              <button
                type="button"
                key={c.value}
                title={c.label}
                className={"color-dot" + ((s.color ?? "") === c.value ? " active" : "") + (c.value ? "" : " none")}
                style={c.value ? { background: c.value } : undefined}
                onClick={() => set({ color: c.value || null })}
              />
            ))}
            <span className="muted">Tab của session có viền màu này, dễ phân biệt server production.</span>
          </div>
        </div>

        {rdp ? (
          proto === "serial" ? (
            <fieldset>
              <legend>Cổng serial</legend>
              <div className="row">
                <label className="field grow">
                  <span>Cổng</span>
                  <input list="serial-ports" className="mono" value={s.host} onChange={(e) => set({ host: e.target.value })} placeholder="COM3" spellCheck={false} />
                  <datalist id="serial-ports">
                    {ports.map(([n, d]) => (
                      <option key={n} value={n}>
                        {d}
                      </option>
                    ))}
                  </datalist>
                </label>
                <label className="field">
                  <span>Tốc độ (baud)</span>
                  <select value={s.port} onChange={(e) => set({ port: Number(e.target.value) })}>
                    {!BAUDS.includes(s.port) && <option value={s.port}>{s.port}</option>}
                    {BAUDS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="row">
                {(
                  [
                    ["data", "Data bits", "8", [["8", "8"], ["7", "7"], ["6", "6"], ["5", "5"]]],
                    ["parity", "Parity", "n", [["n", "None"], ["e", "Even"], ["o", "Odd"]]],
                    ["stop", "Stop bits", "1", [["1", "1"], ["2", "2"]]],
                    ["flow", "Flow control", "none", [["none", "None"], ["hw", "RTS/CTS"], ["sw", "XON/XOFF"]]],
                  ] as [string, string, string, [string, string][]][]
                ).map(([key, label, def, opts]) => (
                  <label key={key} className="field grow">
                    <span>{label}</span>
                    <select value={serialParam(s.serialParams, key, def)} onChange={(e) => set({ serialParams: withParam(s.serialParams, key, e.target.value) })}>
                      {opts.map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <p className="help">
                {ports.length ? "Cổng đang có: " + ports.map(([n, d]) => (d ? `${n} (${d})` : n)).join(", ") : "Không thấy cổng COM nào (cắm cáp USB-serial rồi mở lại hộp thoại)."}
              </p>
            </fieldset>
          ) : proto === "rdp" ? (
            <fieldset>
              <legend>Máy Windows</legend>
              <div className="row">
                <label className="field grow">
                  <span>Địa chỉ</span>
                  <input className="mono" value={s.host} onChange={(e) => set({ host: e.target.value })} placeholder="192.168.1.10 hoặc pc.company.local" spellCheck={false} />
                </label>
                <label className="field" style={{ width: 90 }}>
                  <span>Port</span>
                  <input type="number" value={s.port} onChange={(e) => set({ port: Number(e.target.value) || 3389 })} />
                </label>
              </div>
              <div className="row">
                <label className="field grow">
                  <span>Tài khoản</span>
                  <input value={s.username} onChange={(e) => set({ username: e.target.value })} placeholder="DOMAIN\\user hoặc user (trống: hỏi khi kết nối)" spellCheck={false} />
                </label>
                <label className="field grow">
                  <span>Mật khẩu</span>
                  <input type="password" value={s.password ?? ""} onChange={(e) => set({ password: e.target.value })} placeholder="Trống: Windows hỏi khi kết nối" />
                </label>
              </div>
              <label className="check">
                <input type="checkbox" checked={!!s.rdpFullscreen} onChange={(e) => set({ rdpFullscreen: e.target.checked })} />
                Toàn màn hình
              </label>
              <p className="help">
                Mở bằng Remote Desktop Connection của Windows (mstsc). Mật khẩu được giao cho Windows Credential Manager (mục TERMSRV/địa chỉ) để mstsc tự đăng nhập. Muốn đi qua mạng nội bộ, tạo tunnel local (vd 127.0.0.1:13389 → máy:3389) rồi đặt địa chỉ là 127.0.0.1 port 13389.
              </p>
            </fieldset>
          ) : (
            <fieldset>
              <legend>{proto === "vnc" ? "Máy VNC" : "Máy Telnet"}</legend>
              <div className="row">
                <label className="field grow">
                  <span>Địa chỉ</span>
                  <input className="mono" value={s.host} onChange={(e) => set({ host: e.target.value })} placeholder="192.168.1.1" spellCheck={false} />
                </label>
                <label className="field" style={{ width: 90 }}>
                  <span>Port</span>
                  <input type="number" value={s.port} onChange={(e) => set({ port: Number(e.target.value) || 0 })} />
                </label>
              </div>
              {proto === "vnc" && (
                <label className="field">
                  <span>Mật khẩu VNC (chỉ TightVNC nhận tự động)</span>
                  <input type="password" value={s.password ?? ""} onChange={(e) => set({ password: e.target.value })} />
                </label>
              )}
              <p className="help">
                {proto === "vnc"
                  ? "Mở bằng phần mềm xem VNC đã cài (RealVNC, TightVNC, UltraVNC, TigerVNC, TurboVNC)."
                  : "Telnet không mã hoá: chỉ dùng cho thiết bị mạng nội bộ (switch, router cũ). Mở trong một tab terminal."}
              </p>
            </fieldset>
          )

        ) : (
          <>
        <fieldset>
          <legend>SSH server</legend>
          <SshServerFields
            value={s}
            onChange={(patch: Partial<SshServer>) => set(patch)}
            secretHelp="Để trống mật khẩu/passphrase nếu muốn được hỏi mỗi lần kết nối."
          />
        </fieldset>

        <fieldset>
          <legend>Kết nối qua</legend>
          <label className="field">
            <span>Jump host (SSH gateway)</span>
            <select value={s.jumpSession ?? ""} onChange={(e) => set({ jumpSession: e.target.value || null })}>
              <option value="">Không: kết nối trực tiếp</option>
              {jumpChoices.length > 0 && (
                <optgroup label="Session đã lưu">
                  {jumpChoices.map((x) => (
                    <option key={x.id} value={x.id}>
                      {(x.folder ? x.folder + "/" : "") + x.name} ({x.username}@{x.host}:{x.port})
                    </option>
                  ))}
                </optgroup>
              )}
              {tunnels.length > 0 && (
                <optgroup label="SSH server của tunnel">
                  {tunnels.map((t) => (
                    <option key={t.id} value={"tunnel:" + t.id}>
                      Qua {t.ssh.username}@{t.ssh.host}:{t.ssh.port} (tunnel {t.name})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          <p className="help">
            Kết nối tới server qua một session đã lưu (giống <code>ssh -J</code>); host ở trên là địa chỉ nhìn từ jump host.
            Jump host dùng mật khẩu/key đã lưu trong session của nó.
          </p>
          <div className="field">
            <span>Bật tunnel trước khi kết nối</span>
            {tunnels.length === 0 && <p className="help">Chưa có tunnel nào. Tạo ở trang Tunnels.</p>}
            {tunnels.map((t) => (
              <label key={t.id} className="check">
                <input type="checkbox" checked={selectedTunnels.includes(t.id)} onChange={(e) => toggleTunnel(t.id, e.target.checked)} />
                {t.name || describeTunnel(t)} <span className="muted">({describeTunnel(t)})</span>
              </label>
            ))}
          </div>
          <p className="help">
            Tunnel được bật và chờ chạy xong rồi mới kết nối. VD: tunnel local 127.0.0.1:2222 → máy-nội-bộ:22, rồi đặt host session là 127.0.0.1 port 2222.
          </p>
          {!s.jumpSession &&
            tunnels
              .filter((t) => selectedTunnels.includes(t.id))
              .filter((t) => {
                const local = ["127.0.0.1", "localhost", t.bindHost].includes(s.host.trim());
                return !(t.kind === "local" && local && Number(s.port) === t.bindPort);
              })
              .map((t) => (
                <div key={t.id} className="alert small">
                  Session đang kết nối thẳng tới {s.host}:{s.port}, không đi qua tunnel «{t.name}» (tunnel này chuyển{" "}
                  {describeTunnel(t)}). Nếu {s.host} chỉ vào được từ phía {t.ssh.host}, hãy đi qua SSH server của tunnel.{" "}
                  <button type="button" onClick={() => set({ jumpSession: "tunnel:" + t.id })}>
                    Đi qua {t.ssh.host}
                  </button>
                </div>
              ))}
        </fieldset>

        <label className="field">
          <span>Thư mục mặc định khi mở</span>
          <input
            className="mono"
            value={s.startDir ?? ""}
            onChange={(e) => set({ startDir: e.target.value })}
            placeholder="Để trống = thư mục home · VD: /var/www/app hoặc ~/projects"
            spellCheck={false}
          />
        </label>
        <label className="field">
          <span>Thư mục mặc định trên máy này (panel This PC)</span>
          <div className="row">
            <input
              className="mono grow"
              value={s.localStartDir ?? ""}
              onChange={(e) => set({ localStartDir: e.target.value })}
              placeholder="Để trống = giữ thư mục đang mở · VD: D:\\Projects\\web"
              spellCheck={false}
            />
            <button
              type="button"
              onClick={async () => {
                const dir = await open({ directory: true, multiple: false, title: "Chọn thư mục trên máy này" });
                if (typeof dir === "string") set({ localStartDir: dir });
              }}
            >
              Chọn…
            </button>
          </div>
        </label>
        <p className="help">Terminal và SFTP mở sẵn thư mục này. Khi tự kết nối lại sẽ về thư mục đang đứng trước lúc mất kết nối.</p>

        <label className="check">
          <input type="checkbox" checked={s.trackCwd !== false} onChange={(e) => set({ trackCwd: e.target.checked })} />
          Theo dõi thư mục đang đứng để kết nối lại đúng chỗ (tắt nếu server là Windows hoặc shell không phải sh/bash/zsh)
        </label>
        <label className="check" style={{ opacity: s.trackCwd !== false ? 1 : 0.5 }}>
          <input
            type="checkbox"
            disabled={s.trackCwd === false}
            checked={s.trackCwd !== false && !!s.sftpFollow}
            onChange={(e) => set({ sftpFollow: e.target.checked })}
          />
          SFTP tự chuyển theo thư mục của terminal (cd đến đâu, panel SFTP mở thư mục đó)
        </label>

          </>
        )}

        {error && <div className="alert">{error}</div>}

        <div className="modal-actions">
          <button type="button" onClick={onCancel}>
            Huỷ
          </button>
          <button type="submit" className="primary" disabled={saving}>
            Lưu
          </button>
        </div>
      </form>
    </div>
  );
}
