import { ReactNode, useMemo, useState } from "react";
import { formatBytes } from "./apiClient";
import type { RunState } from "./ApiPage";

const MAX_RENDER = 2_000_000;

/** Pretty-printed JSON with simple token colouring. */
function highlightJson(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) {
      out.push(
        <span key={k++} className={m[2] ? "j-key" : "j-str"}>
          {m[1]}
        </span>,
      );
      if (m[2]) out.push(m[2]);
    } else if (m[3]) out.push(<span key={k++} className="j-lit">{m[3]}</span>);
    else out.push(<span key={k++} className="j-num">{m[4]}</span>);
    last = re.lastIndex;
  }
  out.push(text.slice(last));
  return out;
}

export default function ResponseView({ run, onSave }: { run?: RunState; onSave: () => void }) {
  const [view, setView] = useState<"pretty" | "raw" | "headers" | "tests">("pretty");
  const [copied, setCopied] = useState(false);
  const res = run?.response;

  const pretty = useMemo(() => {
    if (!res || res.binary) return null;
    const trimmed = res.body.trimStart();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return { json: true, text: JSON.stringify(JSON.parse(res.body), null, 2) };
      } catch {
        /* not JSON */
      }
    }
    return { json: false, text: res.body };
  }, [res]);

  if (!run) return <div className="res-empty muted">Bấm Gửi (hoặc Ctrl+Enter) để xem response.</div>;
  if (run.loading && !res) return <div className="res-empty muted">Đang gửi…</div>;
  if (run.error)
    return (
      <div className="res-empty">
        <div className="alert">{run.error}</div>
        <TestsPanel run={run} />
      </div>
    );
  if (!res) return null;

  const cls = res.status < 300 ? "ok" : res.status < 400 ? "redirect" : "fail";
  const shown = view === "raw" ? res.body : pretty?.text ?? "";
  const big = shown.length > MAX_RENDER;
  const text = big ? shown.slice(0, MAX_RENDER) : shown;

  return (
    <div className={"res-view" + (run.loading ? " stale" : "")}>
      <div className="res-head">
        <span className={"res-status " + cls}>
          {res.status} {res.statusText}
        </span>
        <span className="muted">{res.timeMs} ms</span>
        <span className="muted">{formatBytes(res.size)}</span>
        <span className="spacer" />
        <div className="subtabs inline">
          {(["pretty", "raw", "headers"] as const).map((v) => (
            <button key={v} className={"subtab" + (view === v ? " active" : "")} onClick={() => setView(v)}>
              {v === "pretty" ? "Pretty" : v === "raw" ? "Raw" : `Headers (${res.headers.length})`}
            </button>
          ))}
          {hasScriptOutput(run) && (
            <button className={"subtab" + (view === "tests" ? " active" : "")} onClick={() => setView("tests")}>
              Test{" "}
              {!!run.tests?.length && (
                <span className={"test-count " + (run.tests.every((t) => t.pass) ? "ok" : "bad")}>
                  {run.tests.filter((t) => t.pass).length}/{run.tests.length}
                </span>
              )}
              {run.scriptError && <span className="test-count bad">!</span>}
            </button>
          )}
        </div>
        <button
          onClick={() => {
            navigator.clipboard.writeText(view === "headers" ? res.headers.map(([k, v]) => `${k}: ${v}`).join("\n") : shown);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? "✓" : "Copy"}
        </button>
        <button onClick={onSave} title="Lưu body ra file">
          Lưu
        </button>
      </div>
      {res.url && <div className="res-url mono muted" title="URL cuối (sau redirect)">{res.url}</div>}
      <div className="res-body">
        {view === "tests" ? (
          <TestsPanel run={run} />
        ) : view === "headers" ? (
          <table className="res-headers mono">
            <tbody>
              {res.headers.map(([k, v], i) => (
                <tr key={i}>
                  <td>{k}</td>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : res.binary ? (
          <div className="res-empty muted">Response nhị phân ({formatBytes(res.size)}). Bấm "Lưu" để ghi ra file.</div>
        ) : (
          <pre className="mono">
            {view === "pretty" && pretty?.json && !big ? highlightJson(text) : text}
            {big && <div className="muted">… (đã cắt, response quá lớn; bấm Lưu để xem đầy đủ)</div>}
          </pre>
        )}
      </div>
    </div>
  );
}

const hasScriptOutput = (run: RunState) => !!(run.tests?.length || run.logs?.length || run.scriptError);

/** pm.test results, script errors and console output. */
function TestsPanel({ run }: { run: RunState }) {
  if (!hasScriptOutput(run)) return null;
  return (
    <div className="tests-panel">
      {run.scriptError && <div className="alert small">{run.scriptError}</div>}
      {run.tests?.map((t, i) => (
        <div key={i} className={"test-row " + (t.pass ? "ok" : "bad")}>
          <span className="test-mark">{t.pass ? "✓" : "✗"}</span>
          <span>{t.name}</span>
          {t.error && <span className="test-err">{t.error}</span>}
        </div>
      ))}
      {!!run.logs?.length && (
        <>
          <div className="tests-title">Console</div>
          <pre className="mono test-logs">{run.logs.join("\n")}</pre>
        </>
      )}
    </div>
  );
}
