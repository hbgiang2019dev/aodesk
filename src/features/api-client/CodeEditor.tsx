import { useEffect, useMemo, useRef, useState } from "react";

export interface Completion {
  label: string;
  /** Text inserted (defaults to label). */
  insert?: string;
  kind: "keyword" | "table" | "view" | "column" | "schema" | "function";
  detail?: string;
}
/** Suggestions for the word ending at `pos`: replaces value.slice(from, pos). */
export type CompletionSource = (value: string, pos: number, explicit: boolean) => Promise<{ from: number; items: Completion[] } | null>;

/** Pixel position of a caret inside a textarea (mirror-div trick). */
function caretXY(t: HTMLTextAreaElement, pos: number) {
  const cs = getComputedStyle(t);
  const d = document.createElement("div");
  for (const p of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "tabSize", "paddingTop", "paddingLeft", "paddingRight", "borderTopWidth", "borderLeftWidth", "whiteSpace", "wordWrap", "wordBreak", "boxSizing"] as const)
    (d.style as any)[p] = (cs as any)[p];
  d.style.position = "absolute";
  d.style.visibility = "hidden";
  d.style.width = t.clientWidth + "px";
  d.style.whiteSpace = cs.whiteSpace || "pre-wrap";
  d.textContent = t.value.slice(0, pos);
  const m = document.createElement("span");
  m.textContent = String.fromCharCode(0x200b);
  d.appendChild(m);
  document.body.appendChild(d);
  // Viewport coordinates: the list is position: fixed so the editor's overflow can't clip it.
  const r = t.getBoundingClientRect();
  const bl = parseFloat(cs.borderLeftWidth) || 0, bt = parseFloat(cs.borderTopWidth) || 0;
  const x = r.left + bl + m.offsetLeft - t.scrollLeft, y = r.top + bt + m.offsetTop - t.scrollTop, h = m.offsetHeight;
  d.remove();
  return { x, y: y + h, lineTop: y };
}

const KIND_ICON: Record<Completion["kind"], string> = { keyword: "K", table: "T", view: "V", column: "c", schema: "S", function: "ƒ" };

export type CodeLang = "json" | "xml" | "text" | "js" | "sql";

const SQL_WORDS =
  /^(select|from|where|and|or|not|in|is|null|like|ilike|between|as|on|join|left|right|inner|outer|full|cross|group|by|order|having|limit|offset|insert|into|values|update|set|delete|create|table|view|index|drop|alter|add|column|primary|key|foreign|references|unique|default|distinct|union|all|case|when|then|else|end|exists|asc|desc|begin|commit|rollback|with|returning|truncate|show|describe|explain|use|database|schema|if|true|false|count|sum|avg|min|max|auto_increment|serial|int|integer|bigint|varchar|text|boolean|date|timestamp|pragma)$/i;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const span = (cls: string, s: string) => `<span class="tok-${cls}">${esc(s)}</span>`;

/** {{variables}} inside a piece of text. */
const withVars = (s: string, cls?: string) =>
  s
    .split(/(\{\{[^{}]*\}\})/)
    .map((part, i) => (i % 2 ? span("var", part) : cls ? span(cls, part) : esc(part)))
    .join("");

const JS_WORDS =
  /^(const|let|var|function|return|if|else|for|while|of|in|new|try|catch|finally|throw|await|async|true|false|null|undefined|typeof|instanceof|this|break|continue|switch|case|default)$/;

