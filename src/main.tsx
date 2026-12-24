import ReactDOM from "react-dom/client";
import App from "./app/App";
import { initTheme } from "./lib/theme";

initTheme();

// No StrictMode: its double-mount in dev would open every terminal connection twice.
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<App />);
