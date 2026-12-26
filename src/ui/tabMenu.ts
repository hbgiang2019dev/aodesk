import type { MenuItem } from "./ContextMenu";

/**
 * The usual "Close / Close Others / Close All / Left / Right" items for a tab strip.
 * `order` is the visible order of the strip, `id` the tab that was right-clicked.
 */
export function closeTabItems(
  order: string[],
  id: string,
  close: (ids: string[]) => void,
  extra?: { label: string; ids: string[] },
): MenuItem[] {
  const i = order.indexOf(id);
  const left = order.slice(0, Math.max(0, i));
  const right = order.slice(i + 1);
  const others = order.filter((x) => x !== id);
  return [
    { label: "Đóng", separator: true, hint: "Chuột giữa", onClick: () => close([id]) },
    { label: "Đóng các tab khác", disabled: !others.length, onClick: () => close(others) },
    { label: "Đóng tất cả", onClick: () => close(order) },
    ...(extra ? [{ label: extra.label, disabled: !extra.ids.length, onClick: () => close(extra.ids) }] : []),
    { label: "Đóng các tab bên trái", disabled: !left.length, onClick: () => close(left) },
    { label: "Đóng các tab bên phải", disabled: !right.length, onClick: () => close(right) },
  ];
}
