import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { api } from "../../lib/api";
import { getSettings, Trigger } from "../../lib/settings";
import { onTermOutput, stripAnsi } from "./termBus";

async function notify(title: string, body: string) {
  let ok = await isPermissionGranted();
  if (!ok) ok = (await requestPermission()) === "granted";
  if (ok) sendNotification({ title, body });
}

const compiled = new Map<string, RegExp | null>();
const re = (t: Trigger) => {
  const k = t.pattern;
  if (!compiled.has(k)) {
    try {
      compiled.set(k, new RegExp(k, "i"));
    } catch {
      compiled.set(k, null);
    }
  }
  return compiled.get(k)!;
};

/** Watches one tab's output for the triggers in Settings. Returns the unsubscribe function. */
export function watchTriggers(tabId: string, title: () => string) {
  let tail = "";
  const last = new Map<string, number>();
  return onTermOutput(tabId, (text) => {
    const list = getSettings().triggers.filter((t) => t.enabled && t.pattern);
    if (!list.length) return;
    const clean = stripAnsi(text);
    // Test the new text with a little of what came before (a match split between chunks).
    const hay = tail + clean;
    tail = hay.slice(-200);
    for (const t of list) {
      const r = re(t);
      const m = r && r.exec(hay);
      if (!m || m.index + m[0].length <= hay.length - clean.length) continue;
      const now = Date.now();
      if (now - (last.get(t.id) ?? 0) < 3000) continue;
      last.set(t.id, now);
      if (t.action === "send") api.termWrite(tabId, t.text + "\r").catch(() => {});
      else {
        const line = hay.slice(hay.lastIndexOf("\n", m.index) + 1).split("\n")[0].trim().slice(0, 200);
        notify("AoDesk · " + title(), line || m[0]);
      }
    }
  });
}
