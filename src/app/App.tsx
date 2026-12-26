import { useEffect, useState } from "react";
import { CONFIG_IMPORTED } from "../features/sessions/SessionImport";
import TunnelNotifier from "../features/tunnels/TunnelNotifier";
import { checkForUpdate, useUpdate } from "../lib/updates";
import { getSettings } from "../lib/settings";
import Icon, { IconName, Logo } from "../ui/Icon";
import TerminalPage from "../features/terminal/TerminalPage";
import TunnelsPage from "../features/tunnels/TunnelsPage";
import SettingsPage from "../features/settings/SettingsPage";
import ApiPage from "../features/api-client/ApiPage";
import ToolsPage from "../features/tools/ToolsPage";
import DbPage from "../features/db/DbPage";
import MacroPage from "../features/macros/MacroPage";
import { startMacroScheduler } from "../features/macros/scheduler";
import CommandPalette from "./CommandPalette";
import LockScreen from "./LockScreen";
import { LOCK_NOW, useLockConfig } from "../lib/appLock";
import { startAutoSync } from "../lib/sync";

startAutoSync();
startMacroScheduler();
import { PromptHost } from "../ui/Prompt";
import { ContextMenuHost } from "../ui/ContextMenu";
import { ConfirmHost } from "../ui/Confirm";
import HostKeyPrompt from "../features/sessions/HostKeyPrompt";
import "../styles/app.css";

/** Workspaces: full-screen pages, kept mounted, switched in the top bar. */
type Workspace = "terminal" | "api" | "db" | "macro";
/** Utilities: opened over the current workspace in a large panel. */
type Utility = "tunnels" | "tools" | "settings";
export type Page = Workspace | Utility;

const WORKSPACES: { id: Workspace; label: string; icon: IconName }[] = [
  { id: "terminal", label: "Terminal", icon: "terminal" },
  { id: "api", label: "API", icon: "zap" },
  { id: "db", label: "Database", icon: "database" },
  { id: "macro", label: "Macro", icon: "play" },
];

const UTILITIES: { id: Utility; label: string; icon: IconName; hint: string }[] = [
  { id: "tunnels", label: "Tunnels", icon: "tunnel", hint: "Chuyển tiếp cổng qua SSH" },
  { id: "tools", label: "Công cụ mạng", icon: "radio", hint: "Ping, traceroute, DNS, kiểm tra cổng" },
  { id: "settings", label: "Cài đặt", icon: "settings", hint: "Giao diện, terminal, bảo mật, cập nhật" },
];

const isUtility = (p: Page): p is Utility => UTILITIES.some((u) => u.id === p);

function App() {
  const [page, setPage] = useState<Workspace>("terminal");
  const [utility, setUtility] = useState<Utility | null>(null);
  // Reload the API page (it keeps its data in memory) after a configuration import.
  const [apiKey, setApiKey] = useState(0);
  const upd = useUpdate();
  const lock = useLockConfig();
  const go = (p: Page) => (isUtility(p) ? setUtility(p) : (setUtility(null), setPage(p)));
  useEffect(() => {
    const s = getSettings();
    if (s.updateAutoCheck) {
      const t = window.setTimeout(() => checkForUpdate(true), 5000);
      return () => window.clearTimeout(t);
    }
  }, []);
  useEffect(() => {
    const on = () => setApiKey((k) => k + 1);
    window.addEventListener(CONFIG_IMPORTED, on);
    return () => window.removeEventListener(CONFIG_IMPORTED, on);
  }, []);
  // Esc closes the utility panel (not while a dialog inside it is open).
  useEffect(() => {
    if (!utility) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".modal-backdrop, .ctx-menu, .context-menu")) setUtility(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [utility]);
  const u = UTILITIES.find((x) => x.id === utility);

  return (
    <div className="app">
      <nav className="nav">
        <div className="brand">
          <Logo size={22} />
          <span>AoDesk</span>
        </div>
        {WORKSPACES.map((n) => (
          <button key={n.id} className={"nav-item" + (page === n.id ? " active" : "")} onClick={() => go(n.id)}>
            <Icon name={n.icon} size={15} />
            {n.label}
          </button>
        ))}
        <span className="nav-spacer" />
        {upd.kind === "available" && (
          <button className="update-pill" onClick={() => go("settings")} title="Xem và cập nhật trong Cài đặt">
            <Icon name="download" size={13} /> Có bản mới {upd.info.version}
          </button>
        )}
        <div className="nav-utils">
          {UTILITIES.map((n) => (
            <button key={n.id} className={"nav-util" + (utility === n.id ? " active" : "")} onClick={() => setUtility(utility === n.id ? null : n.id)} title={n.label + " · " + n.hint}>
              <Icon name={n.icon} size={16} />
              {n.id === "tunnels" && <span className="nav-util-label">Tunnels</span>}
            </button>
          ))}
          {lock && (
            <button className="nav-util" onClick={() => window.dispatchEvent(new CustomEvent(LOCK_NOW))} title="Khoá AoDesk ngay">
              <Icon name="lock" size={16} />
            </button>
          )}
        </div>
      </nav>
      {/* Workspaces stay mounted so open terminals, tabs and results survive switching. */}
      <main className="content" style={{ display: page === "terminal" ? "flex" : "none" }}>
        <TerminalPage />
      </main>
      <main className="content" style={{ display: page === "api" ? "flex" : "none" }}>
        <ApiPage key={apiKey} />
      </main>
      <main className="content" style={{ display: page === "macro" ? "flex" : "none" }}>
        <MacroPage gotoTerminal={() => go("terminal")} />
      </main>
      <main className="content" style={{ display: page === "db" ? "flex" : "none" }}>
        <DbPage />
      </main>

      {/* Utility panel. Tools stays mounted (hidden) so a running ping keeps its output. */}
      <div className={"util-backdrop" + (utility ? " open" : "")} onMouseDown={(e) => e.target === e.currentTarget && setUtility(null)}>
        <section className="util-panel" role="dialog" aria-label={u?.label}>
          <header className="util-head">
            {u && <Icon name={u.icon} size={17} />}
            <div className="util-title">
              <b>{u?.label}</b>
              <span>{u?.hint}</span>
            </div>
            <span className="spacer" />
            <kbd className="util-kbd">Esc</kbd>
            <button className="icon-btn" onClick={() => setUtility(null)} title="Đóng (Esc)">
              <Icon name="x" size={16} />
            </button>
          </header>
          <div className="util-body">
            <div className="util-page" style={{ display: utility === "tools" ? "flex" : "none" }}>
              <ToolsPage />
            </div>
            {utility === "tunnels" && (
              <div className="util-page">
                <TunnelsPage />
              </div>
            )}
            {utility === "settings" && (
              <div className="util-page">
                <SettingsPage />
              </div>
            )}
          </div>
        </section>
      </div>
      <PromptHost />
      <ContextMenuHost />
      <ConfirmHost />
      <TunnelNotifier />
      <HostKeyPrompt />
      <CommandPalette goto={go} />
      <LockScreen />
    </div>
  );
}

export default App;
