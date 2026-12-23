import { Fragment, PointerEvent as ReactPointerEvent, ReactNode, useCallback } from "react";
import Icon from "../../ui/Icon";
import type { Group, LayoutNode, SplitNode, Zone } from "./layout";
import type { Tab } from "./TerminalPage";

export interface DropTarget {
  groupId: string;
  zone: Zone;
  index?: number;
}

export interface DragState {
  tabId: string;
  x: number;
  y: number;
  target: DropTarget | null;
}

export interface PaneCtx {
  tabs: Map<string, Tab>;
  focusedGroupId: string;
  drag: DragState | null;
  registerSlot: (groupId: string, el: HTMLElement | null) => void;
  focusGroup: (groupId: string) => void;
  selectTab: (groupId: string, tabId: string) => void;
  closeTab: (tabId: string) => void;
  tabMenu: (e: React.MouseEvent, groupId: string, tabId: string) => void;
  startTabDrag: (e: ReactPointerEvent, tabId: string) => void;
  startResize: (e: ReactPointerEvent, split: SplitNode, index: number) => void;
  newLocal: (groupId: string) => void;
  newLocalLabel: string;
  /** Pick which local shell to open in a pane. */
  shellMenu: (e: React.MouseEvent, groupId: string) => void;
  /** Tabs taking part in multi-execution, null when it is off. */
  multi: Set<string> | null;
  /** Colour tag of the tab's session. */
  tabColor: (tabId: string) => string | undefined;
  welcome: ReactNode;
}

export function PaneLayout({ node, ctx }: { node: LayoutNode; ctx: PaneCtx }) {
  if (node.kind === "group") return <GroupView group={node.group} ctx={ctx} />;
  return (
    <div className={"split " + node.dir}>
      {node.children.map((child, i) => (
        <Fragment key={child.kind === "group" ? child.group.id : child.id}>
          {i > 0 && <div className="gutter" onPointerDown={(e) => ctx.startResize(e, node, i)} />}
          <div className="split-cell" style={{ flex: `${node.sizes[i]} 1 0` }}>
            <PaneLayout node={child} ctx={ctx} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function GroupView({ group, ctx }: { group: Group; ctx: PaneCtx }) {
  const slotRef = useCallback((el: HTMLDivElement | null) => ctx.registerSlot(group.id, el), [group.id, ctx.registerSlot]);
  const target = ctx.drag?.target?.groupId === group.id ? ctx.drag.target : null;
  const focused = ctx.focusedGroupId === group.id;

  return (
    <div
      className={"group" + (focused ? " focused" : "")}
      data-group-id={group.id}
      onMouseDownCapture={() => ctx.focusGroup(group.id)}
    >
      <div className="tabbar">
        {group.tabs.map((id) => {
          const t = ctx.tabs.get(id);
          if (!t) return null;
          const dropBefore = target?.zone === "center" && target.index !== undefined && group.tabs[target.index] === id;
          return (
            <div
              key={id}
              data-tab-id={id}
              className={
                "tab" + (group.active === id ? " active" : "") + (dropBefore ? " drop-before" : "") + (ctx.multi?.has(id) ? " multi" : "")
              }
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                ctx.selectTab(group.id, id);
                ctx.startTabDrag(e, id);
              }}
              onAuxClick={(e) => e.button === 1 && ctx.closeTab(id)}
              onContextMenu={(e) => {
                ctx.selectTab(group.id, id);
                ctx.tabMenu(e, group.id, id);
              }}
              title={t.title + " (kéo để chia màn hình, chuột phải để có thêm tuỳ chọn)"}
              style={ctx.tabColor(id) ? ({ "--tab-color": ctx.tabColor(id) } as React.CSSProperties) : undefined}
              data-colored={ctx.tabColor(id) ? "" : undefined}
            >
              <span className={"tab-dot " + t.status} />
              {ctx.multi?.has(id) && <Icon name="radio" size={12} className="tab-multi" />}
              {t.logPath && <span className="tab-rec" title={"Đang ghi log: " + t.logPath} />}
              <span className="tab-title">{t.title}</span>
              <button
                className="tab-close"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  ctx.closeTab(id);
                }}
              >
                <Icon name="x" size={12} strokeWidth={2.2} />
              </button>
            </div>
          );
        })}
        <button
          className="tab-new"
          title={`${ctx.newLocalLabel} mới (chuột phải: chọn terminal khác)`}
          onClick={() => ctx.newLocal(group.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            ctx.shellMenu(e, group.id);
          }}
        >
          <Icon name="plus" size={15} />
        </button>
      </div>
      <div className="group-body">
        <div className="slot" ref={slotRef} />
        {group.tabs.length === 0 && ctx.welcome}
        {target && <div className={"drop-overlay " + target.zone} />}
      </div>
    </div>
  );
}
