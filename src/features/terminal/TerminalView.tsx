import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { getSettings, saveSettings, SETTINGS_EVENT } from "../../lib/settings";
import { termTheme } from "./termThemes";
import { writeMulti } from "./multiExec";
import { attachHighlight, attachLinks } from "./termExtras";
import { createZmodem } from "./zmodem";
import { emitTermInput, emitTermOutput } from "./termBus";
import ServerStats from "./ServerStats";
import { useSettings } from "../../lib/settings";
import Icon from "../../ui/Icon";
import { listen } from "@tauri-apps/api/event";
import "@xterm/xterm/css/xterm.css";
import { api, TermExitEvent } from "../../lib/api";
import type { Tab, TabStatus } from "./TerminalPage";

interface Props {
  tab: Tab;
  /** Pane element the terminal is shown in; null while hidden. */
  slot: HTMLElement | null;
  focused: boolean;
  onStatus: (id: string, status: TabStatus, message?: string) => void;
  onReconnect: (id: string) => void;
  /** cwd null with an error: the folder could not be read. */
  onCwd: (id: string, cwd: string | null, error?: string) => void;
}


/** Off-screen holder for terminals not shown in any pane (xterm needs to stay in the DOM). */
let parking: HTMLDivElement | null = null;
function park(el: HTMLElement) {
  if (!parking) {
    parking = document.createElement("div");
    parking.className = "term-parking";
    document.body.appendChild(parking);
  }
  parking.appendChild(el);
}

async function copy(text: string) {
  if (text) await navigator.clipboard.writeText(text).catch(() => {});
}

