import { invoke } from "@tauri-apps/api/core";

export type DbKind = "mysql" | "postgres" | "sqlite" | "oracle" | "redis";

export interface DbConn {
  id: string;
  name: string;
  kind: DbKind;
  host: string;
  port: number;
  user: string;
  password?: string | null;
  database: string;
  sshSession?: string | null;
  ssl?: string | null;
  /** "mariadb": a MySQL connection shown as MariaDB. */
  flavor?: string | null;
  /** Oracle: `database` is a SID instead of a service name. */
  oracleSid?: boolean;
  /** Oracle: Instant Client folder. */
  oracleClient?: string | null;
  folder: string;
  color?: string | null;
}

export type Cell = null | string | number | boolean | { $binary: number; hex: string } | unknown[];

export interface ResultSet {
  sql: string;
  columns: string[];
  types: string[];
  rows: Cell[][];
  affected: number | null;
  timeMs: number;
  truncated: boolean;
  error: string | null;
}

export interface TableInfo {
  name: string;
  kind: "table" | "view" | "function" | "procedure" | "package";
  schema: string;
}

export interface ColumnInfo {
  name: string;
  dataType: string;
  nullable: boolean;
  default: string | null;
  primary: boolean;
  extra: string;
}

export const KINDS: { id: DbKind; label: string; port: number }[] = [
  { id: "mysql", label: "MySQL / MariaDB", port: 3306 },
  { id: "postgres", label: "PostgreSQL", port: 5432 },
  { id: "oracle", label: "Oracle", port: 1521 },
  { id: "sqlite", label: "SQLite", port: 0 },
  { id: "redis", label: "Redis", port: 6379 },
];

export const db = {
  load: () => invoke<DbConn[]>("db_load"),
  save: (list: DbConn[]) => invoke<void>("db_save", { list }),
  open: (conn: DbConn) => invoke<string>("db_open", { conn }),
  close: (id: string) => invoke<void>("db_close", { id }),
  test: (conn: DbConn) => invoke<string>("db_test", { conn }),
  query: (id: string, database: string, sql: string, limit?: number, transaction?: boolean, schema?: string) =>
    invoke<ResultSet[]>("db_query", { id, database, sql, limit, transaction, schema: schema || null }),
  /** PostgreSQL schemas (empty for other kinds). */
  schemas: (id: string, database: string) => invoke<string[]>("db_schemas", { id, database }),
  databases: (id: string) => invoke<string[]>("db_databases", { id }),
  tables: (id: string, database: string) => invoke<TableInfo[]>("db_tables", { id, database }),
  columns: (id: string, database: string, schema: string, table: string) => invoke<ColumnInfo[]>("db_columns", { id, database, schema, table }),
  redisOpen: (conn: DbConn) => invoke<string>("redis_open", { conn }),
  redisClose: (id: string) => invoke<void>("redis_close", { id }),
  redis: (id: string, ...args: (string | number)[]) => invoke<RedisValue>("redis_cmd", { id, args: args.map(String) }),
  redisSplit: (line: string) => invoke<string[]>("redis_split", { line }),
  ddl: (id: string, database: string, schema: string, table: string) => invoke<string>("db_ddl", { id, database, schema, table }),
  /** Functions / procedures (TableInfo.kind = "function" | "procedure" | "package"). */
  routines: (id: string, database: string) => invoke<TableInfo[]>("db_routines", { id, database }),
  routineDdl: (id: string, database: string, schema: string, name: string, kind: string) => invoke<string>("db_routine_ddl", { id, database, schema, name, kind }),
};

/** Quotes an identifier for the dialect. */
export const ident = (kind: DbKind, name: string) =>
  kind === "mysql" ? "`" + name.replace(/`/g, "``") + "`" : '"' + name.replace(/"/g, '""') + '"';

/** schema.table (PostgreSQL), table elsewhere. */
export const tableRef = (kind: DbKind, schema: string, table: string) =>
  (kind === "postgres" || kind === "oracle") && schema ? ident(kind, schema) + "." + ident(kind, table) : ident(kind, table);

/** A value as an SQL literal. Text is always quoted: the server converts it to the column type. */
export function literal(kind: DbKind, v: Cell): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return kind === "postgres" ? String(v) : v ? "1" : "0";
  let s = typeof v === "string" ? v : JSON.stringify(v);
  if (kind === "mysql") s = s.replace(/\\/g, "\\\\");
  return "'" + s.replace(/'/g, "''") + "'";
}

export const isBinary = (v: Cell): v is { $binary: number; hex: string } => !!v && typeof v === "object" && "$binary" in (v as object);

export function cellText(v: Cell): string {
  if (v === null || v === undefined) return "NULL";
  if (isBinary(v)) return `(binary ${v.$binary} byte)`;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function toCsv(rs: { columns: string[]; rows: Cell[][] }): string {
  const q = (s: string) => (/[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
  return [rs.columns.map(q).join(","), ...rs.rows.map((r) => r.map((c) => (c === null ? "" : q(cellText(c)))).join(","))].join("\r\n");
}

export function toJson(rs: { columns: string[]; rows: Cell[][] }): string {
  return JSON.stringify(rs.rows.map((r) => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]]))), null, 2);
}

