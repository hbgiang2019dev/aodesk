import { useMemo, useRef, useState } from "react";
import { ApiRequest, Workspace } from "./apiClient";
import type { RunState } from "./ApiPage";

interface Row {
  key: string;
  reqId: string;
  name: string;
  method: string;
  iteration: number;
  status?: number;
  timeMs?: number;
  error?: string;
  pass: number;
  fail: number;
  failures: string[];
}

const within = (p: string, folder: string) => !folder || p === folder || p.startsWith(folder + "/");

/** Runs the requests of a folder (or the whole workspace) in order, like Postman's Collection Runner. */
export default function RunnerDialog({
  ws,
  folder,
  execute,
  onResult,
  onOpen,
  onClose,
}: {
  ws: Workspace;
  folder: string;
  execute: (r: ApiRequest, ws: Workspace) => Promise<{ run: RunState; ws: Workspace }>;
  onResult: (reqId: string, run: RunState) => void;
  onOpen: (reqId: string) => void;
  onClose: () => void;
}) {
  // Same order as the tree: by folder, then as listed.
  const list = useMemo(
    () =>
      ws.requests
        .map((r, i) => ({ r, i }))
        .filter(({ r }) => within(r.folder, folder))
        .sort((a, b) => (a.r.folder === b.r.folder ? a.i - b.i : a.r.folder.localeCompare(b.r.folder)))
        .map(({ r }) => r),
    [ws.requests, folder],
  );
  const [picked, setPicked] = useState<Set<string>>(() => new Set(list.map((r) => r.id)));
  const [iterations, setIterations] = useState(1);
  const [delay, setDelay] = useState(0);
  const [stopOnFail, setStopOnFail] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const stop = useRef(false);

  const start = async () => {
    const chosen = list.filter((r) => picked.has(r.id));
    if (!chosen.length) return;
    stop.current = false;
    setRunning(true);
    setRows([]);
    const t0 = performance.now();
    let cur = ws;
    outer: for (let it = 1; it <= iterations; it++) {
      for (const r of chosen) {
        if (stop.current) break outer;
        const key = `${it}-${r.id}`;
        setRows((rs) => [...rs, { key, reqId: r.id, name: r.name, method: r.method, iteration: it, pass: 0, fail: 0, failures: [] }]);
        const { run, ws: next } = await execute(r, cur);
        cur = next;
        onResult(r.id, run);
        const tests = run.tests ?? [];
        const failures = [
          ...(run.error ? [run.error] : []),
          ...(run.scriptError ? [run.scriptError] : []),
          ...tests.filter((t) => !t.pass).map((t) => `✗ ${t.name}${t.error ? ": " + t.error : ""}`),
        ];
        const row: Row = {
          key,
          reqId: r.id,
          name: r.name,
          method: r.method,
          iteration: it,
          status: run.response?.status,
          timeMs: run.response?.timeMs,
          error: run.error,
          pass: tests.filter((t) => t.pass).length,
          fail: tests.filter((t) => !t.pass).length,
          failures,
        };
        setRows((rs) => rs.map((x) => (x.key === key ? row : x)));
        setElapsed(performance.now() - t0);
        if (stopOnFail && failures.length) break outer;
        if (delay > 0) await new Promise((res) => setTimeout(res, delay));
      }
    }
    setElapsed(performance.now() - t0);
    setRunning(false);
  };

  const done = rows.filter((r) => r.status !== undefined || r.error);
  const pass = rows.reduce((n, r) => n + r.pass, 0);
  const fail = rows.reduce((n, r) => n + r.fail, 0);
  const errors = rows.filter((r) => r.error).length;
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="modal-backdrop" onMouseDown={() => !running && onClose()}>
      <div className="modal wide runner" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && !running && onClose()}>
        <h2>Runner · {folder || ws.name}</h2>
        <div className="runner-body">
          <div className="runner-left">
            <div className="runner-pick-head">
              <label className="check">
                <input
                  type="checkbox"
                  checked={picked.size === list.length && list.length > 0}
                  onChange={(e) => setPicked(new Set(e.target.checked ? list.map((r) => r.id) : []))}
                />
                {picked.size}/{list.length} request
              </label>
            </div>
            <div className="runner-pick">
              {list.map((r) => (
                <label key={r.id} className="check runner-req" title={r.folder ? r.folder + "/" + r.name : r.name}>
                  <input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} />
                  <span className={"method m-" + r.method.toLowerCase()}>{r.method}</span>
                  <span className="runner-name">{r.name}</span>
                  {r.folder !== folder && <span className="muted runner-folder">{r.folder.slice(folder ? folder.length + 1 : 0)}</span>}
                </label>
              ))}
              {list.length === 0 && <div className="side-empty">Không có request nào.</div>}
            </div>
            <div className="runner-opts">
              <label className="field">
                <span>Số lượt chạy</span>
                <input type="number" min={1} max={1000} value={iterations} onChange={(e) => setIterations(Math.max(1, Math.min(1000, Number(e.target.value) || 1)))} />
              </label>
              <label className="field">
                <span>Nghỉ giữa các request (ms)</span>
                <input type="number" min={0} max={600000} value={delay} onChange={(e) => setDelay(Math.max(0, Number(e.target.value) || 0))} />
              </label>
              <label className="check">
                <input type="checkbox" checked={stopOnFail} onChange={(e) => setStopOnFail(e.target.checked)} />
                Dừng khi có lỗi hoặc test sai
              </label>
              <p className="help">Biến do script đặt (vd token sau khi login) được dùng ngay cho các request sau.</p>
            </div>
          </div>
          <div className="runner-right">
            {rows.length > 0 && (
              <div className="runner-summary">
                <span>{done.length} request</span>
                <span className="ok">✓ {pass} test đạt</span>
                <span className={fail ? "bad" : "muted"}>✗ {fail} test sai</span>
                {errors > 0 && <span className="bad">{errors} lỗi gửi</span>}
                <span className="muted">{(elapsed / 1000).toFixed(1)} s</span>
              </div>
            )}
            <div className="runner-results">
              {rows.length === 0 && <div className="side-empty">Chọn request rồi bấm Chạy.</div>}
              {rows.map((r) => (
                <div key={r.key} className={"runner-row" + (r.failures.length ? " bad" : "")}>
                  <div className="runner-line" onDoubleClick={() => !running && onOpen(r.reqId)} title="Nhấp đúp để mở request">
                    {iterations > 1 && <span className="muted">#{r.iteration}</span>}
                    <span className={"method m-" + r.method.toLowerCase()}>{r.method}</span>
                    <span className="runner-name">{r.name}</span>
                    <span className="spacer" />
                    {r.status === undefined && !r.error ? (
                      <span className="spinner" />
                    ) : (
                      <>
                        {r.status !== undefined && <span className={"res-status " + (r.status < 300 ? "ok" : r.status < 400 ? "redirect" : "fail")}>{r.status}</span>}
                        {r.timeMs !== undefined && <span className="muted">{r.timeMs} ms</span>}
                        {r.pass + r.fail > 0 && (
                          <span className={"test-count " + (r.fail ? "bad" : "ok")}>
                            {r.pass}/{r.pass + r.fail}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                  {r.failures.map((f, i) => (
                    <div key={i} className="runner-fail">
                      {f}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="modal-actions">
          <span className="spacer" />
          {running ? (
            <button className="danger" onClick={() => (stop.current = true)}>
              Dừng
            </button>
          ) : (
            <>
              <button onClick={onClose}>Đóng</button>
              <button className="primary" disabled={!picked.size} onClick={start}>
                {rows.length ? "Chạy lại" : "Chạy"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
