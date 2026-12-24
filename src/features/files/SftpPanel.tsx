import { useEffect, useMemo, useRef, useState } from "react";
import Icon from "../../ui/Icon";
import { confirmDialog } from "../../ui/Confirm";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { api, SftpEntry } from "../../lib/api";
import { ask } from "../../ui/Prompt";
import { openMenu } from "../../ui/ContextMenu";
import RemoteEditor from "./RemoteEditor";
import ImagePreview, { IMAGE_EXT } from "./ImagePreview";
import CompareDialog from "./CompareDialog";
import { openMenu as openBookmarkMenu } from "../../ui/ContextMenu";
import { getSettings, saveSettings, Settings, useSettings } from "../../lib/settings";
import TransferQueue from "./TransferQueue";
import ChmodDialog from "./ChmodDialog";
import { enqueue, Job, resolveConflicts } from "./transfers";
import { useMultiSelect } from "../../lib/selection";
import { formatSize, formatTime, joinLocal, startFileDrag } from "../../lib/files";
import { clipDone, copyRemote, currentClip, cutPaths, freeName, onClipChange, baseName } from "./fileClipboard";

/** What the local panel can ask an SFTP panel to do. */
export interface SftpPanelApi {
  upload: (localPaths: string[]) => Promise<void>;
  /** Downloads `names` from server folder `dir` into local folder `dest` (paste in This PC). */
  downloadTo: (dir: string, names: string[], dest: string, taken: Set<string>) => Promise<void>;
}

interface Props {
  tabId: string;
  visible: boolean;
  /** Folder to open first (the terminal's current folder when known). */
  initialPath?: string;
  /** When set, the panel follows the terminal's current folder as it changes. */
  follow?: { path?: string; error?: string };
  /** Folder shown in the local panel: downloads go there. */
  localDir?: string;
  onLocalChanged: () => void;
  register: (tabId: string, api: SftpPanelApi | null) => void;
  /** Bookmarks are kept per saved session. */
  bookmarkKey?: string;
}

function join(dir: string, name: string) {
  return dir.endsWith("/") ? dir + name : `${dir}/${name}`;
}

function parent(path: string) {
  if (path === "/") return "/";
  return path.replace(/\/[^/]*\/?$/, "") || "/";
}

type SortKey = Settings["sftpSort"]["key"];

/** Folders first, then by the chosen column (name as tie-breaker). */
function sortEntries(list: SftpEntry[], sort: Settings["sftpSort"]) {
  const byName = (a: SftpEntry, b: SftpEntry) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  const key: Record<SortKey, (a: SftpEntry, b: SftpEntry) => number> = {
    name: byName,
    size: (a, b) => a.size - b.size,
    mtime: (a, b) => (a.mtime ?? 0) - (b.mtime ?? 0),
    perm: (a, b) => ((a.permissions ?? 0) & 0o777) - ((b.permissions ?? 0) & 0o777),
  };
  const dir = sort.desc ? -1 : 1;
  return [...list].sort((a, b) => Number(b.isDir) - Number(a.isDir) || dir * key[sort.key](a, b) || byName(a, b));
}

/** Summary of finished transfers for the status line. */
function summary(jobs: Job[], verb: string) {
  const ok = jobs.filter((j) => j.status === "done");
  const bad = jobs.filter((j) => j.status === "error");
  const files = ok.reduce((n, j) => n + Math.max(1, j.filesDone), 0);
  return `${verb} ${files} file${bad.length ? ` · ${bad.length} mục lỗi (xem danh sách truyền file)` : ""}`;
}

function formatPerms(mode?: number | null) {
  if (mode == null) return "";
  const chars = "rwxrwxrwx";
  let s = "";
  for (let i = 0; i < 9; i++) s += mode & (1 << (8 - i)) ? chars[i] : "-";
  return s;
}