export function toInserts(kind: DbKind, table: string, rs: { columns: string[]; rows: Cell[][] }): string {
  const cols = rs.columns.map((c) => ident(kind, c)).join(", ");
  return rs.rows.map((r) => `INSERT INTO ${table} (${cols}) VALUES (${r.map((c) => literal(kind, c)).join(", ")});`).join("\n");
}

export type RedisValue = null | string | number | { error: string } | { $binary: number; hex: string } | RedisValue[];
export const redisError = (v: RedisValue): string | null => (v && typeof v === "object" && !Array.isArray(v) && "error" in v ? v.error : null);

/** redis-cli style text of a reply. */
export function redisText(v: RedisValue, indent = ""): string {
  if (v === null) return "(nil)";
  if (typeof v === "number") return "(integer) " + v;
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return v.length ? v.map((x, i) => `${indent}${i + 1}) ${redisText(x, indent + "   ").trimStart()}`).join("\n") : "(empty array)";
  if ("error" in v) return "(error) " + v.error;
  return `(binary ${v.$binary} byte) ${v.hex}`;
}

export type SqlTemplate = "select" | "selectAll" | "selectN" | "insert" | "update" | "delete" | "count" | "view";

/** Sample literal for a column type, used in generated statements. */
function sample(c: ColumnInfo): string {
  const t = c.dataType.toLowerCase();
  if (/int|serial|numeric|decimal|float|double|real|number|bit/.test(t)) return "0";
  if (/bool/.test(t)) return "false";
  if (/timestamp|datetime/.test(t)) return "'2026-01-01 00:00:00'";
  if (/date/.test(t)) return "'2026-01-01'";
  if (/time/.test(t)) return "'00:00:00'";
  if (/json/.test(t)) return "'{}'";
  return "''";
}

/** SELECT / INSERT / UPDATE / DELETE statement of a table, ready to edit. */
export function genSql(kind: DbKind, ref: string, cols: ColumnInfo[], tpl: SqlTemplate, n = 100): string {
  const q = (n: string) => ident(kind, n);
  const pk = cols.filter((c) => c.primary);
  const keys = pk.length ? pk : cols.slice(0, 1);
  const where = keys.map((c) => `${q(c.name)} = ${sample(c)}`).join("\n  AND ");
  const note = (c: ColumnInfo) => `-- ${c.name} ${c.dataType}${c.primary ? " PK" : ""}${c.nullable ? "" : " NOT NULL"}${c.extra ? " " + c.extra : ""}`;
  switch (tpl) {
    case "select":
      return `SELECT\n  ${cols.map((c) => q(c.name)).join(",\n  ")}\nFROM ${ref}\nWHERE 1 = 1\n${limitClause(kind, 100)};`;
    case "selectAll":
      return `SELECT * FROM ${ref};`;
    case "selectN":
      return `SELECT * FROM ${ref}\n${limitClause(kind, n)};`;
    case "view": {
      const base = ref.split(".").pop()!.replace(/[`"]/g, "");
      return `CREATE VIEW ${q("v_" + base)} AS\nSELECT\n  ${cols.map((c) => q(c.name)).join(",\n  ")}\nFROM ${ref};`;
    }
    case "count":
      return `SELECT COUNT(*) FROM ${ref};`;
    case "insert": {
      const ins = cols.filter((c) => !/auto_increment|identity/i.test(c.extra) && !/nextval\(/i.test(c.default ?? ""));
      const w = Math.max(...ins.map((c) => sample(c).length), 4);
      return `INSERT INTO ${ref} (${ins.map((c) => q(c.name)).join(", ")})\nVALUES (\n${ins
        .map((c, i) => `  ${(sample(c) + (i < ins.length - 1 ? "," : "")).padEnd(w + 2)}${note(c)}`)
        .join("\n")}\n);`;
    }
    case "update": {
      const set = cols.filter((c) => !c.primary);
      return `UPDATE ${ref}\nSET\n${(set.length ? set : cols).map((c, i, a) => `  ${q(c.name)} = ${sample(c)}${i < a.length - 1 ? "," : ""}`).join("\n")}\nWHERE ${where};`;
    }
    case "delete":
      return `DELETE FROM ${ref}\nWHERE ${where};`;
  }
}

/** "LIMIT n" or Oracle's "FETCH FIRST n ROWS ONLY". */
export const limitClause = (kind: DbKind, n: number) => (kind === "oracle" ? `FETCH FIRST ${n} ROWS ONLY` : `LIMIT ${n}`);
