import { useEffect, useMemo, useRef, useState } from "react";
import { api, SessionConfig } from "../../lib/api";
import CollapsibleSide, { SideCollapseButton } from "../../ui/CollapsibleSide";
import Icon from "../../ui/Icon";
import { confirmDialog } from "../../ui/Confirm";
import { openMenu } from "../../ui/ContextMenu";
import CodeEditor from "../api-client/CodeEditor";
import { loadMacros, Macro, MACROS_CHANGED, newMacro, parseScript, saveMacros } from "./macroScript";
import { getRuns, MACRO_TERMINAL_EVENT, MacroTerminalRequest, Run, runBackground, runSummary, stopRun, subscribeRuns } from "./runner";
import { askVars } from "./askVars";

const HELP = `Mỗi dòng là một lệnh, chạy như gõ trong terminal.

# wait 2s          chờ (ms, s, m)
# expect Started   output phải khớp (regex)
                   tab terminal: chờ tới khi thấy, mặc định 30s
                   vd: # expect "done|OK" 60s
# ask VER "Phiên bản" 1.0
                   hỏi trước khi chạy, dùng {{VER}}
# secret PASS "Mật khẩu"   như ask, gõ ẩn
# confirm "Deploy tiếp?"   dừng chờ bạn đồng ý
# echo ghi chú     ghi vào log
# onerror continue lỗi vẫn chạy tiếp (stop: dừng)
# begin … # end    nhiều dòng gửi chung một lệnh
                   (if / for / heredoc)
dòng kết thúc bằng \\  nối dòng sau

Có sẵn: {{SESSION}} {{HOST}} {{USER}} {{DATE}} {{TIME}}

Chạy nền: mỗi server một shell (cd, export giữ
nguyên giữa các dòng), biết mã thoát từng lệnh.
Lệnh hỏi nhập liệu (sudo, vim…) hãy chạy
trong tab terminal.`;

const statusIcon: Record<string, string> = { pending: "○", running: "◌", ok: "✓", failed: "✗", stopped: "■" };

