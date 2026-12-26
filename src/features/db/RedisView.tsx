import { useEffect, useRef, useState } from "react";
import { confirmDialog } from "../../ui/Confirm";
import { ask } from "../../ui/Prompt";
import { db, RedisValue, redisError, redisText } from "./dbApi";
import ResultGrid from "./ResultGrid";

interface KeyDetail {
  key: string;
  type: string;
  ttl: number;
  value: RedisValue;
  size: number | null;
}

const str = (v: RedisValue) => (typeof v === "string" ? v : v === null ? "" : redisText(v));
const pairs = (arr: RedisValue): [string, string][] => {
  const a = Array.isArray(arr) ? arr : [];
  const out: [string, string][] = [];
  for (let i = 0; i + 1 < a.length; i += 2) out.push([str(a[i]), str(a[i + 1])]);
  return out;
};
const DANGER = /^(flushall|flushdb|shutdown|debug|config\s+set|keys\s+\*?$)/i;

/** Redis browser: keys by pattern (SCAN), value by type, TTL, and a command console. */
export default function RedisView({ connId }: { connId: string }) {
  const [pattern, setPattern] = useState("*");
  const [keys, setKeys] = useState<string[]>([]);
  const [cursor, setCursor] = useState<string>("0");
  const [scanned, setScanned] = useState(false);
  const [sel, setSel] = useState<KeyDetail | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [dbsize, setDbsize] = useState<number | null>(null);
  const [consoleLog, setConsoleLog] = useState<{ cmd: string; out: string }[]>([]);
  const [line, setLine] = useState("");
  const [hist, setHist] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  const logRef = useRef<HTMLDivElement>(null);

  const cmd = async (...args: (string | number)[]) => {
    const v = await db.redis(connId, ...args);
    const e = redisError(v);
    if (e) throw new Error(e);
    return v;
  };

  const scan = async (reset: boolean) => {
    setError("");
    try {
      let cur = reset ? "0" : cursor;
      const found: string[] = reset ? [] : [...keys];
      const before = found.length;
      // A few SCAN rounds until ~500 new keys or the end.
      for (let i = 0; i < 20; i++) {
        const r = (await cmd("SCAN", cur, "MATCH", pattern || "*", "COUNT", 1000)) as RedisValue[];
        cur = String(r[0]);
        for (const k of (r[1] as RedisValue[]) ?? []) found.push(str(k));
        if (cur === "0" || found.length - before >= 500) break;
      }
      setKeys([...new Set(found)].sort());
      setCursor(cur);
      setScanned(true);
      cmd("DBSIZE").then((n) => setDbsize(Number(n))).catch(() => {});
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  };
  useEffect(() => {
    scan(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connId]);

  const open = async (key: string) => {
    setError("");
    setEdit(null);
    try {
      const type = str(await cmd("TYPE", key));
      const ttl = Number(await cmd("TTL", key));
      let value: RedisValue = null;
      let size: number | null = null;
      if (type === "string") value = await cmd("GET", key);
      else if (type === "hash") (value = await cmd("HGETALL", key)), (size = Number(await cmd("HLEN", key)));
      else if (type === "list") (value = await cmd("LRANGE", key, 0, 499)), (size = Number(await cmd("LLEN", key)));
      else if (type === "set") (value = ((await cmd("SSCAN", key, 0, "COUNT", 500)) as RedisValue[])[1]), (size = Number(await cmd("SCARD", key)));
      else if (type === "zset") (value = await cmd("ZRANGE", key, 0, 499, "WITHSCORES")), (size = Number(await cmd("ZCARD", key)));
      else if (type === "stream") (value = await cmd("XREVRANGE", key, "+", "-", "COUNT", 100)), (size = Number(await cmd("XLEN", key)));
      else if (type === "none") {
        setKeys((k) => k.filter((x) => x !== key));
        setSel(null);
        return;
      }
      setSel({ key, type, ttl, value, size });
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  };

  const run = async (text: string) => {
    const t = text.trim();
    if (!t) return;
    setHist((h) => [t, ...h.filter((x) => x !== t)].slice(0, 100));
    setHi(-1);
    setLine("");
    try {
      const args = await db.redisSplit(t);
      if (DANGER.test(args.join(" ")) && !(await confirmDialog({ title: "Lệnh nguy hiểm", message: t, danger: true, okText: "Chạy" }))) return;
      const v = await db.redis(connId, ...args);
      setConsoleLog((l) => [...l, { cmd: t, out: redisText(v) }].slice(-200));
      if (sel) open(sel.key);
    } catch (e) {
      setConsoleLog((l) => [...l, { cmd: t, out: "(lỗi) " + String(e) }]);
    }
    requestAnimationFrame(() => logRef.current && (logRef.current.scrollTop = logRef.current.scrollHeight));
  };

  const k = sel?.key ?? "";
  return (
    <div className="redis-view">
      <div className="redis-keys">
        <div className="db-toolbar">
          <input className="grow mono" value={pattern} onChange={(e) => setPattern(e.target.value)} onKeyDown={(e) => e.key === "Enter" && scan(true)} placeholder="user:*" />
          <button onClick={() => scan(true)}>Tìm</button>
        </div>
        <div className="muted small redis-count">
          {keys.length} key{dbsize !== null ? ` / ${dbsize} trong DB` : ""}
        </div>
        <div className="redis-keylist">
          {keys.map((x) => (
            <div key={x} className={"db-node mono" + (x === k ? " selected" : "")} onClick={() => open(x)} title={x}>
              {x}
            </div>
          ))}
          {scanned && cursor !== "0" && (
            <button className="redis-more" onClick={() => scan(false)}>
              Tải thêm…
            </button>
          )}
          {scanned && keys.length === 0 && <div className="side-empty">Không có key khớp.</div>}
        </div>
      </div>
      <div className="redis-main">
        {error && (
          <div className="alert small" onClick={() => setError("")}>
            {error}
          </div>
        )}
        {sel ? (
          <div className="redis-detail">
            <div className="db-toolbar">
              <span className={"redis-type " + sel.type}>{sel.type}</span>
              <b className="mono ellipsis grow" title={sel.key}>
                {sel.key}
              </b>
              <span className="muted small">
                {sel.size !== null ? sel.size + " phần tử · " : ""}TTL {sel.ttl < 0 ? "không hết hạn" : sel.ttl + "s"}
              </span>
              <button
                onClick={async () => {
                  const v = await ask({ title: "TTL (giây)", label: "Để trống: không hết hạn", initial: sel.ttl > 0 ? String(sel.ttl) : "" });
                  if (v === null) return;
                  try {
                    if (v.trim()) await cmd("EXPIRE", sel.key, Number(v));
                    else await cmd("PERSIST", sel.key);
                    open(sel.key);
                  } catch (e) {
                    setError(String((e as Error).message ?? e));
                  }
                }}
              >
                TTL…
              </button>
              <button
                onClick={async () => {
                  const n = await ask({ title: "Đổi tên key", initial: sel.key });
                  if (!n || n === sel.key) return;
                  try {
                    await cmd("RENAME", sel.key, n);
                    setKeys((ks) => ks.map((x) => (x === sel.key ? n : x)));
                    open(n);
                  } catch (e) {
                    setError(String((e as Error).message ?? e));
                  }
                }}
              >
                Đổi tên
              </button>
              <button
                className="danger"
                onClick={async () => {
                  if (!(await confirmDialog({ title: `Xoá key ${sel.key}?`, danger: true }))) return;
                  await cmd("DEL", sel.key).catch((e) => setError(String(e)));
                  setKeys((ks) => ks.filter((x) => x !== sel.key));
                  setSel(null);
                }}
              >
                Xoá
              </button>
            </div>
            {sel.type === "string" ? (
              <div className="redis-string">
                <textarea className="mono" value={edit ?? str(sel.value)} onChange={(e) => setEdit(e.target.value)} spellCheck={false} />
                <div className="row">
                  <button
                    className="primary"
                    disabled={edit === null}
                    onClick={async () => {
                      try {
                        await cmd("SET", sel.key, edit ?? "", "KEEPTTL");
                        open(sel.key);
                      } catch (e) {
                        setError(String((e as Error).message ?? e));
                      }
                    }}
                  >
                    Lưu
                  </button>
                  {edit !== null && <button onClick={() => setEdit(null)}>Bỏ</button>}
                  <span className="spacer" />
                  <button
                    onClick={() => {
                      try {
                        setEdit(JSON.stringify(JSON.parse(edit ?? str(sel.value)), null, 2));
                      } catch {
                        setError("Giá trị không phải JSON");
                      }
                    }}
                  >
                    Định dạng JSON
                  </button>
                </div>
              </div>
            ) : (
              <div className="db-grid-area redis-grid">
                {sel.type === "hash" && <ResultGrid columns={["field", "value"]} rows={pairs(sel.value)} />}
                {sel.type === "zset" && <ResultGrid columns={["member", "score"]} rows={pairs(sel.value)} />}
                {(sel.type === "list" || sel.type === "set") && (
                  <ResultGrid columns={[sel.type === "list" ? "index" : "#", "value"]} rows={(Array.isArray(sel.value) ? sel.value : []).map((v, i) => [i, str(v)])} />
                )}
                {sel.type === "stream" && (
                  <ResultGrid
                    columns={["id", "fields"]}
                    rows={(Array.isArray(sel.value) ? sel.value : []).map((e) => {
                      const a = Array.isArray(e) ? e : [];
                      return [str(a[0]), JSON.stringify(Object.fromEntries(pairs(a[1] ?? [])))];
                    })}
                  />
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="side-empty">Chọn một key bên trái, hoặc gõ lệnh ở console bên dưới.</div>
        )}
        <div className="redis-console">
          <div className="redis-log mono" ref={logRef}>
            {consoleLog.map((c, i) => (
              <div key={i}>
                <div className="redis-cmd">&gt; {c.cmd}</div>
                <pre>{c.out}</pre>
              </div>
            ))}
          </div>
          <input
            className="mono"
            value={line}
            placeholder='Lệnh Redis, vd: HGETALL user:1   ·   SET k "giá trị"   (↑↓ lịch sử)'
            onChange={(e) => setLine(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") run(line);
              else if (e.key === "ArrowUp" && hist.length) {
                e.preventDefault();
                const n = Math.min(hist.length - 1, hi + 1);
                setHi(n);
                setLine(hist[n]);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                const n = hi - 1;
                setHi(Math.max(-1, n));
                setLine(n < 0 ? "" : hist[n]);
              }
            }}
          />
        </div>
      </div>
    </div>
  );
}
