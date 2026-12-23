import { FormEvent, useEffect, useState } from "react";

export interface AskOptions {
  title: string;
  label?: string;
  initial?: string;
  password?: boolean;
  okText?: string;
}

interface Request extends AskOptions {
  resolve: (value: string | null) => void;
}

let show: ((r: Request) => void) | null = null;

/** Opens a small modal asking for one value. Resolves null when cancelled. */
export function ask(options: AskOptions): Promise<string | null> {
  return new Promise((resolve) => {
    if (!show) return resolve(null);
    show({ ...options, resolve });
  });
}

/** Mount once near the root of the app. */
export function PromptHost() {
  const [req, setReq] = useState<Request | null>(null);
  const [value, setValue] = useState("");

  useEffect(() => {
    show = (r) => {
      setValue(r.initial ?? "");
      setReq(r);
    };
    return () => {
      show = null;
    };
  }, []);

  if (!req) return null;

  const close = (result: string | null) => {
    req.resolve(result);
    setReq(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    close(value);
  };

  return (
    <div className="modal-backdrop" onMouseDown={() => close(null)}>
      <form className="modal small" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{req.title}</h2>
        <label className="field">
          {req.label && <span>{req.label}</span>}
          <input
            autoFocus
            type={req.password ? "password" : "text"}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && close(null)}
          />
        </label>
        <div className="modal-actions">
          <button type="button" onClick={() => close(null)}>
            Huỷ
          </button>
          <button type="submit" className="primary">
            {req.okText ?? "OK"}
          </button>
        </div>
      </form>
    </div>
  );
}
