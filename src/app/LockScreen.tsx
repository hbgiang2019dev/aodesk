import { FormEvent, useEffect, useRef, useState } from "react";
import { checkPassword, LOCK_NOW, useLockConfig } from "../lib/appLock";
import { Logo } from "../ui/Icon";

/**
 * Covers the app until the master password is entered: at start-up, after the idle time set in
 * Settings, and when locked by hand. Tunnels and connections keep running behind it.
 */
export default function LockScreen() {
  const lock = useLockConfig();
  const [locked, setLocked] = useState(true);
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lastActive = useRef(Date.now());

  useEffect(() => {
    const on = () => setLocked(true);
    window.addEventListener(LOCK_NOW, on);
    return () => window.removeEventListener(LOCK_NOW, on);
  }, []);

  // Idle timer.
  useEffect(() => {
    if (!lock?.idleMinutes) return;
    const touch = () => (lastActive.current = Date.now());
    const evs = ["keydown", "pointerdown", "pointermove", "wheel"];
    evs.forEach((e) => window.addEventListener(e, touch, true));
    const t = window.setInterval(() => {
      if (Date.now() - lastActive.current > lock.idleMinutes * 60000) setLocked(true);
    }, 15000);
    return () => {
      evs.forEach((e) => window.removeEventListener(e, touch, true));
      window.clearInterval(t);
    };
  }, [lock?.idleMinutes]);

  if (lock === undefined) return <div className="lock-screen" />; // still loading: don't flash the app
  if (!lock || !locked) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const ok = await checkPassword(lock, pw);
    setBusy(false);
    if (ok) {
      setLocked(false);
      setPw("");
      setError("");
      lastActive.current = Date.now();
    } else setError("Sai mật khẩu");
  };

  return (
    <div className="lock-screen" onKeyDownCapture={(e) => e.stopPropagation()}>
      <form className="lock-box" onSubmit={submit}>
        <Logo size={44} />
        <h2>AoDesk đang khoá</h2>
        <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Mật khẩu chính" />
        {error && <div className="alert small">{error}</div>}
        <button className="primary" type="submit" disabled={busy || !pw}>
          {busy ? "…" : "Mở khoá"}
        </button>
        <p className="help">Tunnel và kết nối vẫn chạy trong lúc khoá. Quên mật khẩu: thoát app, xoá file app_lock.json trong %APPDATA%\com.aotun.app rồi mở lại.</p>
      </form>
    </div>
  );
}
