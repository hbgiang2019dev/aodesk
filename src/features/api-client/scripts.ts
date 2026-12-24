import type { HttpResponse } from "./apiClient";

/**
 * Pre-request and test scripts with a subset of Postman's `pm` API, so most Postman scripts work:
 * pm.environment / collectionVariables / globals / variables (get, set, unset, has), pm.request,
 * pm.response (code, status, responseTime, headers.get, text(), json(), to.have.status),
 * pm.test(name, fn), pm.expect(value) (chai style), console.log; old style tests["x"] = bool,
 * postman.setEnvironmentVariable, responseBody, responseCode.
 */

export interface TestResult {
  name: string;
  pass: boolean;
  error?: string;
}

export type VarScope = "environment" | "collection";

export interface ScriptOutcome {
  tests: TestResult[];
  logs: string[];
  error?: string;
  /** Variable writes to keep (value null: unset). */
  changes: { scope: VarScope; key: string; value: string | null }[];
}

export interface ScriptRequest {
  method: string;
  url: string;
  headers: [string, string][];
  body: string;
}

export interface ScriptContext {
  env: Map<string, string>;
  collection: Map<string, string>;
  /** Variables set with pm.variables.set: only for this send. */
  local: Map<string, string>;
  request: ScriptRequest;
  response?: HttpResponse;
  /** Sends a request for pm.sendRequest (variables already resolved). */
  sendRequest?: (req: ScriptRequest) => Promise<HttpResponse>;
}

/** pm.sendRequest's argument: a URL, or a Postman request object. */
function toScriptRequest(spec: unknown): ScriptRequest {
  if (typeof spec === "string") return { method: "GET", url: spec, headers: [], body: "" };
  const s = (spec ?? {}) as Record<string, any>;
  const url = typeof s.url === "string" ? s.url : s.url?.raw ?? String(s.url ?? "");
  const headers: [string, string][] = Array.isArray(s.header)
    ? s.header.filter((h: any) => !h?.disabled).map((h: any) => [String(h.key), String(h.value ?? "")])
    : typeof s.header === "string"
      ? s.header.split(/\r?\n/).filter(Boolean).map((l: string) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()])
      : Object.entries(s.header ?? s.headers ?? {}).map(([k, v]) => [k, String(v)]);
  let body = "";
  const b = s.body;
  if (typeof b === "string") body = b;
  else if (b?.mode === "raw") body = typeof b.raw === "string" ? b.raw : JSON.stringify(b.raw);
  else if (b?.mode === "urlencoded") {
    body = (b.urlencoded ?? [])
      .filter((f: any) => !f?.disabled)
      .map((f: any) => encodeURIComponent(f.key) + "=" + encodeURIComponent(f.value ?? ""))
      .join("&");
    if (!headers.some(([k]) => k.toLowerCase() === "content-type")) headers.push(["Content-Type", "application/x-www-form-urlencoded"]);
  } else if (b?.mode === "graphql") {
    body = JSON.stringify({ query: b.graphql?.query ?? "", variables: b.graphql?.variables });
    if (!headers.some(([k]) => k.toLowerCase() === "content-type")) headers.push(["Content-Type", "application/json"]);
  }
  return { method: String(s.method ?? "GET").toUpperCase(), url, headers, body };
}

/** The shape scripts see for a response (pm.response, pm.sendRequest's result). */
function wrapResponse(res: HttpResponse) {
  const headers = headerList(res.headers.map(([k, v]) => [k, v] as [string, string]));
  const response = {
    code: res.status,
    status: res.statusText,
    responseTime: res.timeMs,
    responseSize: res.size,
    headers,
    text: () => res.body,
    json: () => JSON.parse(res.body),
  };
  Object.defineProperty(response, "to", { get: () => expect(response) });
  return response;
}

class AssertionError extends Error {}

