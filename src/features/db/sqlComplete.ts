import type { Completion, CompletionSource } from "../api-client/CodeEditor";
import { ColumnInfo, db, DbKind, TableInfo } from "./dbApi";

const KEYWORDS = (
  "SELECT FROM WHERE AND OR NOT IN IS NULL LIKE BETWEEN AS ON JOIN LEFT RIGHT INNER OUTER FULL CROSS GROUP BY ORDER HAVING " +
  "LIMIT OFFSET INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE VIEW INDEX DROP ALTER ADD COLUMN PRIMARY KEY FOREIGN " +
  "REFERENCES UNIQUE DEFAULT DISTINCT UNION ALL CASE WHEN THEN ELSE END EXISTS ASC DESC BEGIN COMMIT ROLLBACK WITH " +
  "RETURNING TRUNCATE EXPLAIN USE DATABASE SCHEMA IF TRUE FALSE CONSTRAINT CHECK RENAME TO REPLACE"
).split(" ");
const EXTRA: Record<DbKind, string[]> = {
  mysql: ["SHOW", "DESCRIBE", "AUTO_INCREMENT", "ENGINE", "IGNORE", "DUPLICATE", "STRAIGHT_JOIN"],
  postgres: ["ILIKE", "SERIAL", "LATERAL", "CONFLICT", "NOTHING", "VACUUM", "ANALYZE"],
  sqlite: ["PRAGMA", "AUTOINCREMENT", "VACUUM", "ROWID"],
  oracle: ["FETCH", "FIRST", "NEXT", "ROWS", "ONLY", "ROWNUM", "DUAL", "SYSDATE", "SYSTIMESTAMP", "NVL", "DECODE", "MERGE", "CONNECT", "START", "MINUS", "DECLARE", "PROCEDURE", "FUNCTION", "PACKAGE"],
  redis: [],
};
const FUNCS = ["COUNT", "SUM", "AVG", "MIN", "MAX", "COALESCE", "CAST", "UPPER", "LOWER", "TRIM", "LENGTH", "SUBSTR", "ROUND", "NOW", "CONCAT", "ABS", "NULLIF"];
/** After these words a table name is expected. */
const TABLE_CTX = /\b(from|join|into|update|table|describe|truncate)\s+(?:[\w$"`.]+\s*,\s*)*$/i;
const NOT_ALIAS = new Set("where on set join left right inner outer full cross group order having limit using natural values select union fetch offset as".split(" "));

const strip = (s: string) => s.replace(/^["`[]|["`\]]$/g, "");
const simple = /^[A-Za-z_][A-Za-z0-9_$]*$/;

/** Completion source with a per-editor cache of tables and columns. */
export function sqlCompletion(connId: string, kind: DbKind, getDb: () => string): CompletionSource {
  const tables = new Map<string, Promise<TableInfo[]>>();
  const columns = new Map<string, Promise<ColumnInfo[]>>();
  const routines = new Map<string, Promise<TableInfo[]>>();
  const routinesOf = (d: string) => {
    if (!routines.has(d)) routines.set(d, db.routines(connId, d).catch(() => []));
    return routines.get(d)!;
  };
  const tablesOf = (d: string) => {
    if (!tables.has(d)) tables.set(d, db.tables(connId, d).catch(() => []));
    return tables.get(d)!;
  };
  const colsOf = (d: string, t: TableInfo) => {
    const k = [d, t.schema, t.name].join("|");
    if (!columns.has(k)) columns.set(k, db.columns(connId, d, t.schema, t.name).catch(() => []));
    return columns.get(k)!;
  };
  const quote = (name: string) => {
    const ok = simple.test(name) && (kind === "postgres" ? name === name.toLowerCase() : kind === "oracle" ? name === name.toUpperCase() : true);
    if (ok) return name;
    return kind === "mysql" ? "`" + name.replace(/`/g, "``") + "`" : '"' + name.replace(/"/g, '""') + '"';
  };
  const find = (list: TableInfo[], name: string) => {
    const n = strip(name).toLowerCase();
    return list.find((t) => t.name.toLowerCase() === n);
  };

  return async (value, pos, explicit) => {
    const before = value.slice(0, pos);
    const m = before.match(/((?:[\w$]+|"[^"]*"|`[^`]*`)\.)?([\w$]*)$/)!;
    const word = m[2];
    const qual = m[1] ? strip(m[1].slice(0, -1)) : null;
    if (!explicit && !qual && word.length < 1) return null;
    // Inside a string or comment on this line: no suggestions.
    const line = before.slice(before.lastIndexOf("\n") + 1);
    if (line.includes("--") || (line.split("'").length - 1) % 2 === 1) return null;
    const from = pos - word.length;
    const stStart = before.lastIndexOf(";") + 1;
    const stEndRel = value.indexOf(";", pos);
    const stmt = value.slice(stStart, stEndRel < 0 ? value.length : stEndRel);
    const database = getDb();
    const list = await tablesOf(database);

    // Tables referenced in the statement, with aliases.
    const refs = new Map<string, TableInfo>();
    for (const r of stmt.matchAll(/(?:\bfrom|\bjoin|\bupdate|\binto|,)\s+((?:[\w$]+|"[^"]*"|`[^`]*`)(?:\.(?:[\w$]+|"[^"]*"|`[^`]*`))?)(?:\s+(?:as\s+)?([A-Za-z_][\w$]*))?/gi)) {
      const t = find(list, r[1].split(".").pop()!);
      if (!t) continue;
      refs.set(t.name.toLowerCase(), t);
      if (r[2] && !NOT_ALIAS.has(r[2].toLowerCase())) refs.set(r[2].toLowerCase(), t);
    }

    const w = word.toLowerCase();
    const rank = (label: string) => {
      const l = label.toLowerCase();
      return l.startsWith(w) ? 0 : l.includes(w) ? 1 : -1;
    };
    const pick = (items: Completion[]) =>
      items
        .map((c) => ({ c, r: rank(c.label) }))
        .filter((x) => x.r >= 0 && !(x.c.label.toLowerCase() === w && x.c.kind === "keyword"))
        .sort((a, b) => a.r - b.r)
        .slice(0, 80)
        .map((x) => x.c);

    const tableItems = (ts: TableInfo[]) => ts.map<Completion>((t) => ({ label: t.name, insert: quote(t.name), kind: t.kind === "view" ? "view" : "table", detail: t.schema || undefined }));
    const colItems = async (t: TableInfo) =>
      (await colsOf(database, t)).map<Completion>((c) => ({ label: c.name, insert: quote(c.name), kind: "column", detail: (c.primary ? "PK · " : "") + c.dataType + " · " + t.name }));

    if (qual) {
      const q = qual.toLowerCase();
      const t = refs.get(q) ?? find(list, qual);
      if (t) return { from, items: pick(await colItems(t)) };
      if (q === database.toLowerCase() || list.some((x) => x.schema.toLowerCase() === q))
        return { from, items: pick(tableItems(list.filter((x) => !x.schema || x.schema.toLowerCase() === q || q === database.toLowerCase()))) };
      return null;
    }

    const upper = word === word.toUpperCase();
    const kw = (k: string, k2: Completion["kind"] = "keyword"): Completion => ({ label: k, insert: upper ? k : k.toLowerCase(), kind: k2 });
    const keywords = [...KEYWORDS, ...EXTRA[kind]].map((k) => kw(k));
    const funcs = FUNCS.map((f) => ({ ...kw(f, "function"), insert: (upper ? f : f.toLowerCase()) + "(" }));

    if (TABLE_CTX.test(before.slice(0, from))) return { from, items: pick([...tableItems(list), ...keywords]) };

    const seen = new Set<TableInfo>();
    let cols: Completion[] = [];
    for (const t of refs.values()) {
      if (seen.has(t)) continue;
      seen.add(t);
      cols = cols.concat(await colItems(t));
    }
    const userFuncs = (await routinesOf(database)).map<Completion>((r) => ({ label: r.name, insert: quote(r.name) + (r.kind === "package" ? "." : "("), kind: "function", detail: r.kind + (r.schema ? " · " + r.schema : "") }));
    const items = pick([...cols, ...tableItems(list), ...userFuncs, ...keywords, ...funcs]);
    return items.length ? { from, items } : null;
  };
}
