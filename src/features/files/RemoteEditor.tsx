import { useEffect, useRef, useState } from "react";
import { confirmDialog } from "../../ui/Confirm";
import { api } from "../../lib/api";

interface Props {
  tabId: string;
  path: string;
  onClose: () => void;
  /** Called after a successful save (to refresh the listing). */
  onSaved: () => void;
}

/** Simple editor for a remote text file, saved straight back over SFTP. */
export default function RemoteEditor({ tabId, path, onClose, onSaved }: Props) {
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Đang tải…");
  const [wrap, setWrap] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const dirty = text !== null && text !== saved;
  const name = path.split("/").pop();

  useEffect(() => {
    api
      .sftpReadText(tabId, path)
      .then((f) => {
        setText(f.text);
        setSaved(f.text);
        setStatus("");
        requestAnimationFrame(() => ref.current?.focus());
      })
      .catch((e) => {
        setError(String(e));
        setStatus("");
      });
  }, [tabId, path]);

  async function save() {
    if (text === null) return;
    setStatus("Đang lưu…");
    setError("");
    try {
      await api.sftpWriteText(tabId, path, text);
      setSaved(text);
      setStatus("Đã lưu " + new Date().toLocaleTimeString());
      onSaved();
    } catch (e) {
      setError(String(e));
      setStatus("");
    }
  }

  async function close() {
    if (dirty && !(await confirmDialog({ title: `"${name}" chưa lưu`, message: "Đóng và bỏ các thay đổi?", okText: "Bỏ thay đổi", danger: true })))
      return;
    onClose();
  }

  const lines = text === null ? 0 : text.split("\n").length;
  const crlf = text?.includes("\r\n");

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div
        className="modal editor-modal"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            close();
          }
        }}
      >
        <div className="editor-head">
          <span className="editor-title mono" title={path}>
            {dirty ? "● " : ""}
            {path}
          </span>
          <span className="spacer" />
          <label className="check">
            <input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.target.checked)} />
            Xuống dòng
          </label>
          <button className="primary" disabled={!dirty} onClick={save} title="Ctrl+S">
            Lưu
          </button>
          <button onClick={close} title="Esc">
            Đóng
          </button>
        </div>
        {error && <div className="alert small">{error}</div>}
        {text !== null && (
          <textarea
            ref={ref}
            className="editor-text mono"
            spellCheck={false}
            wrap={wrap ? "soft" : "off"}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Tab" && !e.ctrlKey) {
                e.preventDefault();
                const t = e.currentTarget;
                const { selectionStart: s, selectionEnd: end } = t;
                const next = t.value.slice(0, s) + "\t" + t.value.slice(end);
                setText(next);
                requestAnimationFrame(() => t.setSelectionRange(s + 1, s + 1));
              }
            }}
          />
        )}
        <div className="editor-foot muted">
          {status || (text !== null ? `${lines} dòng · ${crlf ? "CRLF" : "LF"} · UTF-8 · Ctrl+S để lưu` : "")}
        </div>
      </div>
    </div>
  );
}
