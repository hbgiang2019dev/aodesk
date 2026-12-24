import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, HostKeyAsk } from "../../lib/api";

/** Asks the user to trust an SSH server's host key (first connection, or the key changed). */
export default function HostKeyPrompt() {
  const [queue, setQueue] = useState<HostKeyAsk[]>([]);
  useEffect(() => {
    const un = listen<HostKeyAsk>("hostkey-ask", (e) => setQueue((q) => [...q, e.payload]));
    return () => {
      un.then((f) => f());
    };
  }, []);
  const ask = queue[0];
  if (!ask) return null;
  const answer = (accept: boolean) => {
    api.hostkeyAnswer(ask.id, accept);
    setQueue((q) => q.slice(1));
  };
  const changed = !!ask.oldFingerprint;
  const where = ask.port === 22 ? ask.host : `${ask.host}:${ask.port}`;
  return (
    <div className="modal-backdrop confirm-backdrop">
      <div className={"modal small hostkey" + (changed ? " changed" : "")} role="alertdialog">
        <h2>{changed ? "⚠ Host key của server đã thay đổi" : "Kết nối lần đầu tới server"}</h2>
        {changed ? (
          <p className="confirm-msg">
            Key mà <b>{where}</b> gửi khác với key đã chấp nhận trước đây. Có thể server vừa được cài lại hoặc đổi key,
            nhưng cũng có thể có người đang chặn kết nối để lấy mật khẩu. Chỉ chấp nhận khi bạn biết chắc lý do.
          </p>
        ) : (
          <p className="confirm-msg">
            AoDesk chưa từng thấy <b>{where}</b>. Hãy so mã vân tay dưới đây với server (lệnh{" "}
            <code>ssh-keygen -lf /etc/ssh/ssh_host_{ask.keyType.replace(/^ssh-|-.*$/g, "") || "ed25519"}_key.pub</code>) trước khi tin.
          </p>
        )}
        <div className="hostkey-fp">
          <div>
            <span className="muted">{changed ? "Key mới" : "Loại key"}</span>
            <span className="mono">{ask.keyType}</span>
          </div>
          <div>
            <span className="muted">Vân tay</span>
            <span className="mono">{ask.fingerprint}</span>
          </div>
          {changed && (
            <div>
              <span className="muted">Key cũ</span>
              <span className="mono">{ask.oldFingerprint}</span>
            </div>
          )}
        </div>
        {queue.length > 1 && <p className="help">Còn {queue.length - 1} server khác đang chờ xác nhận.</p>}
        <div className="modal-actions">
          <button type="button" className={changed ? "" : ""} onClick={() => answer(false)} autoFocus={changed}>
            Không kết nối
          </button>
          <button type="button" className={changed ? "danger-solid" : "primary"} onClick={() => answer(true)} autoFocus={!changed}>
            {changed ? "Vẫn tin key mới" : "Tin và kết nối"}
          </button>
        </div>
      </div>
    </div>
  );
}
