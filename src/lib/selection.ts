import { useRef, useState } from "react";

type Mods = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };

/**
 * Multi-selection of named rows with Windows Explorer rules:
 * click = only this, Ctrl+click = toggle, Shift+click = range from the last click, Ctrl+A = all,
 * arrows/Home/End/PageUp/PageDown move (Shift extends, Ctrl moves without selecting, Ctrl+Space toggles),
 * typing letters jumps to the first name starting with them.
 */
export function useMultiSelect(names: string[]) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Row with the keyboard focus (dotted outline). */
  const [cursor, setCursor] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const typed = useRef({ text: "", at: 0 });

  function select(name: string, ev: Mods) {
    if (ev.shiftKey && anchor.current && names.includes(anchor.current)) {
      const [a, b] = [names.indexOf(anchor.current), names.indexOf(name)].sort((x, y) => x - y);
      const range = names.slice(a, b + 1);
      setSelected((cur) => new Set(ev.ctrlKey ? [...cur, ...range] : range));
    } else if (ev.ctrlKey || ev.metaKey) {
      setSelected((cur) => {
        const next = new Set(cur);
        if (next.has(name)) next.delete(name);
        else next.add(name);
        return next;
      });
      anchor.current = name;
    } else {
      setSelected(new Set([name]));
      anchor.current = name;
    }
    setCursor(name);
  }

  const click = (ev: Mods, name: string) => select(name, ev);

  /** Selects just `name` (e.g. right-click outside the selection). */
  function only(name: string) {
    setSelected(new Set([name]));
    anchor.current = name;
    setCursor(name);
  }

  function clear() {
    setSelected(new Set());
    anchor.current = null;
  }

  const all = () => setSelected(new Set(names));

  /** Keyboard navigation. Returns true when the key was used. */
  function nav(ev: React.KeyboardEvent): boolean {
    if (!names.length) return false;
    const at = cursor && names.includes(cursor) ? names.indexOf(cursor) : -1;
    const page = 10;
    let to: number | null = null;
    switch (ev.key) {
      case "ArrowDown":
        to = at < 0 ? 0 : Math.min(names.length - 1, at + 1);
        break;
      case "ArrowUp":
        to = at < 0 ? 0 : Math.max(0, at - 1);
        break;
      case "Home":
        to = 0;
        break;
      case "End":
        to = names.length - 1;
        break;
      case "PageDown":
        to = Math.min(names.length - 1, Math.max(0, at) + page);
        break;
      case "PageUp":
        to = Math.max(0, at - page);
        break;
    }
    if (to !== null) {
      const name = names[to];
      if (ev.ctrlKey && !ev.shiftKey) setCursor(name);
      else select(name, { shiftKey: ev.shiftKey, ctrlKey: false, metaKey: false });
      return true;
    }
    if (ev.key === " " && ev.ctrlKey && cursor) {
      select(cursor, { shiftKey: false, ctrlKey: true, metaKey: false });
      return true;
    }
    // Type-ahead: letters typed within a second form a prefix.
    if (ev.key.length === 1 && !ev.ctrlKey && !ev.altKey && !ev.metaKey && ev.key !== " ") {
      const now = Date.now();
      const t = typed.current;
      t.text = now - t.at < 1000 ? t.text + ev.key.toLowerCase() : ev.key.toLowerCase();
      t.at = now;
      // Same letter again: cycle through names starting with it.
      const same = t.text.length > 1 && [...t.text].every((c) => c === t.text[0]);
      const prefix = same ? t.text[0] : t.text;
      const starts = names.filter((n) => n.toLowerCase().startsWith(prefix));
      if (starts.length) {
        const from = same && cursor ? starts.indexOf(cursor) : -1;
        only(starts[(from + 1) % starts.length] ?? starts[0]);
      }
      return true;
    }
    return false;
  }

  return { selected, click, only, clear, all, setSelected, cursor, setCursor, nav };
}
