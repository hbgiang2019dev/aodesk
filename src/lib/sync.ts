import { api } from "./api";
import { getSettings, SETTINGS_EVENT } from "./settings";

/**
 * Sync through a folder (OneDrive, Dropbox, a Git working copy…): the whole configuration,
 * without passwords, is exported to the chosen file at start-up and every 10 minutes.
 * On another PC, "Nhập từ file đồng bộ" merges it.
 */
export async function exportSync(): Promise<string> {
  const s = getSettings();
  if (!s.syncFile.trim()) throw new Error("Chưa chọn file đồng bộ");
  const { syncFile: _f, syncAuto: _a, ...settings } = s;
  await api.exportConfig(s.syncFile.trim(), false, { settings });
  const at = new Date().toISOString();
  localStorage.setItem("aodesk.sync.last", at);
  return at;
}

let timer: number | undefined;

export function startAutoSync() {
  const apply = () => {
    window.clearInterval(timer);
    const s = getSettings();
    if (!s.syncAuto || !s.syncFile.trim()) return;
    exportSync().catch(() => {});
    timer = window.setInterval(() => exportSync().catch(() => {}), 10 * 60000);
  };
  apply();
  let last = JSON.stringify([getSettings().syncAuto, getSettings().syncFile]);
  window.addEventListener(SETTINGS_EVENT, () => {
    const now = JSON.stringify([getSettings().syncAuto, getSettings().syncFile]);
    if (now !== last) {
      last = now;
      apply();
    }
  });
}
