import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../../lib/api";
import { getSettings, saveSettings, useSettings } from "../../lib/settings";
import { exportSync } from "../../lib/sync";
import { CONFIG_IMPORTED } from "../sessions/SessionImport";

/** Settings card: keep the configuration in a synced folder (OneDrive, Dropbox, Git…). */
export default function SyncCard() {
  const s = useSettings();
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const last = localStorage.getItem("aodesk.sync.last");
  const run = async (f: () => Promise<string>) => {
    setMsg("");
    setError("");
    try {
      setMsg(await f());
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
  };
  return (
    <section className="card">
      <h3>Đồng bộ cấu hình</h3>
      <p className="help">
        Lưu session, tunnel, workspace API và cài đặt vào một file nằm trong thư mục được đồng bộ (OneDrive, Dropbox, Google Drive, một repo
        Git…). Máy khác chọn cùng file rồi bấm Nhập. Mật khẩu không được ghi vào file này.
      </p>
      <div className="row">
        <input className="mono grow" value={s.syncFile} placeholder="vd C:\Users\bạn\OneDrive\AoDesk\aodesk-config.json" onChange={(e) => saveSettings({ syncFile: e.target.value })} />
        <button
          onClick={async () => {
            const p = await save({ title: "File đồng bộ", defaultPath: "aodesk-config.json", filters: [{ name: "AoDesk", extensions: ["json"] }] });
            if (p) saveSettings({ syncFile: p });
          }}
        >
          Chọn…
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={s.syncAuto} disabled={!s.syncFile.trim()} onChange={(e) => saveSettings({ syncAuto: e.target.checked })} />
        Tự xuất khi mở app và 10 phút một lần
      </label>
      <div className="row" style={{ gap: 8 }}>
        <button disabled={!s.syncFile.trim()} onClick={() => run(async () => "Đã xuất lúc " + new Date(await exportSync()).toLocaleTimeString("vi-VN"))}>
          Xuất ngay
        </button>
        <button
          disabled={!s.syncFile.trim()}
          onClick={() =>
            run(async () => {
              const { syncFile, syncAuto } = getSettings();
              const r = await api.importConfig(syncFile.trim(), false);
              const fe = r.frontend as { settings?: Record<string, unknown> } | null;
              // The sync settings of this PC are kept.
              if (fe?.settings) saveSettings({ ...fe.settings, syncFile, syncAuto });
              window.dispatchEvent(new CustomEvent(CONFIG_IMPORTED));
              return "Đã nhập (gộp): " + r.counts.map(([k, n]) => `${n} ${k}`).join(", ");
            })
          }
        >
          Nhập từ file đồng bộ (gộp)
        </button>
        {last && <span className="muted">Lần xuất gần nhất: {new Date(last).toLocaleString("vi-VN")}</span>}
      </div>
      {msg && <div className="ok-msg">{msg}</div>}
      {error && <div className="alert small">{error}</div>}
    </section>
  );
}
