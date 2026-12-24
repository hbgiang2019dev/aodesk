import { useState } from "react";
import Icon from "../../ui/Icon";
import { formatSize } from "../../lib/files";
import { cancelAll, cancelJob, clearFinished, Job, retryJob, useJobs } from "./transfers";

function eta(j: Job) {
  if (!j.speed || !j.total || j.bytes >= j.total) return "";
  const s = Math.round((j.total - j.bytes) / j.speed);
  return s >= 3600 ? `còn ${Math.floor(s / 3600)} giờ ${Math.round((s % 3600) / 60)} phút` : s >= 60 ? `còn ${Math.floor(s / 60)} phút ${s % 60}s` : `còn ${s}s`;
}

function detail(j: Job) {
  switch (j.status) {
    case "queued":
      return "Đang chờ";
    case "cancelled":
      return "Đã huỷ";
    case "error":
      return j.error ?? "Lỗi";
    case "done":
      return `Xong · ${formatSize(j.bytes)}${j.filesTotal > 1 ? ` · ${j.filesDone} file` : ""}${j.skipped ? ` (giữ nguyên ${j.skipped} file đã có)` : ""}`;
    default: {
      const parts = [j.total ? `${formatSize(j.bytes)} / ${formatSize(j.total)}` : "Đang đọc danh sách file…"];
      if (j.speed) parts.push(`${formatSize(j.speed)}/s`);
      if (j.filesTotal > 1) parts.push(`file ${Math.min(j.filesDone + 1, j.filesTotal)}/${j.filesTotal}`);
      const left = eta(j);
      if (left) parts.push(left);
      return parts.join(" · ");
    }
  }
}

/** Upload/download queue of one SSH tab, shown under its SFTP panel. */
export default function TransferQueue({ tabId }: { tabId: string }) {
  const list = useJobs(tabId);
  const [open, setOpen] = useState(true);
  if (!list.length) return null;
  const active = list.filter((j) => j.status === "running" || j.status === "queued");
  const running = list.find((j) => j.status === "running");
  const failed = list.filter((j) => j.status === "error").length;
  const pct = (j: Job) => (j.total ? Math.min(100, (j.bytes / j.total) * 100) : j.status === "done" ? 100 : 0);

  return (
    <div className="xfer">
      <div className="xfer-head" onClick={() => setOpen(!open)}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
        <span className="xfer-title">
          {active.length ? `Đang truyền ${active.length} mục` : "Truyền file xong"}
          {failed ? <span className="xfer-bad"> · {failed} lỗi</span> : null}
        </span>
        {!open && running && <span className="xfer-mini"><span style={{ width: `${pct(running)}%` }} /></span>}
        <span className="spacer" />
        {active.length > 0 && (
          <button className="link-btn" onClick={(e) => (e.stopPropagation(), cancelAll(tabId))}>
            Huỷ hết
          </button>
        )}
        {list.length > active.length && (
          <button className="link-btn" onClick={(e) => (e.stopPropagation(), clearFinished(tabId))}>
            Xoá mục xong
          </button>
        )}
      </div>
      {open && (
        <div className="xfer-list">
          {list.map((j) => (
            <div key={j.key} className={"xfer-row " + j.status} title={`${j.src}\n→ ${j.dest}${j.file ? `\n${j.file}` : ""}`}>
              <Icon name={j.upload ? "upload" : "download"} size={13} className="xfer-icon" />
              <div className="xfer-body">
                <div className="xfer-line">
                  <span className="xfer-name">{j.name}</span>
                  <span className="xfer-detail">{detail(j)}</span>
                </div>
                {(j.status === "running" || j.status === "queued") && (
                  <div className="xfer-bar">
                    <span style={{ width: `${pct(j)}%` }} />
                  </div>
                )}
              </div>
              {(j.status === "running" || j.status === "queued") && (
                <button className="icon-btn" title="Huỷ" onClick={() => cancelJob(j.key)}>
                  <Icon name="x" size={13} />
                </button>
              )}
              {(j.status === "error" || j.status === "cancelled") && (
                <button className="icon-btn" title="Chạy lại" onClick={() => retryJob(j.key)}>
                  <Icon name="refresh" size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
