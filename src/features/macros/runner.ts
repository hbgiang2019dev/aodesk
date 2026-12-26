import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { api, SessionConfig } from "../../lib/api";
import { builtinVars, fill, Macro, parseScript } from "./macroScript";

export type ServerStatus = "pending" | "running" | "ok" | "failed" | "stopped";

export interface ServerRun {
  sessionId: string;
  name: string;
  status: ServerStatus;
  log: string;
  /** Script line being run. */
  line: number;
  error?: string;
}

export interface Run {
  id: string;
  macroId: string;
  macroName: string;
  startedAt: number;
  endedAt?: number;
  servers: ServerRun[];
  /** Started by the scheduler. */
  scheduled?: boolean;
  cancelled?: boolean;
}

const runs: Run[] = [];
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());
export const subscribeRuns = (f: () => void) => (subs.add(f), () => void subs.delete(f));
export const getRuns = () => runs;

const MAX_LOG = 400_000;
const append = (s: ServerRun, text: string) => {
  s.log += text;
  if (s.log.length > MAX_LOG) s.log = "…(đã cắt bớt phần đầu)\n" + s.log.slice(-MAX_LOG);
};

const byShell = new Map<string, ServerRun>();
listen<{ runId: string; data: string }>("macro-output", (e) => {
  const s = byShell.get(e.payload.runId);
  if (s) {
    append(s, e.payload.data);
    notify();
  }
});

const sleep = (ms: number, run: Run) =>
  new Promise<void>((r) => {
    const t0 = Date.now();
    const tick = () => (run.cancelled || Date.now() - t0 >= ms ? r() : window.setTimeout(tick, Math.min(200, ms)));
    tick();
  });

/**
 * Runs a macro in the background on its target sessions (one shell per server, no terminal).
 * `vars`: answers to # ask. `confirm`: asked once per # confirm line for all servers;
 * the scheduler passes one answering "no".
 */
export async function runBackground(m: Macro, vars: Record<string, string>, secrets: string[], confirm: (msg: string) => Promise<boolean>, scheduled = false): Promise<Run> {
  const { steps } = parseScript(m.script);
  const sessions = await api.listSessions();
  const targets = m.targets.map((id) => sessions.find((s) => s.id === id)).filter((s): s is SessionConfig => !!s);
  const run: Run = {
    id: Math.random().toString(36).slice(2, 10),
    macroId: m.id,
    macroName: m.name,
    startedAt: Date.now(),
    scheduled,
    servers: targets.map((s) => ({ sessionId: s.id, name: s.name, status: "pending", log: "", line: 0 })),
  };
  runs.unshift(run);
  if (runs.length > 30) runs.length = 30;
  notify();

  const asked = new Map<number, Promise<boolean>>();
  const mask = (t: string) => secrets.reduce((acc, v) => (v ? acc.split(v).join("••••") : acc), t);

  const one = async (s: SessionConfig, sr: ServerRun) => {
    const shellId = run.id + ":" + s.id;
    byShell.set(shellId, sr);
    sr.status = "running";
    notify();
    const all = { ...builtinVars(s), ...vars };
    let onError: "stop" | "continue" = m.stopOnError ? "stop" : "continue";
    let lastOutput = "";
    let failed = false;
    const fail = (msg: string) => {
      append(sr, `\n✗ ${msg}\n`);
      failed = true;
      if (onError === "stop") throw new Error(msg);
    };
    try {
      append(sr, `● Kết nối ${s.username}@${s.host}…\n`);
      notify();
      await invoke("macro_shell_open", { runId: shellId, sessionId: s.id });
      for (const st of steps) {
        if (run.cancelled) throw new Error("Đã dừng");
        sr.line = st.line;
        if (st.type === "cmd") {
          const cmd = fill(st.text, all);
          append(sr, `\n$ ${mask(cmd)}\n`);
          notify();
          const r = await invoke<{ output: string; code: number | null; timedOut: boolean; closed: boolean }>("macro_shell_run", {
            runId: shellId,
            command: cmd,
            timeoutMs: Math.max(1, m.timeoutSec || 600) * 1000,
          });
          lastOutput = r.output;
          if (run.cancelled) throw new Error("Đã dừng");
          if (r.timedOut) fail(`Quá ${m.timeoutSec}s chưa xong (dòng ${st.line}). Lệnh chờ nhập liệu? Dùng tab terminal cho lệnh tương tác.`);
          else if (r.closed) {
            if (/^\s*exit\b/.test(cmd)) break;
            throw new Error("Shell đã đóng (mất kết nối?)");
          } else if (r.code !== 0) fail(`Mã thoát ${r.code} ở dòng ${st.line}`);
        } else if (st.type === "wait") {
          append(sr, `⏱ chờ ${st.ms / 1000}s\n`);
          notify();
          await sleep(st.ms, run);
        } else if (st.type === "expect") {
          if (!new RegExp(st.pattern, "m").test(lastOutput)) fail(`Output lệnh trước không khớp "${st.pattern}" (dòng ${st.line})`);
          else append(sr, `✓ khớp "${st.pattern}"\n`);
        } else if (st.type === "confirm") {
          if (!asked.has(st.line)) asked.set(st.line, confirm(fill(st.message, all)));
          append(sr, `? ${st.message}\n`);
          notify();
          if (!(await asked.get(st.line))) {
            run.cancelled = true;
            throw new Error("Không xác nhận, dừng macro");
          }
        } else if (st.type === "echo") append(sr, "» " + fill(st.text, all) + "\n");
        else if (st.type === "onerror") onError = st.mode;
        notify();
      }
      sr.status = failed ? "failed" : "ok";
      append(sr, failed ? "\n● Xong, có lỗi\n" : "\n● Xong\n");
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      sr.status = run.cancelled ? "stopped" : "failed";
      sr.error = msg;
      if (!sr.log.endsWith("✗ " + msg + "\n")) append(sr, `\n✗ ${msg}\n`);
    } finally {
      await invoke("macro_shell_close", { runId: shellId }).catch(() => {});
      byShell.delete(shellId);
      notify();
    }
  };

  if (m.parallel) await Promise.all(targets.map((s, i) => one(s, run.servers[i])));
  else
    for (let i = 0; i < targets.length; i++) {
      if (run.cancelled) {
        run.servers[i].status = "stopped";
        continue;
      }
      await one(targets[i], run.servers[i]);
      if (run.servers[i].status === "failed" && m.stopOnError) {
        for (let j = i + 1; j < targets.length; j++) {
          run.servers[j].status = "stopped";
          run.servers[j].log = "Không chạy: server trước bị lỗi\n";
        }
        break;
      }
    }
  run.endedAt = Date.now();
  notify();
  return run;
}

export async function stopRun(run: Run) {
  run.cancelled = true;
  await Promise.all(run.servers.map((s) => invoke("macro_shell_close", { runId: run.id + ":" + s.sessionId }).catch(() => {})));
  notify();
}

export const runSummary = (r: Run) => {
  const ok = r.servers.filter((s) => s.status === "ok").length;
  return `${ok}/${r.servers.length} server OK`;
};

/** Event asking the terminal page to type a macro into its tabs. */
export const MACRO_TERMINAL_EVENT = "aodesk-macro-terminal";
export interface MacroTerminalRequest {
  macro: Macro;
  vars: Record<string, string>;
}
