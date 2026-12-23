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
import { PromptHost } from "../ui/Prompt";
import { ContextMenuHost } from "../ui/ContextMenu";
import { ConfirmHost } from "../ui/Confirm";
import "../styles/app.css";

type Page = "terminal" | "tunnels" | "api" | "settings";

const NAV: { id: Page; label: string; icon: IconName }[] = [
  { id: "terminal", label: "Terminal", icon: "terminal" },
  { id: "tunnels", label: "Tunnels", icon: "tunnel" },
  { id: "api", label: "API", icon: "zap" },
  { id: "settings", label: "Cài đặt", icon: "settings" },
];

function App() {
  const [page, setPage] = useState<Page>("terminal");
  // Reload the API page (it keeps its data in memory) after a configuration import.
  const [apiKey, setApiKey] = useState(0);
  const upd = useUpdate();
  useEffect(() => {
    const s = getSettings();
    if (s.updateAutoCheck && s.updateUrl.trim()) {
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
    </div>
  );
}

export default App;