/** Macros: saved scripts run on many SSH sessions at once, in the background or typed into terminal tabs. */
export default function MacroPage({ gotoTerminal }: { gotoTerminal: () => void }) {
  const [list, setList] = useState<Macro[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionConfig[]>([]);
  const [, setTick] = useState(0);
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [targetFilter, setTargetFilter] = useState("");
  const saveTimer = useRef<number | undefined>(undefined);
  const listRef = useRef(list);
  listRef.current = list;

  useEffect(() => {
    const reload = () => loadMacros().then((l) => setList((cur) => (cur && JSON.stringify(cur) === JSON.stringify(l) ? cur : l))).catch((e) => (setList([]), setError(String(e))));
    reload();
    window.addEventListener(MACROS_CHANGED, reload);
    api.listSessions().then((l) => setSessions(l.filter((s) => (s.protocol ?? "ssh") === "ssh"))).catch(() => {});
    const off = subscribeRuns(() => setTick((n) => n + 1));
    return () => (window.removeEventListener(MACROS_CHANGED, reload), off());
  }, []);
  useEffect(() => {
    if (list && !sel && list.length) setSel(list[0].id);
  }, [list, sel]);

  const persist = (l: Macro[], now = false) => {
    setList(l);
    window.clearTimeout(saveTimer.current);
    const go = () => saveMacros(l).catch((e) => setError(String(e)));
    if (now) go();
    else saveTimer.current = window.setTimeout(go, 600);
  };
  const m = list?.find((x) => x.id === sel);
  const patch = (p: Partial<Macro>) => m && persist(list!.map((x) => (x.id === m.id ? { ...x, ...p } : x)));
  const parsed = useMemo(() => (m ? parseScript(m.script) : null), [m?.script]);
  const runs = getRuns().filter((r) => r.macroId === sel);
  const run: Run | undefined = runs.find((r) => r.id === runId) ?? runs[0];

  const start = async () => {
    if (!m) return;
    if (!m.targets.length) return setError("Chọn ít nhất một session để chạy.");
    const v = await askVars(m);
    if (!v) return;
    const p = runBackground(m, v.vars, v.secrets, (msg) => confirmDialog({ title: m.name, message: msg, okText: "Tiếp tục" }));
    window.setTimeout(() => setRunId(getRuns()[0]?.id ?? null), 50);
    const r = await p;
    const ok = r.servers.every((s) => s.status === "ok");
    const fresh = listRef.current ?? [];
    persist(fresh.map((x) => (x.id === m.id ? { ...x, lastRun: { at: r.startedAt, ok, summary: runSummary(r) } } : x)), true);
  };
  const inTerminal = async () => {
    if (!m) return;
    const v = await askVars(m);
    if (!v) return;
    gotoTerminal();
    window.dispatchEvent(new CustomEvent<MacroTerminalRequest>(MACRO_TERMINAL_EVENT, { detail: { macro: m, vars: v.vars } }));
  };

  const shownSessions = sessions.filter((s) => !targetFilter || (s.name + " " + s.host + " " + s.folder).toLowerCase().includes(targetFilter.toLowerCase()));

  return (
    <div className="macro-page">
      <CollapsibleSide id="macro" className="macro-side" defaultWidth={240} label="Macro">
        <div className="db-side-head">
          <b>Macro</b>
          <span className="spacer" />
          <button
            title="Macro mới"
            onClick={() => {
              const n = newMacro();
              persist([...(list ?? []), n], true);
              setSel(n.id);
            }}
          >
            <Icon name="plus" size={15} />
          </button>
          <SideCollapseButton />
        </div>
        <div className="macro-list">
          {list?.length === 0 && <div className="side-empty">Chưa có macro. Bấm + để tạo, hoặc ghi lại từ tab terminal (nút Snippets → Ghi macro).</div>}
          {list?.map((x) => (
            <div
              key={x.id}
              className={"macro-item" + (x.id === sel ? " active" : "")}
              onClick={() => (setSel(x.id), setRunId(null))}
              onContextMenu={(e) =>
                openMenu(e, [
                  { label: "Nhân bản", onClick: () => persist([...(list ?? []), { ...x, id: newMacro().id, name: x.name + " copy", lastRun: null }], true) },
                  {
                    label: "Xoá",
                    danger: true,
                    onClick: async () => {
                      if (await confirmDialog({ title: `Xoá macro "${x.name}"?`, danger: true })) {
                        persist((list ?? []).filter((y) => y.id !== x.id), true);
                        if (sel === x.id) setSel(null);
                      }
                    },
                  },
                ])
              }
            >
              <div className="ellipsis">{x.name}</div>
              <div className="muted small ellipsis">
                {x.schedule && x.schedule.kind !== "off" ? "⏰ " : ""}
                {x.lastRun ? (x.lastRun.ok ? "✓ " : "✗ ") + new Date(x.lastRun.at).toLocaleString("vi-VN") : x.targets.length + " server"}
              </div>
            </div>
          ))}
        </div>
      </CollapsibleSide>
      {m ? (
        <div className="macro-main">
          <div className="macro-head">
            <input className="macro-name" value={m.name} onChange={(e) => patch({ name: e.target.value })} />
            <span className="spacer" />
            <button onClick={inTerminal} title="Gõ từng dòng vào tab terminal đang mở (hoặc các tab Multi-exec)">
              Chạy trong tab terminal
            </button>
            <button className="primary" onClick={start} disabled={!!parsed?.errors.length}>
              ▶ Chạy nền trên {m.targets.length} server
            </button>
          </div>
          {error && (
            <div className="alert small" onClick={() => setError("")}>
              {error}
            </div>
          )}
          <div className="macro-body">
            <div className="macro-editor">
              <CodeEditor className="macro-script" lang="text" value={m.script} onChange={(script) => patch({ script })} placeholder="uptime" />
              {parsed && parsed.errors.length > 0 && <div className="alert small">{parsed.errors.join(" · ")}</div>}
              <div className="muted small">
                {parsed?.steps.filter((s) => s.type === "cmd").length ?? 0} lệnh
                {parsed?.vars.length ? " · hỏi: " + parsed.vars.map((v) => v.name).join(", ") : ""}
              </div>
            </div>
            <div className="macro-opts">
              <div className="macro-opt-title">Chạy trên</div>
              <input value={targetFilter} onChange={(e) => setTargetFilter(e.target.value)} placeholder="Lọc session…" />
              <div className="macro-targets">
                {shownSessions.map((s) => (
                  <label key={s.id} className="check">
                    <input
                      type="checkbox"
                      checked={m.targets.includes(s.id)}
                      onChange={(e) => patch({ targets: e.target.checked ? [...m.targets, s.id] : m.targets.filter((t) => t !== s.id) })}
                    />
                    <span className="ellipsis">
                      {s.name} <span className="muted">{s.username}@{s.host}</span>
                    </span>
                  </label>
                ))}
                {sessions.length === 0 && <div className="muted small">Chưa có session SSH.</div>}
              </div>
              <label className="check">
                <input type="checkbox" checked={m.parallel} onChange={(e) => patch({ parallel: e.target.checked })} /> Chạy các server cùng lúc
              </label>
              <label className="check">
                <input type="checkbox" checked={m.stopOnError} onChange={(e) => patch({ stopOnError: e.target.checked })} /> Dừng khi một lệnh lỗi
              </label>
              <label className="field">
                <span>Thời gian tối đa mỗi lệnh (giây)</span>
                <input type="number" min={1} value={m.timeoutSec} onChange={(e) => patch({ timeoutSec: Number(e.target.value) || 600 })} />
              </label>
              <div className="macro-opt-title">Tự động chạy</div>
              <select
                value={m.schedule?.kind ?? "off"}
                onChange={(e) => patch({ schedule: { ...(m.schedule ?? {}), kind: e.target.value as "off" | "interval" | "daily", minutes: m.schedule?.minutes ?? 60, time: m.schedule?.time ?? "08:00" } })}
              >
                <option value="off">Không</option>
                <option value="interval">Lặp lại mỗi … phút</option>
                <option value="daily">Hằng ngày lúc …</option>
              </select>
              {m.schedule?.kind === "interval" && (
                <input type="number" min={1} value={m.schedule.minutes ?? 60} onChange={(e) => patch({ schedule: { ...m.schedule!, minutes: Number(e.target.value) || 60 } })} />
              )}
              {m.schedule?.kind === "daily" && <input type="time" value={m.schedule.time ?? "08:00"} onChange={(e) => patch({ schedule: { ...m.schedule!, time: e.target.value } })} />}
              {m.schedule && m.schedule.kind !== "off" && (
                <small className="muted">Chạy nền khi AoDesk đang mở (kể cả ở khay). Biến # ask dùng giá trị mặc định; # confirm coi như không đồng ý. Lỗi sẽ báo bằng thông báo Windows.</small>
              )}
              <details className="macro-help">
                <summary>Cú pháp script</summary>
                <pre className="mono">{HELP}</pre>
              </details>
            </div>
          </div>
          <div className="macro-run">
            <div className="macro-run-head">
              <b>Kết quả</b>
              {runs.length > 1 && (
                <select value={run?.id} onChange={(e) => setRunId(e.target.value)}>
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {new Date(r.startedAt).toLocaleTimeString("vi-VN")} · {r.endedAt ? runSummary(r) : "đang chạy"}
                      {r.scheduled ? " (tự động)" : ""}
                    </option>
                  ))}
                </select>
              )}
              <span className="spacer" />
              {run && !run.endedAt && (
                <button className="danger" onClick={() => stopRun(run)}>
                  Dừng
                </button>
              )}
              {run?.endedAt && <span className="muted small">{runSummary(run)} · {((run.endedAt - run.startedAt) / 1000).toFixed(1)}s</span>}
            </div>
            {run ? (
              <div className="macro-servers">
                {run.servers.map((s) => (
                  <ServerLog key={s.sessionId} s={s} />
                ))}
              </div>
            ) : (
              <div className="side-empty">Chưa chạy lần nào trong phiên này.</div>
            )}
          </div>
        </div>
      ) : (
        <div className="side-empty db-welcome">Chọn hoặc tạo một macro.</div>
      )}
    </div>
  );
}

function ServerLog({ s }: { s: Run["servers"][number] }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  }, [s.log.length]);
  return (
    <div className={"macro-server " + s.status}>
      <div className="macro-server-head">
        <span className="macro-st">{statusIcon[s.status]}</span>
        <b className="ellipsis">{s.name}</b>
        <span className="spacer" />
        {s.status === "running" && <span className="muted small">dòng {s.line}</span>}
        <button className="icon-btn" title="Chép log" onClick={() => navigator.clipboard.writeText(s.log)}>
          <Icon name="copy" size={13} />
        </button>
      </div>
      <pre ref={ref} className="mono">{s.log}</pre>
    </div>
  );
}
