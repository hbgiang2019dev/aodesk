import { useState } from "react";
import CodeEditor from "./CodeEditor";

const SNIPPETS: { label: string; where: "pre" | "test"; code: string }[] = [
  { where: "test", label: "Status là 200", code: 'pm.test("Status 200", () => pm.response.to.have.status(200));' },
  { where: "test", label: "Trả về nhanh hơn 500 ms", code: 'pm.test("Nhanh hơn 500 ms", () => pm.expect(pm.response.responseTime).to.be.below(500));' },
  { where: "test", label: "Body là JSON có trường id", code: 'pm.test("Có id", () => pm.expect(pm.response.json()).to.have.property("id"));' },
  { where: "test", label: "Lưu token vào biến environment", code: 'const data = pm.response.json();\npm.environment.set("token", data.token);' },
  { where: "pre", label: "Đặt biến thời gian", code: 'pm.variables.set("now", new Date().toISOString());' },
  { where: "pre", label: "Thêm header", code: 'pm.request.headers.upsert({ key: "X-Request-Id", value: crypto.randomUUID() });' },
  { where: "pre", label: "Ghi log", code: 'console.log("Gửi tới", pm.request.url.toString());' },
];

/** Pre-request and test scripts (pm.* API, like Postman). */
export function ScriptsEditor({
  pre,
  test,
  onChange,
  scope = "request",
}: {
  pre: string;
  test: string;
  onChange: (p: { preScript?: string; testScript?: string }) => void;
  scope?: "request" | "workspace";
}) {
  const [tab, setTab] = useState<"pre" | "test">(pre.trim() && !test.trim() ? "pre" : "test");
  const value = tab === "pre" ? pre : test;
  const set = (v: string) => onChange(tab === "pre" ? { preScript: v } : { testScript: v });
  return (
    <div className="scripts-editor">
      <div className="scripts-head">
        <div className="segmented">
          <button className={tab === "pre" ? "active" : ""} onClick={() => setTab("pre")}>
            Trước khi gửi{pre.trim() ? " •" : ""}
          </button>
          <button className={tab === "test" ? "active" : ""} onClick={() => setTab("test")}>
            Sau khi nhận (test){test.trim() ? " •" : ""}
          </button>
        </div>
        <span className="spacer" />
        <select
          value=""
          onChange={(e) => {
            const s = SNIPPETS.find((x) => x.label === e.target.value);
            if (s) set((value.trim() ? value.replace(/\s*$/, "\n") : "") + s.code + "\n");
          }}
        >
          <option value="">+ Chèn mẫu…</option>
          {SNIPPETS.filter((s) => s.where === tab).map((s) => (
            <option key={s.label}>{s.label}</option>
          ))}
        </select>
      </div>
      <CodeEditor
        className="script-code"
        lang="js"
        value={value}
        onChange={set}
        placeholder={
          tab === "pre"
            ? "// Chạy trước khi gửi" + (scope === "workspace" ? " mọi request của workspace" : "") + '\npm.environment.set("ts", Date.now());'
            : '// Chạy sau khi nhận response\npm.test("Status 200", () => pm.response.to.have.status(200));'
        }
      />
      <p className="help">
        Viết JavaScript với API <code>pm</code> giống Postman: <code>pm.environment.get/set</code>, <code>pm.collectionVariables</code>,{" "}
        <code>pm.variables</code>, <code>pm.request</code>, <code>pm.response.json()</code>, <code>pm.test</code>, <code>pm.expect</code>,{" "}
        <code>console.log</code>. Kết quả xem ở tab Test của response.
        {scope === "workspace" ? " Script của workspace chạy trước script của từng request." : ""}
      </p>
    </div>
  );
}