const show = (v: unknown) => {
  try {
    return typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
};

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object), kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** chai-like expect: chains of to/be/have/… then an assertion; .not inverts. */
export function expect(actual: unknown) {
  let negate = false;
  let deep = false;
  // Messages are built only when an assertion fails (building them can be costly).
  const check = (ok: boolean, msg: string | (() => string)) => {
    if (ok === negate) throw new AssertionError((negate ? "không mong đợi: " : "") + (typeof msg === "function" ? msg() : msg));
  };
  const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
  const api: Record<string, unknown> = {};
  const chain = ["to", "be", "been", "is", "that", "which", "and", "has", "have", "with", "at", "of", "same", "does", "still"];
  for (const w of chain) Object.defineProperty(api, w, { get: () => proxy });
  Object.defineProperty(api, "not", { get: () => ((negate = !negate), proxy) });
  Object.defineProperty(api, "deep", { get: () => ((deep = true), proxy) });
  const flag = (name: string, ok: () => boolean, msg: () => string) =>
    Object.defineProperty(api, name, { get: () => (check(ok(), msg), proxy) });
  flag("true", () => actual === true, () => `mong đợi ${show(actual)} là true`);
  flag("false", () => actual === false, () => `mong đợi ${show(actual)} là false`);
  flag("null", () => actual === null, () => `mong đợi ${show(actual)} là null`);
  flag("undefined", () => actual === undefined, () => `mong đợi ${show(actual)} là undefined`);
  flag("ok", () => !!actual, () => `mong đợi ${show(actual)} là truthy`);
  flag("exist", () => actual !== null && actual !== undefined, () => "mong đợi giá trị tồn tại");
  flag("empty", () => (typeof actual === "string" || Array.isArray(actual) ? actual.length === 0 : !!actual && Object.keys(actual as object).length === 0), () => `mong đợi ${show(actual)} rỗng`);
  const fn = (name: string, f: (...a: any[]) => void) => (api[name] = (...a: any[]) => (f(...a), proxy));
  const eq = (v: unknown) => check(deep ? deepEqual(actual, v) : actual === v, `mong đợi ${show(actual)} bằng ${show(v)}`);
  fn("equal", eq);
  fn("equals", eq);
  fn("eq", eq);
  fn("eql", (v) => check(deepEqual(actual, v), `mong đợi ${show(actual)} bằng (sâu) ${show(v)}`));
  const isA = (t: string) => check(typeOf(actual) === t.toLowerCase(), `mong đợi kiểu ${t}, nhận ${typeOf(actual)}`);
  fn("a", isA);
  fn("an", isA);
  const inc = (v: unknown) =>
    check(
      typeof actual === "string"
        ? actual.includes(String(v))
        : Array.isArray(actual)
          ? actual.some((x) => (deep ? deepEqual(x, v) : x === v))
          : !!actual && typeof v === "object" && Object.entries(v as object).every(([k, x]) => deepEqual((actual as Record<string, unknown>)[k], x)),
      `mong đợi ${show(actual)} chứa ${show(v)}`,
    );
  fn("include", inc);
  fn("includes", inc);
  fn("contain", inc);
  fn("contains", inc);
  fn("property", (k: string, v?: unknown) => {
    const has = !!actual && typeof actual === "object" && k in (actual as object);
    check(has && (v === undefined || deepEqual((actual as Record<string, unknown>)[k], v)), `mong đợi có thuộc tính "${k}"${v === undefined ? "" : " = " + show(v)}`);
  });
  fn("lengthOf", (n: number) => check((actual as { length?: number })?.length === n, `mong đợi độ dài ${n}, nhận ${(actual as { length?: number })?.length}`));
  fn("length", (n: number) => check((actual as { length?: number })?.length === n, `mong đợi độ dài ${n}`));
  fn("above", (n: number) => check((actual as number) > n, `mong đợi ${show(actual)} > ${n}`));
  fn("greaterThan", (n: number) => check((actual as number) > n, `mong đợi ${show(actual)} > ${n}`));
  fn("below", (n: number) => check((actual as number) < n, `mong đợi ${show(actual)} < ${n}`));
  fn("lessThan", (n: number) => check((actual as number) < n, `mong đợi ${show(actual)} < ${n}`));
  fn("least", (n: number) => check((actual as number) >= n, `mong đợi ${show(actual)} >= ${n}`));
  fn("most", (n: number) => check((actual as number) <= n, `mong đợi ${show(actual)} <= ${n}`));
  fn("oneOf", (list: unknown[]) => check(list.some((x) => deepEqual(x, actual)), `mong đợi ${show(actual)} thuộc ${show(list)}`));
  fn("match", (re: RegExp) => check(re.test(String(actual)), `mong đợi ${show(actual)} khớp ${re}`));
  fn("status", (code: number) => check((actual as { code?: number })?.code === code, `mong đợi status ${code}, nhận ${(actual as { code?: number })?.code}`));
  fn("header", (name: string, v?: string) => {
    const got = (actual as { headers?: { get(n: string): string | undefined } })?.headers?.get(name);
    check(got !== undefined && (v === undefined || got === v), `mong đợi header ${name}${v === undefined ? "" : " = " + v}`);
  });
  const proxy: Record<string, unknown> = api;
  return proxy;
}

