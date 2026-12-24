import { invoke } from "@tauri-apps/api/core";

// ---- Data model (stored as-is in api_workspaces.json) ----

export interface KV {
  key: string;
  value: string;
  enabled: boolean;
  /** Multipart only: value is a local file path. */
  isFile?: boolean;
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
export const METHODS: HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

export type BodyMode = "none" | "json" | "text" | "xml" | "urlencoded" | "multipart";

export interface ApiAuth {
  type: "none" | "bearer" | "basic" | "inherit";
  token?: string;
  username?: string;
  password?: string;
}

export interface ApiRequest {
  id: string;
  name: string;
  /** Folder path inside the workspace, "a/b"; "" = root. */
  folder: string;
  method: HttpMethod;
  url: string;
  params: KV[];
  headers: KV[];
  bodyMode: BodyMode;
  body: string;
  form: KV[];
  auth: ApiAuth;
  timeoutMs?: number;
  insecure?: boolean;
  followRedirects?: boolean;
  /** JavaScript run before sending (pm.* API, like Postman). */
  preScript?: string;
  /** JavaScript run on the response: pm.test(...) checks. */
  testScript?: string;
}

export interface ApiEnv {
  id: string;
  name: string;
  vars: KV[];
}

export interface Workspace {
  id: string;
  name: string;
  /** Workspace-wide variables; the active environment overrides them. */
  vars: KV[];
  envs: ApiEnv[];
  activeEnv: string | null;
  /** Workspace-wide headers sent with every request (e.g. an API key). */
  headers: KV[];
  /** Default auth for requests whose auth is "inherit". */
  auth: ApiAuth;
  folders: string[];
  requests: ApiRequest[];
  /** Scripts run for every request of the workspace (before the request's own). */
  preScript?: string;
  testScript?: string;
  /** Keep cookies between requests (per workspace). Default on. */
  cookies?: boolean;
  /** "" none, "tunnel:<id>" a SOCKS tunnel, or a proxy URL (socks5h://…, http://…). */
  proxy?: string;
}

export interface HttpResponse {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: string;
  binary: boolean;
  size: number;
  timeMs: number;
  url: string;
}

export const uid = () => crypto.randomUUID();

export function newRequest(folder = "", name = "Request mới"): ApiRequest {
  return {
    id: uid(),
    name,
    folder,
    method: "GET",
    url: "",
    params: [],
    headers: [],
    bodyMode: "none",
    body: "",
    form: [],
    auth: { type: "inherit" },
    followRedirects: true,
  };
}

export function newWorkspace(name = "Workspace"): Workspace {
  const env = { id: uid(), name: "Local", vars: [{ key: "baseUrl", value: "http://localhost:3000", enabled: true }] };
  return { id: uid(), name, vars: [], envs: [env], activeEnv: env.id, headers: [], auth: { type: "none" }, folders: [], requests: [] };
}

/** Fills in fields missing from older saved data. */
export function normalizeWorkspace(w: Partial<Workspace>): Workspace {
  const base = newWorkspace(w.name ?? "Workspace");
  return {
    ...base,
    envs: [],
    activeEnv: null,
    ...w,
    requests: (w.requests ?? []).map((r) => ({ ...newRequest(), ...r })),
  } as Workspace;
}

export const apiStore = {
  load: async () => (await invoke<Partial<Workspace>[]>("api_load_workspaces")).map(normalizeWorkspace),
  save: (workspaces: Workspace[]) => invoke<void>("api_save_workspaces", { workspaces }),
};

// ---- Variables ----

/** Variables visible to requests: workspace vars, overridden by the active environment. */
export function variablesOf(ws: Workspace): Map<string, string> {
  const vars = new Map<string, string>();
  const add = (list: KV[]) => list.filter((v) => v.enabled && v.key.trim()).forEach((v) => vars.set(v.key.trim(), v.value));
  add(ws.vars);
  add(ws.envs.find((e) => e.id === ws.activeEnv)?.vars ?? []);
  return vars;
}

const DYNAMIC: Record<string, () => string> = {
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $isoTimestamp: () => new Date().toISOString(),
  $uuid: () => crypto.randomUUID(),
  $guid: () => crypto.randomUUID(),
  $randomInt: () => String(Math.floor(Math.random() * 1001)),
};

/** Replaces {{name}} (recursively, a few levels deep). Unknown names are left as they are. */
export function resolve(text: string, vars: Map<string, string>): string {
  let out = text;
  for (let i = 0; i < 5 && out.includes("{{"); i++) {
    const next = out.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m, name: string) => vars.get(name) ?? DYNAMIC[name]?.() ?? m);
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Names used as {{name}} that no variable defines. */
export function unresolved(text: string, vars: Map<string, string>): string[] {
  const names = [...resolve(text, vars).matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]);
  return [...new Set(names)];
}

// ---- URL <-> query params (kept raw, so {{vars}} survive) ----

export function splitUrl(url: string): { base: string; query: string; hash: string } {
  const hashAt = url.indexOf("#");
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const noHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const q = noHash.indexOf("?");
  return q >= 0 ? { base: noHash.slice(0, q), query: noHash.slice(q + 1), hash } : { base: noHash, query: "", hash };
}

