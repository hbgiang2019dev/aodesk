import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { loadMacros, Macro, MACROS_CHANGED, parseScript, saveMacros } from "./macroScript";
import { runBackground, runSummary } from "./runner";

let started = false;
const LAST_KEY = "aodesk.macro.lastAuto";

async function notify(title: string, body: string) {
  let ok = await isPermissionGranted();
  if (!ok) ok = (await requestPermission()) === "granted";
  if (ok) sendNotification({ title, body });
}

/** True when a scheduled macro is due at `now`. */
export function due(m: Macro, last: number | undefined, now = new Date()): boolean {
  const s = m.schedule;
  if (!s || s.kind === "off" || !m.targets.length) return false;
  if (s.kind === "interval") {
    const every = Math.max(1, s.minutes ?? 60) * 60000;
    return !last || now.getTime() - last >= every;
  }
  if (s.kind === "daily" && s.time) {
    const [h, mi] = s.time.split(":").map(Number);
    const at = new Date(now);
    at.setHours(h, mi, 0, 0);
    // Within 10 minutes after the time, once per day.
    return now >= at && now.getTime() - at.getTime() < 10 * 60000 && (!last || last < at.getTime());
  }
  return false;
}

/** Runs scheduled macros while the app is open (also in the tray). */
export function startMacroScheduler() {
  if (started) return;
  started = true;
  let list: Macro[] = [];
  const reload = () => loadMacros().then((l) => (list = l)).catch(() => {});
  reload();
  window.addEventListener(MACROS_CHANGED, reload);
  const running = new Set<string>();
  const tick = async () => {
    const last: Record<string, number> = JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}");
    for (const m of list) {
      if (running.has(m.id) || !due(m, last[m.id])) continue;
      last[m.id] = Date.now();
      localStorage.setItem(LAST_KEY, JSON.stringify(last));
      const { vars, errors } = parseScript(m.script);
      const missing = vars.filter((v) => !v.def);
      if (errors.length || missing.length) {
        notify("Macro " + m.name, errors[0] ?? `Chạy tự động cần giá trị mặc định cho: ${missing.map((v) => v.name).join(", ")}`);
        continue;
      }
      running.add(m.id);
      const values = Object.fromEntries(vars.map((v) => [v.name, v.def]));
      runBackground(m, values, [], async () => false, true)
        .then(async (r) => {
          const ok = r.servers.every((s) => s.status === "ok");
          if (!ok) notify("Macro lỗi: " + m.name, runSummary(r) + " · mở trang Macro để xem log");
          const fresh = await loadMacros();
          await saveMacros(fresh.map((x) => (x.id === m.id ? { ...x, lastRun: { at: r.startedAt, ok, summary: runSummary(r) + " (tự động)" } } : x)));
        })
        .finally(() => running.delete(m.id));
    }
  };
  window.setInterval(tick, 30000);
  window.setTimeout(tick, 5000);
}
