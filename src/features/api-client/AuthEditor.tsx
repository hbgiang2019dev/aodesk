import type { ApiAuth } from "./apiClient";

interface Props {
  auth: ApiAuth;
  onChange: (auth: ApiAuth) => void;
  allowInherit?: boolean;
}

export default function AuthEditor({ auth, onChange, allowInherit = true }: Props) {
  const set = (patch: Partial<ApiAuth>) => onChange({ ...auth, ...patch });
  return (
    <div className="auth-editor">
      <label className="field">
        <span>Kiểu</span>
        <select value={auth.type} onChange={(e) => set({ type: e.target.value as ApiAuth["type"] })}>
          {allowInherit && <option value="inherit">Kế thừa từ workspace</option>}
          <option value="none">Không</option>
          <option value="bearer">Bearer token</option>
          <option value="basic">Basic auth</option>
        </select>
      </label>
      {auth.type === "bearer" && (
        <label className="field">
          <span>Token</span>
          <input className="mono" value={auth.token ?? ""} onChange={(e) => set({ token: e.target.value })} placeholder="{{token}}" />
        </label>
      )}
      {auth.type === "basic" && (
        <div className="row">
          <label className="field grow">
            <span>Username</span>
            <input value={auth.username ?? ""} onChange={(e) => set({ username: e.target.value })} />
          </label>
          <label className="field grow">
            <span>Password</span>
            <input type="password" value={auth.password ?? ""} onChange={(e) => set({ password: e.target.value })} />
          </label>
        </div>
      )}
      <p className="help">Có thể dùng biến, ví dụ <code>{"{{token}}"}</code>.</p>
    </div>
  );
}
