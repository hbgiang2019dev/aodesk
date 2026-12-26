import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** Draw a separator above this item. */
  separator?: boolean;
  /** Opens a submenu on hover instead of running onClick. */
  children?: MenuItem[];
  /** Small text on the right (shortcut, note). */
  hint?: string;
}

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

let show: ((m: MenuState) => void) | null = null;

/** Opens a context menu at the mouse position. Use from an onContextMenu handler. */
export function openMenu(e: { clientX: number; clientY: number; preventDefault: () => void }, items: MenuItem[]) {
  e.preventDefault();
  show?.({ x: e.clientX, y: e.clientY, items });
}

function MenuList({ items, close, sub }: { items: MenuItem[]; close: () => void; sub?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const [side, setSide] = useState<{ left: boolean; dy: number }>({ left: false, dy: 0 });
  const timer = useRef<number | undefined>(undefined);
  const hover = (i: number, el: HTMLElement) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (items[i].children) {
        const r = el.getBoundingClientRect();
        const h = items[i].children!.length * 30 + 12;
        setSide({ left: r.right + 250 > window.innerWidth, dy: Math.min(0, window.innerHeight - 8 - (r.top + h)) });
      }
      setOpen(items[i].children ? i : null);
    }, 80);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <>
      {items.map((item, i) => (
        <div key={i} className="menu-row" onMouseEnter={(e) => hover(i, e.currentTarget)}>
          {item.separator && i > 0 && <div className="menu-sep" />}
          <button
            className={"menu-item" + (item.danger ? " danger" : "") + (item.children ? " has-sub" : "") + (open === i ? " open" : "")}
            disabled={item.disabled}
            onClick={() => {
              if (item.children) return setOpen(i);
              close();
              item.onClick?.();
            }}
          >
            <span className="menu-label">{item.label}</span>
            {item.hint && <span className="menu-hint">{item.hint}</span>}
            {item.children && <span className="menu-arrow">›</span>}
          </button>
          {item.children && open === i && !item.disabled && (
            <div className={"context-menu menu-sub" + (side.left ? " left" : "")} style={{ marginTop: side.dy }}>
              <MenuList items={item.children} close={close} sub />
            </div>
          )}
        </div>
      ))}
      {sub ? null : null}
    </>
  );
}

/** Mount once near the root of the app. */
export function ContextMenuHost() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    show = setMenu;
    return () => {
      show = null;
    };
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [menu]);

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({
      x: Math.min(menu.x, window.innerWidth - r.width - 4),
      y: Math.min(menu.y, window.innerHeight - r.height - 4),
    });
  }, [menu]);

  if (!menu) return null;
  return (
    <div ref={ref} className="context-menu" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      <MenuList items={menu.items} close={() => setMenu(null)} />
    </div>
  );
}
