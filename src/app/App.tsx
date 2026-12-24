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
import CommandPalette from "./CommandPalette";
import LockScreen from "./LockScreen";
import { LOCK_NOW, useLockConfig } from "../lib/appLock";
import { startAutoSync } from "../lib/sync";

startAutoSync();
import { PromptHost } from "../ui/Prompt";
import { ContextMenuHost } from "../ui/ContextMenu";
import { ConfirmHost } from "../ui/Confirm";
import HostKeyPrompt from "../features/sessions/HostKeyPrompt";
import "../styles/app.css";

type Page = "terminal" | "tunnels" | "api" | "tools" | "settings";

const NAV: { id: Page; label: string; icon: IconName }[] = [
  { id: "terminal", label: "Terminal", icon: "terminal" },
  { id: "tunnels", label: "Tunnels", icon: "tunnel" },
  { id: "api", label: "API", icon: "zap" },
  { id: "tools", label: "Công cụ", icon: "radio" },
  { id: "settings", label: "Cài đặt", icon: "settings" },
];

function App() {
  const [page, setPage] = useState<Page>("terminal");
  // Reload the API page (it keeps its data in memory) after a configuration import.
  const [apiKey, setApiKey] = useState(0);
  const upd = useUpdate();
  const lock = useLockConfig();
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

  return (
    <div className="app">
      <nav className="nav">
        <div className="brand">
          <Logo size={22} />
          <span>AoDesk</span>
        </div>
        {NAV.map((n) => (
          <button
            key={n.id}
            className={"nav-item" + (page === n.id ? " active" : "")}
            onClick={() => setPage(n.id)}
          >
            <Icon name={n.icon} size={15} />
            {n.label}
          </button>
        ))}
        {lock && (
          <button className="nav-item nav-lock" onClick={() => window.dispatchEvent(new CustomEvent(LOCK_NOW))} title="Khoá AoDesk ngay">
            <Icon name="lock" size={15} />
            Khoá
          </button>
        )}
        {upd.kind === "available" && (
          <button className="update-pill" onClick={() => setPage("settings")} title="Xem và cập nhật trong Cài đặt">
            <Icon name="download" size={13} /> Có bản mới {upd.info.version}
          </button>
        )}
      </nav>
      {/* Pages stay mounted so open terminals survive switching pages. */}
      <main className="content" style={{ display: page === "terminal" ? "flex" : "none" }}>
        <TerminalPage />
      </main>
      {/* Kept mounted too, so responses and open tabs survive switching pages. */}
      <main className="content" style={{ display: page === "api" ? "flex" : "none" }}>
        <ApiPage key={apiKey} />
      </main>
      {/* Kept mounted so a running ping keeps its output. */}
      <main className="content" style={{ display: page === "tools" ? "flex" : "none" }}>
        <ToolsPage />
      </main>
      {page === "tunnels" && (
        <main className="content">
          <TunnelsPage />
        </main>
      )}
      {page === "settings" && (
        <main className="content">
          <SettingsPage />
        </main>
      )}
      <PromptHost />
      <ContextMenuHost />
      <ConfirmHost />
      <TunnelNotifier />
      <HostKeyPrompt />
      <CommandPalette goto={setPage} />
      <LockScreen />
    </div>
  );
}

export default App;
