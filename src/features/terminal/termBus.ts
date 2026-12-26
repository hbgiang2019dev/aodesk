/** Output and keyboard input of terminal tabs, for macros (expect, recording). */
type Fn = (text: string) => void;
const outs = new Map<string, Set<Fn>>();
const ins = new Map<string, Set<Fn>>();
const decoders = new Map<string, TextDecoder>();

function on(map: Map<string, Set<Fn>>, id: string, fn: Fn) {
  const set = map.get(id) ?? new Set();
  set.add(fn);
  map.set(id, set);
  return () => {
    set.delete(fn);
    if (!set.size) map.delete(id);
  };
}

export const onTermOutput = (id: string, fn: Fn) => on(outs, id, fn);
export const onTermInput = (id: string, fn: Fn) => on(ins, id, fn);

export function emitTermOutput(id: string, d: Uint8Array) {
  const set = outs.get(id);
  if (!set) return;
  let dec = decoders.get(id);
  if (!dec) decoders.set(id, (dec = new TextDecoder()));
  const text = dec.decode(d, { stream: true });
  set.forEach((f) => f(text));
}

export function emitTermInput(id: string, data: string) {
  ins.get(id)?.forEach((f) => f(data));
}

/** Terminal text without colours / cursor moves. */
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>]/g, "");

/** Resolves when the tab's output (from now on) matches `re`; rejects after `ms`. */
export function waitForOutput(id: string, re: RegExp, ms: number, cancelled: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const t0 = Date.now();
    const off = onTermOutput(id, (text) => {
      buf = (buf + stripAnsi(text)).slice(-20000);
      if (re.test(buf)) done(true);
    });
    const timer = window.setInterval(() => {
      if (cancelled()) done(false, "Đã dừng");
      else if (Date.now() - t0 > ms) done(false, `Quá ${Math.round(ms / 1000)}s chưa thấy "${re.source}"`);
    }, 200);
    function done(ok: boolean, msg?: string) {
      off();
      window.clearInterval(timer);
      if (ok) resolve();
      else reject(new Error(msg));
    }
  });
}

/** Turns keyboard input into entered lines (Enter), roughly: edits with Backspace, Ctrl+C / Ctrl+U clear. */
export function lineCapture(onLine: (line: string) => void) {
  let buf = "";
  return (data: string) => {
    if (data.startsWith("\x1b")) return; // arrows, function keys
    if (data.length > 1 && !data.includes("\r")) {
      // pasted text
      buf += data.replace(/[\x00-\x1f]/g, "");
      return;
    }
    for (const ch of data) {
      if (ch === "\r") {
        const line = buf;
        buf = "";
        if (line.trim()) onLine(line);
      } else if (ch === "\x7f" || ch === "\b") buf = buf.slice(0, -1);
      else if (ch === "\x03" || ch === "\x15") buf = "";
      else if (ch === "\t") buf = ""; // completion: the real line is unknown
      else if (ch >= " ") buf += ch;
    }
  };
}
