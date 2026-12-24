import type { IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { api } from "../../lib/api";
import { getSettings } from "../../lib/settings";

/** URLs in the output: Ctrl+click opens them in the browser. */
export function attachLinks(term: Terminal): IDisposable {
  const re = /\bhttps?:\/\/[^\s"'<>`]+/g;
  return term.registerLinkProvider({
    provideLinks(y, callback) {
      const line = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? "";
      const links = [...line.matchAll(re)].map((m) => {
        // Trailing punctuation is rarely part of the URL ("see https://x.com/a.").
        const url = m[0].replace(/[.,;:!?)\]}]+$/, "");
        const x = m.index! + 1;
        return {
          range: { start: { x, y }, end: { x: x + url.length - 1, y } },
          text: url,
          decorations: { underline: true, pointerCursor: true },
          activate: (e: MouseEvent, text: string) => {
            if (e.ctrlKey || e.metaKey) api.openUrl(text).catch(() => {});
          },
        };
      });
      callback(links.length ? links : undefined);
    },
  });
}

interface Rule {
  re: RegExp;
  color: string;
}

function rules(): Rule[] {
  const s = getSettings();
  const list: Rule[] = [
    { re: /\b(error|errors|fatal|failed|failure|fail|critical|exception|panic|denied|refused|unreachable|traceback|segfault)\b/gi, color: "#f14c4c" },
    { re: /\b(warn|warning|warnings|deprecated|timeout|timed out)\b/gi, color: "#e5b50a" },
    { re: /\b(OK|SUCCESS|Success|success|PASSED|passed|DONE|done|Started|started|active \(running\))\b/g, color: "#23d18b" },
  ];
  const words = s.termHighlightWords
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (words.length) list.push({ re: new RegExp(`(${words.join("|")})`, "gi"), color: "#3b8eea" });
  return list;
}

/**
 * Colours keywords in finished output lines with decorations: the data stream is not changed,
 * so logs and full-screen programs are not affected (the alternate screen is skipped).
 */
export function attachHighlight(term: Terminal): IDisposable {
  let scanned: IMarker | undefined;
  let current = rules();
  const sub = term.onWriteParsed(() => {
    if (!getSettings().termHighlight) return;
    const buf = term.buffer.active;
    if (buf.type === "alternate") return;
    const end = buf.baseY + buf.cursorY; // the cursor line may still change: scanned later
    let start = scanned && !scanned.isDisposed ? scanned.line : Math.max(0, end - term.rows);
    if (start < 0) start = 0;
    start = Math.max(start, end - 500);
    for (let y = start; y < end; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      const text = line.translateToString(true);
      if (text.length < 2) continue;
      for (const r of current) {
        r.re.lastIndex = 0;
        for (const m of text.matchAll(r.re)) {
          const marker = term.registerMarker(y - end);
          if (!marker) continue;
          const d = term.registerDecoration({ marker, x: m.index!, width: m[0].length, foregroundColor: r.color, layer: "top" });
          if (!d) marker.dispose();
          else d.onDispose(() => marker.dispose());
        }
      }
    }
    scanned?.dispose();
    scanned = term.registerMarker(0);
  });
  const onSettings = () => (current = rules());
  window.addEventListener("aotun-settings", onSettings);
  return {
    dispose: () => {
      sub.dispose();
      scanned?.dispose();
      window.removeEventListener("aotun-settings", onSettings);
    },
  };
}
