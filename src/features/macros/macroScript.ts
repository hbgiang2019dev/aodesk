import { invoke } from "@tauri-apps/api/core";

export interface Macro {
  id: string;
  name: string;
  description?: string;
  script: string;
  /** Saved SSH sessions to run on (background mode). */
  targets: string[];
  stopOnError: boolean;
  /** Run the servers at the same time instead of one after another. */
  parallel: boolean;
  /** Seconds a command may take (background mode). */
  timeoutSec: number;
  schedule?: { kind: "off" | "interval" | "daily"; minutes?: number; time?: string } | null;
  lastRun?: { at: number; ok: boolean; summary: string } | null;
}

export type Step =
  | { type: "cmd"; text: string; line: number }
  | { type: "wait"; ms: number; line: number }
  | { type: "expect"; pattern: string; timeoutMs: number; line: number }
  | { type: "confirm"; message: string; line: number }
  | { type: "echo"; text: string; line: number }
  | { type: "onerror"; mode: "stop" | "continue"; line: number };

export interface AskVar {
  name: string;
  prompt: string;
  def: string;
  secret: boolean;
}

export const MACROS_CHANGED = "aodesk-macros-changed";

export const loadMacros = () => invoke<Macro[]>("macros_load");
export async function saveMacros(list: Macro[]) {
  await invoke("macros_save", { list });
  window.dispatchEvent(new CustomEvent(MACROS_CHANGED));
}

const dur = (n: string, unit?: string) => {
  const v = Number(n.replace(",", "."));
  const u = (unit ?? "s").toLowerCase();
  return u === "ms" ? v : u === "m" || u === "min" ? v * 60000 : v * 1000;
};
const unquote = (s: string) => {
  const t = s.trim();
  return /^".*"$|^'.*'$/.test(t) ? t.slice(1, -1) : t;
};

/**
 * Script syntax (one command per line, like typing in a terminal):
 *   # wait 2s | # delay 500ms | # sleep 1m
 *   # expect <regex> [30s]       wait for / require output matching
 *   # ask NAME "Câu hỏi" [mặc định]   value asked before running, used as {{NAME}}
 *   # secret NAME "Câu hỏi"      same, typed hidden
 *   # confirm "Tiếp tục?"         pause until the user agrees
 *   # echo text                   note in the log
 *   # onerror continue|stop
 *   # begin … # end               lines sent together as one command (if / for / heredoc)
 *   line ending with \           continues on the next line
 * Other lines starting with # are comments.
 */
export function parseScript(script: string): { steps: Step[]; vars: AskVar[]; errors: string[] } {
  const steps: Step[] = [];
  const vars: AskVar[] = [];
  const errors: string[] = [];
  const lines = script.replace(/\r\n/g, "\n").split("\n");
  let block: string[] | null = null;
  let blockLine = 0;
  let cont = "";
  lines.forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    if (block) {
      if (/^#\s*end\s*$/i.test(t)) {
        steps.push({ type: "cmd", text: block.join("\n"), line: blockLine });
        block = null;
      } else block.push(raw);
      return;
    }
    if (cont) {
      cont += "\n" + raw;
      if (!raw.endsWith("\\")) {
        steps.push({ type: "cmd", text: cont, line });
        cont = "";
      }
      return;
    }
    if (!t) return;
    const d = /^#\s*(\w+)\b\s*(.*)$/.exec(t);
    if (d) {
      const [, kw, rest] = d;
      const k = kw.toLowerCase();
      if (k === "wait" || k === "delay" || k === "sleep") {
        const m = /^(\d+(?:[.,]\d+)?)\s*(ms|s|m|min)?$/i.exec(rest.trim());
        if (m) steps.push({ type: "wait", ms: dur(m[1], m[2]), line });
        else errors.push(`Dòng ${line}: "# ${kw}" cần thời gian, vd 2s, 500ms`);
      } else if (k === "expect") {
        const m = /^(.*?)(?:\s+(\d+(?:[.,]\d+)?)\s*(ms|s|m|min))?$/i.exec(rest.trim())!;
        const pattern = unquote(m[1]);
        try {
          new RegExp(pattern);
          steps.push({ type: "expect", pattern, timeoutMs: m[2] ? dur(m[2], m[3]) : 30000, line });
        } catch {
          errors.push(`Dòng ${line}: biểu thức "${pattern}" không hợp lệ`);
        }
      } else if (k === "ask" || k === "secret") {
        const m = /^([A-Za-z_]\w*)\s*(?:("[^"]*"|'[^']*'))?\s*(.*)$/.exec(rest.trim());
        if (m) vars.push({ name: m[1], prompt: m[2] ? unquote(m[2]) : m[1], def: m[3] ?? "", secret: k === "secret" });
        else errors.push(`Dòng ${line}: "# ${kw} TÊN \"câu hỏi\""`);
      } else if (k === "confirm") steps.push({ type: "confirm", message: unquote(rest) || "Tiếp tục?", line });
      else if (k === "echo") steps.push({ type: "echo", text: rest, line });
      else if (k === "onerror") steps.push({ type: "onerror", mode: /continue/i.test(rest) ? "continue" : "stop", line });
      else if (k === "begin") {
        block = [];
        blockLine = line;
      }
      // anything else: a comment
      return;
    }
    if (t.startsWith("#")) return;
    if (raw.endsWith("\\")) cont = raw;
    else steps.push({ type: "cmd", text: raw, line });
  });
  if (block) errors.push(`Dòng ${blockLine}: "# begin" chưa có "# end"`);
  if (cont) steps.push({ type: "cmd", text: cont, line: lines.length });
  // {{NAME}} used without # ask: asked too.
  for (const m of script.matchAll(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g))
    if (!vars.some((v) => v.name === m[1]) && !BUILTIN.includes(m[1])) vars.push({ name: m[1], prompt: m[1], def: "", secret: false });
  return { steps, vars, errors };
}

const BUILTIN = ["SESSION", "HOST", "USER", "DATE", "TIME"];

export function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, (all, n) => (n in vars ? vars[n] : all));
}

export const builtinVars = (s: { name: string; host: string; username: string }): Record<string, string> => {
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return {
    SESSION: s.name,
    HOST: s.host,
    USER: s.username,
    DATE: `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`,
    TIME: `${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`,
  };
};

export const newMacro = (): Macro => ({
  id: Math.random().toString(36).slice(2, 10),
  name: "Macro mới",
  script: "# Mỗi dòng là một lệnh. Xem cú pháp ở khung bên phải.\nuptime\ndf -h /\n",
  targets: [],
  stopOnError: true,
  parallel: true,
  timeoutSec: 600,
  schedule: null,
  lastRun: null,
});
