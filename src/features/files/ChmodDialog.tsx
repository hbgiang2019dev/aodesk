import { useState } from "react";
import { api, SftpEntry } from "../../lib/api";

const WHO = ["Chủ sở hữu", "Nhóm", "Người khác"];
const WHAT = ["Đọc", "Ghi", "Chạy"];

/** chmod for one or more server files: rwx checkboxes kept in sync with the octal value. */
export default function ChmodDialog({
  tabId,
  dir,
  entries,
  join,
  onClose,
  onDone,
}: {
  tabId: string;
  dir: string;
  entries: SftpEntry[];
  join: (dir: string, name: string) => string;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [mode, setMode] = useState((entries[0]?.permissions ?? 0o644) & 0o7777);
  const [octal, setOctal] = useState(mode.toString(8).padStart(3, "0"));
  const [recursive, setRecursive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const hasDir = entries.some((e) => e.isDir);

  const apply = (m: number) => {
    setMode(m);
    setOctal(m.toString(8).padStart(3, "0"));
  };
  const bit = (who: number, what: number) => 1 << (8 - (who * 3 + what));

  async function save() {
    setBusy(true);
    setError("");
    try {
      let n = 0;
      for (const e of entries) n += await api.sftpChmod(tabId, join(dir, e.name), mode, recursive && e.isDir);
      onDone(`Đã đổi quyền ${n} mục thành ${octal}`);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal small" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <h2>Quyền truy cập (chmod)</h2>
        <p className="muted small">{entries.length === 1 ? join(dir, entries[0].name) : `${entries.length} mục trong ${dir}`}</p>
        <table className="chmod-grid">
          <thead>
            <tr>
              <th />
              {WHAT.map((w) => (
                <th key={w}>{w}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {WHO.map((who, i) => (
              <tr key={who}>
                <td>{who}</td>
                {WHAT.map((w, k) => (
                  <td key={w}>
                    <input type="checkbox" checked={!!(mode & bit(i, k))} onChange={(e) => apply(e.target.checked ? mode | bit(i, k) : mode & ~bit(i, k))} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <label className="field">
          <span>Dạng số (vd 644, 755)</span>
          <input
            value={octal}
            maxLength={4}
            onChange={(e) => {
              const v = e.target.value.replace(/[^0-7]/g, "");
              setOctal(v);
              if (v.length >= 3) setMode(parseInt(v, 8));
            }}
          />
        </label>
        {hasDir && (
          <label className="check">
            <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
            Áp dụng cho mọi thứ bên trong thư mục (cả file và thư mục con)
          </label>
        )}
        {error && <div className="alert small">{error}</div>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className="primary" disabled={busy || octal.length < 3} onClick={save}>
            {busy ? "Đang đổi…" : "Đổi quyền"}
          </button>
        </div>
      </div>
    </div>
  );
}
