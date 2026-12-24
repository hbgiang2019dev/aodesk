import { type ApiAuth, type ApiEnv, type ApiRequest, type BodyMode, type HttpMethod, type KV, METHODS, newRequest, newWorkspace, paramsFromUrl, uid, type Workspace } from "./apiClient";

/** Postman Collection v2.1 / environment files <-> AoDesk workspaces. */

type PmKV = { key?: string; value?: unknown; disabled?: boolean; type?: string; src?: string | string[]; enabled?: boolean };
type PmEvent = { listen?: string; script?: { exec?: string | string[] } };
type PmAuth = { type?: string; bearer?: PmKV[]; basic?: PmKV[] };
type PmItem = {
  name?: string;
  item?: PmItem[];
  request?:
    | string
    | {
        method?: string;
        url?: string | { raw?: string };
        header?: PmKV[];
        body?: {
          mode?: string;
          raw?: string;
          options?: { raw?: { language?: string } };
          urlencoded?: PmKV[];
          formdata?: PmKV[];
          graphql?: { query?: string; variables?: string };
        };
        auth?: PmAuth;
      };
  event?: PmEvent[];
};

const str = (v: unknown) => (v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v));
const kv = (list: PmKV[] | undefined): KV[] =>
  (list ?? []).filter((x) => x.key !== undefined).map((x) => ({ key: str(x.key), value: str(x.value), enabled: !x.disabled && x.enabled !== false }));
const script = (events: PmEvent[] | undefined, listen: string) => {
  const exec = events?.find((e) => e.listen === listen)?.script?.exec;
  return (Array.isArray(exec) ? exec.join("\n") : exec ?? "").trim() || undefined;
};
const pick = (list: PmKV[] | undefined, key: string) => str(list?.find((x) => x.key === key)?.value);

function auth(a: PmAuth | undefined, fallback: ApiAuth["type"]): ApiAuth {
  if (!a) return { type: fallback };
  if (a.type === "bearer") return { type: "bearer", token: pick(a.bearer, "token") };
  if (a.type === "basic") return { type: "basic", username: pick(a.basic, "username"), password: pick(a.basic, "password") };
  if (a.type === "noauth") return { type: "none" };
  return { type: fallback };
}

function request(item: PmItem, folder: string): ApiRequest {
  const r = newRequest(folder, item.name || "Request");
  const src = typeof item.request === "string" ? { url: item.request } : item.request ?? {};
  const method = (src.method ?? "GET").toUpperCase() as HttpMethod;
  r.method = METHODS.includes(method) ? method : "GET";
  r.url = typeof src.url === "string" ? src.url : src.url?.raw ?? "";
  r.params = paramsFromUrl(r.url, []);
  r.headers = kv(src.header);
  r.auth = auth(src.auth, "inherit");
  const b = src.body;
  if (b?.mode === "raw" && b.raw) {
    const lang = b.options?.raw?.language;
    let mode: BodyMode = lang === "xml" ? "xml" : lang === "json" ? "json" : "text";
    if (!lang) {
      try {
        JSON.parse(b.raw.replace(/\{\{[^{}]*\}\}/g, "0"));
        mode = "json";
      } catch {
        /* text */
      }
    }
    r.bodyMode = mode;
    r.body = b.raw;
  } else if (b?.mode === "urlencoded") {
    r.bodyMode = "urlencoded";
    r.form = kv(b.urlencoded);
  } else if (b?.mode === "formdata") {
    r.bodyMode = "multipart";
    r.form = (b.formdata ?? []).map((f) => ({
      key: str(f.key),
      value: f.type === "file" ? str(Array.isArray(f.src) ? f.src[0] : f.src) : str(f.value),
      enabled: !f.disabled,
      isFile: f.type === "file",
    }));
  } else if (b?.mode === "graphql" && b.graphql) {
    r.bodyMode = "json";
    let variables: unknown = {};
    try {
      variables = JSON.parse(b.graphql.variables || "{}");
    } catch {
      /* keep {} */
    }
    r.body = JSON.stringify({ query: b.graphql.query ?? "", variables }, null, 2);
  }
  r.preScript = script(item.event, "prerequest");
  r.testScript = script(item.event, "test");
  return r;
}

export type Imported = { kind: "collection"; workspace: Workspace; requests: number } | { kind: "environment"; env: ApiEnv };

