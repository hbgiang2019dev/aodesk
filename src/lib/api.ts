import { Channel, invoke } from "@tauri-apps/api/core";

export type AuthMethod = "password" | "key" | "agent";

export interface SshServer {
  host: string;
  port: number;
  username: string;
  auth: AuthMethod;
  password?: string | null;
  keyPath?: string | null;
  passphrase?: string | null;
}

export type TunnelKind = "local" | "remote" | "dynamic";

export interface TunnelConfig {
  id: string;
  name: string;
  kind: TunnelKind;
  ssh: SshServer;
  bindHost: string;
  bindPort: number;
  targetHost: string;
  targetPort: number;
  autoStart: boolean;
  /** Group on the Tunnels page ("" = no group). */
  group?: string;
}

export interface TunnelStats {
  /** Connections open now. */
  active: number;
  /** Connections since the app started. */
  total: number;
  /** Bytes sent into / received from the tunnel since the app started. */
  sent: number;
  received: number;
}

export type TunnelStatus =
  | { state: "stopped" }
  | { state: "connecting" }
  | { state: "running" }
  | { state: "error"; message: string };

export interface TunnelStatusEvent {
  id: string;
  status: TunnelStatus;
}

/** A file inside a compared folder. */
export interface TreeFile {
  rel: string;
  size: number;
  mtime?: number | null;
}

export type SessionProtocol = "ssh" | "rdp" | "vnc" | "telnet" | "serial";

/** The "shell" URL of telnet / serial sessions (they run as local terminal tabs). */
export function sessionShellUrl(s: SessionConfig): string | null {
  if (s.protocol === "telnet") return `telnet://${s.host.trim()}:${s.port || 23}`;
  if (s.protocol === "serial") return `serial://${s.host.trim()}?baud=${s.port || 115200}${s.serialParams ? "&" + s.serialParams : ""}`;
  return null;
}

export interface SessionConfig extends SshServer {
  id: string;
  name: string;
  folder: string;
  /** Follow the shell's working directory so reconnects return to it (Unix servers). */
  trackCwd: boolean;
  /** The SFTP panel follows the terminal's folder (needs trackCwd). */
  sftpFollow?: boolean;
  /** Folder opened when the session starts: absolute, ~/…, or relative to home. */
  startDir?: string | null;
  /** This PC folder shown next to the SFTP panel for this session. */
  localStartDir?: string | null;
  /** Saved session used as a jump host (SSH gateway). */
  jumpSession?: string | null;
  /** Saved tunnels started before connecting. */
  tunnels?: string[];
  /** Colour tag shown on the session and its tabs (e.g. red for production). */
  color?: string | null;
  /** "ssh" (default), "rdp" (Windows Remote Desktop), "vnc", "telnet", "serial" (host = COM port, port = baud). */
  protocol?: SessionProtocol | null;
  rdpFullscreen?: boolean;
  /** Serial: "data=8&parity=n&stop=1&flow=none". */
  serialParams?: string | null;
}

/** A session found in another SSH client, offered before importing. */
export interface ImportCandidate {
  session: SessionConfig;
  /** Jump host name, matched to a session when importing. */
  jump?: string | null;
  note?: string | null;
}

export interface TermExitEvent {
  id: string;
  /** The connection dropped (as opposed to the shell exiting or the tab closing). */
  lost: boolean;
}

export interface SftpEntry {
  name: string;
  isDir: boolean;
  isLink: boolean;
  size: number;
  mtime?: number | null;
  permissions?: number | null;
  /** "user:group" (or ids) when the server reports them. */
  owner?: string | null;
}

export interface SftpListing {
  path: string;
  entries: SftpEntry[];
}

export interface LocalEntry {
  name: string;
  isDir: boolean;
  size: number;
  mtime?: number | null;
}

export interface LocalListing {
  /** "" is the Windows drive list. */
  path: string;
  parent: string | null;
  entries: LocalEntry[];
}

export interface Secrets {
  password?: string;
  passphrase?: string;
}

type OnData = (data: Uint8Array) => void;

/** Terminal output arrives as raw bytes over a Tauri channel. */
function dataChannel(onData: OnData) {
  const ch = new Channel<ArrayBuffer | number[]>();
  ch.onmessage = (m) => onData(new Uint8Array(m));
  return ch;
}

export interface HostKeyAsk {
  id: string;
  host: string;
  port: number;
  keyType: string;
  fingerprint: string;
  /** Set when the server's key changed since it was accepted. */
  oldFingerprint?: string | null;
}