/** Query params parsed from the URL; disabled params of `old` are kept. */
export function paramsFromUrl(url: string, old: KV[]): KV[] {
  const { query } = splitUrl(url);
  const parsed: KV[] = query
    ? query.split("&").map((part) => {
        const eq = part.indexOf("=");
        return eq >= 0
          ? { key: part.slice(0, eq), value: part.slice(eq + 1), enabled: true }
          : { key: part, value: "", enabled: true };
      })
    : [];
  return [...parsed, ...old.filter((p) => !p.enabled)];
}

export function urlWithParams(url: string, params: KV[]): string {
  const { base, hash } = splitUrl(url);
  const on = params.filter((p) => p.enabled && (p.key || p.value));
  const query = on.map((p) => (p.value || url.includes(p.key + "=") ? `${p.key}=${p.value}` : p.key)).join("&");
  return base + (query ? "?" + query : "") + hash;
}

// ---- Sending ----

export interface Prepared {
  method: string;
  url: string;
  headers: [string, string][];
  body:
    | { kind: "none" }
    | { kind: "text"; text: string }
    | { kind: "form"; fields: [string, string][] }
    | { kind: "multipart"; fields: { name: string; value: string; isFile: boolean }[] };
}

const CONTENT_TYPES: Partial<Record<BodyMode, string>> = {
  json: "application/json",
  xml: "application/xml",
  text: "text/plain",
};

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

/** Applies variables, workspace headers and auth: what actually goes over the wire. */
export function prepare(req: ApiRequest, ws: Workspace): Prepared {
  const vars = variablesOf(ws);
  const r = (s: string) => resolve(s, vars);
  const enabled = (list: KV[]) => list.filter((h) => h.enabled && h.key.trim());

  const headers: [string, string][] = [];
  const setHeader = (k: string, v: string) => {
    const i = headers.findIndex(([h]) => h.toLowerCase() === k.toLowerCase());
    if (i >= 0) headers[i] = [k, v];
    else headers.push([k, v]);
  };
  enabled(ws.headers).forEach((h) => setHeader(r(h.key), r(h.value)));

  const auth = req.auth.type === "inherit" ? ws.auth : req.auth;
  if (auth.type === "bearer" && auth.token) setHeader("Authorization", "Bearer " + r(auth.token));
  if (auth.type === "basic" && (auth.username || auth.password))
    setHeader("Authorization", "Basic " + b64(`${r(auth.username ?? "")}:${r(auth.password ?? "")}`));

  const ct = CONTENT_TYPES[req.bodyMode];
  const userSetCt = enabled(req.headers).some((h) => h.key.trim().toLowerCase() === "content-type");
  if (ct && !userSetCt) setHeader("Content-Type", ct);
  enabled(req.headers).forEach((h) => setHeader(r(h.key), r(h.value)));

  let body: Prepared["body"] = { kind: "none" };
  if (req.bodyMode === "json" || req.bodyMode === "text" || req.bodyMode === "xml") body = { kind: "text", text: r(req.body) };
  if (req.bodyMode === "urlencoded") body = { kind: "form", fields: enabled(req.form).map((f) => [r(f.key), r(f.value)]) };
  if (req.bodyMode === "multipart")
    body = {
      kind: "multipart",
      fields: enabled(req.form).map((f) => ({ name: r(f.key), value: f.isFile ? f.value : r(f.value), isFile: !!f.isFile })),
    };

  return { method: req.method, url: r(req.url).trim(), headers, body };
}

export const http = {
  send: (id: string, p: Prepared, req: ApiRequest, conn: { cookieJar: string | null; proxy: string | null }) =>
    invoke<HttpResponse>("http_send", {
      request: {
        id,
        method: p.method,
        url: p.url,
        headers: p.headers,
        body: p.body,
        timeoutMs: req.timeoutMs ?? null,
        insecure: !!req.insecure,
        followRedirects: req.followRedirects !== false,
        cookieJar: conn.cookieJar,
        proxy: conn.proxy,
      },
    }),
  cookies: (workspace: string) =>
    invoke<{ domain: string; path: string; name: string; value: string; expires?: number | null; secure: boolean; httpOnly: boolean }[]>(
      "http_cookies",
      { workspace },
    ),
  deleteCookie: (workspace: string, domain: string, path: string, name: string | null) =>
    invoke<void>("http_cookie_delete", { workspace, domain, path, name }),
  cancel: (id: string) => invoke<void>("http_cancel", { id }),
  saveBody: (id: string, path: string) => invoke<void>("http_save_body", { id, path }),
};

const shq = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";

export function toCurl(p: Prepared): string {
  const parts = ["curl", ...(p.method === "GET" ? [] : ["-X", p.method]), shq(p.url)];
  p.headers.forEach(([k, v]) => parts.push("-H", shq(`${k}: ${v}`)));
  if (p.body.kind === "text") parts.push("--data-raw", shq(p.body.text));
  if (p.body.kind === "form") p.body.fields.forEach(([k, v]) => parts.push("--data-urlencode", shq(`${k}=${v}`)));
  if (p.body.kind === "multipart") p.body.fields.forEach((f) => parts.push("-F", shq(`${f.name}=${f.isFile ? "@" : ""}${f.value}`)));
  return parts.join(" ");
}

