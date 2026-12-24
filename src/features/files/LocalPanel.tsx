import { useEffect, useRef, useState } from "react";
import Icon from "../../ui/Icon";
import { useMultiSelect } from "../../lib/selection";
import { openMenu } from "../../ui/ContextMenu";
import { api, LocalEntry } from "../../lib/api";
import { formatSize, formatTime, joinLocal, startFileDrag } from "../../lib/files";
import { ask } from "../../ui/Prompt";
import { confirmDialog } from "../../ui/Confirm";
import { Clip, clipDone, copyLocal, currentClip, cutPaths, freeName, onClipChange, baseName } from "./fileClipboard";

interface Props {
  visible: boolean;
  /** Changes whenever files may have been added to the current folder (downloads). */
  refreshKey: number;
  onPathChange: (path: string) => void;
  /** Uploads local files to the remote panel's folder; undefined when no SFTP panel is active. */
  onUpload?: (paths: string[]) => void;
  /** Request to open a folder; `seq` changes on every request. */
  goTo?: { path: string; seq: number };
  /** Paste of server files copied in an SFTP panel: download them into `dest`. */
  onPasteRemote?: (clip: Extract<Clip, { kind: "remote" }>, dest: string, taken: Set<string>) => Promise<void>;
}

export default function LocalPanel({ visible, refreshKey, onPathChange, onUpload, goTo, onPasteRemote }: Props) {
  const [path, setPath] = useState<string | null>(null);
  const [parent, setParent] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [entries, setEntries] = useState<LocalEntry[]>([]);
  const [error, setError] = useState("");
  const { selected, click, only, clear, all, setSelected, cursor, nav } = useMultiSelect(entries.map((e) => e.name));
  const listRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const back = useRef<string[]>([]);
  const forward = useRef<string[]>([]);
  const historyMove = useRef(false);
  const [notice, setNotice] = useState("");
  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(""), 3000);
  };
  const [, setClipTick] = useState(0);
  useEffect(() => onClipChange(() => setClipTick((n) => n + 1)), []);
  useEffect(() => {
    if (cursor) listRef.current?.querySelector(`[data-name="${CSS.escape(cursor)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  async function load(p?: string, keepSelection = false) {
    setError("");
    try {
      const l = await api.localList(p);
      if (!historyMove.current && path !== null && l.path !== path) {
        back.current.push(path);
        forward.current = [];
      }
      historyMove.current = false;
      setPath(l.path);
      setParent(l.parent);
      setInput(l.path);
      setEntries(l.entries);
      if (keepSelection) setSelected((cur) => new Set(l.entries.map((e) => e.name).filter((n) => cur.has(n))));
      else clear();
      onPathChange(l.path);
    } catch (e) {
      historyMove.current = false;
      setError(String(e));
      setInput(path ?? "");
    }
  }

  function goHistory(dir: "back" | "forward") {
    const from = dir === "back" ? back.current : forward.current;
    const to = dir === "back" ? forward.current : back.current;
    const target = from.pop();
    if (target === undefined || path === null) return;
    to.push(path);
    historyMove.current = true;
    load(target);
  }

  /** Ctrl+C / Ctrl+X: files go on the Windows clipboard (Explorer can paste them too). */
  async function copySelection(cut: boolean) {
    if (!chosen.length) return;
    try {
      await copyLocal(chosen.map(full), cut);
      flash(`${cut ? "Đã cắt" : "Đã copy"} ${chosen.length} mục · dán được ở đây, ở Server hoặc trong Explorer`);
    } catch (e) {
      setError(String(e));
    }
  }

  /** Ctrl+V: files from This PC/Explorer are copied or moved here; server files are downloaded here. */
  async function paste() {
    if (!path) return;
    const c = await currentClip();
    if (!c) return flash("Clipboard không có file nào");
    const taken = new Set(entries.map((e) => e.name));
    try {
      if (c.kind === "remote") {
        if (!onPasteRemote) return setError("Tab SSH chứa file đã copy không còn mở");
        flash(`Đang tải xuống ${c.names.length} mục…`);
        await onPasteRemote(c, path, taken);
        flash(`Đã tải xuống ${c.names.length} mục`);
      } else {
        const sameDir = c.paths.every((p) => p.slice(0, p.length - baseName(p).length).replace(/[\\/]+$/, "") === path.replace(/[\\/]+$/, ""));
        if (c.cut && sameDir) return;
        const pairs: [string, string][] = c.paths.map((p) => {
          const to = freeName(baseName(p), taken, false);
          taken.add(to);
          return [p, joinLocal(path, to)];
        });
        flash(`Đang ${c.cut ? "chuyển" : "copy"} ${pairs.length} mục…`);
        await api.localCopy(pairs, c.cut);
        clipDone(c);
        flash(`Đã ${c.cut ? "chuyển" : "copy"} ${pairs.length} mục`);
      }
    } catch (e) {
      setError(String(e));
    }
    await load(path, true);
  }

  async function newFolder() {
    if (!path) return;
    const taken = new Set(entries.map((e) => e.name));
    const name = (await ask({ title: "Thư mục mới (máy này)", label: "Tên thư mục", initial: freeName("New folder", taken, true) }))?.trim();
    if (!name) return;
    try {
      await api.localMkdir(joinLocal(path, name));
      await load(path);
      only(name);
    } catch (e) {
      setError(String(e));
    }
  }

  useEffect(() => {
    if (visible && path === null && !goTo) load();
  }, [visible]);

  useEffect(() => {
    if (goTo) load(goTo.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTo?.seq]);

  useEffect(() => {
    if (path !== null) load(path, true);
  }, [refreshKey]);

  const full = (e: LocalEntry) => joinLocal(path ?? "", e.name);
  // The drive list ("") can't be uploaded.
  const chosen = path ? entries.filter((e) => selected.has(e.name)) : [];

  /** Uploads files and folders (recursively) into the SFTP panel's current folder. */
  function upload(list: LocalEntry[]) {
    if (!list.length) return;
    if (!onUpload) return setError("Chưa có tab SSH nào đang kết nối");
    onUpload(list.map(full));
  }

  async function rename(e: LocalEntry) {
    if (!path) return;
    const name = (await ask({ title: "Đổi tên (máy này)", label: "Tên mới", initial: e.name, okText: "Đổi tên" }))?.trim();
    if (!name || name === e.name) return;
    if (/[\\/:*?"<>|]/.test(name)) return setError('Tên không được chứa \\ / : * ? " < > |');
    try {
      await api.localRename(full(e), joinLocal(path, name));
      await load(path);
      only(name);
    } catch (err) {
      setError(String(err));
    }
  }

  /** Deletes to the Recycle Bin; Shift+Delete deletes for good (always asks). */
  async function remove(list: LocalEntry[], permanent = false) {
    if (!list.length || !path) return;
    const one = list.length === 1 ? list[0] : null;
    const shown = list.slice(0, 6).map((e) => "• " + e.name + (e.isDir ? "\\" : "")).join("\n");
    const what = one ? `${one.isDir ? "thư mục" : "file"} "${one.name}"` : `${list.length} mục`;
    const ok = await confirmDialog({
      title: permanent ? `Xoá vĩnh viễn ${what}?` : `Chuyển ${what} vào Thùng rác?`,
      message:
        (one ? full(one) : `Trong ${path}:\n${shown}${list.length > 6 ? `\n… và ${list.length - 6} mục khác` : ""}`) +
        (permanent ? "\nKhông thể khôi phục." : ""),
      danger: true,
      okText: permanent ? "Xoá vĩnh viễn" : "Xoá",
      // Moving to the Recycle Bin can be undone, so it may skip the question; deleting for good always asks.
      skipKey: permanent ? undefined : "localDelete",
    });
    if (!ok) return;
    try {
      await api.localRemove(list.map(full), permanent);
    } catch (err) {
      setError(String(err));
    }
    await load(path);
  }

  async function copySelectionOf(list: LocalEntry[], cut: boolean) {
    await copyLocal(list.map(full), cut).catch((err) => setError(String(err)));
    flash(`${cut ? "Đã cắt" : "Đã copy"} ${list.length} mục`);
  }

  function rowMenu(ev: React.MouseEvent, e: LocalEntry) {
    let list = chosen;
    if (!selected.has(e.name)) {
      only(e.name);
      list = path ? [e] : [];
    }
    openMenu(ev, [
      ...(list.length === 1 && e.isDir ? [{ label: "Mở thư mục", onClick: () => load(full(e)) }] : []),
      {
        label: list.length > 1 ? `Tải lên server ${list.length} mục` : "Tải lên server",
        onClick: () => upload(list),
        disabled: !onUpload || !list.length,
      },
      {
        label: list.length > 1 ? "Copy các đường dẫn" : "Copy đường dẫn",
        onClick: () => navigator.clipboard.writeText(list.map(full).join("\n")),
        disabled: !list.length,
        separator: true,
      },
      { label: "Copy (Ctrl+C)", onClick: () => copySelectionOf(list, false), disabled: !list.length },
      { label: "Cắt (Ctrl+X)", onClick: () => copySelectionOf(list, true), disabled: !list.length },
      { label: "Dán vào đây (Ctrl+V)", onClick: paste, disabled: !path },
      { label: "Đổi tên (F2)", onClick: () => rename(list[0]), disabled: list.length !== 1, separator: true },
      { label: "Xoá vào Thùng rác (Delete)", onClick: () => remove(list), disabled: !list.length, danger: true, separator: true },
      { label: "Xoá vĩnh viễn (Shift+Delete)", onClick: () => remove(list, true), disabled: !list.length, danger: true },
    ]);
  }

  async function mkdir() {
    if (!path) return;
    const name = await ask({ title: "Thư mục mới (máy này)", label: "Tên thư mục" });
    if (!name) return;
    try {
      await api.localMkdir(joinLocal(path, name));
      await load(path);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="sftp" data-file-drop="local" style={{ display: visible ? "flex" : "none" }}>
      <div className="pane-title">
        <Icon name="monitor" size={13} /> This PC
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
          placeholder="Ổ đĩa"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setInput(path ?? "");
              listRef.current?.focus();
            }
          }}
        />
      </form>
      <div className="sftp-toolbar">
        <button className="icon-btn" title="Thư mục cha (Backspace)" disabled={parent === null} onClick={() => parent !== null && load(parent)}><Icon name="arrowUp" size={15} /></button>
        <button className="icon-btn" title="Tải lại" onClick={() => load(path ?? undefined)}><Icon name="refresh" size={15} /></button>
        <button className="icon-btn" title="Thư mục home" onClick={() => load()}><Icon name="home" size={15} /></button>
        <button className="icon-btn" title="Ổ đĩa" onClick={() => load("")}><Icon name="drive" size={15} /></button>
        <span className="tb-sep" />
        <button className="icon-btn" title="Thư mục mới" disabled={!path} onClick={mkdir}><Icon name="folderPlus" size={15} /></button>
        <span className="spacer" />
        <button className="icon-btn" title="Đổi tên (F2)" disabled={chosen.length !== 1} onClick={() => rename(chosen[0])}><Icon name="pencil" size={15} /></button>
        <button title="Xoá vào Thùng rác (Delete) · Shift+click: xoá vĩnh viễn" className="icon-btn danger" disabled={!chosen.length} onClick={(ev) => remove(chosen, ev.shiftKey)}><Icon name="trash" size={15} /></button>
        <button className="icon-btn" title="Tải lên server (vào thư mục SFTP đang mở)" disabled={!chosen.length || !onUpload} onClick={() => upload(chosen)}><Icon name="upload" size={15} /></button>
      </div>

      {error && <div className="alert small">{error}</div>}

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
            navigator.clipboard.writeText(chosen.map(full).join("\n"));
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
          if (ev.key === "F5" || (ctrl && k === "r")) return handled(), load(path ?? undefined, true);
          if (ev.altKey && ev.key === "ArrowLeft") return handled(), goHistory("back");
          if (ev.altKey && ev.key === "ArrowRight") return handled(), goHistory("forward");
          if ((ev.key === "Backspace" || (ev.altKey && ev.key === "ArrowUp")) && parent !== null) return handled(), load(parent);
          if (ev.key === "Escape") return clear();
          if (ev.key === "Delete" && chosen.length) return handled(), remove(chosen, ev.shiftKey);
          if (ev.key === "F2" && chosen.length === 1) return handled(), rename(chosen[0]);
          if (ev.key === "Enter" && selected.size === 1) {
            handled();
            const e = entries.find((x) => selected.has(x.name))!;
            return e.isDir ? load(full(e)) : upload([e]);
          }
          if (ev.key === "ContextMenu" || (ev.shiftKey && ev.key === "F10")) {
            handled();
            const name = cursor ?? chosen[0]?.name;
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
          if (ev.target !== ev.currentTarget || !path) return;
          openMenu(ev, [
            { label: "Dán (Ctrl+V)", onClick: paste },
            { label: "Thư mục mới (Ctrl+Shift+N)", onClick: newFolder },
            { label: "Tải lại (F5)", onClick: () => load(path, true), separator: true },
          ]);
        }}
      >
        {entries.map((e) => (
          <div
            key={e.name}
            data-name={e.name}
            className={
              "sftp-row" +
              (selected.has(e.name) ? " selected" : "") +
              (cursor === e.name ? " cursor" : "") +
              (path && cutPaths().has(full(e)) ? " cut" : "")
            }
            onClick={(ev) => click(ev, e.name)}
            onContextMenu={(ev) => rowMenu(ev, e)}
            onPointerDown={(ev) => {
              if (ev.shiftKey || ev.ctrlKey || !path) return;
              // Dragging a selected row drags the whole selection (files and folders).
              const list = selected.has(e.name) ? chosen : [e];
              const label = list.length > 1 ? `${list.length} mục` : e.name;
              startFileDrag(
                ev,
                "local",
                label,
                () => upload(list),
                path ? () => api.startFileDrag(list.map(full)).catch((err) => setError(String(err))) : undefined,
              );
            }}
            onDoubleClick={() => (e.isDir ? load(full(e)) : upload([e]))}
            title={formatTime(e.mtime)}
          >
            <Icon name={path === "" ? "drive" : e.isDir ? "folder" : "file"} size={15} className={"sftp-icon" + (e.isDir ? " is-dir" : "")} />
            <span className="sftp-name">{e.name}</span>
            <span className="sftp-size">{e.isDir ? "" : formatSize(e.size)}</span>
          </div>
        ))}
        {!error && path !== null && entries.length === 0 && <div className="sftp-empty">Thư mục trống</div>}
      </div>
      {(notice || chosen.length > 1) && (
        <div className="sftp-status">{notice || `Đã chọn ${chosen.length} mục · kéo sang panel Server để tải lên`}</div>
      )}
    </div>
  );
}