export interface KnownHost {
  host: string;
  keyType: string;
  fingerprint: string;
}

export const api = {
  /** Opens an http(s) link in the default browser. */
  openRdp: (id: string) => invoke<void>("open_rdp", { id }),
  sftpReadBase64: (id: string, path: string) => invoke<string>("sftp_read_base64", { id, path }),
  sftpTree: (id: string, path: string) => invoke<TreeFile[]>("sftp_tree", { id, path }),
  localTree: (path: string) => invoke<TreeFile[]>("local_tree", { path }),
  openVnc: (id: string) => invoke<void>("open_vnc", { id }),
  serialPorts: () => invoke<[string, string][]>("serial_ports"),
  openUrl: (url: string) => invoke<void>("open_url", { url }),
  hostkeyAnswer: (id: string, accept: boolean) => invoke<void>("hostkey_answer", { id, accept }),
  knownHosts: () => invoke<KnownHost[]>("known_hosts_list"),
  knownHostRemove: (host: string, keyType: string) => invoke<void>("known_hosts_remove", { host, keyType }),
  tunnelStats: () => invoke<Record<string, TunnelStats>>("tunnel_stats"),
  updateCheck: (url: string) =>
    invoke<{ version: string; current: string; notes?: string | null; date?: string | null } | null>("update_check", { url }),
  updateInstall: (url: string) => invoke<void>("update_install", { url }),
  sftpCopyRemote: (id: string, pairs: [string, string][]) => invoke<void>("sftp_copy_remote", { id, pairs }),
  localCopy: (pairs: [string, string][], mov: boolean) => invoke<void>("local_copy", { pairs, mov }),
  clipboardFiles: () => invoke<string[]>("clipboard_files"),
  clipboardSetFiles: (paths: string[]) => invoke<void>("clipboard_set_files", { paths }),
  listSessions: () => invoke<SessionConfig[]>("list_sessions"),
  sshAgentStatus: () => invoke<string[]>("ssh_agent_status"),
  scanSshConfig: (folder: string, path?: string) => invoke<ImportCandidate[]>("scan_ssh_config", { path: path ?? null, folder }),
  scanPutty: (folder: string) => invoke<ImportCandidate[]>("scan_putty", { folder }),
  scanMobaxterm: (folder: string, path?: string) => invoke<ImportCandidate[]>("scan_mobaxterm", { path: path ?? null, folder }),
  importSessions: (candidates: ImportCandidate[]) => invoke<number>("import_sessions", { candidates }),
  exportConfig: (path: string, includeSecrets: boolean, frontend: unknown) =>
    invoke<void>("export_config", { path, includeSecrets, frontend }),
  importConfig: (path: string, replace: boolean) =>
    invoke<{ counts: [string, number][]; frontend: unknown }>("import_config", { path, replace }),
  saveSession: (session: SessionConfig) => invoke<SessionConfig>("save_session", { session }),
  deleteSession: (id: string) => invoke<void>("delete_session", { id }),
  moveSession: (id: string, folder: string) => invoke<void>("move_session", { id, folder }),
  listFolders: () => invoke<string[]>("list_folders"),
  createFolder: (path: string) => invoke<string>("create_folder", { path }),
  moveFolder: (from: string, to: string) => invoke<string>("move_folder", { from, to }),
  deleteFolder: (path: string) => invoke<void>("delete_folder", { path }),

  openLocal: (id: string, shell: string | undefined, cols: number, rows: number, onData: OnData) =>
    invoke<void>("open_local", { id, shell: shell ?? null, cols, rows, onData: dataChannel(onData) }),
  openSsh: (
    id: string,
    sessionId: string,
    cols: number,
    rows: number,
    onData: OnData,
    secrets: Secrets = {},
    cwd?: string,
  ) =>
    invoke<void>("open_ssh", {
      id,
      sessionId,
      password: secrets.password ?? null,
      passphrase: secrets.passphrase ?? null,
      cwd: cwd ?? null,
      cols,
      rows,
      onData: dataChannel(onData),
    }),
  sshCwd: (id: string) => invoke<string | null>("ssh_cwd", { id }),
  termWrite: (id: string, data: string) => invoke<void>("term_write", { id, data }),
  termResize: (id: string, cols: number, rows: number) => invoke<void>("term_resize", { id, cols, rows }),
  termClose: (id: string) => invoke<void>("term_close", { id }),
  termLogStart: (id: string, path: string, title: string) => invoke<void>("term_log_start", { id, path, title }),
  termLogStop: (id: string) => invoke<void>("term_log_stop", { id }),
  listShells: () => invoke<{ id: string; label: string }[]>("list_shells"),

  localList: (path?: string) => invoke<LocalListing>("local_list", { path: path ?? null }),
  localMkdir: (path: string) => invoke<void>("local_mkdir", { path }),
  /** To the Recycle Bin unless `permanent`. */
  localRemove: (paths: string[], permanent: boolean) => invoke<void>("local_remove", { paths, permanent }),
  localRename: (from: string, to: string) => invoke<void>("local_rename", { from, to }),

  sftpList: (id: string, path?: string) => invoke<SftpListing>("sftp_list", { id, path: path ?? null }),
  /** Copies a file/folder between this PC and the server; `dest` is the full destination path. */
  sftpTransfer: (transfer: string, id: string, upload: boolean, src: string, dest: string, skipExisting = false) =>
    invoke<{ files: number; bytes: number; skipped: number }>("sftp_transfer", { transfer, id, upload, src, dest, skipExisting }),
  sftpTransferCancel: (transfer: string) => invoke<void>("sftp_transfer_cancel", { transfer }),
  sftpChmod: (id: string, path: string, mode: number, recursive: boolean) => invoke<number>("sftp_chmod", { id, path, mode, recursive }),
  readText: (path: string) => invoke<string>("local_read_text", { path }),
  writeText: (path: string, text: string) => invoke<void>("local_write_text", { path, text }),
  dragTempDir: () => invoke<string>("drag_temp_dir"),
  startFileDrag: (paths: string[]) => invoke<void>("start_file_drag", { paths }),
  sftpReadText: (id: string, path: string) => invoke<{ text: string; size: number }>("sftp_read_text", { id, path }),
  sftpWriteText: (id: string, path: string, text: string) => invoke<void>("sftp_write_text", { id, path, text }),
  /** Opens a remote file in a Windows app; saving there uploads it back. Returns the local copy's path. */
  sftpOpenExternal: (id: string, remote: string, chooseApp = false) =>
    invoke<string>("sftp_open_external", { id, remote, chooseApp }),
  sftpMkdir: (id: string, path: string) => invoke<void>("sftp_mkdir", { id, path }),
  sftpRemove: (id: string, path: string, isDir: boolean) => invoke<void>("sftp_remove", { id, path, isDir }),
  sftpRename: (id: string, from: string, to: string) => invoke<void>("sftp_rename", { id, from, to }),

  listTunnels: () => invoke<TunnelConfig[]>("list_tunnels"),
  saveTunnel: (tunnel: TunnelConfig) => invoke<TunnelConfig>("save_tunnel", { tunnel }),
  deleteTunnel: (id: string) => invoke<void>("delete_tunnel", { id }),
  startTunnel: (id: string) => invoke<void>("start_tunnel", { id }),
  stopTunnel: (id: string) => invoke<void>("stop_tunnel", { id }),
  startAllTunnels: () => invoke<void>("start_all_tunnels"),
  stopAllTunnels: () => invoke<void>("stop_all_tunnels"),
  tunnelStatuses: () => invoke<Record<string, TunnelStatus>>("tunnel_statuses"),
};

export function newSshServer(): SshServer {
  return { host: "", port: 22, username: "", auth: "password", password: "", keyPath: "", passphrase: "" };
}

export function newSession(): SessionConfig {
  return { id: "", name: "", folder: "", trackCwd: true, jumpSession: null, tunnels: [], ...newSshServer() };
}

export function newTunnel(): TunnelConfig {
  return {
    id: "",
    name: "",
    kind: "local",
    ssh: newSshServer(),
    bindHost: "127.0.0.1",
    bindPort: 8080,
    targetHost: "127.0.0.1",
    targetPort: 80,
    autoStart: false,
    group: "",
  };
}

/** One-line summary of what a tunnel forwards, e.g. "127.0.0.1:8080 → db:5432". */
export function describeTunnel(t: TunnelConfig): string {
  const bind = `${t.bindHost}:${t.bindPort}`;
  const target = `${t.targetHost}:${t.targetPort}`;
  switch (t.kind) {
    case "local":
      return `${bind} → ${target}`;
    case "remote":
      return `server ${bind} → ${target}`;
    case "dynamic":
      return `SOCKS5 ${bind}`;
  }
}
