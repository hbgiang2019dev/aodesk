import type { ITheme } from "@xterm/xterm";

export interface TermTheme {
  id: string;
  label: string;
  theme: ITheme;
}

export const TERM_THEMES: TermTheme[] = [
  // Resolved by termTheme(): AoDesk dark or light, like the app.
  { id: "auto", label: "Theo giao diện app (AoDesk tối / sáng)", theme: {} },
  {
    id: "aodesk",
    label: "AoDesk (tối)",
    theme: {
      background: "#0f1218", foreground: "#dfe3ea", cursor: "#8aa4ff", cursorAccent: "#0f1218", selectionBackground: "#6d8dff55",
      black: "#1b2029", red: "#ff6b74", green: "#3fd68b", yellow: "#f5c451", blue: "#6d8dff", magenta: "#c792ea", cyan: "#38d9c0", white: "#d5dae3",
      brightBlack: "#5d6578", brightRed: "#ff8d94", brightGreen: "#6ee7a8", brightYellow: "#ffd479", brightBlue: "#94acff", brightMagenta: "#dcb0f5", brightCyan: "#6ee7d6", brightWhite: "#ffffff",
    },
  },
  {
    id: "classic",
    label: "Cổ điển (nền đen)",
    theme: {
      background: "#000000", foreground: "#cccccc", cursor: "#ffffff", cursorAccent: "#000000", selectionBackground: "#ffffff44",
      black: "#0c0c0c", red: "#c50f1f", green: "#13a10e", yellow: "#c19c00", blue: "#0037da", magenta: "#881798", cyan: "#3a96dd", white: "#cccccc",
      brightBlack: "#767676", brightRed: "#e74856", brightGreen: "#16c60c", brightYellow: "#f9f1a5", brightBlue: "#3b78ff", brightMagenta: "#b4009e", brightCyan: "#61d6d6", brightWhite: "#f2f2f2",
    },
  },
  {
    id: "dracula",
    label: "Dracula",
    theme: {
      background: "#282a36", foreground: "#f8f8f2", cursor: "#f8f8f2", cursorAccent: "#282a36", selectionBackground: "#44475a",
      black: "#21222c", red: "#ff5555", green: "#50fa7b", yellow: "#f1fa8c", blue: "#bd93f9", magenta: "#ff79c6", cyan: "#8be9fd", white: "#f8f8f2",
      brightBlack: "#6272a4", brightRed: "#ff6e6e", brightGreen: "#69ff94", brightYellow: "#ffffa5", brightBlue: "#d6acff", brightMagenta: "#ff92df", brightCyan: "#a4ffff", brightWhite: "#ffffff",
    },
  },
  {
    id: "solarized-dark",
    label: "Solarized Dark",
    theme: {
      background: "#002b36", foreground: "#93a1a1", cursor: "#93a1a1", cursorAccent: "#002b36", selectionBackground: "#073642",
      black: "#073642", red: "#dc322f", green: "#859900", yellow: "#b58900", blue: "#268bd2", magenta: "#d33682", cyan: "#2aa198", white: "#eee8d5",
      brightBlack: "#586e75", brightRed: "#cb4b16", brightGreen: "#859900", brightYellow: "#b58900", brightBlue: "#268bd2", brightMagenta: "#6c71c4", brightCyan: "#2aa198", brightWhite: "#fdf6e3",
    },
  },
  {
    id: "gruvbox",
    label: "Gruvbox Dark",
    theme: {
      background: "#282828", foreground: "#ebdbb2", cursor: "#ebdbb2", cursorAccent: "#282828", selectionBackground: "#504945",
      black: "#282828", red: "#cc241d", green: "#98971a", yellow: "#d79921", blue: "#458588", magenta: "#b16286", cyan: "#689d6a", white: "#a89984",
      brightBlack: "#928374", brightRed: "#fb4934", brightGreen: "#b8bb26", brightYellow: "#fabd2f", brightBlue: "#83a598", brightMagenta: "#d3869b", brightCyan: "#8ec07c", brightWhite: "#ebdbb2",
    },
  },
  {
    id: "light",
    label: "AoDesk (sáng)",
    theme: {
      background: "#fbfbfd", foreground: "#1f2533", cursor: "#4263eb", cursorAccent: "#ffffff", selectionBackground: "#4263eb33",
      black: "#24292f", red: "#cf222e", green: "#116329", yellow: "#9a6700", blue: "#0969da", magenta: "#8250df", cyan: "#1b7c83", white: "#6e7781",
      brightBlack: "#57606a", brightRed: "#a40e26", brightGreen: "#1a7f37", brightYellow: "#7d4e00", brightBlue: "#218bff", brightMagenta: "#a475f9", brightCyan: "#3192aa", brightWhite: "#8c959f",
    },
  },
];

export function termTheme(id: string) {
  if (id === "auto") id = document.documentElement.dataset.theme === "light" ? "light" : "aodesk";
  return (TERM_THEMES.find((t) => t.id === id && id !== "auto") ?? TERM_THEMES[1]).theme;
}

export const FONT_CHOICES = [
  { label: "Cascadia Mono", value: '"Cascadia Mono", Consolas, monospace' },
  { label: "Cascadia Code", value: '"Cascadia Code", Consolas, monospace' },
  { label: "Consolas", value: "Consolas, monospace" },
  { label: "Lucida Console", value: '"Lucida Console", monospace' },
  { label: "Courier New", value: '"Courier New", monospace' },
  { label: "JetBrains Mono", value: '"JetBrains Mono", Consolas, monospace' },
  { label: "Fira Code", value: '"Fira Code", Consolas, monospace' },
];
