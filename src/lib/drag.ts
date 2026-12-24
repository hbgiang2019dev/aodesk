/**
 * Pointer-based drag and drop (Tauri's native file drop disables HTML5 drag and drop on Windows).
 * Drop targets are found with `selector`; `accept` returns the target's value, or null to refuse it.
 */
export function startPointerDrag(
  e: { button: number; clientX: number; clientY: number },
  opts: {
    label: string;
    selector: string;
    accept: (el: HTMLElement) => string | null;
    onDrop: (value: string) => void;
    /** Pointer left the window while dragging (e.g. towards Explorer): the in-app drag ends. */
    onLeaveWindow?: () => void;
  },
) {
  if (e.button !== 0) return;
  const sx = e.clientX;
  const sy = e.clientY;
  let ghost: HTMLDivElement | null = null;
  let hover: HTMLElement | null = null;
  let value: string | null = null;

  const setHover = (el: HTMLElement | null) => {
    const v = el ? opts.accept(el) : null;
    const target = v === null ? null : el;
    value = v;
    if (target === hover) return;
    hover?.classList.remove("drop-hover");
    hover = target;
    hover?.classList.add("drop-hover");
  };

  const move = (ev: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      ghost = document.createElement("div");
      ghost.className = "drag-ghost";
      ghost.textContent = opts.label;
      document.body.appendChild(ghost);
      document.body.classList.add("dragging-tab");
    }
    const outside = ev.clientX < 0 || ev.clientY < 0 || ev.clientX >= window.innerWidth || ev.clientY >= window.innerHeight;
    if (outside && opts.onLeaveWindow) {
      const leave = opts.onLeaveWindow;
      window.removeEventListener("pointerup", up);
      setHover(null);
      finish();
      leave();
      return;
    }
    ghost.style.left = `${ev.clientX + 14}px`;
    ghost.style.top = `${ev.clientY + 10}px`;
    const under = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
    setHover(under?.closest<HTMLElement>(opts.selector) ?? null);
  };

  const finish = () => {
    window.removeEventListener("pointermove", move);
    ghost?.remove();
    ghost = null;
    document.body.classList.remove("dragging-tab");
  };

  const up = () => {
    const dropped = ghost && hover ? value : null;
    setHover(null);
    finish();
    if (dropped !== null) opts.onDrop(dropped);
  };

  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up, { once: true });
}
