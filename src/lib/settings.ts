import { useEffect, useState } from "react";

/** A command saved for quick sending to terminals. */
export interface Snippet {
  id: string;
  name: string;
  command: string;
  /** Press Enter after the command. */
  run: boolean;
  /** Seconds to wait between two command lines (0: send at once). */
  lineDelay?: number;
}

/** A snippet line that only pauses: "#delay 2", "#sleep 1.5", "#wait 500ms". */
export function parseDelay(line: string): number | null {
  const m = /^\s*#\s*(?:delay|sleep|wait)\s+(\d+(?:[.,]\d+)?)\s*(ms|s)?\s*$/i.exec(line);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  return m[2]?.toLowerCase() === "ms" ? n : n * 1000;
}

export interface Trigger {
  id: string;
  /** Regular expression tested on terminal output (colours removed). */
  pattern: string;
  action: "notify" | "send";
  /** "send": text typed (Enter added). */
  text: string;
  enabled: boolean;
}

/** App preferences stored in the webview's localStorage. */
export interface Settings {
  /** Seconds between automatic reconnect attempts of SSH tabs; 0 disables it. */
  reconnectSeconds: number;
  /** What double-clicking a file in the SFTP panel does. */
  sftpDoubleClick: "edit" | "external" | "download";
  /** Reopen the tabs and split layout of the last run at start-up. */
  restoreTabs: boolean;
  termFontFamily: string;
  termFontSize: number;
  termTheme: string;
  termCursor: "block" | "bar" | "underline";
  termScrollback: number;
  /** Shell opened by the + button of a pane. */
  defaultShell: string;
  /** Folder where every terminal's output is logged automatically; empty: off. */
  logDir: string;
  snippets: Snippet[];
  /** Windows notification when a tunnel drops, reconnects or can't start. */
  tunnelNotify: boolean;
  /** App colours: follow Windows, or always dark / light. */
  theme: "system" | "dark" | "light";
  /** SFTP panel: show dot files. */
  sftpShowHidden: boolean;
  /** SFTP panel: sort column and direction (folders always first). */
  sftpSort: { key: "name" | "size" | "mtime" | "perm"; desc: boolean };
  /** Address of the update manifest (latest.json). */
  updateUrl: string;
  /** Check for a new version at start-up. */
  updateAutoCheck: boolean;
  /** Colour words like ERROR / WARN / OK in terminal output. */
  termHighlight: boolean;
  /** CPU / RAM / disk bar in SSH tabs. */
  termStats: boolean;
  /** Output patterns that notify or answer automatically. */
  triggers: Trigger[];
  /** Extra words to colour (comma separated), shown in the accent colour. */
  termHighlightWords: string;
  /** Configuration file in a synced folder (OneDrive…), exported without passwords. */
  syncFile: string;
  /** Export to syncFile at start-up and every 10 minutes. */
  syncAuto: boolean;
}

/** Where releases are published (GitHub Releases of the AoDesk repo). */
export const DEFAULT_UPDATE_URL = "https://github.com/hbgiang2019dev/aodesk/releases/latest/download/latest.json";

/** The update manifest address: the one set in Settings, else the official one. */
export const updateUrlOf = (s: Settings) => s.updateUrl.trim() || DEFAULT_UPDATE_URL;

const KEY = "aotun.settings";
export const SETTINGS_EVENT = "aotun-settings";
const DEFAULTS: Settings = {
  reconnectSeconds: 10,
  sftpDoubleClick: "edit",
  restoreTabs: true,
  termFontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
  termFontSize: 14,
  termTheme: "auto",
  termCursor: "block",
  termScrollback: 10000,
  defaultShell: "powershell.exe",
  logDir: "",
  snippets: [],
  tunnelNotify: true,
  updateUrl: "",
  updateAutoCheck: true,
  sftpShowHidden: true,
  theme: "system",
  sftpSort: { key: "name", desc: false },
  termHighlight: true,
  termStats: true,
  triggers: [],
  termHighlightWords: "",
  syncFile: "",
  syncAuto: false,
};

export function getSettings(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

/** Saves and tells open views (terminals…) to apply the change. */
export function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent(SETTINGS_EVENT));
  return next;
}

/** Re-renders when settings change. */
export function useSettings(): Settings {
  const [s, setS] = useState(getSettings);
  useEffect(() => {
    const on = () => setS(getSettings());
    window.addEventListener(SETTINGS_EVENT, on);
    return () => window.removeEventListener(SETTINGS_EVENT, on);
  }, []);
  return s;
}
