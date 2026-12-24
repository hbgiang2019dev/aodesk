import { useMemo, useRef } from "react";

export type CodeLang = "json" | "xml" | "text" | "js";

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
}: {
  value: string;
  onChange: (v: string) => void;
  lang: CodeLang;
  placeholder?: string;
  className?: string;
  minHeight?: number;
  readOnly?: boolean;
}) {
  const pre = useRef<HTMLPreElement>(null);
  const html = useMemo(() => highlight(value, lang) + "\n", [value, lang]);
  return (
    <div className={"code-editor " + className} style={minHeight ? { minHeight } : undefined}>
      <pre ref={pre} className="code-hl mono" aria-hidden dangerouslySetInnerHTML={{ __html: html }} />
      <textarea
        className="code-input mono"
        spellCheck={false}
        readOnly={readOnly}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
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
    </div>
  );
}
