import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { api, SessionConfig } from "../../lib/api";
import { choiceDialog } from "../../ui/Confirm";

interface KeyInfo {
  path: string;
  publicKey: string;
  algorithm: string;
  fingerprint: string;
  comment: string;
  encrypted: boolean;
  hasPrivate: boolean;
}

/** Settings card: SSH keys of this PC (~/.ssh), create one, install it on a server. */
export default function SshKeysCard() {
  const [keys, setKeys] = useState<KeyInfo[] | null>(null);
  const [sessions, setSessions] = useState<SessionConfig[]>([]);
  const [form, setForm] = useState<{ name: string; kind: string; comment: string; pass: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [installFor, setInstallFor] = useState<KeyInfo | null>(null);
  const [target, setTarget] = useState("");

  const reload = () => invoke<KeyInfo[]>("ssh_keys_list").then(setKeys).catch((e) => setError(String(e)));
  useEffect(() => {
    reload();
    api.listSessions().then((l) => setSessions(l.filter((s) => (s.protocol ?? "ssh") === "ssh"))).catch(() => {});
  }, []);

  const generate = async () => {
    if (!form) return;
    setBusy("gen");
    setError("");
    try {
      const k = await invoke<KeyInfo>("ssh_key_generate", { name: form.name, kind: form.kind, comment: form.comment, passphrase: form.pass || null });
      setMsg(`Đã tạo ${k.path} (${k.fingerprint})`);
      setForm(null);
      reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };

  const install = async () => {
    const k = installFor;
    const s = sessions.find((x) => x.id === target);
    if (!k || !s) return;
    setBusy("install");
    setError("");
    try {
      const added = await invoke<boolean>("ssh_key_install", { sessionId: s.id, publicKey: k.publicKey });
      setInstallFor(null);
      const useIt =
        s.auth !== "key" || s.keyPath !== k.path
          ? await choiceDialog({
              title: added ? "Đã thêm khoá lên server" : "Server đã có khoá này",
              message: `Chuyển session "${s.name}" sang đăng nhập bằng khoá ${k.path.split(/[\\/]/).pop()}? Mật khẩu đã lưu sẽ được xoá khỏi session.`,
              choices: [
                { value: "yes", label: "Dùng khoá", kind: "primary" },
                { value: "no", label: "Giữ như cũ" },
              ],
            })
          : "no";
      if (useIt === "yes") {
        await api.saveSession({ ...s, auth: "key", keyPath: k.path, password: null });
        setMsg(`Session "${s.name}" giờ đăng nhập bằng khoá. Thử kết nối lại để kiểm tra.`);
      } else setMsg(added ? `Đã thêm khoá vào ~/.ssh/authorized_keys của ${s.username}@${s.host}.` : `${s.username}@${s.host} đã có khoá này.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="card">
      <h3>Khoá SSH</h3>
      <p className="help">
        Khoá trong thư mục <code>%USERPROFILE%\.ssh</code>. Tạo khoá mới, rồi "Cài lên server" để đăng nhập không cần mật khẩu (như ssh-copy-id). Session cần
        đăng nhập được (đã lưu mật khẩu) để cài khoá.
      </p>
      {keys && keys.length > 0 && (
        <table className="kh-table">
          <thead>
            <tr>
              <th>File</th>
              <th>Loại</th>
              <th>Fingerprint</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.path}>
                <td title={k.path}>
                  {k.path.split(/[\\/]/).pop()}
                  {k.encrypted && <span className="muted"> · có passphrase</span>}
                  {k.comment && <div className="muted small">{k.comment}</div>}
                </td>
                <td>{k.algorithm.replace("ssh-", "")}</td>
                <td className="mono small">{k.fingerprint}</td>
                <td className="nowrap">
                  <button onClick={() => (navigator.clipboard.writeText(k.publicKey), setMsg("Đã chép public key."))} disabled={!k.publicKey}>
                    Chép public key
                  </button>{" "}
                  <button onClick={() => (setInstallFor(k), setTarget(sessions[0]?.id ?? ""))} disabled={!k.publicKey}>
                    Cài lên server…
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {keys && keys.length === 0 && <p className="muted">Chưa có khoá nào trong ~/.ssh.</p>}
      {installFor && (
        <div className="row">
          <span>Cài {installFor.path.split(/[\\/]/).pop()} lên</span>
          <select className="grow" value={target} onChange={(e) => setTarget(e.target.value)}>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.username}@{s.host})
              </option>
            ))}
          </select>
          <button className="primary" disabled={!target || busy === "install"} onClick={install}>
            {busy === "install" ? "Đang cài…" : "Cài"}
          </button>
          <button onClick={() => setInstallFor(null)}>Huỷ</button>
        </div>
      )}
      {form ? (
        <div className="sshkey-form">
          <div className="row">
            <label className="field">
              <span>Loại</span>
              <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value, name: form.name === "id_ed25519" || form.name === "id_rsa" ? (e.target.value === "rsa" ? "id_rsa" : "id_ed25519") : form.name })}>
                <option value="ed25519">Ed25519 (khuyên dùng)</option>
                <option value="rsa">RSA 4096 (server cũ)</option>
              </select>
            </label>
            <label className="field grow">
              <span>Tên file</span>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
          </div>
          <div className="row">
            <label className="field grow">
              <span>Ghi chú (comment)</span>
              <input value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} />
            </label>
            <label className="field grow">
              <span>Passphrase (tuỳ chọn)</span>
              <input type="password" value={form.pass} onChange={(e) => setForm({ ...form, pass: e.target.value })} />
            </label>
          </div>
          <div className="row">
            <button className="primary" onClick={generate} disabled={busy === "gen" || !form.name.trim()}>
              {busy === "gen" ? (form.kind === "rsa" ? "Đang tạo (RSA hơi lâu)…" : "Đang tạo…") : "Tạo khoá"}
            </button>
            <button onClick={() => setForm(null)}>Huỷ</button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button
            onClick={() =>
              setForm({ name: keys?.some((k) => k.path.endsWith("id_ed25519")) ? "id_ed25519_aodesk" : "id_ed25519", kind: "ed25519", comment: "aodesk@" + new Date().toISOString().slice(0, 10), pass: "" })
            }
          >
            + Tạo khoá mới
          </button>
          <button onClick={reload}>Làm mới</button>
        </div>
      )}
      {msg && <div className="ok-msg">{msg}</div>}
      {error && <div className="alert small">{error}</div>}
    </section>
  );
}
