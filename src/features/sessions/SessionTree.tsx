import { openMenu } from "../../ui/ContextMenu";
import { useMemo, useState } from "react";
import Icon from "../../ui/Icon";
import { confirmDialog } from "../../ui/Confirm";
import { api, SessionConfig } from "../../lib/api";
import { startPointerDrag } from "../../lib/drag";
import { ask } from "../../ui/Prompt";

interface Props {
  sessions: SessionConfig[];
  folders: string[];
  search: string;
  onConnect: (s: SessionConfig) => void;
  onEdit: (s: SessionConfig) => void;
  /** Opens the editor on a copy of the session (saved only when the user confirms). */
  onDuplicate: (s: SessionConfig) => void;
  onDelete: (s: SessionConfig) => void;
  onNewSession: (folder: string) => void;
  /** Sessions or folders changed on disk: reload them. */
  onChanged: () => void;
  onError: (msg: string) => void;
}

interface FolderNode {
  path: string;
  name: string;
  children: FolderNode[];
  sessions: SessionConfig[];
}

const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const within = (p: string, folder: string) => p === folder || p.startsWith(folder + "/");

function buildTree(folders: string[], sessions: SessionConfig[]): FolderNode {
  const root: FolderNode = { path: "", name: "", children: [], sessions: [] };
  const nodes = new Map<string, FolderNode>([["", root]]);
  const ensure = (path: string): FolderNode => {
    const existing = nodes.get(path);
    if (existing) return existing;
    const node: FolderNode = { path, name: path.split("/").pop()!, children: [], sessions: [] };
    ensure(parentOf(path)).children.push(node);
    nodes.set(path, node);
    return node;
  };
  folders.forEach(ensure);
  sessions.forEach((s) => ensure(s.folder || "").sessions.push(s));
  const sort = (n: FolderNode) => {
    n.children.sort((a, b) => a.name.localeCompare(b.name));
    n.sessions.sort((a, b) => a.name.localeCompare(b.name));
    n.children.forEach(sort);
  };
  sort(root);
  return root;
}

const countSessions = (n: FolderNode): number => n.sessions.length + n.children.reduce((a, c) => a + countSessions(c), 0);

const COLLAPSED_KEY = "aotun.collapsedFolders";
const loadCollapsed = () => new Set<string>(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]"));

async function askFolderName(title: string, initial = "") {
  const name = (await ask({ title, label: "Tên thư mục", initial }))?.trim();
  if (!name) return null;
  if (name.includes("/") || name.includes("\\")) throw new Error("Tên thư mục không được chứa / hoặc \\");
  return name;
}

