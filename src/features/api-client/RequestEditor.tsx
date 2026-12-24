import { useState } from "react";
import { ApiRequest, BodyMode, METHODS, resolve } from "./apiClient";
import KvTable from "./KvTable";
import AuthEditor from "./AuthEditor";
import CodeEditor from "./CodeEditor";
import { ScriptsEditor } from "./ScriptsEditor";

interface Props {
  req: ApiRequest;
  vars: Map<string, string>;
  /** {{names}} used by the request that no variable defines. */
  missing: string[];
  running: boolean;
  onChange: (patch: Partial<ApiRequest>) => void;
  onSend: () => void;
  onCancel: () => void;
  onCopyCurl: () => void;
  onShowCode: () => void;
  /** A curl command pasted into the URL box: fill the request from it. */
  onPasteCurl: (cmd: string) => void;
}

type Section = "params" | "headers" | "body" | "auth" | "scripts" | "settings";

const BODY_MODES: { id: BodyMode; label: string }[] = [
  { id: "none", label: "Không" },
  { id: "json", label: "JSON" },
  { id: "text", label: "Text" },
  { id: "xml", label: "XML" },
  { id: "urlencoded", label: "x-www-form-urlencoded" },
  { id: "multipart", label: "form-data" },
];

const COMMON_HEADERS = [
  "Accept",
  "Accept-Language",
  "Authorization",
  "Cache-Control",
  "Content-Type",
  "Cookie",
  "Origin",
  "Referer",
  "User-Agent",
  "X-Api-Key",
  "X-Requested-With",
];

