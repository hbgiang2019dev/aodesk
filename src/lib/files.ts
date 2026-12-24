import { startPointerDrag } from "./drag";

// Helpers shared by the remote (SFTP) and local file panels.

export function formatSize(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

export function formatTime(t?: number | null) {
  if (!t) return "";
  const d = new Date(t * 1000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Joins a local folder and a name with the platform's separator ("" is the Windows drive list). */
export function joinLocal(dir: string, name: string) {
  if (!dir) return name;
  const sep = dir.includes("\\") || /^[A-Za-z]:/.test(dir) ? "\\" : "/";
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

export type Side = "local" | "remote";

/** Drags file rows between the local and remote panels (elements marked with data-file-drop). */
export function startFileDrag(
  e: { button: number; clientX: number; clientY: number },
  source: Side,
  label: string,
  onDrop: (target: Side) => void,
  /** Dragged out of the window: hand the files to Windows (Explorer, desktop…). */
  onLeaveWindow?: () => void,
) {
  startPointerDrag(e, {
    onLeaveWindow,
    label,
    selector: "[data-file-drop]",
    accept: (el) => (el.dataset.fileDrop && el.dataset.fileDrop !== source ? el.dataset.fileDrop : null),
    onDrop: (v) => onDrop(v as Side),
  });
}