export default function TerminalView({ tab, slot, focused, onStatus, onReconnect, onCwd }: Props) {
  // The terminal lives in its own element, moved between panes, so it survives layout changes.
  const host = useRef<HTMLDivElement | null>(null);
  if (!host.current) {
    host.current = document.createElement("div");
    host.current.className = "term-host";
  }
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const [searching, setSearching] = useState(false);
  const settings = useSettings();
  // Callbacks and status read from long-lived xterm handlers.
  const live = useRef({ tab, onStatus, onReconnect, onCwd });
  // Keystrokes typed while still connecting, sent once the connection is up.
  const pending = useRef<string[]>([]);
  const connected = useRef(false);
  live.current = { tab, onStatus, onReconnect, onCwd };

  const fit = () => {
    const el = host.current;
    if (el && el.parentElement !== parking && el.offsetWidth > 0) {
      try {
        fitRef.current?.fit();
      } catch {
        /* not laid out yet */
      }
    }
  };

  // Create the terminal once.
  useEffect(() => {
    const el = host.current!;
    if (!el.isConnected) (slot ?? undefined)?.replaceChildren(el);
    if (!el.isConnected) park(el);
    const s = getSettings();
    const term = new Terminal({
      fontFamily: s.termFontFamily,
      fontSize: s.termFontSize,
      cursorBlink: true,
      cursorStyle: s.termCursor,
      scrollback: s.termScrollback,
      theme: termTheme(s.termTheme),
      allowProposedApi: true, // search result highlighting
    });
    el.style.background = termTheme(s.termTheme).background ?? "";
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    const searchAddon = new SearchAddon();
    term.loadAddon(searchAddon);
    searchRef.current = searchAddon;

    // Appearance changed in Settings (or by zooming): apply to this terminal.
    const applySettings = () => {
      const n = getSettings();
      term.options.fontFamily = n.termFontFamily;
      term.options.fontSize = n.termFontSize;
      term.options.cursorStyle = n.termCursor;
      term.options.scrollback = n.termScrollback;
      term.options.theme = termTheme(n.termTheme);
      el.style.background = termTheme(n.termTheme).background ?? "";
      fit();
    };
    window.addEventListener(SETTINGS_EVENT, applySettings);
    const zoom = (delta: number | null) => {
      const size = delta === null ? 14 : Math.max(8, Math.min(32, getSettings().termFontSize + delta));
      saveSettings({ termFontSize: size });
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoom(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    term.open(el);
    attachLinks(term);
    attachHighlight(term);
    termRef.current = term;
    fitRef.current = fitAddon;
    fit();

    const id = tab.id;
    const paste = () =>
      navigator.clipboard
        .readText()
        .then((t) => t && term.paste(t))
        .catch(() => {});

    function checkCwd() {
      const t = live.current.tab;
      if (t.kind !== "ssh" || !connected.current) return;
      api
        .sshCwd(id)
        .then((cwd) => {
          if (cwd && (cwd !== live.current.tab.cwd || live.current.tab.cwdError)) live.current.onCwd(id, cwd);
        })
        .catch((e) => {
          if (String(e) !== live.current.tab.cwdError) live.current.onCwd(id, null, String(e));
        });
    }
    let soonTimers: number[] = [];
    function checkCwdSoon() {
      soonTimers.forEach((t) => window.clearTimeout(t));
      // Twice: quick for a plain cd, later for slower commands (cd after something else, pushd…).
      soonTimers = [300, 1500].map((ms) => window.setTimeout(checkCwd, ms));
    }

    term.onData((data) => {
      const status = live.current.tab.status;
      if (connected.current) {
        emitTermInput(id, data);
        api.termWrite(id, data).catch(() => {});
        writeMulti(id, data, (other, d) => api.termWrite(other, d).catch(() => {}));
        // A command was entered: the folder may have changed (cd), check soon.
        if (data.includes("\r")) checkCwdSoon();
      } else if (status === "connecting") {
        pending.current.push(data);
      } else if ((status === "closed" || status === "error") && data.toLowerCase() === "r") {
        live.current.onReconnect(id);
      }
    });
    term.onResize(({ cols, rows }) => {
      if (live.current.tab.status === "connected") api.termResize(id, cols, rows).catch(() => {});
    });
    // MobaXterm-style clipboard: select to copy, right-click to paste.
    term.onSelectionChange(() => copy(term.getSelection()));
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === "keydown" && e.ctrlKey && e.shiftKey) {
        if (e.code === "KeyC") return copy(term.getSelection()), false;
        if (e.code === "KeyV") return paste(), false;
        if (e.code === "KeyF") return setSearching(true), false;
      }
      if (e.type === "keydown" && e.ctrlKey && !e.shiftKey && !e.altKey) {
        if (e.code === "Equal" || e.code === "NumpadAdd") return zoom(1), false;
        if (e.code === "Minus" || e.code === "NumpadSubtract") return zoom(-1), false;
        if (e.code === "Digit0" || e.code === "Numpad0") return zoom(null), false;
      }
      return true;
    });
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      paste();
    };
    el.addEventListener("contextmenu", onContextMenu);

    const ro = new ResizeObserver(fit);
    ro.observe(el);

    const unlisten = listen<TermExitEvent>("term-exit", (e) => {
      if (e.payload.id !== id) return;
      connected.current = false;
      if (e.payload.lost) {
        term.write("\r\n\x1b[31m[Mất kết nối]\x1b[0m\r\n");
        live.current.onStatus(id, "closed", "LOST");
      } else {
        term.write("\r\n\x1b[33m[Phiên đã kết thúc]\x1b[0m\r\n");
        live.current.onStatus(id, "closed");
      }
    });

    // Remember the shell's folder so a reconnect can return to it (and SFTP can follow it).
    const cwdTimer = window.setInterval(checkCwd, 5000);

    return () => {
      window.clearInterval(cwdTimer);
      window.removeEventListener(SETTINGS_EVENT, applySettings);
      el.removeEventListener("wheel", onWheel);
      soonTimers.forEach((t) => window.clearTimeout(t));
      ro.disconnect();
      el.remove();
      el.removeEventListener("contextmenu", onContextMenu);
      unlisten.then((f) => f());
      api.termClose(id).catch(() => {});
      term.dispose();
    };
  }, []);

  // (Re)connect whenever the attempt counter changes.
  useEffect(() => {
    const term = termRef.current!;
    const { id, kind, title } = tab;
    // Reopened from the last run, waiting for the user to type the password.
    if (tab.deferred) {
      term.write(`\x1b[36m${title}${tab.cwd ? ` (${tab.cwd})` : ""}: mở lại từ lần trước, cần nhập mật khẩu.\x1b[0m\r\n`);
      onStatus(id, "closed");
      return;
    }
    onStatus(id, "connecting");
    connected.current = false;
    pending.current = [];
    fit();
    if (kind === "ssh") {
      const where = tab.cwd && tab.attempt > 0 ? ` (${tab.cwd})` : "";
      term.write(`\x1b[36mĐang kết nối tới ${title}${where}…\x1b[0m\r\n`);
    }

    // SSH tabs: output goes through the ZMODEM detector (rz / sz).
    const zm =
      kind === "ssh"
        ? createZmodem(id, (d) => term.write(d), (text) => term.write(`\r\n\x1b[36m[${text}]\x1b[0m\r\n`))
        : null;
    const write = (d: Uint8Array) => {
      emitTermOutput(id, d);
      return zm ? zm.consume(d) : term.write(d);
    };
    const opening =
      kind === "local"
        ? api.openLocal(id, tab.shell, term.cols, term.rows, write)
        : api.openSsh(id, tab.sessionId!, term.cols, term.rows, write, tab.secrets, tab.cwd);

    opening
      .then(() => {
        connected.current = true;
        live.current.onStatus(id, "connected");
        api.termResize(id, term.cols, term.rows).catch(() => {});
        const queued = pending.current.join("");
        pending.current = [];
        if (queued) api.termWrite(id, queued).catch(() => {});
      })
      .catch((e) => {
        pending.current = [];
        const msg = String(e);
        if (msg.includes("KEY_ENCRYPTED")) {
          term.write("\x1b[33mPrivate key có mã hoá, cần passphrase. Nhấn R để nhập.\x1b[0m\r\n");
        } else {
          term.write(`\x1b[31m${msg}\x1b[0m\r\n`);
        }
        live.current.onStatus(id, "error", msg);
      });
  }, [tab.attempt]);

  // Announce scheduled automatic reconnects; otherwise tell the user how to reconnect.
  useEffect(() => {
    if (!tab.retryAt) return;
    const secs = Math.max(1, Math.round((tab.retryAt - Date.now()) / 1000));
    termRef.current?.write(`\x1b[33mTự kết nối lại sau ${secs}s… (nhấn R để thử ngay)\x1b[0m\r\n`);
  }, [tab.retryAt]);

  useEffect(() => {
    if ((tab.status === "closed" || tab.status === "error") && !tab.autoRetry) {
      termRef.current?.write("\x1b[33mNhấn R để kết nối lại.\x1b[0m\r\n");
    }
  }, [tab.status, tab.autoRetry]);

  useEffect(() => {
    const el = host.current!;
    if (!slot) {
      park(el);
      return;
    }
    if (el.parentElement !== slot) {
      slot.replaceChildren(el);
    }
    requestAnimationFrame(fit);
  }, [slot]);

  useEffect(() => {
    if (focused && slot) requestAnimationFrame(() => termRef.current?.focus());
  }, [focused, slot]);

  const showStats = settings.termStats && tab.kind === "ssh" && tab.status === "connected";
  return searching || showStats
    ? createPortal(
        <>
          {searching && (
            <TermSearch
              addon={searchRef.current!}
              onClose={() => {
                setSearching(false);
                searchRef.current?.clearDecorations();
                termRef.current?.focus();
              }}
            />
          )}
          {showStats && <ServerStats id={tab.id} active={!!slot} />}
        </>,
        host.current,
      )
    : null;
}

