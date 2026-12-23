import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import Icon from "./Icon";

const ToggleCtx = createContext<() => void>(() => {});

interface Props {
  /** Key for remembering width and open state. */
  id: string;
  className: string;
  defaultWidth: number;
  minWidth?: number;
  maxWidth?: number;
  /** Shown vertically on the collapsed strip. */
  label: string;
  children: ReactNode;
}

/**
 * A left sidebar that can be collapsed to a thin strip (button, Ctrl+B, or double-click on its edge)
 * and resized by dragging its edge. Content stays mounted while collapsed.
 */
export default function CollapsibleSide({ id, className, defaultWidth, minWidth = 180, maxWidth = 640, label, children }: Props) {
  const wKey = `aotun.side.${id}.width`;
  const oKey = `aotun.side.${id}.open`;
  const [width, setWidth] = useState(() => Number(localStorage.getItem(wKey)) || defaultWidth);
  const [open, setOpen] = useState(() => localStorage.getItem(oKey) !== "0");
  const shownRef = useRef<HTMLDivElement>(null);

  const toggle = useCallback(
    () =>
      setOpen((o) => {
        localStorage.setItem(oKey, o ? "0" : "1");
        return !o;
      }),
    [oKey],
  );

  // Ctrl+B toggles the sidebar of the page currently on screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.key.toLowerCase() !== "b") return;
      if (!shownRef.current || shownRef.current.offsetParent === null) return;
      // Leave Ctrl+B to the shell (tmux prefix, readline) when a terminal has focus.
      if ((document.activeElement as HTMLElement | null)?.closest(".xterm")) return;
      e.preventDefault();
      e.stopPropagation();
      toggle();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [toggle]);

  const startResize = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    let w = startW;
    const move = (ev: PointerEvent) => {
      w = Math.min(maxWidth, Math.max(minWidth, startW + ev.clientX - startX));
      setWidth(w);
    };
    const up = () => {
      localStorage.setItem(wKey, String(w));
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing-x");
    };
    document.body.classList.add("resizing-x");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <ToggleCtx.Provider value={toggle}>
      {!open && (
        <div ref={shownRef} className="side-collapsed" onClick={toggle} title="Mở sidebar (Ctrl+B)">
          <Icon name="panelOpen" size={15} />
          <span className="side-vlabel">{label}</span>
        </div>
      )}
      <aside
        ref={open ? (shownRef as React.RefObject<HTMLElement>) : undefined}
        className={className}
        style={{ width, display: open ? undefined : "none" }}
      >
        {children}
      </aside>
      {open && (
        <div
          className="side-gutter"
          onPointerDown={startResize}
          onDoubleClick={toggle}
          title="Kéo để đổi độ rộng, double-click để thu gọn (Ctrl+B)"
        />
      )}
    </ToggleCtx.Provider>
  );
}

/** "◂" button that collapses the enclosing sidebar. */
export function SideCollapseButton({ className = "side-collapse" }: { className?: string }) {
  const toggle = useContext(ToggleCtx);
  return (
    <button className={className} title="Thu gọn sidebar (Ctrl+B)" onClick={toggle}>
      <Icon name="panelClose" size={15} />
    </button>
  );
}
