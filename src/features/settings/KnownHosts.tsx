import { useEffect, useState } from "react";
import { api, KnownHost } from "../../lib/api";
import { confirmDialog } from "../../ui/Confirm";
import { ask } from "../../ui/Prompt";
import { checkPassword, LOCK_NOW, setIdleMinutes, setLock, useLockConfig } from "../../lib/appLock";

/** Settings card: where secrets are kept, and the SSH host keys accepted so far. */
export default function SecurityCard() {
  const [hosts, setHosts] = useState<KnownHost[] | null>(null);
  const [open, setOpen] = useState(false);
  const reload = () => api.knownHosts().then(setHosts, () => setHosts([]));
  useEffect(() => {
    reload();
  }, []);
  return (
    <section className="card">
      <h3>Bảo mật</h3>
      <p className="help">
        Mật khẩu, passphrase và token được mã hoá bằng Windows (DPAPI, cơ chế mà Credential Manager dùng): chỉ tài
        khoản Windows này trên máy này giải mã được. File cấu hình bị chép sang máy khác sẽ không lộ mật khẩu (bạn sẽ
        phải nhập lại). Dùng Xuất cấu hình nếu muốn mang mật khẩu sang máy khác.
      </p>
      <p className="help">
        Lần đầu kết nối tới một server, AoDesk hỏi bạn có tin host key của nó không, và cảnh báo nếu key đó thay đổi
        về sau. Các key trong ~/.ssh/known_hosts của OpenSSH được tin sẵn.
      </p>
      <MasterPassword />
      <button onClick={() => setOpen((o) => !o)}>
        {open ? "Ẩn" : "Xem"} host key đã tin ({hosts?.length ?? "…"})
      </button>
      {open && hosts && (
        <div className="cookie-table-wrap" style={{ marginTop: 8 }}>
          <table className="cookie-table">
            <thead>
              <tr>
                <th>Server</th>
                <th>Loại</th>
                <th>Vân tay</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {hosts.length === 0 && (
                <tr>
                  <td colSpan={4} className="muted">
                    Chưa có
                  </td>
                </tr>
              )}
              {hosts.map((h) => (
                <tr key={h.host + h.keyType}>
                  <td className="mono">{h.host}</td>
                  <td className="mono">{h.keyType}</td>
                  <td className="mono cookie-value" title={h.fingerprint}>
                    {h.fingerprint}
                  </td>
                  <td>
                    <button
                      className="small"
                      onClick={async () => {
                        if (
                          await confirmDialog({
                            title: "Quên host key này?",
                            message: `Lần kết nối sau tới ${h.host}, AoDesk sẽ hỏi lại.`,
                            danger: true,
                            okText: "Quên",
                          })
                        ) {
                          await api.knownHostRemove(h.host, h.keyType);
                          reload();
                        }
                      }}
                    >
                      Quên
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function MasterPassword() {
  const lock = useLockConfig();
  const [msg, setMsg] = useState("");
  const askNew = async () => {
    const a = await ask({ title: "Đặt mật khẩu chính", label: "Mật khẩu mới (ít nhất 4 ký tự)", password: true, okText: "Tiếp" });
    if (!a) return null;
    if (a.length < 4) return setMsg("Mật khẩu quá ngắn"), null;
    const b = await ask({ title: "Đặt mật khẩu chính", label: "Nhập lại mật khẩu", password: true, okText: "Đặt" });
    if (b !== a) return setMsg("Hai lần nhập không khớp"), null;
    return a;
  };
  const verify = async () => {
    if (!lock) return true;
    const cur = await ask({ title: "Mật khẩu chính hiện tại", label: "Nhập mật khẩu hiện tại", password: true, okText: "OK" });
    if (cur === null || cur === undefined) return false;
    if (!(await checkPassword(lock, cur))) return setMsg("Sai mật khẩu hiện tại"), false;
    return true;
  };
  return (
    <div className="master-pw">
      <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <b>Mật khẩu chính:</b>
        {lock ? <span className="muted">đang bật</span> : <span className="muted">tắt</span>}
        <span className="spacer" />
        <button
          onClick={async () => {
            setMsg("");
            if (!(await verify())) return;
            const pw = await askNew();
            if (pw) {
              await setLock(pw, lock?.idleMinutes ?? 15);
              setMsg("Đã đặt mật khẩu chính");
            }
          }}
        >
          {lock ? "Đổi mật khẩu" : "Đặt mật khẩu chính…"}
        </button>
        {lock && (
          <>
            <button onClick={() => window.dispatchEvent(new CustomEvent(LOCK_NOW))}>Khoá ngay</button>
            <button
              className="danger"
              onClick={async () => {
                setMsg("");
                if (!(await verify())) return;
                await setLock(null);
                setMsg("Đã tắt mật khẩu chính");
              }}
            >
              Tắt
            </button>
          </>
        )}
      </div>
      {lock && (
        <label className="check">
          Tự khoá khi không dùng
          <select value={lock.idleMinutes} onChange={(e) => setIdleMinutes(Number(e.target.value))} style={{ width: "auto" }}>
            <option value={0}>không tự khoá</option>
            {[5, 15, 30, 60, 240].map((m) => (
              <option key={m} value={m}>
                sau {m >= 60 ? m / 60 + " giờ" : m + " phút"}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="help">
        Hỏi mật khẩu khi mở AoDesk và sau thời gian không dùng (tunnel vẫn chạy). Bấm biểu tượng ổ khoá ở thanh bên để khoá ngay.
      </p>
      {msg && <div className="ok-msg">{msg}</div>}
    </div>
  );
}