const DECORATIONS = {
  matchBackground: "#f5c45155",
  matchBorder: "#f5c45100",
  matchOverviewRuler: "#f5c451",
  activeMatchBackground: "#ff9f43",
  activeMatchBorder: "#ff9f43",
  activeMatchColorOverviewRuler: "#ff9f43",
};

/** Find bar shown over a terminal (Ctrl+Shift+F). */
function TermSearch({ addon, onClose }: { addon: SearchAddon; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [caseSensitive, setCase] = useState(false);
  const [regex, setRegex] = useState(false);
  const [result, setResult] = useState<{ index: number; count: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    const sub = addon.onDidChangeResults((r) => setResult({ index: r.resultIndex, count: r.resultCount }));
    return () => sub.dispose();
  }, [addon]);

  const opts = { caseSensitive, regex, decorations: DECORATIONS };
  const find = (back = false, incremental = false) => {
    if (!q) {
      addon.clearDecorations();
      setResult(null);
      return;
    }
    try {
      if (back) addon.findPrevious(q, opts);
      else addon.findNext(q, { ...opts, incremental });
    } catch {
      setResult({ index: -1, count: 0 }); // invalid regex
    }
  };
  useEffect(() => find(false, true), [q, caseSensitive, regex]);

  return (
    <div className="term-search" onMouseDown={(e) => e.stopPropagation()}>
      <Icon name="search" size={13} />
      <input
        ref={input}
        value={q}
        placeholder="Tìm trong terminal…"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          else if (e.key === "Enter") find(e.shiftKey);
          e.stopPropagation();
        }}
      />
      <span className="term-search-count">
        {q && result ? (result.count ? `${result.index + 1}/${result.count}` : "0 kết quả") : ""}
      </span>
      <button className={"icon-btn" + (caseSensitive ? " on" : "")} title="Phân biệt hoa thường" onClick={() => setCase(!caseSensitive)}>
        Aa
      </button>
      <button className={"icon-btn" + (regex ? " on" : "")} title="Biểu thức chính quy (regex)" onClick={() => setRegex(!regex)}>
        .*
      </button>
      <button className="icon-btn" title="Trước (Shift+Enter)" onClick={() => find(true)}>
        <Icon name="arrowUp" size={13} />
      </button>
      <button className="icon-btn" title="Tiếp (Enter)" onClick={() => find(false)}>
        <Icon name="arrowUp" size={13} style={{ transform: "rotate(180deg)" }} />
      </button>
      <button className="icon-btn" title="Đóng (Esc)" onClick={onClose}>
        <Icon name="x" size={13} />
      </button>
    </div>
  );
}