const vars = (map: Map<string, string>, scope: VarScope | null, changes: ScriptOutcome["changes"]) => ({
  get: (k: string) => map.get(k),
  has: (k: string) => map.has(k),
  set: (k: string, v: unknown) => {
    const s = typeof v === "string" ? v : JSON.stringify(v);
    map.set(k, s);
    if (scope) changes.push({ scope, key: k, value: s });
  },
  unset: (k: string) => {
    map.delete(k);
    if (scope) changes.push({ scope, key: k, value: null });
  },
  toObject: () => Object.fromEntries(map),
  replaceIn: (t: string) => t.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m, n: string) => map.get(n) ?? m),
});

function headerList(list: [string, string][]) {
  const find = (k: string) => list.findIndex(([h]) => h.toLowerCase() === k.toLowerCase());
  return {
    get: (k: string) => list[find(k)]?.[1],
    has: (k: string) => find(k) >= 0,
    add: (h: { key: string; value: string }) => void list.push([h.key, h.value]),
    upsert: (h: { key: string; value: string }) => {
      const i = find(h.key);
      if (i >= 0) list[i] = [h.key, h.value];
      else list.push([h.key, h.value]);
    },
    remove: (k: string) => {
      const i = find(k);
      if (i >= 0) list.splice(i, 1);
    },
    toObject: () => Object.fromEntries(list),
    all: () => list.map(([key, value]) => ({ key, value })),
  };
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...a: unknown[]) => Promise<void>;

