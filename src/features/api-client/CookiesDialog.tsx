import { useEffect, useState } from "react";
import Icon from "../../ui/Icon";
import { http } from "./apiClient";

type Cookie = Awaited<ReturnType<typeof http.cookies>>[number];

/** Cookies a workspace has received (sent back automatically to the same site). */
export default function CookiesDialog({ wsId, wsName, onClose }: { wsId: string; wsName: string; onClose: () => void }) {
  const [list, setList] = useState<Cookie[] | null>(null);
  const [error, setError] = useState("");
  const load = () => http.cookies(wsId).then(setList, (e) => setError(String(e)));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsId]);
  const del = async (c: Cookie | null) => {
    await http.deleteCookie(wsId, c?.domain ?? "", c?.path ?? "", c?.name ?? null).catch((e) => setError(String(e)));
    load();
  };
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <h2>Cookie · {wsName}</h2>
        <p className="help">
          Cookie server gửi về (Set-Cookie) được lưu theo workspace và tự gửi lại cho đúng tên miền, giống trình duyệt. Tắt trong Biến & environment → Kết nối.
        </p>
        {error && <div className="alert small">{error}</div>}
        <div className="cookie-table-wrap">
          <table className="cookie-table">
            <thead>
              <tr>
                <th>Tên miền</th>
                <th>Tên</th>
                <th>Giá trị</th>
                <th>Hết hạn</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list?.map((c) => (
                <tr key={c.domain + c.path + c.name}>
                  <td>
                    {c.domain}
                    {c.path !== "/" && <span className="muted">{c.path}</span>}
                  </td>
                  <td className="mono">{c.name}</td>
                  <td className="mono cookie-value" title={c.value}>
                    {c.value}
                  </td>
                  <td className="muted">
                    {c.expires ? new Date(c.expires * 1000).toLocaleString("vi-VN") : "phiên"}
                    {c.httpOnly && " · HttpOnly"}
                    {c.secure && " · Secure"}
                  </td>
                  <td>
                    <button className="icon-btn" title="Xoá cookie này" onClick={() => del(c)}>
                      <Icon name="trash" size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {list?.length === 0 && <div className="side-empty">Chưa có cookie nào.</div>}
        </div>
        <div className="modal-actions">
          {!!list?.length && (
            <button className="danger" onClick={() => del(null)}>
              Xoá tất cả
            </button>
          )}
          <span className="spacer" />
          <button onClick={load}>Tải lại</button>
          <button className="primary" onClick={onClose}>
            Xong
          </button>
        </div>
      </div>
    </div>
  );
}