export default function RequestEditor({ req, vars, missing, running, onChange, onSend, onCancel, onCopyCurl, onShowCode, onPasteCurl }: Props) {
  const [section, setSection] = useState<Section>(req.bodyMode !== "none" ? "body" : "params");
  const [copied, setCopied] = useState(false);
  const count = (list: { enabled: boolean; key: string }[]) => list.filter((x) => x.enabled && x.key).length;

  const resolvedUrl = req.url.includes("{{") ? resolve(req.url, vars) : null;

  const formatJson = () => {
    try {
      onChange({ body: JSON.stringify(JSON.parse(req.body), null, 2) });
    } catch (e) {
      alert("JSON không hợp lệ: " + (e instanceof Error ? e.message : e));
    }
  };

  const tab = (id: Section, label: string, n?: number) => (
    <button className={"subtab" + (section === id ? " active" : "")} onClick={() => setSection(id)}>
      {label}
      {!!n && <span className="subtab-count">{n}</span>}
    </button>
  );

  return (
    <div
      className="req-editor"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          onSend();
        }
      }}
    >
      <div className="req-line">
        <select
          className={"req-method m-" + req.method.toLowerCase()}
          value={req.method}
          onChange={(e) => onChange({ method: e.target.value as ApiRequest["method"] })}
        >
          {METHODS.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <input
          className="req-url mono"
          value={req.url}
          autoFocus={!req.url}
          spellCheck={false}
          placeholder="{{baseUrl}}/api/users?page=1"
          onChange={(e) => onChange({ url: e.target.value })}
          onKeyDown={(e) => e.key === "Enter" && !e.ctrlKey && onSend()}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (/^\s*curl(\.exe)?\s/i.test(text)) {
              e.preventDefault();
              onPasteCurl(text);
            }
          }}
          title="Dán lệnh curl vào đây để điền cả request"
        />
        {running ? (
          <button className="danger" onClick={onCancel}>
            Huỷ
          </button>
        ) : (
          <button className="primary" onClick={onSend} title="Gửi (Enter / Ctrl+Enter)">
            Gửi
          </button>
        )}
        <button
          title="Copy dạng cURL"
          onClick={() => {
            onCopyCurl();
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? "✓" : "cURL"}
        </button>
        <button title="Xem code gọi request này (curl, fetch, Python, PowerShell…)" onClick={onShowCode}>
          {"</>"}
        </button>
      </div>
      {(resolvedUrl || missing.length > 0) && (
        <div className="req-resolved mono">
          {resolvedUrl && <span title="URL sau khi thay biến">→ {resolvedUrl}</span>}
          {missing.length > 0 && <span className="req-missing">Biến chưa định nghĩa: {missing.join(", ")}</span>}
        </div>
      )}

      <div className="subtabs">
        {tab("params", "Params", count(req.params))}
        {tab("headers", "Headers", count(req.headers))}
        {tab("body", "Body" + (req.bodyMode !== "none" ? " •" : ""))}
        {tab("auth", "Auth" + (req.auth.type !== "inherit" && req.auth.type !== "none" ? " •" : ""))}
        {tab("scripts", "Script", (req.preScript?.trim() ? 1 : 0) + (req.testScript?.trim() ? 1 : 0))}
        {tab("settings", "Tuỳ chọn")}
      </div>

      <div className="req-section">
        {section === "params" && (
          <KvTable rows={req.params} onChange={(params) => onChange({ params })} keyPlaceholder="Tham số" />
        )}
        {section === "headers" && (
          <>
            <KvTable rows={req.headers} onChange={(headers) => onChange({ headers })} keyPlaceholder="Header" datalist="common-headers" />
            <datalist id="common-headers">
              {COMMON_HEADERS.map((h) => (
                <option key={h} value={h} />
              ))}
            </datalist>
            <p className="help">Content-Type được tự thêm theo kiểu body. Header chung của workspace được gửi kèm.</p>
          </>
        )}
        {section === "body" && (
          <div className="req-body">
            <div className="body-modes">
              {BODY_MODES.map((m) => (
                <label key={m.id} className="check">
                  <input type="radio" checked={req.bodyMode === m.id} onChange={() => onChange({ bodyMode: m.id })} />
                  {m.label}
                </label>
              ))}
              {req.bodyMode === "json" && (
                <button className="body-format" onClick={formatJson}>
                  Format
                </button>
              )}
            </div>
            {(req.bodyMode === "json" || req.bodyMode === "text" || req.bodyMode === "xml") && (
              <CodeEditor
                className="body-text"
                lang={req.bodyMode === "json" ? "json" : req.bodyMode === "xml" ? "xml" : "text"}
                value={req.body}
                placeholder={req.bodyMode === "json" ? '{\n  "name": "{{userName}}"\n}' : ""}
                onChange={(body) => onChange({ body })}
              />
            )}
            {(req.bodyMode === "urlencoded" || req.bodyMode === "multipart") && (
              <KvTable rows={req.form} onChange={(form) => onChange({ form })} keyPlaceholder="Trường" files={req.bodyMode === "multipart"} />
            )}
            {req.bodyMode === "none" && <p className="help">Request không có body.</p>}
          </div>
        )}
        {section === "scripts" && (
          <ScriptsEditor pre={req.preScript ?? ""} test={req.testScript ?? ""} onChange={(p) => onChange(p)} />
        )}
        {section === "auth" && <AuthEditor auth={req.auth} onChange={(auth) => onChange({ auth })} />}
        {section === "settings" && (
          <div className="req-settings">
            <label className="field">
              <span>Timeout (ms, để trống = 120000)</span>
              <input
                type="number"
                min={0}
                value={req.timeoutMs ?? ""}
                onChange={(e) => onChange({ timeoutMs: e.target.value ? Number(e.target.value) : undefined })}
              />
            </label>
            <label className="check">
              <input type="checkbox" checked={req.followRedirects !== false} onChange={(e) => onChange({ followRedirects: e.target.checked })} />
              Tự theo redirect (3xx)
            </label>
            <label className="check">
              <input type="checkbox" checked={!!req.insecure} onChange={(e) => onChange({ insecure: e.target.checked })} />
              Bỏ qua lỗi chứng chỉ SSL (self-signed)
            </label>
          </div>
        )}
      </div>
    </div>
  );
}
