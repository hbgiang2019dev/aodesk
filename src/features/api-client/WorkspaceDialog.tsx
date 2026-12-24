import { useState } from "react";
import Icon from "../../ui/Icon";
import { confirmDialog } from "../../ui/Confirm";
import { ApiAuth, ApiEnv, uid, Workspace } from "./apiClient";
import KvTable from "./KvTable";
import AuthEditor from "./AuthEditor";
import { ask } from "../../ui/Prompt";
import { useEffect } from "react";
import { api, TunnelConfig } from "../../lib/api";
import { ScriptsEditor } from "./ScriptsEditor";

interface Props {
  ws: Workspace;
  onChange: (ws: Workspace) => void;
  onClose: () => void;
}

type Section =
  | { kind: "globals" }
  | { kind: "env"; id: string }
  | { kind: "headers" }
  | { kind: "auth" }
  | { kind: "scripts" }
  | { kind: "conn" };

/** Workspace settings: environments and their variables, shared variables, headers and auth. Changes apply live. */
export default function WorkspaceDialog({ ws, onChange, onClose }: Props) {
  const [sec, setSec] = useState<Section>(ws.activeEnv ? { kind: "env", id: ws.activeEnv } : { kind: "globals" });
  const env = sec.kind === "env" ? ws.envs.find((e) => e.id === sec.id) : undefined;

  const setEnv = (id: string, patch: Partial<ApiEnv>) =>
    onChange({ ...ws, envs: ws.envs.map((e) => (e.id === id ? { ...e, ...patch } : e)) });

  const addEnv = async (copyFrom?: ApiEnv) => {
    const name = (await ask({ title: copyFrom ? "Nhân bản environment" : "Environment mới", label: "Tên", initial: copyFrom ? copyFrom.name + " copy" : "" }))?.trim();
    if (!name) return;
    const e: ApiEnv = { id: uid(), name, vars: copyFrom ? copyFrom.vars.map((v) => ({ ...v })) : [] };
    onChange({ ...ws, envs: [...ws.envs, e], activeEnv: ws.activeEnv ?? e.id });
    setSec({ kind: "env", id: e.id });
  };

  const renameEnv = async (e: ApiEnv) => {
    const name = (await ask({ title: "Đổi tên environment", label: "Tên", initial: e.name }))?.trim();
    if (name) setEnv(e.id, { name });
  };

  const deleteEnv = async (e: ApiEnv) => {
    if (!(await confirmDialog({ title: `Xoá environment "${e.name}"?`, danger: true }))) return;
    onChange({ ...ws, envs: ws.envs.filter((x) => x.id !== e.id), activeEnv: ws.activeEnv === e.id ? null : ws.activeEnv });
    setSec({ kind: "globals" });
  };

  const item = (s: Section, label: string, extra?: string) => {
    const active = s.kind === sec.kind && (s.kind !== "env" || (sec.kind === "env" && sec.id === s.id));
    return (
      <div className={"ws-nav-item" + (active ? " active" : "")} onClick={() => setSec(s)}>
        {label}
        {extra && <span className="muted"> {extra}</span>}
      </div>
    );
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide ws-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Workspace "{ws.name}"</h2>
        <div className="ws-body">
          <div className="ws-nav">
            {item({ kind: "globals" }, "Biến chung")}
            {item({ kind: "headers" }, "Header chung")}
            {item({ kind: "auth" }, "Auth mặc định")}
            {item({ kind: "scripts" }, "Script chung")}
            {item({ kind: "conn" }, "Kết nối", ws.proxy?.trim() ? "· proxy" : "")}
            <div className="ws-nav-title">
              Environments
              <button title="Environment mới" onClick={() => addEnv()}><Icon name="plus" size={13} /></button>
            </div>
            {ws.envs.map((e) => (
              <div key={e.id}>{item({ kind: "env", id: e.id }, (ws.activeEnv === e.id ? "● " : "○ ") + e.name)}</div>
            ))}
          </div>
          <div className="ws-main">
            {sec.kind === "globals" && (
              <>
                <p className="help">
                  Dùng trong URL, header, body dạng <code>{"{{tên}}"}</code>. Biến của environment đang chọn sẽ ghi đè biến chung trùng tên.
                  Biến có sẵn: <code>{"{{$timestamp}}"}</code> <code>{"{{$isoTimestamp}}"}</code> <code>{"{{$uuid}}"}</code>{" "}
                  <code>{"{{$randomInt}}"}</code>.
                </p>
                <KvTable rows={ws.vars} onChange={(vars) => onChange({ ...ws, vars })} keyPlaceholder="Tên biến" />
              </>
            )}
            {sec.kind === "headers" && (
              <>
                <p className="help">Gửi kèm mọi request trong workspace (request có header trùng tên sẽ ghi đè).</p>
                <KvTable rows={ws.headers} onChange={(headers) => onChange({ ...ws, headers })} keyPlaceholder="Header" />
              </>
            )}
            {sec.kind === "auth" && (
              <>
                <p className="help">Áp dụng cho các request chọn auth "Kế thừa từ workspace".</p>
                <AuthEditor auth={ws.auth} onChange={(auth: ApiAuth) => onChange({ ...ws, auth })} allowInherit={false} />
              </>
            )}
            {sec.kind === "scripts" && (
              <ScriptsEditor
                scope="workspace"
                pre={ws.preScript ?? ""}
                test={ws.testScript ?? ""}
                onChange={(p) => onChange({ ...ws, ...p })}
              />
            )}
            {sec.kind === "conn" && <ConnectionSettings ws={ws} onChange={onChange} />}
            {env && (
              <>
                <div className="ws-env-head">
                  <label className="check">
                    <input
                      type="radio"
                      checked={ws.activeEnv === env.id}
                      onChange={() => onChange({ ...ws, activeEnv: env.id })}
                    />
                    Đang dùng
                  </label>
                  <span className="spacer" />
                  <button onClick={() => renameEnv(env)}>Đổi tên</button>
                  <button onClick={() => addEnv(env)}>Nhân bản</button>
                  <button className="danger" onClick={() => deleteEnv(env)}>
                    Xoá
                  </button>
                </div>
                <KvTable rows={env.vars} onChange={(vars) => setEnv(env.id, { vars })} keyPlaceholder="Tên biến" />
              </>
            )}
          </div>
        </div>
        <div className="modal-actions">
          <button className="primary" onClick={onClose}>
            Xong
          </button>
        </div>
      </div>
    </div>
  );
}