/** Runs one script. Changes to ctx (variables, request) are visible to the next script. */
export async function runScript(code: string, ctx: ScriptContext): Promise<ScriptOutcome> {
  const out: ScriptOutcome = { tests: [], logs: [], changes: [] };
  if (!code.trim()) return out;
  const fmt = (a: unknown[]) => a.map((x) => (typeof x === "string" ? x : show(x))).join(" ");
  const con = {
    log: (...a: unknown[]) => out.logs.push(fmt(a)),
    info: (...a: unknown[]) => out.logs.push(fmt(a)),
    warn: (...a: unknown[]) => out.logs.push("⚠ " + fmt(a)),
    error: (...a: unknown[]) => out.logs.push("✖ " + fmt(a)),
  };
  const all = () => new Map([...ctx.collection, ...ctx.env, ...ctx.local]);
  const res = ctx.response;
  const response = res && wrapResponse(res);
  const resHeaders = response?.headers;
  const pending: Promise<void>[] = [];
  const test = (name: string, f: () => unknown) => {
    const record = (pass: boolean, error?: string) => out.tests.push({ name, pass, error });
    try {
      const r = f();
      if (r instanceof Promise)
        pending.push(
          r.then(
            () => void record(true),
            (e) => void record(false, String(e?.message ?? e)),
          ),
        );
      else record(true);
    } catch (e) {
      record(false, String((e as Error)?.message ?? e));
    }
  };
  test.skip = (name: string) => out.tests.push({ name: name + " (bỏ qua)", pass: true });
  const pm = {
    environment: vars(ctx.env, "environment", out.changes),
    collectionVariables: vars(ctx.collection, "collection", out.changes),
    globals: vars(ctx.collection, "collection", out.changes),
    variables: { ...vars(ctx.local, null, out.changes), get: (k: string) => all().get(k), has: (k: string) => all().has(k), replaceIn: (t: string) => vars(all(), null, []).replaceIn(t) },
    request: {
      get method() {
        return ctx.request.method;
      },
      set method(m: string) {
        ctx.request.method = m;
      },
      get url() {
        const u = { toString: () => ctx.request.url };
        return u as unknown as string;
      },
      set url(u: string) {
        ctx.request.url = String(u);
      },
      headers: headerList(ctx.request.headers),
      body: {
        get raw() {
          return ctx.request.body;
        },
        set raw(b: string) {
          ctx.request.body = b;
        },
        update: (b: string) => void (ctx.request.body = typeof b === "string" ? b : JSON.stringify(b)),
      },
    },
    response,
    test,
    expect,
    info: { requestName: "", eventName: res ? "test" : "prerequest" },
    /** Callback style (err, res) like Postman, or await the returned promise. */
    sendRequest: (spec: unknown, cb?: (err: unknown, res: unknown) => void) => {
      if (!ctx.sendRequest) throw new Error("pm.sendRequest không dùng được ở đây");
      const vars = pm.variables;
      const req = toScriptRequest(spec);
      const sub: ScriptRequest = {
        method: req.method,
        url: vars.replaceIn(req.url),
        headers: req.headers.map(([k, v]) => [vars.replaceIn(k), vars.replaceIn(v)]),
        body: vars.replaceIn(req.body),
      };
      const p = ctx.sendRequest(sub).then(wrapResponse);
      const done = p.then(
        (r) => {
          try {
            cb?.(null, r);
          } catch (e) {
            con.error("pm.sendRequest callback:", String((e as Error)?.message ?? e));
          }
        },
        (e) => {
          try {
            cb?.(String(e?.message ?? e), undefined);
          } catch (e2) {
            con.error("pm.sendRequest callback:", String((e2 as Error)?.message ?? e2));
          }
          if (!cb) throw e;
        },
      );
      pending.push(done.catch(() => {}));
      return p;
    },
  };
  const tests: Record<string, boolean> = {};
  const postman = {
    setEnvironmentVariable: (k: string, v: string) => pm.environment.set(k, v),
    getEnvironmentVariable: (k: string) => pm.environment.get(k),
    clearEnvironmentVariable: (k: string) => pm.environment.unset(k),
    setGlobalVariable: (k: string, v: string) => pm.globals.set(k, v),
    getGlobalVariable: (k: string) => pm.globals.get(k),
  };
  try {
    const f = new AsyncFunction("pm", "console", "postman", "tests", "responseBody", "responseCode", "responseTime", "responseHeaders", code);
    await f(pm, con, postman, tests, res?.body, res && { code: res.status, name: res.statusText }, res?.timeMs, resHeaders?.toObject());
    // Callbacks can start more requests/tests: wait until nothing is left.
    while (pending.length) await Promise.all(pending.splice(0));
  } catch (e) {
    out.error = String((e as Error)?.stack?.split("\n")[0] ?? e);
  }
  for (const [name, pass] of Object.entries(tests)) out.tests.push({ name, pass: !!pass });
  return out;
}
