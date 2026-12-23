import { useState } from "react";
import Icon from "../../ui/Icon";
import { confirmDialog } from "../../ui/Confirm";
import { ApiAuth, ApiEnv, uid, Workspace } from "./apiClient";
import KvTable from "./KvTable";
import AuthEditor from "./AuthEditor";
import { ask } from "../../ui/Prompt";

interface Props {
  ws: Workspace;
  onChange: (ws: Workspace) => void;
  onClose: () => void;
}

type Section = { kind: "globals" } | { kind: "env"; id: string } | { kind: "headers" } | { kind: "auth" };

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
