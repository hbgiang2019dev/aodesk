import { useState } from "react";
import Icon from "../../ui/Icon";
import { confirmDialog } from "../../ui/Confirm";
import type { Snippet } from "../../lib/settings";

interface Props {
  snippets: Snippet[];
  onChange: (snippets: Snippet[]) => void;
  onSend: (s: Snippet) => void;
  onClose: () => void;
}

/** Saved commands: add, edit, reorder, delete, send. Changes are saved as you type. */
export default function SnippetsDialog({ snippets, onChange, onSend, onClose }: Props) {
  const [sel, setSel] = useState<string | null>(snippets[0]?.id ?? null);
  const cur = snippets.find((s) => s.id === sel);
  const patch = (id: string, p: Partial<Snippet>) => onChange(snippets.map((s) => (s.id === id ? { ...s, ...p } : s)));

  const add = () => {
    const s: Snippet = { id: crypto.randomUUID(), name: "Snippet mới", command: "", run: true };
    onChange([...snippets, s]);
    setSel(s.id);
  };
  const remove = async (s: Snippet) => {
    if (!(await confirmDialog({ title: `Xoá snippet "${s.name}"?`, danger: true, okText: "Xoá" }))) return;
    const rest = snippets.filter((x) => x.id !== s.id);
    onChange(rest);
    setSel(rest[0]?.id ?? null);
  };
  const move = (s: Snippet, d: number) => {
    const i = snippets.indexOf(s);
    const j = i + d;
    if (j < 0 || j >= snippets.length) return;
    const next = [...snippets];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide snippets-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Snippets</h2>
        <p className="help">
          Lệnh lưu sẵn để gửi nhanh vào terminal bằng nút <Icon name="code" size={12} /> trên thanh công cụ. Khi đang bật
          gửi lệnh chung, snippet được gửi tới mọi tab tham gia.
        </p>
        <div className="snippets-body">
          <div className="snippets-list">
            {snippets.map((s) => (
              <div key={s.id} className={"ws-nav-item" + (s.id === sel ? " active" : "")} onClick={() => setSel(s.id)}>
                {s.name || <span className="muted">(chưa đặt tên)</span>}
              </div>
            ))}
            <button onClick={add}>
              <Icon name="plus" size={14} /> Thêm
            </button>
          </div>
          {cur ? (
            <div className="snippets-edit form">
              <label>
                Tên
                <input value={cur.name} onChange={(e) => patch(cur.id, { name: e.target.value })} autoFocus />
              </label>
              <label>
                Lệnh (mỗi dòng một lệnh; dòng <code>#delay 2</code> để chờ 2 giây)
                <textarea
                  className="mono"
                  rows={7}
                  spellCheck={false}
                  value={cur.command}
                  placeholder={"vd:\n./stop_user\n#delay 2\n./run_user"}
                  onChange={(e) => patch(cur.id, { command: e.target.value })}
                />
              </label>
              <label className="check">
                Chờ giữa mỗi dòng lệnh
                <input
                  type="number"
                  min={0}
                  max={600}
                  step={0.5}
                  style={{ width: 70 }}
                  value={cur.lineDelay ?? 0}
                  onChange={(e) => patch(cur.id, { lineDelay: Math.max(0, Number(e.target.value) || 0) })}
                />
                giây <span className="muted">(0 = gửi liền; dòng #delay chờ thêm theo ý bạn)</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={cur.run} onChange={(e) => patch(cur.id, { run: e.target.checked })} />
                Nhấn Enter sau khi gửi (chạy luôn)
              </label>
              <div className="row">
                <button className="primary" disabled={!cur.command} onClick={() => onSend(cur)}>
                  <Icon name="send" size={14} /> Gửi ngay
                </button>
                <button className="icon-btn" title="Lên" onClick={() => move(cur, -1)}>
                  <Icon name="arrowUp" size={14} />
                </button>
                <button className="icon-btn" title="Xuống" onClick={() => move(cur, 1)}>
                  <Icon name="arrowUp" size={14} style={{ transform: "rotate(180deg)" }} />
                </button>
                <span className="spacer" />
                <button className="danger" onClick={() => remove(cur)}>
                  <Icon name="trash" size={14} /> Xoá
                </button>
              </div>
            </div>
          ) : (
            <div className="snippets-edit side-empty">Bấm "Thêm" để tạo snippet đầu tiên.</div>
          )}
        </div>
        <div className="modal-actions">
          <button onClick={onClose}>Đóng</button>
        </div>
      </div>
    </div>
  );
}