/** Turns code into highlighted HTML (escaped). Tokenizers are small and forgiving: broken code still shows. */
export function highlight(code: string, lang: CodeLang): string {
  if (lang === "text") return withVars(code);
  if (lang === "json") {
    const re = /("(?:\\.|[^"\\])*"?)(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|(\{\{[^{}]*\}\})/g;
    let out = "", last = 0;
    for (const m of code.matchAll(re)) {
      out += esc(code.slice(last, m.index));
      if (m[1]) out += m[2] ? withVars(m[1], "key") + esc(m[2]) : withVars(m[1], "str");
      else if (m[3]) out += span("num", m[3]);
      else if (m[4]) out += span("lit", m[4]);
      else out += span("var", m[5]);
      last = m.index! + m[0].length;
    }
    return out + esc(code.slice(last));
  }
  if (lang === "xml") {
    const re = /(<!--[\s\S]*?(?:-->|$))|(<\/?[\w:.-]+)|([\w:.-]+)(=)("[^"]*"?|'[^']*'?)|(\/?>)|(\{\{[^{}]*\}\})/g;
    let out = "", last = 0;
    for (const m of code.matchAll(re)) {
      out += esc(code.slice(last, m.index));
      if (m[1]) out += span("com", m[1]);
      else if (m[2]) out += span("tag", m[2]);
      else if (m[3]) out += span("attr", m[3]) + esc(m[4]) + withVars(m[5], "str");
      else if (m[6]) out += span("tag", m[6]);
      else out += span("var", m[7]);
      last = m.index! + m[0].length;
    }
    return out + esc(code.slice(last));
  }
  if (lang === "sql") {
    const re = /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:''|\\.|[^'\\])*'?)|("(?:[^"])*"?|`[^`]*`?)|\b(\d+(?:\.\d+)?)\b|([A-Za-z_][\w$]*)|(\{\{[^{}]*\}\})/g;
    let out = "", last = 0;
    for (const m of code.matchAll(re)) {
      out += esc(code.slice(last, m.index));
      if (m[1]) out += span("com", m[1]);
      else if (m[2]) out += span("str", m[2]);
      else if (m[3]) out += span("key", m[3]);
      else if (m[4]) out += span("num", m[4]);
      else if (m[5]) out += SQL_WORDS.test(m[5]) ? span("kw", m[5]) : esc(m[5]);
      else out += span("var", m[6]);
      last = m.index! + m[0].length;
    }
    return out + esc(code.slice(last));
  }
  // js
  const re = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\.|[^`\\])*`?)|\b(\d+(?:\.\d+)?)\b|([A-Za-z_$][\w$]*)/g;
  let out = "", last = 0;
  for (const m of code.matchAll(re)) {
    out += esc(code.slice(last, m.index));
    if (m[1]) out += span("com", m[1]);
    else if (m[2]) out += withVars(m[2], "str");
    else if (m[3]) out += span("num", m[3]);
    else if (JS_WORDS.test(m[4])) out += span("kw", m[4]);
    else if (m[4] === "pm" || m[4] === "console") out += span("key", m[4]);
    else out += esc(m[4]);
    last = m.index! + m[0].length;
  }
  return out + esc(code.slice(last));
}

