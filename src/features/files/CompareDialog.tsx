import { useEffect, useMemo, useState } from "react";
import { api, TreeFile } from "../../lib/api";
import { enqueue } from "./transfers";

type Kind = "localOnly" | "remoteOnly" | "differ" | "same";
interface Row {
  rel: string;
  kind: Kind;
  local?: TreeFile;
  remote?: TreeFile;
  /** Which side is newer, for "differ". */
  newer?: "local" | "remote";
}

const KIND_LABEL: Record<Kind, string> = { localOnly: "Chỉ có ở máy này", remoteOnly: "Chỉ có trên server", differ: "Khác nhau", same: "Giống nhau" };
const fmtSize = (n?: number) => (n === undefined ? "" : n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB");
const fmtTime = (t?: number | null) => (t ? new Date(t * 1000).toLocaleString("vi-VN") : "");

/** Compares a server folder with a folder of this PC and copies the differences either way. */
export default function CompareDialog({ tabId, remoteDir, localDir, onDone, onClose }: { tabId: string; remoteDir: string; localDir: string; onDone: () => void; onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [showSame, setShowSame] = useState(false);
  const [busy, setBusy] = useState("");
  const sep = localDir.includes("\\") || /^[a-z]:/i.test(localDir) ? "\\" : "/";

  const scan = async () => {
    setRows(null);
    setError("");
    try {
      const [l, r] = await Promise.all([api.localTree(localDir), api.sftpTree(tabId, remoteDir)]);
      const lm = new Map(l.map((f) => [f.rel, f]));
      const rm = new Map(r.map((f) => [f.rel, f]));
      const out: Row[] = [];
      for (const rel of new Set([...lm.keys(), ...rm.keys()])) {
        const a = lm.get(rel), b = rm.get(rel);
        if (!b) out.push({ rel, kind: "localOnly", local: a });
        else if (!a) out.push({ rel, kind: "remoteOnly", remote: b });
        else {
          // Same size and times within 2 s (FAT/zip rounding): treated as the same file.
          const same = a.size === b.size && Math.abs((a.mtime ?? 0) - (b.mtime ?? 0)) <= 2;
          out.push({ rel, kind: same ? "same" : "differ", local: a, remote: b, newer: (a.mtime ?? 0) >= (b.mtime ?? 0) ? "local" : "remote" });
        }
      }
      out.sort((x, y) => x.rel.localeCompare(y.rel));
      setRows(out);
    } catch (e) {
      setError(String(e));
    }
  };
  useEffect(() => {
    scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const counts = useMemo(() => {
    const c: Record<Kind, number> = { localOnly: 0, remoteOnly: 0, differ: 0, same: 0 };
    rows?.forEach((r) => c[r.kind]++);
    return c;
  }, [rows]);

  /** upload: this PC → server. onlyNewer: for differing files, only when the source is newer. */
  const sync = async (upload: boolean, onlyNewer: boolean) => {
    if (!rows) return;
    const pick = rows.filter((r) =>
      upload
        ? r.kind === "localOnly" || (r.kind === "differ" && (!onlyNewer || r.newer === "local"))
        : r.kind === "remoteOnly" || (r.kind === "differ" && (!onlyNewer || r.newer === "remote")),
    );
    if (!pick.length) return setBusy("Không có file nào cần chép");
    setBusy(`Đang chép ${pick.length} file…`);
    const items = pick.map((r) => {
      const local = localDir.replace(/[\\/]+$/, "") + sep + r.rel.split("/").join(sep);
      const remote = remoteDir.replace(/\/+$/, "") + "/" + r.rel;
      return { src: upload ? local : remote, dest: upload ? remote : local, name: r.rel };
    });
    // Parent folders are created by the transfer itself (it creates the destination's folders).
    const jobs = await enqueue(tabId, upload, items);
    const failed = jobs.filter((j) => j.status !== "done").length;
    setBusy(failed ? `Xong, ${failed} file lỗi (xem hàng đợi truyền file)` : `Đã chép ${jobs.length} file`);
    onDone();
    scan();
  };

  const visible = rows?.filter((r) => showSame || r.kind !== "same") ?? [];
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide compare" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <h2>So sánh thư mục</h2>
        <div className="compare-paths mono">
          <div>
            <span className="muted">Máy này:</span> {localDir}
          </div>
          <div>
            <span className="muted">Server:</span> {remoteDir}
          </div>
        </div>
        {error && <div className="alert small">{error}</div>}
        {rows && (
          <div className="compare-summary">
            <span className="c-local">{counts.localOnly} chỉ ở máy này</span>
            <span className="c-remote">{counts.remoteOnly} chỉ trên server</span>
            <span className="c-differ">{counts.differ} khác nhau</span>
            <span className="muted">{counts.same} giống nhau</span>
            <span className="spacer" />
            <label className="check">
              <input type="checkbox" checked={showSame} onChange={(e) => setShowSame(e.target.checked)} /> Hiện file giống nhau
            </label>
          </div>
        )}
        <div className="cookie-table-wrap compare-table">
          {!rows && !error && <div className="side-empty">Đang quét hai thư mục…</div>}
          {rows && (
            <table className="cookie-table">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Trạng thái</th>
                  <th>Máy này</th>
                  <th>Server</th>
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, 3000).map((r) => (
                  <tr key={r.rel} className={"cmp-" + r.kind}>
                    <td className="mono">{r.rel}</td>
                    <td>
                      {KIND_LABEL[r.kind]}
                      {r.kind === "differ" && <span className="muted"> · mới hơn: {r.newer === "local" ? "máy này" : "server"}</span>}
                    </td>
                    <td className="muted">{r.local && `${fmtSize(r.local.size)} · ${fmtTime(r.local.mtime)}`}</td>
                    <td className="muted">{r.remote && `${fmtSize(r.remote.size)} · ${fmtTime(r.remote.mtime)}`}</td>
                  </tr>
                ))}
                {visible.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">
                      Hai thư mục giống nhau.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
        {busy && <div className="ok-msg">{busy}</div>}
        <div className="modal-actions">
          <button onClick={scan}>Quét lại</button>
          <span className="spacer" />
          <button disabled={!rows} onClick={() => sync(false, true)} title="Chép file chỉ có trên server, và file khác nhau mà bản server mới hơn">
            ⬇ Server → máy này
          </button>
          <button disabled={!rows} onClick={() => sync(true, true)} title="Chép file chỉ có ở máy này, và file khác nhau mà bản máy này mới hơn">
            ⬆ Máy này → server
          </button>
          <button className="primary" onClick={onClose}>
            Đóng
          </button>
        </div>
        <p className="help">Chỉ chép thêm và ghi đè, không xoá file nào. File "khác nhau" chỉ được chép khi bản nguồn mới hơn.</p>
      </div>
    </div>
  );
}
