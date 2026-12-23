import { useEffect, useMemo, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import Icon from "../../ui/Icon";
import { api, ImportCandidate, SessionConfig } from "../../lib/api";
import { getSettings, saveSettings } from "../../lib/settings";

export const CONFIG_IMPORTED = "aotun-config-imported";

interface ImportProps {
  title: string;
  defaultFolder: string;
  /** Finds the sessions (folder paths relative to the import folder). */
  scan: () => Promise<ImportCandidate[]>;
  existing: SessionConfig[];
  onDone: (count: number) => void;
  onClose: () => void;
}

const key = (s: { host: string; port: number; username: string }) => `${s.username}@${s.host.toLowerCase()}:${s.port}`;
const join = (a: string, b: string) => [a.trim(), b.trim()].filter(Boolean).join("/");

/** Lists sessions found in another client; the user picks which to import and where. */
export function ImportDialog({ title, defaultFolder, scan, existing, onDone, onClose }: ImportProps) {
  const [items, setItems] = useState<ImportCandidate[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [folder, setFolder] = useState(defaultFolder);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const have = useMemo(() => new Set(existing.map(key)), [existing]);

  useEffect(() => {
    scan()
      .then((list) => {
        setItems(list);
        // Already saved (same user, host and port): not ticked.
        setPicked(new Set(list.map((c, i) => (have.has(key(c.session)) ? -1 : i)).filter((i) => i >= 0)));
      })
      .catch((e) => setError(String(e)));
  }, []);

  async function submit() {
    if (!items) return;
    setBusy(true);
    try {
      const chosen = items
        .filter((_, i) => picked.has(i))
        .map((c) => ({ ...c, session: { ...c.session, folder: join(folder, c.session.folder) } }));
      onDone(await api.importSessions(chosen));
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  const toggle = (i: number) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide import-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {error && <div className="alert">{error}</div>}
        {!items && !error && <p className="help">Đang đọc…</p>}
        {items && items.length === 0 && <p className="help">Không tìm thấy session SSH nào.</p>}
        {items && items.length > 0 && (
          <>
            <label className="field">
              <span>Đặt vào thư mục</span>
              <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="(gốc)" />
            </label>
            <div className="import-head">
              <label className="check">
                <input
                  type="checkbox"
                  checked={picked.size === items.length}
                  onChange={(e) => setPicked(new Set(e.target.checked ? items.map((_, i) => i) : []))}
                />
                Chọn tất cả ({picked.size}/{items.length})
              </label>
            </div>
            <div className="import-list">
              {items.map((c, i) => {
                const s = c.session;
                const dup = have.has(key(s));
                return (
                  <label key={i} className={"import-row" + (dup ? " dup" : "")}>
                    <input type="checkbox" checked={picked.has(i)} onChange={() => toggle(i)} />
                    <div className="grow">
                      <div>
                        {s.folder && <span className="muted">{s.folder}/</span>}
                        {s.name}
                        {dup && <span className="tag">đã có</span>}
                      </div>
                      <div className="session-sub">
                        {s.username}@{s.host}
                        {s.port !== 22 ? `:${s.port}` : ""} · {s.auth === "key" ? `key: ${s.keyPath}` : "mật khẩu (hỏi khi kết nối)"}
                        {c.jump ? ` · qua ${c.jump}` : ""}
                      </div>
                      {c.note && <div className="import-note">{c.note}</div>}
                    </div>
                  </label>
                );
              })}
            </div>
            <p className="help">Mật khẩu không được nhập; AoDesk sẽ hỏi lần đầu kết nối (bạn có thể lưu trong session).</p>
          </>
        )}
        <div className="modal-actions">
          <button onClick={onClose}>Huỷ</button>
          <button className="primary" disabled={!items || picked.size === 0 || busy} onClick={submit}>
            Import {picked.size} session
          </button>
        </div>
      </div>
    </div>
  );
}

/** Export or import AoDesk's whole configuration (to move it to another computer). */
export function ConfigDialog({ mode, onClose, onImported }: { mode: "export" | "import"; onClose: () => void; onImported: () => void }) {
  const [secrets, setSecrets] = useState(false);
  const [replace, setReplace] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function doExport() {
    const d = new Date();
    const path = await saveDialog({
      title: "Export cấu hình AoDesk",
      defaultPath: `AoDesk-config-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}.json`,
      filters: [{ name: "AoDesk config", extensions: ["json"] }],
    });
    if (!path) return;
    try {
      await api.exportConfig(path, secrets, { settings: getSettings() });
      setDone(`Đã lưu: ${path}`);
    } catch (e) {
      setError(String(e));
    }
  }

  async function doImport() {
    const path = await openDialog({ title: "Chọn file cấu hình AoDesk", filters: [{ name: "AoDesk config", extensions: ["json"] }] });
    if (typeof path !== "string") return;
    try {
      const r = await api.importConfig(path, replace);
      const fe = r.frontend as { settings?: Record<string, unknown> } | null;
      if (fe?.settings) saveSettings(fe.settings);
      window.dispatchEvent(new CustomEvent(CONFIG_IMPORTED));
      onImported();
      const names: Record<string, string> = { sessions: "session", folders: "thư mục", tunnels: "tunnel", apiWorkspaces: "workspace API" };
      setDone("Đã nhập: " + r.counts.map(([k, n]) => `${n} ${names[k] ?? k}`).join(", ") + (fe?.settings ? ", cài đặt" : ""));
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{mode === "export" ? "Export cấu hình" : "Import cấu hình"}</h2>
        {mode === "export" ? (
          <>
            <p className="help">
              Lưu sessions, thư mục, tunnels, workspace API, snippets và cài đặt vào một file .json để chuyển sang máy khác
              hoặc sao lưu.
            </p>
            <label className="check">
              <input type="checkbox" checked={secrets} onChange={(e) => setSecrets(e.target.checked)} />
              Kèm mật khẩu và passphrase đã lưu
            </label>
            {secrets && (
              <div className="alert small">File sẽ chứa mật khẩu ở dạng chữ thường. Đừng gửi file này qua chat hay email.</div>
            )}
            <p className="help">Lưu ý: workspace API có thể chứa token trong header hoặc phần Auth.</p>
          </>
        ) : (
          <>
            <p className="help">Nhập file đã export từ AoDesk.</p>
            <label className="check">
              <input type="radio" checked={!replace} onChange={() => setReplace(false)} />
              Gộp: thêm mới, cập nhật mục trùng; giữ mật khẩu đang lưu nếu file không có
            </label>
            <label className="check">
              <input type="radio" checked={replace} onChange={() => setReplace(true)} />
              Thay thế toàn bộ sessions, tunnels, workspace API hiện có
            </label>
          </>
        )}
        {error && <div className="alert">{error}</div>}
        {done && (
          <div className="ok-msg">
            <Icon name="check" size={14} /> {done}
          </div>
        )}
        <div className="modal-actions">
          <button onClick={onClose}>{done ? "Đóng" : "Huỷ"}</button>
          {!done && (
            <button className="primary" onClick={mode === "export" ? doExport : doImport}>
              {mode === "export" ? "Chọn nơi lưu…" : "Chọn file…"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
