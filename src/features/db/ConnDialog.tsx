import { FormEvent, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, SessionConfig } from "../../lib/api";
import { db, DbConn, DbKind, KINDS } from "./dbApi";
import DbLogo, { DbFlavor } from "./DbLogo";

/** Types offered in the list (MariaDB uses the MySQL driver). */
const TYPES: { id: DbFlavor; kind: DbKind; label: string; group: string }[] = [
  { id: "mysql", kind: "mysql", label: "MySQL", group: "SQL" },
  { id: "mariadb", kind: "mysql", label: "MariaDB", group: "SQL" },
  { id: "postgres", kind: "postgres", label: "PostgreSQL", group: "SQL" },
  { id: "oracle", kind: "oracle", label: "Oracle", group: "SQL" },
  { id: "sqlite", kind: "sqlite", label: "SQLite", group: "SQL" },
  { id: "redis", kind: "redis", label: "Redis", group: "NoSQL" },
];
export const flavorOf = (c: DbConn): DbFlavor => (c.kind === "mysql" && c.flavor === "mariadb" ? "mariadb" : c.kind);

/** New / edit database connection. */
export default function ConnDialog({ initial, onSave, onCancel }: { initial: DbConn; onSave: (c: DbConn) => void; onCancel: () => void }) {
  const [c, setC] = useState<DbConn>(initial);
  const [sessions, setSessions] = useState<SessionConfig[]>([]);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  useEffect(() => {
    api.listSessions().then((l) => setSessions(l.filter((s) => (s.protocol ?? "ssh") === "ssh"))).catch(() => {});
  }, []);
  const set = (p: Partial<DbConn>) => (setC((o) => ({ ...o, ...p })), setTest(null));
  const switchKind = (k: DbKind, flavor: DbFlavor) => {
    const def = KINDS.find((x) => x.id === k)!.port;
    const oldDef = KINDS.find((x) => x.id === c.kind)!.port;
    set({ kind: k, flavor: flavor === "mariadb" ? "mariadb" : null, port: !c.port || c.port === oldDef ? def : c.port, sshSession: k === "sqlite" ? null : c.sshSession });
  };
  const flavor = flavorOf(c);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave({ ...c, name: c.name.trim() || (c.kind === "sqlite" ? c.database.split(/[\\/]/).pop() || "SQLite" : `${c.user || "?"}@${c.host || "localhost"}`) });
  };
  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      if (c.kind === "redis") {
        const tmp = { ...c, id: "test-" + c.id };
        const v = await db.redisOpen(tmp);
        await db.redisClose(tmp.id);
        setTest({ ok: true, text: "Kết nối được · " + v });
      } else setTest({ ok: true, text: "Kết nối được · " + (await db.test(c)) });
    } catch (e) {
      setTest({ ok: false, text: String(e) });
    } finally {
      setTesting(false);
    }
  };
  const sqlite = c.kind === "sqlite";
  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <form className="modal db-conn-modal" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{initial.name ? "Sửa kết nối" : "Kết nối cơ sở dữ liệu mới"}</h2>
        <div className="db-conn-body">
          <aside className="db-type-list">
            {["SQL", "NoSQL"].map((g) => (
              <div key={g}>
                <div className="db-type-group">{g}</div>
                {TYPES.filter((t) => t.group === g).map((t) => (
                  <button key={t.id} type="button" className={"db-type" + (flavor === t.id ? " active" : "")} onClick={() => switchKind(t.kind, t.id)}>
                    <DbLogo kind={t.id} />
                    {t.label}
                  </button>
                ))}
              </div>
            ))}
          </aside>
          <div className="db-conn-form">
            <div className="db-conn-title">
              <DbLogo kind={flavor} size={26} />
              <b>{TYPES.find((t) => t.id === flavor)?.label}</b>
            </div>
        <label className="field">
          <span>Tên</span>
          <input value={c.name} onChange={(e) => set({ name: e.target.value })} placeholder="Để trống: tự đặt" autoFocus />
        </label>
        {sqlite ? (
          <label className="field">
            <span>File SQLite</span>
            <div className="row">
              <input className="grow" value={c.database} onChange={(e) => set({ database: e.target.value })} placeholder="D:\\data\\app.db" required />
              <button
                type="button"
                onClick={async () => {
                  const p = await open({ title: "Chọn file SQLite", filters: [{ name: "SQLite", extensions: ["db", "sqlite", "sqlite3", "db3"] }, { name: "Tất cả", extensions: ["*"] }] });
                  if (typeof p === "string") set({ database: p });
                }}
              >
                Chọn…
              </button>
            </div>
          </label>
        ) : (
          <>
            <div className="row">
              <label className="field grow">
                <span>Host</span>
                <input value={c.host} onChange={(e) => set({ host: e.target.value })} placeholder={c.sshSession ? "127.0.0.1 (nhìn từ server SSH)" : "localhost"} />
              </label>
              <label className="field" style={{ width: 100 }}>
                <span>Cổng</span>
                <input type="number" value={c.port || ""} onChange={(e) => set({ port: Number(e.target.value) || 0 })} />
              </label>
            </div>
            <div className="row">
              <label className="field grow">
                <span>User</span>
                <input value={c.user} onChange={(e) => set({ user: e.target.value })} placeholder={c.kind === "mysql" ? "root" : c.kind === "redis" ? "để trống nếu không dùng ACL" : c.kind === "oracle" ? "system / tên schema" : "postgres"} />
              </label>
              <label className="field grow">
                <span>Mật khẩu</span>
                <input type="password" value={c.password ?? ""} onChange={(e) => set({ password: e.target.value })} placeholder="Lưu mã hoá (DPAPI)" />
              </label>
            </div>
            {c.kind === "oracle" ? (
              <>
                <div className="row">
                  <label className="field grow">
                    <span>{c.oracleSid ? "SID" : "Service name"}</span>
                    <input value={c.database} onChange={(e) => set({ database: e.target.value })} placeholder={c.oracleSid ? "ORCL" : "ORCLPDB1 / XEPDB1"} required />
                  </label>
                  <label className="field">
                    <span>Kiểu</span>
                    <select value={c.oracleSid ? "sid" : "service"} onChange={(e) => set({ oracleSid: e.target.value === "sid" })}>
                      <option value="service">Service name</option>
                      <option value="sid">SID</option>
                    </select>
                  </label>
                </div>
                <label className="field">
                  <span>Thư mục Oracle Instant Client</span>
                  <div className="row">
                    <input className="grow" value={c.oracleClient ?? ""} onChange={(e) => set({ oracleClient: e.target.value })} placeholder="Để trống: tự tìm (C:\oracle\instantclient_*, PATH)" />
                    <button
                      type="button"
                      onClick={async () => {
                        const p = await open({ directory: true, title: "Thư mục Instant Client (có oci.dll)" });
                        if (typeof p === "string") set({ oracleClient: p });
                      }}
                    >
                      Chọn…
                    </button>
                  </div>
                  <small className="muted">
                    Cần Oracle Instant Client 64-bit (gói Basic) trên máy này. Ô Service name cũng nhận chuỗi đầy đủ, vd <code>host:1521/svc</code> hoặc{" "}
                    <code>(DESCRIPTION=…)</code>. Chỉ áp dụng cho kết nối Oracle đầu tiên trong mỗi lần mở app.
                  </small>
                </label>
              </>
            ) : (
            <div className="row">
              <label className="field grow">
                <span>{c.kind === "redis" ? "Database (số)" : "Database mặc định"}</span>
                <input value={c.database} onChange={(e) => set({ database: e.target.value })} placeholder={c.kind === "redis" ? "0" : c.kind === "postgres" ? "postgres" : "Để trống: xem tất cả"} />
              </label>
              {c.kind !== "redis" && <label className="field">
                <span>SSL</span>
                <select value={c.ssl ?? "prefer"} onChange={(e) => set({ ssl: e.target.value })}>
                  <option value="prefer">Dùng nếu có</option>
                  <option value="require">Bắt buộc</option>
                  <option value="disable">Tắt</option>
                </select>
              </label>}
            </div>
            )}
            <label className="field">
              <span>Đi qua SSH (như SSH tunnel của Navicat)</span>
              <select value={c.sshSession ?? ""} onChange={(e) => set({ sshSession: e.target.value || null })}>
                <option value="">Kết nối thẳng</option>
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.username}@{s.host})
                  </option>
                ))}
              </select>
              {c.sshSession && <small className="muted">Host / cổng ở trên là địa chỉ database nhìn từ server SSH. Session cần lưu sẵn mật khẩu hoặc key.</small>}
            </label>
          </>
        )}
        {test && <div className={test.ok ? "ok-msg" : "alert small"}>{test.text}</div>}
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" onClick={runTest} disabled={testing}>
            {testing ? "Đang thử…" : "Thử kết nối"}
          </button>
          <span className="spacer" />
          <button type="button" onClick={onCancel}>
            Huỷ
          </button>
          <button className="primary" type="submit">
            Lưu
          </button>
        </div>
      </form>
    </div>
  );
}