/** Textarea with syntax colouring underneath (same font and wrapping, so they line up). */
export default function CodeEditor({
  value,
  onChange,
  lang,
  placeholder,
  className = "",
  minHeight,
  readOnly,
  complete,
}: {
  value: string;
  onChange: (v: string) => void;
  lang: CodeLang;
  placeholder?: string;
  className?: string;
  minHeight?: number;
  readOnly?: boolean;
  /** Autocomplete source; Ctrl+Space opens it by hand. */
  complete?: CompletionSource;
}) {
  const pre = useRef<HTMLPreElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const [sug, setSug] = useState<{ from: number; items: Completion[]; sel: number; x: number; y: number; lineTop: number } | null>(null);
  const req = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const ask = async (v: string, pos: number, explicit: boolean) => {
    if (!complete || !ta.current) return;
    const n = ++req.current;
    const r = await complete(v, pos, explicit).catch(() => null);
    if (n !== req.current || !ta.current) return;
    if (!r || !r.items.length) return setSug(null);
    setSug({ ...r, sel: 0, ...caretXY(ta.current, r.from) });
  };
  const close = () => {
    req.current++;
    setSug(null);
  };
  const accept = (c: Completion) => {
    const t = ta.current;
    if (!t || !sug) return;
    const pos = t.selectionStart;
    const text = c.insert ?? c.label;
    onChange(value.slice(0, sug.from) + text + value.slice(pos));
    const at = sug.from + text.length;
    close();
    requestAnimationFrame(() => (t.focus(), t.setSelectionRange(at, at)));
  };
  useEffect(() => {
    listRef.current?.querySelector(".ac-item.sel")?.scrollIntoView({ block: "nearest" });
  }, [sug?.sel]);
  const html = useMemo(() => highlight(value, lang) + "\n", [value, lang]);
  return (
    <div className={"code-editor " + className} style={minHeight ? { minHeight } : undefined}>
      <pre ref={pre} className="code-hl mono" aria-hidden dangerouslySetInnerHTML={{ __html: html }} />
      <textarea
        ref={ta}
        className="code-input mono"
        spellCheck={false}
        readOnly={readOnly}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          const v = e.target.value, pos = e.target.selectionStart;
          onChange(v);
          if (!complete) return;
          // Typing a word character or "." opens/updates the list; anything else closes it.
          if (/[\w$.]/.test(v[pos - 1] ?? "") && (v.length > value.length || sug)) ask(v, pos, false);
          else close();
        }}
        onBlur={() => setTimeout(close, 120)}
        onClick={close}
        onScroll={(e) => {
          if (pre.current) {
            pre.current.scrollTop = e.currentTarget.scrollTop;
            pre.current.scrollLeft = e.currentTarget.scrollLeft;
          }
        }}
        onKeyDown={(e) => {
          if (readOnly) return;
          const t = e.currentTarget;
          const { selectionStart: s, selectionEnd: end } = t;
          if (complete && e.key === " " && e.ctrlKey) {
            e.preventDefault();
            ask(value, s, true);
            return;
          }
          if (sug) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const d = e.key === "ArrowDown" ? 1 : -1;
              setSug({ ...sug, sel: (sug.sel + d + sug.items.length) % sug.items.length });
              return;
            }
            if (e.key === "PageDown" || e.key === "PageUp") {
              e.preventDefault();
              const d = e.key === "PageDown" ? 8 : -8;
              setSug({ ...sug, sel: Math.max(0, Math.min(sug.items.length - 1, sug.sel + d)) });
              return;
            }
            if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.shiftKey) || e.key === "Tab") {
              e.preventDefault();
              accept(sug.items[sug.sel]);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
              return;
            }
            if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") close();
          }
          if (e.key === "Tab") {
            e.preventDefault();
            onChange(value.slice(0, s) + "  " + value.slice(end));
            requestAnimationFrame(() => t.setSelectionRange(s + 2, s + 2));
          } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
            // Keep the indentation of the current line.
            const lineStart = value.lastIndexOf("\n", s - 1) + 1;
            const indent = value.slice(lineStart).match(/^[ \t]*/)![0];
            const extra = /[{[(]\s*$/.test(value.slice(lineStart, s)) ? "  " : "";
            if (!indent && !extra) return;
            e.preventDefault();
            const ins = "\n" + indent + extra;
            onChange(value.slice(0, s) + ins + value.slice(end));
            requestAnimationFrame(() => t.setSelectionRange(s + ins.length, s + ins.length));
          }
        }}
      />
      {sug && (
        <div ref={listRef} className="ac-list" style={{
            left: Math.max(4, Math.min(sug.x - 26, window.innerWidth - 470)),
            // Open upwards when there is no room below the caret.
            ...(sug.y + 270 > window.innerHeight ? { bottom: window.innerHeight - sug.lineTop + 2 } : { top: sug.y + 2 }),
          }} onMouseDown={(e) => e.preventDefault()}>
          {sug.items.map((c, i) => (
            <div key={c.kind + c.label + i} className={"ac-item" + (i === sug.sel ? " sel" : "")} onMouseEnter={() => setSug({ ...sug, sel: i })} onClick={() => accept(c)}>
              <span className={"ac-icon " + c.kind}>{KIND_ICON[c.kind]}</span>
              <span className="ac-label">{c.label}</span>
              {c.detail && <span className="ac-detail">{c.detail}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
