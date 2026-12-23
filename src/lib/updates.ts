import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { getSettings } from "./settings";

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

export async function checkForUpdate(quiet = false) {
  const url = getSettings().updateUrl.trim();
  if (!url) {
    if (!quiet) set({ kind: "error", message: "Chưa đặt địa chỉ kiểm tra cập nhật." });
    return;
  }
  set({ kind: "checking" });
  try {
    const info = await api.updateCheck(url);
    set(info ? { kind: "available", info } : { kind: "latest" });
  } catch (e) {
    // A start-up check that fails (offline…) stays silent.
    set(quiet ? { kind: "idle" } : { kind: "error", message: String(e) });
  }
}

export async function installUpdate() {
  set({ kind: "installing", downloaded: 0 });
  const un = await listen<{ downloaded: number; total?: number | null }>("update-progress", (e) =>
    set({ kind: "installing", ...e.payload }),
  );
  try {
    await api.updateInstall(getSettings().updateUrl.trim()); // restarts the app when done
  } catch (e) {
    set({ kind: "error", message: String(e) });
  } finally {
    un();
  }
}
