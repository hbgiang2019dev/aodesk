import { useEffect, useState } from "react";
import SecurityCard from "./KnownHosts";
import SyncCard from "./SyncCard";
import SshKeysCard from "./SshKeysCard";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { DEFAULT_UPDATE_URL, getSettings, saveSettings, useSettings } from "../../lib/settings";
import { FONT_CHOICES, TERM_THEMES, termTheme } from "../terminal/termThemes";
import { api } from "../../lib/api";
import { getVersion } from "@tauri-apps/api/app";
import { Logo } from "../../ui/Icon";
import { checkForUpdate, installUpdate, useUpdate } from "../../lib/updates";
import { formatSize as formatBytes } from "../../lib/files";
import { setConfirmSkipped, skippedConfirms } from "../../ui/Confirm";

export default function SettingsPage() {
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [reconnect, setReconnect] = useState(getSettings().reconnectSeconds);
  const [dbl, setDbl] = useState(getSettings().sftpDoubleClick);
  const [restoreTabs, setRestoreTabs] = useState(getSettings().restoreTabs);
  const [askSftpDelete, setAskSftpDelete] = useState(!skippedConfirms().includes("sftpDelete"));
  const [askLocalDelete, setAskLocalDelete] = useState(!skippedConfirms().includes("localDelete"));

  const s = useSettings();
  const [shells, setShells] = useState([{ id: "powershell.exe", label: "PowerShell" }, { id: "cmd.exe", label: "CMD" }]);
  useEffect(() => {
    api.listShells().then((l) => l.length && setShells(l)).catch(() => {});
  }, []);
  const preview = termTheme(s.termTheme);
  const [version, setVersion] = useState("");
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);
  const upd = useUpdate();

  useEffect(() => {
    isEnabled().then(setAutostart).catch((e) => setError(String(e)));
  }, []);

  async function toggle(on: boolean) {
    setError("");
    try {
      await (on ? enable() : disable());
      setAutostart(await isEnabled());
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="page">
      <header className="page-header">
        <h1>Cài đặt</h1>
      </header>

      <section className="card about">
        <div className="about-head">
          <Logo size={44} />
          <div>
            <h3>AoDesk</h3>
            <div className="muted">Phiên bản {version || "…"} · SSH, SFTP, tunnel và API client</div>
          </div>
          <span className="spacer" />
          {upd.kind === "available" ? (
            <button className="primary" onClick={installUpdate}>
              Cập nhật lên {upd.info.version}
            </button>
          ) : (
            <button onClick={() => checkForUpdate()} disabled={upd.kind === "checking" || upd.kind === "installing"}>
              {upd.kind === "checking" ? "Đang kiểm tra…" : "Kiểm tra cập nhật"}
            </button>
          )}
        </div>
        {upd.kind === "latest" && <div className="ok-msg">Đang dùng bản mới nhất.</div>}
        {upd.kind === "available" && (
          <div className="update-box">
            <b>Có bản mới {upd.info.version}</b> (đang dùng {upd.info.current})
            {upd.info.notes && <pre className="update-notes">{upd.info.notes}</pre>}
          </div>
        )}
        {upd.kind === "installing" && (
          <div className="update-box">
            Đang tải bản cập nhật… {formatBytes(upd.downloaded)}
            {upd.total ? ` / ${formatBytes(upd.total)}` : ""}. App sẽ tự cài và khởi động lại.
            {upd.total ? <progress value={upd.downloaded} max={upd.total} /> : null}
          </div>
        )}
        {upd.kind === "error" && <div className="alert small">{upd.message}</div>}
        <label className="field">
          <span>Địa chỉ kiểm tra cập nhật (file latest.json; https, hoặc http trong mạng nội bộ · để trống: bản chính thức trên GitHub)</span>
          <input
            value={s.updateUrl}
            placeholder={DEFAULT_UPDATE_URL}
            onChange={(e) => saveSettings({ updateUrl: e.target.value })}
          />
        </label>
        <label className="check">
          <input type="checkbox" checked={s.updateAutoCheck} onChange={(e) => saveSettings({ updateAutoCheck: e.target.checked })} />
          Tự kiểm tra bản mới khi mở app
        </label>
        <p className="help">
          Bản cập nhật được kiểm tra chữ ký trước khi cài, nên chỉ cài được bản do chính bạn build và ký.
        </p>
      </section>

      <section className="card">
        <h3>Giao diện</h3>
        <div className="theme-picker" role="radiogroup">
          {(
            [
              ["system", "Theo Windows", "Tự đổi sáng / tối theo cài đặt của Windows"],
              ["light", "Sáng", "Nền trắng, dễ đọc ở nơi nhiều ánh sáng"],
              ["dark", "Tối", "Dịu mắt khi làm việc lâu, ban đêm"],
            ] as const
          ).map(([id, label, hint]) => (
            <button
              key={id}
              role="radio"
              aria-checked={s.theme === id}
              className={"theme-option" + (s.theme === id ? " active" : "")}
              onClick={() => saveSettings({ theme: id })}
              title={hint}
            >
              <span className={"theme-swatch " + id}>
                <i className="sw-nav" />
                <i className="sw-body">
                  <b />
                  <b />
                  <b className="sw-accent" />
                </i>
              </span>
              <span>{label}</span>
            </button>
          ))}
        </div>
        <p className="help">Theme terminal "Theo giao diện app" (trong phần Terminal bên dưới) cũng đổi theo.</p>
      </section>

      <SecurityCard />
      <SshKeysCard />
      <SyncCard />

      <section className="card">
        <label className="check">
          <input
            type="checkbox"
            disabled={autostart === null}
            checked={!!autostart}
            onChange={(e) => toggle(e.target.checked)}
          />
          Khởi động AoDesk cùng hệ điều hành
        </label>
        <p className="help">
          Khi bật, AoDesk chạy ẩn dưới khay hệ thống lúc đăng nhập và tự chạy các tunnel được đánh dấu "auto".
        </p>
      </section>

      <section className="card">
        <label className="check">
          Tự kết nối lại session SSH bị mất kết nối sau
          <input
            type="number"
            min={0}
            max={3600}
            style={{ width: 80 }}
            value={reconnect}
            onChange={(e) => {
              const v = Math.max(0, Math.min(3600, Math.round(Number(e.target.value) || 0)));
              setReconnect(v);
              saveSettings({ reconnectSeconds: v });
            }}
          />
          giây
        </label>
        <p className="help">
          Đặt 0 để tắt. Tab được kết nối lại ngay tại chỗ (giữ nguyên bố cục) và quay về thư mục đang đứng trên
          server. Không tự kết nối lại khi bạn gõ exit hoặc khi sai mật khẩu.
        </p>
      </section>

      <section className="card">
        <label className="check">
          <input
            type="checkbox"
            checked={restoreTabs}
            onChange={(e) => {
              setRestoreTabs(e.target.checked);
              saveSettings({ restoreTabs: e.target.checked });
            }}
          />
          Mở lại các tab và bố cục chia màn hình của lần trước khi khởi động
        </label>
        <p className="help">
          Tab SSH tự kết nối lại và về đúng thư mục đang đứng. Session không lưu mật khẩu sẽ chờ bạn nhấn R để nhập
          mật khẩu. Mật khẩu không bao giờ được ghi nhớ.
        </p>
      </section>

      <section className="card">
        <label className="check">
          <input type="checkbox" checked={s.tunnelNotify} onChange={(e) => saveSettings({ tunnelNotify: e.target.checked })} />
          Thông báo Windows khi tunnel mất kết nối, kết nối lại hoặc không chạy được
        </label>
      </section>

      <section className="card term-settings">
        <h3>Terminal</h3>
        <div className="grid2">
          <label>
            Font chữ
            <select value={s.termFontFamily} onChange={(e) => saveSettings({ termFontFamily: e.target.value })}>
              {!FONT_CHOICES.some((f) => f.value === s.termFontFamily) && <option value={s.termFontFamily}>{s.termFontFamily}</option>}
              {FONT_CHOICES.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Cỡ chữ
            <input
              type="number"
              min={8}
              max={32}
              value={s.termFontSize}
              onChange={(e) => saveSettings({ termFontSize: Math.max(8, Math.min(32, Math.round(Number(e.target.value) || 14))) })}
            />
          </label>
          <label>
            Màu (theme)
            <select value={s.termTheme} onChange={(e) => saveSettings({ termTheme: e.target.value })}>
              {TERM_THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Con trỏ
            <select value={s.termCursor} onChange={(e) => saveSettings({ termCursor: e.target.value as typeof s.termCursor })}>
              <option value="block">Khối ▉</option>
              <option value="bar">Gạch đứng ▏</option>
              <option value="underline">Gạch dưới ▁</option>
            </select>
          </label>
          <label>
            Số dòng lưu lại để cuộn
            <input
              type="number"
              min={1000}
              max={200000}
              step={1000}
              value={s.termScrollback}
              onChange={(e) => saveSettings({ termScrollback: Math.max(1000, Math.min(200000, Math.round(Number(e.target.value) || 10000))) })}
            />
          </label>
          <label>
            Terminal mở bằng nút + của khung
            <select value={s.defaultShell} onChange={(e) => saveSettings({ defaultShell: e.target.value })}>
              {!shells.some((x) => x.id === s.defaultShell) && <option value={s.defaultShell}>{s.defaultShell}</option>}
              {shells.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div
          className="term-preview"
          style={{ background: preview.background, color: preview.foreground, fontFamily: s.termFontFamily, fontSize: s.termFontSize }}
        >
          <span style={{ color: preview.green }}>user@server</span>:<span style={{ color: preview.blue }}>~/app</span>$ ls -la{"\n"}
          <span style={{ color: preview.blue }}>drwxr-xr-x</span> logs  <span style={{ color: preview.yellow }}>config.yml</span>{" "}
          <span style={{ color: preview.red }}>error.log</span> <span style={{ color: preview.cyan }}>run.sh</span>
        </div>
        <p className="help">
          Trong terminal: Ctrl + lăn chuột hoặc Ctrl +/−/0 để phóng to, thu nhỏ, về cỡ chuẩn. Ctrl+Shift+F để tìm.
          Ctrl + bấm vào một đường link để mở trong trình duyệt.
        </p>
        <label className="check">
          <input type="checkbox" checked={s.termHighlight} onChange={(e) => saveSettings({ termHighlight: e.target.checked })} />
          Tô màu từ khoá trong output: <span style={{ color: "#f14c4c" }}>error, failed</span>, <span style={{ color: "#e5b50a" }}>warning</span>,{" "}
          <span style={{ color: "#23d18b" }}>OK, success</span>
        </label>
        {s.termHighlight && (
          <label className="field">
            <span>Từ khoá thêm (cách nhau bằng dấu phẩy)</span>
            <input value={s.termHighlightWords} placeholder="vd: Exception, 500, user_id" onChange={(e) => saveSettings({ termHighlightWords: e.target.value })} />
          </label>
        )}
        <div className="field">
          <span>Trigger: khi output khớp biểu thức thì thông báo Windows hoặc tự gõ trả lời</span>
          {s.triggers.map((t, i) => {
            const set = (p: Partial<typeof t>) => saveSettings({ triggers: s.triggers.map((x, j) => (j === i ? { ...x, ...p } : x)) });
            let bad = false;
            try {
              new RegExp(t.pattern);
            } catch {
              bad = true;
            }
            return (
              <div className="row trigger-row" key={t.id}>
                <input type="checkbox" checked={t.enabled} onChange={(e) => set({ enabled: e.target.checked })} title="Bật" />
                <input className={"mono grow" + (bad ? " invalid" : "")} value={t.pattern} placeholder="regex, vd: OutOfMemory|FATAL" onChange={(e) => set({ pattern: e.target.value })} />
                <select value={t.action} onChange={(e) => set({ action: e.target.value as "notify" | "send" })}>
                  <option value="notify">Thông báo</option>
                  <option value="send">Gõ trả lời</option>
                </select>
                {t.action === "send" && <input className="mono" style={{ width: 140 }} value={t.text} placeholder="vd: y" onChange={(e) => set({ text: e.target.value })} />}
                <button onClick={() => saveSettings({ triggers: s.triggers.filter((_, j) => j !== i) })}>×</button>
              </div>
            );
          })}
          <div className="row">
            <button onClick={() => saveSettings({ triggers: [...s.triggers, { id: Math.random().toString(36).slice(2), pattern: "", action: "notify", text: "", enabled: true }] })}>
              + Trigger
            </button>
            <span className="muted small">Áp dụng cho mọi tab; mỗi trigger chạy tối đa 1 lần / 3 giây. Cẩn thận với "Gõ trả lời" trên server production.</span>
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={s.termStats} onChange={(e) => saveSettings({ termStats: e.target.checked })} />
          Hiện CPU, RAM, ổ đĩa, load của server ở góc tab SSH (Linux, cập nhật mỗi 5 giây)
        </label>

        <label className="check">
          Tự ghi log mọi terminal vào thư mục
          <input
            style={{ flex: 1 }}
            value={s.logDir}
            placeholder="(tắt)"
            onChange={(e) => saveSettings({ logDir: e.target.value })}
          />
          <button
            onClick={async () => {
              const dir = await openDialog({ directory: true, title: "Thư mục lưu log terminal" });
              if (typeof dir === "string") saveSettings({ logDir: dir });
            }}
          >
            Chọn…
          </button>
          {s.logDir && <button onClick={() => saveSettings({ logDir: "" })}>Tắt</button>}
        </label>
        <p className="help">
          Mỗi tab một file .log dạng chữ thường (bỏ màu), đặt tên theo tab và thời gian. Cũng có thể bật/tắt ghi log cho
          từng tab bằng chuột phải trên tab.
        </p>
      </section>

      <section className="card">
        <label className="check">
          Double-click file trong SFTP để
          <select
            value={dbl}
            onChange={(e) => {
              const v = e.target.value as typeof dbl;
              setDbl(v);
              saveSettings({ sftpDoubleClick: v });
            }}
          >
            <option value="edit">Mở và sửa trong AoDesk</option>
            <option value="external">Mở bằng ứng dụng mặc định của Windows</option>
            <option value="download">Tải xuống</option>
          </select>
        </label>
        <p className="help">
          Các cách mở khác luôn có trong menu chuột phải. Phím Delete xoá, F2 đổi tên, Enter mở file đang chọn.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={askSftpDelete}
            onChange={(e) => {
              setAskSftpDelete(e.target.checked);
              setConfirmSkipped("sftpDelete", !e.target.checked);
            }}
          />
          Hỏi xác nhận trước khi xoá file/thư mục trong SFTP
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={askLocalDelete}
            onChange={(e) => {
              setAskLocalDelete(e.target.checked);
              setConfirmSkipped("localDelete", !e.target.checked);
            }}
          />
          Hỏi xác nhận trước khi chuyển file của máy này vào Thùng rác (xoá vĩnh viễn luôn hỏi)
        </label>
        <p className="help"> Khi mở bằng ứng dụng Windows, mỗi lần bạn lưu file trong
          ứng dụng đó, AoDesk tự tải bản mới lên server.
        </p>
      </section>

      <section className="card">
        <p className="help">
          Đóng cửa sổ sẽ thu AoDesk xuống khay hệ thống, các tunnel vẫn tiếp tục chạy. Dùng menu chuột phải trên biểu
          tượng ở khay để mở lại hoặc thoát hẳn.
        </p>
      </section>

      {error && <div className="alert">{error}</div>}
    </div>
  );
}
