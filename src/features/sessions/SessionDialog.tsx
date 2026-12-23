import { FormEvent, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, describeTunnel, SessionConfig, SshServer, TunnelConfig } from "../../lib/api";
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
  const jumpChoices = sessions.filter((x) => x.id !== s.id);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!s.host.trim() || !s.username.trim()) return setError("Thiếu host hoặc username");
    if (s.auth === "key" && !s.keyPath) return setError("Hãy chọn private key");
    setSaving(true);
    try {
      await onSave({ ...s, name: s.name.trim() || `${s.username}@${s.host}` });
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <form className="modal" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{initial.id ? "Sửa session" : initial.host ? "Nhân bản session" : "Session SSH mới"}</h2>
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
