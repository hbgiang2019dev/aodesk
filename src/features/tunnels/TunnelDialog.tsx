import { FormEvent, useState } from "react";
import { SshServer, TunnelConfig, TunnelKind } from "../../lib/api";
import SshServerFields from "../sessions/SshServerFields";

interface Props {
  initial: TunnelConfig;
  /** Existing group names, offered as suggestions. */
  groups?: string[];
  onSave: (t: TunnelConfig) => Promise<void>;
  onCancel: () => void;
}

const KINDS: { id: TunnelKind; label: string; help: string }[] = [
  {
    id: "local",
    label: "Local (-L)",
    help: "Mở cổng trên máy này; kết nối vào đó được SSH server chuyển tới đích.",
  },
  {
    id: "remote",
    label: "Remote (-R)",
    help: "SSH server mở cổng; kết nối vào đó được chuyển về đích từ máy này.",
  },
  {
    id: "dynamic",
    label: "Dynamic (-D)",
    help: "SOCKS5 proxy trên máy này, mọi kết nối đi ra qua SSH server.",
  },
];

export default function TunnelDialog({ initial, groups = [], onSave, onCancel }: Props) {
  const [t, setT] = useState<TunnelConfig>(initial);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const set = (patch: Partial<TunnelConfig>) => setT((x) => ({ ...x, ...patch }));
  const setSsh = (patch: Partial<SshServer>) => setT((x) => ({ ...x, ssh: { ...x.ssh, ...patch } }));

  function changeKind(kind: TunnelKind) {
    // Sensible default bind address: local listeners on loopback, remote ones on the server's loopback.
    set({ kind, bindHost: kind === "remote" ? "localhost" : "127.0.0.1" });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!t.name.trim()) return setError("Hãy đặt tên cho tunnel");
    if (!t.ssh.host.trim() || !t.ssh.username.trim()) return setError("Thiếu host hoặc username của SSH server");
    if (t.ssh.auth === "key" && !t.ssh.keyPath) return setError("Hãy chọn private key");
    if (t.kind !== "dynamic" && (!t.targetHost.trim() || !t.targetPort)) return setError("Thiếu địa chỉ đích");
    setSaving(true);
    try {
      await onSave({ ...t, group: (t.group ?? "").trim() });
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  }

  const kindInfo = KINDS.find((k) => k.id === t.kind)!;
  const bindLabel = t.kind === "remote" ? "Cổng mở trên SSH server" : "Cổng mở trên máy này";
  const targetLabel = t.kind === "remote" ? "Đích (nhìn từ máy này)" : "Đích (nhìn từ SSH server)";

  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <form className="modal" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{initial.id ? "Sửa tunnel" : "Tunnel mới"}</h2>

        <div className="row">
          <label className="field grow">
            <span>Tên</span>
            <input autoFocus value={t.name} onChange={(e) => set({ name: e.target.value })} placeholder="VD: Postgres production" />
          </label>
          <label className="field grow">
            <span>Nhóm</span>
            <input list="tunnel-groups" value={t.group ?? ""} onChange={(e) => set({ group: e.target.value })} placeholder="(không nhóm) · VD: Dự án A" />
            <datalist id="tunnel-groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </label>
        </div>

        <fieldset>
          <legend>Loại tunnel</legend>
          <div className="segmented">
            {KINDS.map((k) => (
              <button type="button" key={k.id} className={t.kind === k.id ? "active" : ""} onClick={() => changeKind(k.id)}>
                {k.label}
              </button>
            ))}
          </div>
          <p className="help">{kindInfo.help}</p>

          <div className="row">
            <label className="field grow">
              <span>{bindLabel}</span>
              <input value={t.bindHost} onChange={(e) => set({ bindHost: e.target.value })} />
            </label>
            <label className="field port">
              <span>Cổng</span>
              <input type="number" min={1} max={65535} value={t.bindPort} onChange={(e) => set({ bindPort: Number(e.target.value) })} />
            </label>
          </div>

          {t.kind !== "dynamic" && (
            <div className="row">
              <label className="field grow">
                <span>{targetLabel}</span>
                <input value={t.targetHost} onChange={(e) => set({ targetHost: e.target.value })} />
              </label>
              <label className="field port">
                <span>Cổng</span>
                <input type="number" min={1} max={65535} value={t.targetPort} onChange={(e) => set({ targetPort: Number(e.target.value) })} />
              </label>
            </div>
          )}
        </fieldset>

        <fieldset>
          <legend>SSH server</legend>
          <SshServerFields value={t.ssh} onChange={setSsh} />
        </fieldset>

        <label className="check">
          <input type="checkbox" checked={t.autoStart} onChange={(e) => set({ autoStart: e.target.checked })} />
          Tự chạy tunnel khi mở AoDesk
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
