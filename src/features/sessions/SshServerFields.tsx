import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../../lib/api";
import { SshServer } from "../../lib/api";

interface Props {
  value: SshServer;
  onChange: (patch: Partial<SshServer>) => void;
  /** Shown under the password field, e.g. "leave empty to be asked when connecting". */
  secretHelp?: string;
}

export default function SshServerFields({ value: s, onChange, secretHelp }: Props) {
  const [agents, setAgents] = useState<string[] | null>(null);
  useEffect(() => {
    if (s.auth === "agent" && agents === null) api.sshAgentStatus().then(setAgents).catch(() => setAgents([]));
  }, [s.auth]);

  async function browseKey() {
    const path = await open({ multiple: false, directory: false, title: "Chọn private key" });
    if (typeof path === "string") onChange({ keyPath: path });
  }

  return (
    <>
      <div className="row">
        <label className="field grow">
          <span>Host</span>
          <input value={s.host} onChange={(e) => onChange({ host: e.target.value })} placeholder="example.com" />
        </label>
        <label className="field port">
          <span>Cổng</span>
          <input type="number" min={1} max={65535} value={s.port} onChange={(e) => onChange({ port: Number(e.target.value) })} />
        </label>
      </div>
      <label className="field">
        <span>Username</span>
        <input value={s.username} onChange={(e) => onChange({ username: e.target.value })} />
      </label>

      <div className="segmented">
        <button type="button" className={s.auth === "password" ? "active" : ""} onClick={() => onChange({ auth: "password" })}>
          Mật khẩu
        </button>
        <button type="button" className={s.auth === "key" ? "active" : ""} onClick={() => onChange({ auth: "key" })}>
          Private key
        </button>
        <button type="button" className={s.auth === "agent" ? "active" : ""} onClick={() => onChange({ auth: "agent" })}>
          SSH agent / Pageant
        </button>
      </div>

      {s.auth === "agent" ? (
        <p className="help">
          Dùng key đang nạp trong OpenSSH Authentication Agent của Windows (ssh-add) hoặc Pageant của PuTTY. AoDesk
          không cần biết file key hay passphrase.
          <br />
          {agents === null
            ? "Đang kiểm tra agent…"
            : agents.length
              ? "Đang chạy: " + agents.join(" · ")
              : "Chưa thấy agent nào đang chạy trên máy này."}
        </p>
      ) : s.auth === "password" ? (
        <label className="field">
          <span>Mật khẩu</span>
          <input type="password" value={s.password ?? ""} onChange={(e) => onChange({ password: e.target.value })} />
        </label>
      ) : (
        <>
          <label className="field">
            <span>File private key</span>
            <div className="row">
              <input className="grow" value={s.keyPath ?? ""} onChange={(e) => onChange({ keyPath: e.target.value })} />
              <button type="button" onClick={browseKey}>
                Chọn…
              </button>
            </div>
          </label>
          <label className="field">
            <span>Passphrase (nếu key có mã hoá)</span>
            <input type="password" value={s.passphrase ?? ""} onChange={(e) => onChange({ passphrase: e.target.value })} />
          </label>
        </>
      )}
      {secretHelp && <p className="help">{secretHelp}</p>}
    </>
  );
}
