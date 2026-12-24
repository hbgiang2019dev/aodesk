import { useEffect, useRef, useState } from "react";

export interface ConfirmOptions {
  title: string;
  message?: string;
  okText?: string;
  /** Red OK button (deleting things). */
  danger?: boolean;
  /** When set, offers "Không hỏi lại"; once ticked, later calls with this key resolve true at once. */
  skipKey?: string;
}

export interface Choice {
  value: string;
  label: string;
  /** "primary" (default action) or "danger". */
  kind?: "primary" | "danger";
}

interface Request extends ConfirmOptions {
  resolve: (ok: boolean) => void;
  /** Several answers instead of OK: resolves the chosen value (null: cancelled). */
  choices?: Choice[];
  choose?: (value: string | null) => void;
}

const SKIP_PREFIX = "aotun.skipConfirm.";
let show: ((r: Request) => void) | null = null;

/**
 * Asks for confirmation in an in-app modal. (window.confirm doesn't block inside Tauri's webview,
 * so code after it ran before the user answered.)
 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  if (options.skipKey && localStorage.getItem(SKIP_PREFIX + options.skipKey) === "1") return Promise.resolve(true);
  return new Promise((resolve) => {
    if (!show) return resolve(false);
    show({ ...options, resolve });
  });
}

/** Asks to pick one of several answers (Cancel resolves null). */
export function choiceDialog(options: { title: string; message?: string; choices: Choice[] }): Promise<string | null> {
  return new Promise((resolve) => {
    if (!show) return resolve(null);
    show({ ...options, resolve: () => {}, choose: resolve });
  });
}

/** Confirmations the user chose not to see again. */
export function skippedConfirms(): string[] {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(SKIP_PREFIX) && localStorage.getItem(k) === "1")
    .map((k) => k.slice(SKIP_PREFIX.length));
}

export function setConfirmSkipped(key: string, skip: boolean) {
  if (skip) localStorage.setItem(SKIP_PREFIX + key, "1");
  else localStorage.removeItem(SKIP_PREFIX + key);
}

/** Mount once near the root of the app. */
export function ConfirmHost() {
  const [req, setReq] = useState<Request | null>(null);
  const [skip, setSkip] = useState(false);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    show = (r) => {
      setSkip(false);
      setReq(r);
    };
    return () => {
      show = null;
    };
  }, []);

  useEffect(() => {
    if (req) requestAnimationFrame(() => okRef.current?.focus());
  }, [req]);

  if (!req) return null;

  const close = (ok: boolean) => {
    if (ok && skip && req.skipKey) setConfirmSkipped(req.skipKey, true);
    req.resolve(ok);
    if (!ok) req.choose?.(null);
    setReq(null);
  };
  const pick = (value: string) => {
    req.choose?.(value);
    setReq(null);
  };

  return (
    <div className="modal-backdrop confirm-backdrop" onMouseDown={() => close(false)}>
      <div
        className="modal small"
        role="alertdialog"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close(false);
          }
        }}
      >
        <h2>{req.title}</h2>
        {req.message && <p className="confirm-msg">{req.message}</p>}
        {req.skipKey && (
          <label className="check">
            <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
            Không hỏi lại
          </label>
        )}
        <div className="modal-actions">
          <button type="button" onClick={() => close(false)}>
            Huỷ
          </button>
          {req.choices ? (
            req.choices.map((c, i) => (
              <button
                key={c.value}
                ref={i === req.choices!.length - 1 ? okRef : undefined}
                type="button"
                className={c.kind === "danger" ? "danger-solid" : c.kind === "primary" ? "primary" : ""}
                onClick={() => pick(c.value)}
              >
                {c.label}
              </button>
            ))
          ) : (
            <button ref={okRef} type="button" className={req.danger ? "danger-solid" : "primary"} onClick={() => close(true)}>
              {req.okText ?? (req.danger ? "Xoá" : "OK")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