/** Cookies and proxy (a SOCKS tunnel or any proxy URL) of a workspace. */
function ConnectionSettings({ ws, onChange }: { ws: Workspace; onChange: (ws: Workspace) => void }) {
  const [tunnels, setTunnels] = useState<TunnelConfig[]>([]);
  useEffect(() => {
    api.listTunnels().then((l) => setTunnels(l.filter((t) => t.kind === "dynamic")), () => {});
  }, []);
  const proxy = ws.proxy?.trim() ?? "";
  const mode = !proxy ? "none" : proxy.startsWith("tunnel:") ? proxy : "custom";
  return (
    <div className="ws-conn">
      <label className="check">
        <input type="checkbox" checked={ws.cookies !== false} onChange={(e) => onChange({ ...ws, cookies: e.target.checked })} />
        Lưu cookie server gửi về và tự gửi lại ở các request sau (như trình duyệt)
      </label>
      <label className="field">
        <span>Gửi request qua proxy</span>
        <select
          value={mode}
          onChange={(e) => onChange({ ...ws, proxy: e.target.value === "none" ? "" : e.target.value === "custom" ? "socks5h://127.0.0.1:1080" : e.target.value })}
        >
          <option value="none">Không dùng proxy (kết nối thẳng)</option>
          {tunnels.length > 0 && (
            <optgroup label="Tunnel SOCKS (dynamic) của AoDesk">
              {tunnels.map((t) => (
                <option key={t.id} value={"tunnel:" + t.id}>
                  {t.name} · {t.bindHost || "127.0.0.1"}:{t.bindPort} qua {t.ssh.host}
                </option>
              ))}
            </optgroup>
          )}
          <option value="custom">Tự nhập địa chỉ proxy…</option>
        </select>
      </label>
      {mode === "custom" && (
        <label className="field">
          <span>Địa chỉ proxy</span>
          <input className="mono" value={proxy} onChange={(e) => onChange({ ...ws, proxy: e.target.value })} placeholder="socks5h://127.0.0.1:1080 hoặc http://proxy:8080" />
        </label>
      )}
      <p className="help">
        Chọn một tunnel SOCKS để gọi các API chỉ truy cập được từ mạng của server SSH (tunnel tự chạy nếu đang dừng). Tên miền được phân giải ở phía server.
        {tunnels.length === 0 && " Chưa có tunnel loại SOCKS (dynamic): tạo ở trang Tunnels."} Với tunnel loại local, chỉ cần gọi thẳng tới địa chỉ
        127.0.0.1:cổng của tunnel.
      </p>
    </div>
  );
}