export default function SftpPanel({ tabId, visible, initialPath, follow, localDir, onLocalChanged, register, bookmarkKey }: Props) {
  const [path, setPath] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  // Bookmarked folders, per saved session.
  const bmKey = `aodesk.sftp.bookmarks.${bookmarkKey ?? "_"}`;
  const [bookmarks, setBookmarks] = useState<string[]>(() => JSON.parse(localStorage.getItem(bmKey) ?? "[]"));
  const saveBookmarks = (list: string[]) => {
    setBookmarks(list);
    localStorage.setItem(bmKey, JSON.stringify(list));
  };
  const [input, setInput] = useState("");
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const settings = useSettings();
  const shown = useMemo(
    () => sortEntries(settings.sftpShowHidden ? entries : entries.filter((e) => !e.name.startsWith(".")), settings.sftpSort),
    [entries, settings.sftpShowHidden, settings.sftpSort],
  );
  const { selected, click: clickRow, only, clear, all, cursor, nav } = useMultiSelect(shown.map((e) => e.name));
  const [chmodFor, setChmodFor] = useState<SftpEntry[] | null>(null);
  const sortBy = (key: SortKey) =>
    saveSettings({ sftpSort: { key, desc: settings.sftpSort.key === key ? !settings.sftpSort.desc : key !== "name" } });
  const arrow = (key: SortKey) => (settings.sftpSort.key === key ? (settings.sftpSort.desc ? " ▼" : " ▲") : "");
  const listRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  // Back / forward history (Alt+← / Alt+→).
  const back = useRef<string[]>([]);
  const forward = useRef<string[]>([]);
  const historyMove = useRef(false);
  // Re-render when something is cut or pasted (cut rows are dimmed).
  const [, setClipTick] = useState(0);
  useEffect(() => onClipChange(() => setClipTick((n) => n + 1)), []);
  useEffect(() => {
    if (cursor) listRef.current?.querySelector(`[data-name="${CSS.escape(cursor)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const loaded = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  /** Where files dragged from Explorer would land: "" = current folder, else a sub-folder name. */
  const [dropAt, setDropAt] = useState<string | null>(null);
  /** Remote file open in the built-in editor. */
  const [editing, setEditing] = useState<string | null>(null);

  async function load(p?: string) {
    setBusy("Đang tải…");
    setError("");
    try {
      const l = await api.sftpList(tabId, p);
      if (!historyMove.current && path && l.path !== path) {
        back.current.push(path);
        forward.current = [];
      }
      historyMove.current = false;
      setPath(l.path);
      setInput(l.path);
      setEntries(l.entries);
      clear();
    } catch (e) {
      historyMove.current = false;
      setError(String(e));
      setInput(path);
    } finally {
      setBusy("");
    }
  }

  function goHistory(dir: "back" | "forward") {
    const from = dir === "back" ? back.current : forward.current;
    const to = dir === "back" ? forward.current : back.current;
    const target = from.pop();
    if (!target) return;
    to.push(path);
    historyMove.current = true;
    load(target);
  }

  /** Ctrl+C / Ctrl+X: remember the selection (its paths also go to the clipboard as text). */
  function copySelection(cut: boolean) {
    if (!chosen.length) return;
    copyRemote(tabId, path, chosen.map((e) => e.name), cut);
    flash(`${cut ? "Đã cắt" : "Đã copy"} ${chosen.length} mục · Ctrl+V để dán (ở đây hoặc ở This PC)`);
  }

  /** Ctrl+V: files copied in This PC or Explorer are uploaded; server files are copied/moved here. */
  async function paste() {
    const c = await currentClip();
    if (!c) return flash("Clipboard không có file nào");
    const taken = new Set(entries.map((e) => e.name));
    if (c.kind === "local") {
      await upload(c.paths);
      if (c.cut) flash("Đã tải lên (file trên máy được giữ lại; cắt giữa máy và server là sao chép)");
      return;
    }
    if (c.tabId !== tabId) return setError("Chưa hỗ trợ dán giữa hai server khác nhau: hãy tải xuống rồi tải lên.");
    if (c.cut) {
      if (c.dir === path) return;
      await task(`Đang chuyển ${c.names.length} mục…`, async () => {
        for (const n of c.names) await api.sftpRename(tabId, join(c.dir, n), join(path, freeName(n, taken, true)));
      });
      clipDone(c);
    } else {
      const pairs: [string, string][] = c.names.map((n) => {
        const isDir = entries.find((e) => e.name === n)?.isDir ?? false;
        const to = freeName(n, taken, isDir);
        taken.add(to);
        return [join(c.dir, n), join(path, to)];
      });
      await task(`Đang copy ${pairs.length} mục trên server…`, () => api.sftpCopyRemote(tabId, pairs));
    }
  }

  async function newFolder() {
    const taken = new Set(entries.map((e) => e.name));
    const name = (await ask({ title: "Thư mục mới", label: "Tên thư mục", initial: freeName("New folder", taken, true) }))?.trim();
    if (name) await task("Đang tạo thư mục…", () => api.sftpMkdir(tabId, join(path, name)));
  }

  async function task(label: string, fn: () => Promise<unknown>, reload = true) {
    setBusy(label);
    setError("");
    try {
      await fn();
      if (reload) await load(path);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }

  useEffect(() => {
    if (visible && !loaded.current) {
      loaded.current = true;
      load(initialPath);
    }
  }, [visible]);

  /** Uploads files and/or folders (recursively) into `dir` (default: the current folder). */
  // Follow the terminal: open its folder whenever it changes.
  const followPath = follow?.path;
  useEffect(() => {
    if (followPath && loaded.current && followPath !== path) load(followPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followPath]);

  /** Uploads files and/or folders (recursively) into `dir` (default: the current folder), through the queue. */
  async function upload(paths: string[], dir = path) {
    if (!paths.length) return;
    setError("");
    let taken: Set<string>;
    let remoteDirs = new Set<string>();
    try {
      const list = dir === path ? entries : (await api.sftpList(tabId, dir)).entries;
      taken = new Set(list.map((e) => e.name));
      remoteDirs = new Set(list.filter((e) => e.isDir).map((e) => e.name));
    } catch (e) {
      return setError(String(e));
    }
    const names = paths.map((p) => baseName(p));
    const plan = await resolveConflicts(names, taken, (n) => remoteDirs.has(n));
    if (!plan) return;
    const items = paths.flatMap((p, i) => {
      const to = plan.get(names[i]);
      return to ? [{ src: p, dest: join(dir, to.name), name: to.name, skipExisting: to.skipExisting }] : [];
    });
    if (!items.length) return flash("Không có gì để tải lên");
    flash(`Đã thêm ${items.length} mục vào hàng đợi tải lên`);
    const jobs = await enqueue(tabId, true, items);
    if (pathRef.current === dir) load(dir);
    flash(summary(jobs, "Đã tải lên"));
  }

  const [notice, setNotice] = useState("");
  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(""), 3000);
  };

  // Drag files or folders from Explorer: onto the panel uploads into the current folder,
  // onto a folder row uploads into that folder.
  const uploadRef = useRef(upload);
  uploadRef.current = upload;
  const downloadRef = useRef(download);
  downloadRef.current = download;
  const pathRef = useRef(path);
  pathRef.current = path;
  useEffect(() => {
    if (!visible) return;
    const targetAt = (pos: { x: number; y: number }): string | null => {
      const ratio = window.devicePixelRatio || 1;
      const el = document.elementFromPoint(pos.x / ratio, pos.y / ratio) as HTMLElement | null;
      if (!el || !rootRef.current?.contains(el)) return null;
      return el.closest<HTMLElement>("[data-remote-dir]")?.dataset.remoteDir ?? "";
    };
    const un = getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === "over" || p.type === "enter") setDropAt(targetAt(p.position));
      else if (p.type === "leave") setDropAt(null);
      else if (p.type === "drop") {
        setDropAt(null);
        const at = targetAt(p.position);
        if (at === null) return; // dropped somewhere else in the window
        uploadRef.current(p.paths, at ? join(pathRef.current, at) : pathRef.current);
      }
    });
    return () => {
      setDropAt(null);
      un.then((f) => f());
    };
  }, [visible]);

  useEffect(() => {
    register(tabId, {
      upload: (paths) => uploadRef.current(paths),
      downloadTo: async (dir, names, dest) => {
        await downloadRef.current(
          names.map((n) => ({ name: n, isDir: false, isLink: false, size: 0 })),
          dir,
          dest,
        );
      },
    });
    return () => register(tabId, null);
  }, [tabId]);

  async function pickUpload(directory = false) {
    const picked = await open({ multiple: true, directory, title: directory ? "Chọn thư mục để tải lên" : "Chọn file để tải lên" });
    if (picked) upload(Array.isArray(picked) ? picked : [picked]);
  }

  /** Downloads files/folders into the local panel's folder (or asks where, when it shows the drive list). */
  async function download(list: SftpEntry[], dir = path, intoDir?: string) {
    if (!list.length) return;
    let destDir = intoDir ?? localDir;
    if (!destDir) {
      if (list.length === 1 && !list[0].isDir) {
        const single = await save({ defaultPath: list[0].name, title: "Lưu file" });
        if (!single) return;
        const jobs = await enqueue(tabId, false, [{ src: join(dir, list[0].name), dest: single, name: baseName(single) }]);
        flash(summary(jobs, "Đã tải xuống"));
        return;
      }
      const picked = await open({ directory: true, multiple: false, title: "Chọn thư mục để lưu" });
      if (typeof picked !== "string") return;
      destDir = picked;
    }
    let local: { name: string; isDir: boolean }[] = [];
    try {
      local = (await api.localList(destDir)).entries;
    } catch {
      /* folder not readable: no conflict check */
    }
    const plan = await resolveConflicts(
      list.map((e) => e.name),
      new Set(local.map((e) => e.name)),
      (n) => local.some((e) => e.name === n && e.isDir),
    );
    if (!plan) return;
    const items = list.flatMap((e) => {
      const to = plan.get(e.name);
      return to ? [{ src: join(dir, e.name), dest: joinLocal(destDir!, to.name), name: to.name, skipExisting: to.skipExisting }] : [];
    });
    if (!items.length) return;
    flash(`Đã thêm ${items.length} mục vào hàng đợi tải xuống`);
    const jobs = await enqueue(tabId, false, items);
    flash(summary(jobs, "Đã tải xuống"));
    onLocalChanged();
  }

  /** Dragged out of the window: download to a temp folder, then let Windows drop the files. */
  async function dragOut(list: SftpEntry[]) {
    const tmp = await api.dragTempDir();
    const dirSize = list.some((e) => e.isDir);
    const bytes = list.reduce((n, e) => n + (e.isDir ? 0 : e.size), 0);
    flash(dirSize || bytes > 20e6 ? "Đang tải về để kéo ra ngoài… giữ chuột tới khi biểu tượng kéo hiện ra" : "Đang chuẩn bị kéo ra ngoài…");
    const jobs = await enqueue(
      tabId,
      false,
      list.map((e) => ({ src: join(path, e.name), dest: joinLocal(tmp, e.name), name: e.name })),
    );
    const ok = jobs.filter((j) => j.status === "done").map((j) => j.dest);
    if (!ok.length) return setError("Không tải được file để kéo ra ngoài");
    try {
      await api.startFileDrag(ok);
      flash("");
    } catch (e) {
      setError(String(e));
    }
  }

  /** Opens a file in a Windows app; AoDesk uploads it back whenever it is saved there. */
  async function openExternal(entry: SftpEntry, chooseApp = false) {
    const remote = join(path, entry.name);
    await task(`Đang mở ${entry.name}…`, () => api.sftpOpenExternal(tabId, remote, chooseApp), false);
    flash(`Đã mở ${entry.name}. Lưu trong ứng dụng là tự tải lên server.`);
  }

  function openFile(entry: SftpEntry) {
    if (entry.isDir) return load(join(path, entry.name));
    if (IMAGE_EXT.test(entry.name)) return setPreview(join(path, entry.name));
    const action = getSettings().sftpDoubleClick;
    if (action === "edit") setEditing(join(path, entry.name));
    else if (action === "external") openExternal(entry);
    else download([entry]);
  }

  // Report uploads of files edited in external apps.
  useEffect(() => {
    const un = listen<{ id: string; remote: string; error?: string | null }>("sftp-sync", (e) => {
      if (e.payload.id !== tabId) return;
      const name = e.payload.remote.split("/").pop();
      if (e.payload.error) setError(`Không tải lên được ${name}: ${e.payload.error}`);
      else {
        flash(`Đã tải lên ${name} (${new Date().toLocaleTimeString()})`);
        if (parent(e.payload.remote) === pathRef.current) load(pathRef.current);
      }
    });
    return () => {
      un.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  function rowMenu(ev: React.MouseEvent, e: SftpEntry) {
    // Right-clicking outside the selection selects just that row, like Explorer.
    let list = chosen;
    if (!selected.has(e.name)) {
      only(e.name);
      list = [e];
    }
    if (list.length > 1) {
      return openMenu(ev, [
        { label: `Tải xuống ${list.length} mục`, onClick: () => download(list) },
        { label: "Copy (Ctrl+C)", onClick: () => copySelection(false), separator: true },
        { label: "Cắt (Ctrl+X)", onClick: () => copySelection(true) },
        { label: "Copy các đường dẫn", onClick: () => navigator.clipboard.writeText(list.map((x) => join(path, x.name)).join("\n")) },
        { label: "Quyền truy cập (chmod)…", onClick: () => setChmodFor(list), separator: true },
        { label: `Xoá ${list.length} mục`, onClick: () => remove(list), danger: true, separator: true },
      ]);
    }
    const items = e.isDir
      ? [
          { label: "Mở thư mục", onClick: () => load(join(path, e.name)) },
          { label: "Tải xuống cả thư mục", onClick: () => download([e]) },
          { label: "Đổi tên", onClick: () => rename(e), separator: true },
          { label: "Copy (Ctrl+C)", onClick: () => copyRemote(tabId, path, [e.name], false), separator: true },
          { label: "Cắt (Ctrl+X)", onClick: () => copyRemote(tabId, path, [e.name], true) },
          { label: "Dán vào đây (Ctrl+V)", onClick: paste },
          { label: "Copy đường dẫn (Ctrl+Shift+C)", onClick: () => navigator.clipboard.writeText(join(path, e.name)) },
          { label: `Quyền truy cập (chmod) · ${formatPerms(e.permissions) || "?"}`, onClick: () => setChmodFor([e]), separator: true },
          { label: "Xoá", onClick: () => remove([e]), danger: true, separator: true },
        ]
      : [
          ...(IMAGE_EXT.test(e.name) ? [{ label: "Xem ảnh", onClick: () => setPreview(join(path, e.name)) }] : []),
          { label: "Sửa trong AoDesk", onClick: () => setEditing(join(path, e.name)) },
          { label: "Mở bằng ứng dụng mặc định", onClick: () => openExternal(e) },
          { label: "Mở bằng…", onClick: () => openExternal(e, true) },
          { label: "Tải xuống", onClick: () => download([e]), separator: true },
          { label: "Đổi tên", onClick: () => rename(e) },
          { label: "Copy (Ctrl+C)", onClick: () => copyRemote(tabId, path, [e.name], false), separator: true },
          { label: "Cắt (Ctrl+X)", onClick: () => copyRemote(tabId, path, [e.name], true) },
          { label: "Dán vào đây (Ctrl+V)", onClick: paste },
          { label: "Copy đường dẫn (Ctrl+Shift+C)", onClick: () => navigator.clipboard.writeText(join(path, e.name)) },
          { label: `Quyền truy cập (chmod) · ${formatPerms(e.permissions) || "?"}`, onClick: () => setChmodFor([e]), separator: true },
          { label: "Xoá", onClick: () => remove([e]), danger: true, separator: true },
        ];
    openMenu(ev, items);
  }



  async function rename(entry: SftpEntry) {
    const name = await ask({ title: "Đổi tên", label: "Tên mới", initial: entry.name });
    if (name && name !== entry.name) {
      await task("Đang đổi tên…", () => api.sftpRename(tabId, join(path, entry.name), join(path, name)));
    }
  }

  async function remove(list: SftpEntry[]) {
    if (!list.length) return;
    const one = list.length === 1 ? list[0] : null;
    const dirs = list.filter((e) => e.isDir).length;
    const shown = list.slice(0, 6).map((e) => "• " + e.name + (e.isDir ? "/" : "")).join("\n");
    const ok = await confirmDialog({
      title: one ? `Xoá ${one.isDir ? "thư mục" : "file"} "${one.name}"?` : `Xoá ${list.length} mục?`,
      message:
        (one ? `Trên server: ${join(path, one.name)}` : `Trong ${path}:\n${shown}${list.length > 6 ? `\n… và ${list.length - 6} mục khác` : ""}`) +
        (dirs ? "\nThư mục sẽ bị xoá cùng toàn bộ nội dung bên trong." : ""),
      danger: true,
      skipKey: "sftpDelete",
    });
    if (!ok) return;
    await task(`Đang xoá ${list.length} mục…`, async () => {
      for (const [i, e] of list.entries()) {
        setBusy(`Đang xoá (${i + 1}/${list.length}) ${e.name}`);
        await api.sftpRemove(tabId, join(path, e.name), e.isDir);
      }
    });
  }

  const chosen = shown.filter((e) => selected.has(e.name));
  /** The selected entry when exactly one is selected. */
  const sel = chosen.length === 1 ? chosen[0] : undefined;

  return (
    <div
      ref={rootRef}
      className={"sftp" + (dropAt === "" ? " file-drop-hover" : "")}
      data-file-drop="remote"
      style={{ display: visible ? "flex" : "none" }}
    >
      <div className="pane-title">
        <Icon name="server" size={13} /> Server
        {follow && (
          <span className="muted" title="SFTP đang tự chuyển theo thư mục của terminal">
            {" "}
            · theo terminal{follow.path ? "" : " (đang chờ…)"}
          </span>
        )}
      </div>
      <form
        className="sftp-path"
        onSubmit={(e) => {
          e.preventDefault();
          load(input);
        }}
      >
        <input
          ref={addressRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setInput(path);
              listRef.current?.focus();
            }
          }}
        />
      </form>
      <div className="sftp-toolbar">
        <button className="icon-btn" title="Thư mục cha" onClick={() => load(parent(path))}><Icon name="arrowUp" size={15} /></button>
        <button className="icon-btn" title="Tải lại" onClick={() => load(path)}><Icon name="refresh" size={15} /></button>
        <button className="icon-btn" title="Thư mục home" onClick={() => load()}><Icon name="home" size={15} /></button>
        <button
          className={"icon-btn" + (bookmarks.includes(path) ? " active" : "")}
          title="Thư mục đánh dấu"
          onClick={(ev) =>
            openBookmarkMenu(ev, [
              bookmarks.includes(path)
                ? { label: "★ Bỏ đánh dấu thư mục này", onClick: () => saveBookmarks(bookmarks.filter((b) => b !== path)) }
                : { label: "☆ Đánh dấu thư mục này", onClick: () => saveBookmarks([...bookmarks, path].sort()) },
              ...bookmarks.map((b, i) => ({ label: b, separator: i === 0, onClick: () => load(b) })),
            ])
          }
        >
          {bookmarks.includes(path) ? "★" : "☆"}
        </button>
        <button className="icon-btn" title="So sánh / đồng bộ với thư mục đang mở ở This PC" disabled={!localDir} onClick={() => setComparing(true)}>⇄</button>
        <span className="tb-sep" />
        <button className="icon-btn" title="Tải file lên" onClick={() => pickUpload(false)}><Icon name="upload" size={15} /></button>
        <button className="icon-btn" title="Tải cả thư mục lên" onClick={() => pickUpload(true)}><Icon name="folderUp" size={15} /></button>
        <button className="icon-btn" title="Thư mục mới (Ctrl+Shift+N)" onClick={newFolder}><Icon name="folderPlus" size={15} /></button>
        <span className="spacer" />
        <button className="icon-btn" title="Tải xuống vào thư mục máy này" disabled={!chosen.length} onClick={() => download(chosen)}><Icon name="download" size={15} /></button>
        <button className="icon-btn" title="Sửa file trong AoDesk" disabled={!sel || sel.isDir} onClick={() => sel && setEditing(join(path, sel.name))}><Icon name="fileEdit" size={15} /></button>
        <button className="icon-btn" title="Mở bằng ứng dụng mặc định (lưu là tự tải lên)" disabled={!sel || sel.isDir} onClick={() => sel && openExternal(sel)}><Icon name="external" size={15} /></button>
        <button className="icon-btn" title="Đổi tên (F2)" disabled={!sel} onClick={() => sel && rename(sel)}><Icon name="pencil" size={15} /></button>
        <button className="icon-btn" title="Quyền truy cập (chmod)" disabled={!chosen.length} onClick={() => setChmodFor(chosen)}><Icon name="lock" size={15} /></button>
        <button
          className={"icon-btn" + (settings.sftpShowHidden ? "" : " active")}
          title={settings.sftpShowHidden ? "Đang hiện file ẩn (tên bắt đầu bằng dấu chấm) · bấm để ẩn" : "Đang ẩn file ẩn · bấm để hiện"}
          onClick={() => saveSettings({ sftpShowHidden: !settings.sftpShowHidden })}
        >
          <Icon name={settings.sftpShowHidden ? "eye" : "eyeOff"} size={15} />
        </button>
        <button className="icon-btn danger" title="Xoá (Delete)" disabled={!chosen.length} onClick={() => remove(chosen)}><Icon name="trash" size={15} /></button>
      </div>

      {error && <div className="alert small">{error}</div>}

      <div className="sftp-cols">
        <button className="col-name" onClick={() => sortBy("name")}>Tên{arrow("name")}</button>
        <button className="col-size" onClick={() => sortBy("size")}>Kích thước{arrow("size")}</button>
        <button className="col-time" onClick={() => sortBy("mtime")}>Sửa lúc{arrow("mtime")}</button>
        <button className="col-perm" onClick={() => sortBy("perm")}>Quyền{arrow("perm")}</button>
        <span className="col-owner">Chủ</span>
      </div>
      <div
        className="sftp-list"
        tabIndex={0}
        ref={listRef}
        onKeyDown={(ev) => {
          if ((ev.target as HTMLElement).tagName === "INPUT") return;
          const k = ev.key.toLowerCase();
          const ctrl = ev.ctrlKey || ev.metaKey;
          const handled = () => {
            ev.preventDefault();
            ev.stopPropagation();
          };
          if (ctrl && ev.shiftKey && k === "n") return handled(), newFolder();
          if (ctrl && ev.shiftKey && k === "c") {
            handled();
            navigator.clipboard.writeText(chosen.map((e) => join(path, e.name)).join("\n"));
            return flash("Đã copy đường dẫn");
          }
          if (ctrl && k === "a") return handled(), all();
          if (ctrl && k === "c") return handled(), copySelection(false);
          if (ctrl && k === "x") return handled(), copySelection(true);
          if (ctrl && k === "v") return handled(), paste();
          if ((ctrl && k === "l") || (ev.altKey && k === "d") || ev.key === "F4") {
            handled();
            addressRef.current?.focus();
            return addressRef.current?.select();
          }
          if (ev.key === "F5" || (ctrl && k === "r")) return handled(), load(path);
          if (ev.altKey && ev.key === "ArrowLeft") return handled(), goHistory("back");
          if (ev.altKey && ev.key === "ArrowRight") return handled(), goHistory("forward");
          if (ev.key === "Backspace" || (ev.altKey && ev.key === "ArrowUp")) return handled(), load(parent(path));
          if (ev.key === "Escape") return clear();
          if (ev.key === "Delete" && chosen.length) return handled(), remove(chosen);
          if (ev.key === "F2" && sel) return handled(), rename(sel);
          if (ev.key === "Enter" && sel) return handled(), openFile(sel);
          if (ev.key === "ContextMenu" || (ev.shiftKey && ev.key === "F10")) {
            handled();
            const name = cursor ?? sel?.name;
            const row = name ? listRef.current?.querySelector<HTMLElement>(`[data-name="${CSS.escape(name)}"]`) : null;
            const e = entries.find((x) => x.name === name);
            if (row && e) {
              const r = row.getBoundingClientRect();
              rowMenu({ clientX: r.left + 24, clientY: r.bottom, preventDefault: () => {} } as React.MouseEvent, e);
            }
            return;
          }
          if (!ev.altKey && nav(ev)) handled();
        }}
        onContextMenu={(ev) => {
          if (ev.target !== ev.currentTarget) return;
          openMenu(ev, [
            { label: "Dán (Ctrl+V)", onClick: paste },
            { label: "Thư mục mới (Ctrl+Shift+N)", onClick: newFolder },
            { label: "Tải lại (F5)", onClick: () => load(path), separator: true },
          ]);
        }}
      >
        {shown.map((e) => (
          <div
            key={e.name}
            data-name={e.name}
            className={
              "sftp-row" +
              (selected.has(e.name) ? " selected" : "") +
              (cursor === e.name ? " cursor" : "") +
              (cutPaths().has(join(path, e.name)) ? " cut" : "") +
              (e.isDir && dropAt === e.name ? " file-drop-hover" : "")
            }
            data-remote-dir={e.isDir ? e.name : undefined}
            onClick={(ev) => clickRow(ev, e.name)}
            onPointerDown={(ev) => {
              if (ev.shiftKey || ev.ctrlKey) return;
              // Dragging a selected row drags the whole selection.
              const list = selected.has(e.name) ? chosen : [e];
              const label = list.length > 1 ? `${list.length} mục` : e.name;
              startFileDrag(ev, "remote", label, () => download(list), () => dragOut(list));
            }}
            onDoubleClick={() => openFile(e)}
            onContextMenu={(ev) => rowMenu(ev, e)}
            title={`${e.name}\n${formatPerms(e.permissions)}${e.owner ? `  ${e.owner}` : ""}  ${formatTime(e.mtime)}`}
          >
            <Icon name={e.isDir ? "folder" : e.isLink ? "link" : "file"} size={15} className={"sftp-icon" + (e.isDir ? " is-dir" : "")} />
            <span className="sftp-name">{e.name}</span>
            <span className="sftp-size col-size">{e.isDir ? "" : formatSize(e.size)}</span>
            <span className="col-time">{formatTime(e.mtime)}</span>
            <span className="col-perm">{formatPerms(e.permissions)}</span>
            <span className="col-owner">{e.owner ?? ""}</span>
          </div>
        ))}
        {!busy && !error && shown.length === 0 && (
          <div className="sftp-empty">{entries.length ? `Chỉ có file ẩn (${entries.length}) · bấm biểu tượng con mắt để hiện` : "Thư mục trống"}</div>
        )}
      </div>

      {follow?.error && (
        <div className="alert small" title={follow.error}>
          Không theo được thư mục terminal: {follow.error}
        </div>
      )}
      <div className="sftp-status">{busy ||
          notice ||
          (chosen.length > 1 && dropAt === null
            ? `Đã chọn ${chosen.length} mục · Ctrl+click thêm/bớt, Shift+click chọn dải, Ctrl+A chọn hết`
            : "") ||
          (dropAt !== null
            ? `Thả để tải lên ${dropAt ? join(path, dropAt) : path}`
            : "Kéo file/thư mục từ Explorer vào đây (hoặc vào một thư mục) để tải lên")}</div>
      <TransferQueue tabId={tabId} />
      {chmodFor && (
        <ChmodDialog tabId={tabId} dir={path} entries={chmodFor} join={join} onClose={() => setChmodFor(null)} onDone={(m) => (flash(m), load(path))} />
      )}
      {preview && <ImagePreview tabId={tabId} path={preview} onClose={() => setPreview(null)} />}
      {comparing && localDir && (
        <CompareDialog tabId={tabId} remoteDir={path} localDir={localDir} onDone={() => (load(path), onLocalChanged())} onClose={() => setComparing(false)} />
      )}
      {editing && (
        <RemoteEditor tabId={tabId} path={editing} onClose={() => setEditing(null)} onSaved={() => parent(editing) === path && load(path)} />
      )}
    </div>
  );
}
