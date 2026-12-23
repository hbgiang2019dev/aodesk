import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { getSettings, updateUrlOf } from "./settings";

export interface UpdateInfo {
  version: string;
  current: string;
  notes?: string | null;
  date?: string | null;
}

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest" }
  | { kind: "available"; info: UpdateInfo }
  | { kind: "installing"; downloaded: number; total?: number | null }
  | { kind: "error"; message: string };

// Shared by the Settings page and the banner in the top bar.
let state: UpdateState = { kind: "idle" };
const subs = new Set<(s: UpdateState) => void>();
function set(s: UpdateState) {
  state = s;
  subs.forEach((f) => f(s));
}

export function useUpdate(): UpdateState {
  const [s, setS] = useState(state);
  useEffect(() => {
    subs.add(setS);
    return () => void subs.delete(setS);
  }, []);
  return s;
}

/** Readable reasons for the updater's errors. */
function explain(msg: string, url: string) {
  if (/valid release JSON/i.test(msg))
    return `Không đọc được ${url}: chưa có bản phát hành nào (Release trên GitHub chưa tạo hoặc thiếu file latest.json), hoặc file đó không hợp lệ.`;
  if (/signature/i.test(msg)) return "Chữ ký bản cập nhật không khớp: bản này không do khoá ký của AoDesk tạo ra.";
  return msg;
}

export async function checkForUpdate(quiet = false) {
  const url = updateUrlOf(getSettings());
  set({ kind: "checking" });
  try {
    const info = await api.updateCheck(url);
    set(info ? { kind: "available", info } : { kind: "latest" });
  } catch (e) {
    // A start-up check that fails (offline…) stays silent.
    set(quiet ? { kind: "idle" } : { kind: "error", message: explain(String(e), url) });
  }
}

export async function installUpdate() {
  set({ kind: "installing", downloaded: 0 });
  const un = await listen<{ downloaded: number; total?: number | null }>("update-progress", (e) =>
    set({ kind: "installing", ...e.payload }),
  );
  try {
    await api.updateInstall(updateUrlOf(getSettings())); // restarts the app when done
  } catch (e) {
    set({ kind: "error", message: String(e) });
  } finally {
    un();
  }
}
