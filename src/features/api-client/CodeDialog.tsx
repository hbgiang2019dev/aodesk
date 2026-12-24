import { useMemo, useState } from "react";
import CodeEditor from "./CodeEditor";
import { ApiRequest, prepare, Workspace } from "./apiClient";
import { CODE_LANGS, CodeLang, generateCode } from "./codegen";

const LANG_KEY = "aodesk.api.codeLang";

/** The request as code in another tool or language (like Postman's "Code snippet"). */
export default function CodeDialog({ req, ws, onClose }: { req: ApiRequest; ws: Workspace; onClose: () => void }) {
  const [lang, setLang] = useState<CodeLang>(() => (localStorage.getItem(LANG_KEY) as CodeLang) || "curl");
  const [keepVars, setKeepVars] = useState(false);
  const [copied, setCopied] = useState(false);
  const code = useMemo(() => {
    // Keeping {{variables}}: resolve against a workspace without any, so they stay as written.
    const w = keepVars ? { ...ws, vars: [], envs: [], activeEnv: null } : ws;
    return generateCode(prepare(req, w as Workspace), lang);
  }, [req, ws, lang, keepVars]);
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide code-dialog" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <h2>Code · {req.name}</h2>
        <div className="toolbar">
          <select
            value={lang}
            onChange={(e) => {
              setLang(e.target.value as CodeLang);
              localStorage.setItem(LANG_KEY, e.target.value);
            }}
          >
            {CODE_LANGS.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" checked={keepVars} onChange={(e) => setKeepVars(e.target.checked)} />
            Giữ nguyên {"{{biến}}"} (không thay giá trị, tránh lộ token)
          </label>
        </div>
        <CodeEditor className="code-out" lang={lang.startsWith("curl") ? "text" : "js"} value={code} onChange={() => {}} readOnly />
        <div className="modal-actions">
          <span className="spacer" />
          <button
            onClick={() => {
              navigator.clipboard.writeText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
          >
            {copied ? "✓ Đã copy" : "Copy"}
          </button>
          <button className="primary" onClick={onClose}>
            Xong
          </button>
        </div>
      </div>
    </div>
  );
}
