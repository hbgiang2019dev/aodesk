// Split-pane layout: a tree of splits whose leaves are tab groups (like VS Code editor groups).

export interface Group {
  id: string;
  tabs: string[];
  active: string | null;
}

export interface SplitNode {
  kind: "split";
  id: string;
  dir: "row" | "column";
  children: LayoutNode[];
  /** Relative sizes of the children (flex-grow values). */
  sizes: number[];
}

export type LayoutNode = { kind: "group"; group: Group } | SplitNode;

/** Where a dragged tab is dropped relative to a group. */
export type Zone = "center" | "left" | "right" | "top" | "bottom";

export type Preset = "single" | "columns" | "rows" | "grid";

const uid = () => crypto.randomUUID();

const groupNode = (tabs: string[] = []): LayoutNode => ({
  kind: "group",
  group: { id: uid(), tabs, active: tabs[0] ?? null },
});

export const emptyLayout = (): LayoutNode => groupNode();

export function listGroups(n: LayoutNode): Group[] {
  return n.kind === "group" ? [n.group] : n.children.flatMap(listGroups);
}

export function groupOfTab(n: LayoutNode, tabId: string): Group | undefined {
  return listGroups(n).find((g) => g.tabs.includes(tabId));
}

function mapGroups(n: LayoutNode, f: (g: Group) => Group): LayoutNode {
  if (n.kind === "group") return { kind: "group", group: f(n.group) };
  return { ...n, children: n.children.map((c) => mapGroups(c, f)) };
}

/** Drops empty groups and collapses splits left with a single child. Never returns an empty tree. */
function prune(n: LayoutNode): LayoutNode {
  const walk = (node: LayoutNode): LayoutNode | null => {
    if (node.kind === "group") return node.group.tabs.length ? node : null;
    const children: LayoutNode[] = [];
    const sizes: number[] = [];
    node.children.forEach((c, i) => {
      const p = walk(c);
      if (p) {
        children.push(p);
        sizes.push(node.sizes[i]);
      }
    });
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    return { ...node, children, sizes };
  };
  return walk(n) ?? emptyLayout();
}

export function addTab(n: LayoutNode, groupId: string, tabId: string, index?: number): LayoutNode {
  return mapGroups(n, (g) => {
    if (g.id !== groupId) return g;
    const tabs = g.tabs.filter((t) => t !== tabId);
    tabs.splice(index ?? tabs.length, 0, tabId);
    return { ...g, tabs, active: tabId };
  });
}

export function setActive(n: LayoutNode, groupId: string, tabId: string): LayoutNode {
  return mapGroups(n, (g) => (g.id === groupId ? { ...g, active: tabId } : g));
}

function detach(n: LayoutNode, tabId: string): LayoutNode {
  return mapGroups(n, (g) => {
    const i = g.tabs.indexOf(tabId);
    if (i < 0) return g;
    const tabs = g.tabs.filter((t) => t !== tabId);
    const active = g.active === tabId ? (tabs[Math.min(i, tabs.length - 1)] ?? null) : g.active;
    return { ...g, tabs, active };
  });
}

export function removeTab(n: LayoutNode, tabId: string): LayoutNode {
  return prune(detach(n, tabId));
}

export function setSizes(n: LayoutNode, splitId: string, sizes: number[]): LayoutNode {
  if (n.kind === "group") return n;
  if (n.id === splitId) return { ...n, sizes };
  return { ...n, children: n.children.map((c) => setSizes(c, splitId, sizes)) };
}

/** Puts `newNode` beside the target group, splitting it (or extending a parent split of the same direction). */
function splitAt(n: LayoutNode, targetId: string, zone: Exclude<Zone, "center">, newNode: LayoutNode): LayoutNode {
  const dir = zone === "left" || zone === "right" ? "row" : "column";
  const before = zone === "left" || zone === "top";
  const isTarget = (c: LayoutNode) => c.kind === "group" && c.group.id === targetId;

  const walk = (node: LayoutNode): LayoutNode => {
    if (node.kind === "group") {
      if (!isTarget(node)) return node;
      return { kind: "split", id: uid(), dir, children: before ? [newNode, node] : [node, newNode], sizes: [1, 1] };
    }
    const i = node.children.findIndex(isTarget);
    if (node.dir === dir && i >= 0) {
      const children = [...node.children];
      const sizes = [...node.sizes];
      const half = sizes[i] / 2;
      sizes[i] = half;
      const at = before ? i : i + 1;
      children.splice(at, 0, newNode);
      sizes.splice(at, 0, half);
      return { ...node, children, sizes };
    }
    return { ...node, children: node.children.map(walk) };
  };
  return walk(n);
}

/** Moves a tab onto a group. Returns the new layout and the group the tab ended up in. */
export function moveTab(
  n: LayoutNode,
  tabId: string,
  targetId: string,
  zone: Zone,
  index?: number,
): { layout: LayoutNode; groupId: string } {
  const src = groupOfTab(n, tabId);
  if (!src) return { layout: n, groupId: targetId };

  if (zone === "center") {
    if (src.id === targetId && index !== undefined) {
      // Reorder within the same tab bar.
      const from = src.tabs.indexOf(tabId);
      const to = index > from ? index - 1 : index;
      return { layout: addTab(n, targetId, tabId, to), groupId: targetId };
    }
    if (src.id === targetId) return { layout: n, groupId: targetId };
    return { layout: prune(addTab(detach(n, tabId), targetId, tabId, index)), groupId: targetId };
  }

  // Splitting a group off its own only tab would change nothing.
  if (src.id === targetId && src.tabs.length === 1) return { layout: n, groupId: targetId };
  const node = groupNode([tabId]);
  const id = (node as { group: Group }).group.id;
  return { layout: prune(splitAt(detach(n, tabId), targetId, zone, node)), groupId: id };
}

/** Rebuilds the layout from a preset, spreading the tabs (in order) over the new groups. */
export function arrange(n: LayoutNode, preset: Preset): LayoutNode {
  const tabs = listGroups(n).flatMap((g) => g.tabs);
  const wanted = { single: 1, columns: 2, rows: 2, grid: 4 }[preset];
  const count = Math.max(1, Math.min(wanted, tabs.length));
  const buckets: string[][] = Array.from({ length: count }, () => []);
  tabs.forEach((t, i) => buckets[Math.floor((i * count) / tabs.length)].push(t));
  const groups = buckets.map((b) => groupNode(b));
  if (count === 1) return groups[0];

  const split = (dir: "row" | "column", children: LayoutNode[]): LayoutNode => ({
    kind: "split",
    id: uid(),
    dir,
    children,
    sizes: children.map(() => 1),
  });
  if (preset === "grid" && count > 2) {
    const top = split("row", groups.slice(0, 2));
    const rest = groups.slice(2);
    return split("column", [top, rest.length === 1 ? rest[0] : split("row", rest)]);
  }
  return split(preset === "rows" ? "column" : "row", groups);
}