export default function SessionTree(props: Props) {
  const { sessions, folders, search, onChanged, onError } = props;
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const tree = useMemo(() => buildTree(folders, sessions), [folders, sessions]);

  const toggle = (path: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      return next;
    });
  const expand = (path: string) => collapsed.has(path) && toggle(path);

  async function run(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
    onChanged();
  }

  const newFolder = (parent: string) =>
    run(async () => {
      const name = await askFolderName(parent ? `Thư mục con trong "${parent}"` : "Thư mục mới");
      if (!name) return;
      await api.createFolder(joinPath(parent, name));
      if (parent) expand(parent);
    });

  const renameFolder = (node: FolderNode) =>
    run(async () => {
      const name = await askFolderName("Đổi tên thư mục", node.name);
      if (name && name !== node.name) await api.moveFolder(node.path, joinPath(parentOf(node.path), name));
    });

  const deleteFolder = (node: FolderNode) => {
    const n = countSessions(node);
    const where = parentOf(node.path) || "gốc";
    const message = n ? `${n} session bên trong sẽ được chuyển lên "${where}".` : undefined;
    confirmDialog({ title: `Xoá thư mục "${node.path}"?`, message, danger: true }).then(
      (ok) => {
        if (ok) run(() => api.deleteFolder(node.path));
      },
    );
  };

  // Drop targets: folder rows and the empty area of the list (root).
  const dragSession = (e: React.PointerEvent, s: SessionConfig) =>
    startPointerDrag(e, {
      label: s.name,
      selector: "[data-folder]",
      accept: (el) => (el.dataset.folder !== (s.folder || "") ? el.dataset.folder! : null),
      onDrop: (folder) => {
        expand(folder);
        run(() => api.moveSession(s.id, folder));
      },
    });

  const dragFolder = (e: React.PointerEvent, node: FolderNode) =>
    startPointerDrag(e, {
      label: node.name,
      selector: "[data-folder]",
      accept: (el) => {
        const target = el.dataset.folder!;
        return within(target, node.path) || target === parentOf(node.path) ? null : target;
      },
      onDrop: (target) => {
        expand(target);
        run(() => api.moveFolder(node.path, joinPath(target, node.name)));
      },
    });

  const sessionRow = (s: SessionConfig, depth: number, showFolder = false) => (
    <div
      key={s.id}
      className="tree-row session-item"
      style={{ paddingLeft: 6 + depth * 14 }}
      onDoubleClick={() => props.onConnect(s)}
      onContextMenu={(e) =>
        openMenu(e, [
          { label: "Kết nối", onClick: () => props.onConnect(s) },
          { label: "Sửa…", onClick: () => props.onEdit(s) },
          { label: "Nhân bản…", onClick: () => props.onDuplicate(s) },
          { label: "Xoá", separator: true, danger: true, onClick: () => props.onDelete(s) },
        ])
      }
      onPointerDown={(e) => dragSession(e, s)}
      title="Double-click để kết nối, kéo để chuyển thư mục"
    >
      <span className="session-icon" style={s.color ? { color: s.color, borderColor: s.color + "88", background: s.color + "1f" } : undefined}>
        <Icon name={s.protocol === "rdp" || s.protocol === "vnc" ? "monitor" : s.protocol === "serial" ? "link" : s.protocol === "telnet" ? "terminal" : "server"} size={15} />
      </span>
      <div className="session-text">
        <div>{s.name}</div>
        <div className="session-sub">
          {showFolder && s.folder ? `${s.folder} · ` : ""}
          {s.username}@{s.host}
          {s.port !== 22 ? `:${s.port}` : ""}
        </div>
      </div>
      <div className="session-btns" onPointerDown={(e) => e.stopPropagation()}>
        <button className="icon-btn" title="Kết nối" onClick={() => props.onConnect(s)}><Icon name="play" size={13} /></button>
        <button className="icon-btn" title="Sửa" onClick={() => props.onEdit(s)}><Icon name="pencil" size={13} /></button>
        <button className="icon-btn" title="Nhân bản" onClick={() => props.onDuplicate(s)}><Icon name="copy" size={13} /></button>
        <button className="icon-btn danger" title="Xoá" onClick={() => props.onDelete(s)}><Icon name="trash" size={13} /></button>
      </div>
    </div>
  );

  const folderView = (node: FolderNode, depth: number) => {
    const open = !collapsed.has(node.path);
    return (
      <div key={node.path}>
        <div
          className="tree-row folder-row"
          data-folder={node.path}
          style={{ paddingLeft: 4 + depth * 14 }}
          onClick={() => toggle(node.path)}
          onPointerDown={(e) => dragFolder(e, node)}
        >
          <Icon name={open ? "chevronDown" : "chevronRight"} size={13} className="chevron" />
          <Icon name={open ? "folderOpen" : "folder"} size={15} className="folder-icon" />
          <span className="folder-name">{node.name}</span>
          <span className="folder-count">{countSessions(node)}</span>
          <div className="session-btns" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
            <button className="icon-btn" title="Session mới trong thư mục này" onClick={() => props.onNewSession(node.path)}><Icon name="plus" size={13} /></button>
            <button className="icon-btn" title="Thư mục con" onClick={() => newFolder(node.path)}><Icon name="folderPlus" size={13} /></button>
            <button className="icon-btn" title="Đổi tên" onClick={() => renameFolder(node)}><Icon name="pencil" size={13} /></button>
            <button className="icon-btn danger" title="Xoá thư mục" onClick={() => deleteFolder(node)}><Icon name="trash" size={13} /></button>
          </div>
        </div>
        {open && (
          <>
            {node.children.map((c) => folderView(c, depth + 1))}
            {node.sessions.map((s) => sessionRow(s, depth + 1))}
          </>
        )}
      </div>
    );
  };

  const q = search.trim().toLowerCase();
  if (q) {
    const hits = sessions
      .filter((s) => `${s.name} ${s.host} ${s.username} ${s.folder}`.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
    return (
      <div className="session-list">
        {hits.map((s) => sessionRow(s, 0, true))}
        {hits.length === 0 && <div className="side-empty">Không tìm thấy session.</div>}
      </div>
    );
  }

  return (
    <div className="session-list" data-folder="">
      <div className="tree-toolbar">
        <button title="Thư mục mới ở gốc" onClick={() => newFolder("")}><Icon name="folderPlus" size={13} /> Thư mục</button>
        {collapsed.size > 0 && (
          <button
            title="Mở rộng tất cả"
            onClick={() => {
              localStorage.setItem(COLLAPSED_KEY, "[]");
              setCollapsed(new Set());
            }}
          >
            Mở hết
          </button>
        )}
      </div>
      {tree.children.map((c) => folderView(c, 0))}
      {tree.sessions.map((s) => sessionRow(s, 0))}
      {sessions.length === 0 && folders.length === 0 && (
        <div className="side-empty">Chưa có session. Bấm + Session để tạo.</div>
      )}
    </div>
  );
}