/** Splits a shell command line into words (handles '...', "..." and \\ line continuations). */
function shellWords(cmd: string): string[] {
  const words: string[] = [];
  let cur = "";
  let has = false;
  let i = 0;
  const s = cmd.replace(/\\\r?\n/g, " ").replace(/\^\r?\n/g, " ");
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      cur += s.slice(i + 1, end < 0 ? s.length : end);
      has = true;
      i = end < 0 ? s.length : end + 1;
    } else if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === "\\" && i + 1 < s.length && '"\\$`'.includes(s[i + 1])) i++;
        cur += s[i++];
      }
      i++;
      has = true;
    } else if (c === "\\" && i + 1 < s.length) {
      cur += s[i + 1];
      has = true;
      i += 2;
    } else if (/\s/.test(c)) {
      if (has) words.push(cur);
      cur = "";
      has = false;
      i++;
    } else {
      cur += c;
      has = true;
      i++;
    }
  }
  if (has) words.push(cur);
  return words;
}

/** Builds a request from a cURL command (as copied from browser dev tools). */
export function fromCurl(cmd: string, folder = ""): ApiRequest {
  const w = shellWords(cmd.trim());
  if (w[0] !== "curl") throw new Error("Không phải lệnh curl");
  const req = newRequest(folder);
  let method: string | null = null;
  const data: string[] = [];
  let urlencoded = false;
  for (let i = 1; i < w.length; i++) {
    const a = w[i];
    const next = () => w[++i] ?? "";
    if (a === "-X" || a === "--request") method = next().toUpperCase();
    else if (a === "-H" || a === "--header") {
      const h = next();
      const c = h.indexOf(":");
      if (c > 0) req.headers.push({ key: h.slice(0, c).trim(), value: h.slice(c + 1).trim(), enabled: true });
    } else if (["-d", "--data", "--data-raw", "--data-binary", "--data-ascii"].includes(a)) data.push(next());
    else if (a === "--data-urlencode") {
      data.push(next());
      urlencoded = true;
    } else if (a === "-F" || a === "--form") {
      const f = next();
      const eq = f.indexOf("=");
      const value = f.slice(eq + 1);
      req.bodyMode = "multipart";
      req.form.push({ key: f.slice(0, eq), value: value.replace(/^@/, ""), enabled: true, isFile: value.startsWith("@") });
    } else if (a === "-u" || a === "--user") {
      const u = next();
      const c = u.indexOf(":");
      req.auth = { type: "basic", username: c >= 0 ? u.slice(0, c) : u, password: c >= 0 ? u.slice(c + 1) : "" };
    } else if (a === "-k" || a === "--insecure") req.insecure = true;
    else if (a === "-L" || a === "--location") req.followRedirects = true;
    else if (a === "--url") req.url = next();
    else if (a === "-I" || a === "--head") method = "HEAD";
    else if (!a.startsWith("-") && !req.url) req.url = a;
    else if (["-o", "--output", "-A", "--user-agent", "-e", "--referer", "-b", "--cookie", "-m", "--max-time"].includes(a)) {
      const v = next();
      if (a === "-b" || a === "--cookie") req.headers.push({ key: "Cookie", value: v, enabled: true });
      if (a === "-A" || a === "--user-agent") req.headers.push({ key: "User-Agent", value: v, enabled: true });
    }
  }
  if (data.length && req.bodyMode !== "multipart") {
    const ct = req.headers.find((h) => h.key.toLowerCase() === "content-type")?.value.toLowerCase() ?? "";
    const text = data.join("&");
    if (urlencoded || ct.includes("x-www-form-urlencoded") || (!ct && !/^\s*[[{<]/.test(text))) {
      req.bodyMode = "urlencoded";
      req.form = text.split("&").map((p) => {
        const eq = p.indexOf("=");
        return { key: eq >= 0 ? p.slice(0, eq) : p, value: eq >= 0 ? p.slice(eq + 1) : "", enabled: true };
      });
      req.headers = req.headers.filter((h) => h.key.toLowerCase() !== "content-type");
    } else {
      req.bodyMode = ct.includes("xml") ? "xml" : ct.includes("json") || /^\s*[[{]/.test(text) ? "json" : "text";
      req.body = text;
      if (req.bodyMode === "json") {
        try {
          req.body = JSON.stringify(JSON.parse(text), null, 2);
        } catch {
          /* keep as is */
        }
      }
    }
  }
  req.method = ((method ?? (data.length || req.form.length ? "POST" : "GET")) as ApiRequest["method"]);
  req.params = paramsFromUrl(req.url, []);
  try {
    const u = new URL(req.url.includes("://") ? req.url : "http://" + req.url);
    req.name = `${req.method} ${u.pathname}`;
  } catch {
    req.name = req.url || "Request từ cURL";
  }
  return req;
}

export function formatBytes(n: number): string {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(2) + " MB";
}
