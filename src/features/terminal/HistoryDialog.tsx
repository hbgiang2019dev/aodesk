import { useEffect, useMemo, useRef, useState } from "react";
import { clearHistory, getHistory, removeHistory } from "./history";

/** Command history of the focused tab's session: filter, Enter = run, Shift+Enter = paste only. */
export default function HistoryDialog({ hkey, title, onPick, onClose }: { hkey: string; title: string; onPick: (cmd: string, run: boolean) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [list, setList] = useState(() => getHistory(hkey));
  const listRef = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return list.filter((c) => words.every((w) => c.toLowerCase().includes(w))).slice(0, 300);
  }, [q, list]);
  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }, [sel]);
  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={onClose}>
      <div className="palette history-dlg" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="palette-input"
          value={q}
          placeholder={`Lịch sử lệnh · ${title} (${list.length})  ·  Enter: chạy · Shift+Enter: chỉ dán`}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") (e.preventDefault(), setSel((s) => Math.min(shown.length - 1, s + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setSel((s) => Math.max(0, s - 1)));
            else if (e.key === "Enter" && shown[sel]) onPick(shown[sel], !e.shiftKey);
            else if (e.key === "Delete" && e.shiftKey && shown[sel]) {
              removeHistory(hkey, shown[sel]);
              setList(getHistory(hkey));
            }
          }}
        />
        <div className="palette-list" ref={listRef}>
          {shown.map((c, i) => (
            <div key={c} className={"palette-item mono" + (i === sel ? " selected" : "")} onMouseEnter={() => setSel(i)} onClick={() => onPick(c, false)} onDoubleClick={() => onPick(c, true)}>
              {c}
            </div>
          ))}
          {shown.length === 0 && <div className="side-empty">{list.length ? "Không khớp." : "Chưa có lệnh nào được ghi lại cho session này."}</div>}
        </div>
        <div className="palette-foot muted small">
          Shift+Del: xoá dòng ·{" "}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              clearHistory(hkey);
              setList([]);
            }}
          >
            Xoá hết lịch sử session này
          </a>
        </div>
      </div>
    </div>
  );
}