/** Reads a Postman collection (v2.0 / v2.1) or environment export. */
export function importPostman(text: string): Imported {
  const data = JSON.parse(text);
  if (Array.isArray(data?.values) && !data.item) {
    return { kind: "environment", env: { id: uid(), name: data.name || "Environment", vars: kv(data.values) } };
  }
  if (!Array.isArray(data?.item)) throw new Error("Không phải file collection hay environment của Postman (cần bản export v2.1)");
  const ws = newWorkspace(data.info?.name || "Postman");
  ws.envs = [];
  ws.activeEnv = null;
  ws.vars = kv(data.variable);
  ws.auth = auth(data.auth, "none");
  ws.preScript = script(data.event, "prerequest");
  ws.testScript = script(data.event, "test");
  const walk = (items: PmItem[], folder: string) => {
    for (const it of items) {
      if (Array.isArray(it.item)) {
        const path = folder ? `${folder}/${(it.name || "Thư mục").replace(/\//g, "-")}` : (it.name || "Thư mục").replace(/\//g, "-");
        if (!ws.folders.includes(path)) ws.folders.push(path);
        walk(it.item, path);
      } else ws.requests.push(request(it, folder));
    }
  };
  walk(data.item, "");
  return { kind: "collection", workspace: ws, requests: ws.requests.length };
}

const pmKv = (list: KV[]) => list.filter((x) => x.key).map((x) => ({ key: x.key, value: x.value, ...(x.enabled ? {} : { disabled: true }) }));
const pmEvents = (pre?: string, test?: string) =>
  [
    pre?.trim() && { listen: "prerequest", script: { type: "text/javascript", exec: pre.split("\n") } },
    test?.trim() && { listen: "test", script: { type: "text/javascript", exec: test.split("\n") } },
  ].filter(Boolean);
function pmAuth(a: ApiAuth) {
  if (a.type === "bearer") return { type: "bearer", bearer: [{ key: "token", value: a.token ?? "", type: "string" }] };
  if (a.type === "basic")
    return { type: "basic", basic: [{ key: "username", value: a.username ?? "", type: "string" }, { key: "password", value: a.password ?? "", type: "string" }] };
  if (a.type === "none") return { type: "noauth" };
  return undefined; // inherit
}

/** Collection v2.1 JSON. Workspace headers are added to every request (Postman has no collection headers). */
export function exportPostman(ws: Workspace): string {
  const LANG: Partial<Record<BodyMode, string>> = { json: "json", xml: "xml", text: "text" };
  const toItem = (r: ApiRequest) => {
    const body =
      r.bodyMode === "json" || r.bodyMode === "text" || r.bodyMode === "xml"
        ? { mode: "raw", raw: r.body, options: { raw: { language: LANG[r.bodyMode] } } }
        : r.bodyMode === "urlencoded"
          ? { mode: "urlencoded", urlencoded: pmKv(r.form) }
          : r.bodyMode === "multipart"
            ? { mode: "formdata", formdata: r.form.filter((f) => f.key).map((f) => (f.isFile ? { key: f.key, type: "file", src: f.value, ...(f.enabled ? {} : { disabled: true }) } : { key: f.key, value: f.value, type: "text", ...(f.enabled ? {} : { disabled: true }) })) }
            : undefined;
    const headers = [...pmKv(ws.headers).filter((h) => !r.headers.some((x) => x.key.toLowerCase() === h.key.toLowerCase())), ...pmKv(r.headers)];
    return {
      name: r.name,
      event: pmEvents(r.preScript, r.testScript),
      request: { method: r.method, header: headers, ...(body ? { body } : {}), url: r.url, ...(pmAuth(r.auth) ? { auth: pmAuth(r.auth) } : {}) },
    };
  };
  type Node = { name: string; item: unknown[] };
  const root: Node = { name: "", item: [] };
  const folders = new Map<string, Node>([["", root]]);
  const folder = (path: string): Node => {
    if (folders.has(path)) return folders.get(path)!;
    const parent = folder(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
    const node: Node = { name: path.split("/").pop()!, item: [] };
    parent.item.push(node);
    folders.set(path, node);
    return node;
  };
  [...ws.folders].sort().forEach(folder);
  ws.requests.forEach((r) => folder(r.folder).item.push(toItem(r)));
  return JSON.stringify(
    {
      info: { _postman_id: ws.id, name: ws.name, schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
      item: root.item,
      event: pmEvents(ws.preScript, ws.testScript),
      variable: pmKv(ws.vars),
      ...(pmAuth(ws.auth) ? { auth: pmAuth(ws.auth) } : {}),
    },
    null,
    2,
  );
}

export function exportEnvironment(env: ApiEnv): string {
  return JSON.stringify(
    { id: env.id, name: env.name, values: env.vars.filter((v) => v.key).map((v) => ({ key: v.key, value: v.value, type: "default", enabled: v.enabled })), _postman_variable_scope: "environment" },
    null,
    2,
  );
}
