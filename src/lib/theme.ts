import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getSettings, saveSettings, SETTINGS_EVENT } from "./settings";

export type Theme = "dark" | "light";
const media = window.matchMedia("(prefers-color-scheme: dark)");
/** Read by index.html before the page paints, so the app doesn't flash the wrong colours. */
const CACHE = "aodesk.theme";

export function resolvedTheme(): Theme {
  const pref = getSettings().theme;
  return pref === "system" ? (media.matches ? "dark" : "light") : pref;
}

let current: Theme | null = null;

function apply() {
  const t = resolvedTheme();
  if (t === current) return;
  const root = document.documentElement;
  root.classList.add("theme-switching");
  root.dataset.theme = t;
  current = t;
  localStorage.setItem(CACHE, t);
  // Native title bar.
  getCurrentWindow().setTheme(t).catch(() => {});
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("theme-switching")));
}

/** Call once at start-up. */
export function initTheme() {
  // Before themes existed the terminal was always the dark AoDesk theme: let it follow the app.
  const raw = JSON.parse(localStorage.getItem("aotun.settings") ?? "{}");
  if (raw.theme === undefined && (raw.termTheme === undefined || raw.termTheme === "aodesk")) {
    saveSettings({ theme: "system", termTheme: "auto" });
  }
  apply();
  window.addEventListener(SETTINGS_EVENT, apply);
  media.addEventListener("change", () => {
    apply();
    // Views that depend on the theme (terminals) re-read the settings.
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT));
  });
}

export function useTheme(): Theme {
  const [t, setT] = useState(resolvedTheme);
  useEffect(() => {
    const on = () => setT(resolvedTheme());
    window.addEventListener(SETTINGS_EVENT, on);
    media.addEventListener("change", on);
    return () => {
      window.removeEventListener(SETTINGS_EVENT, on);
      media.removeEventListener("change", on);
    };
  }, []);
  return t;
}
