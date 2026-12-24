import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "../../lib/api";
import { choiceDialog } from "../../ui/Confirm";
import { freeName } from "./fileClipboard";

/**
 * Transfer queue: uploads/downloads run one at a time per SSH tab (tabs run in parallel), with
 * live progress, speed and cancel.
 */
export interface Job {
  key: string;
  tabId: string;
  upload: boolean;
  src: string;
  dest: string;
  /** Shown name (destination file/folder name). */
  name: string;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  bytes: number;
  total: number;
  filesDone: number;
  filesTotal: number;
  /** File being copied right now (inside a folder). */
  file: string;
  /** Bytes per second (smoothed). */
  speed: number;
  error?: string;
  /** Inside folders, keep files that already exist instead of replacing them. */
  skipExisting?: boolean;
  /** Files left alone because they existed. */
  skipped?: number;
  finished?: () => void;
}

let jobs: Job[] = [];
const subs = new Set<() => void>();
const changed = () => {
  jobs = [...jobs];
  subs.forEach((f) => f());
};
let seq = 0;
const speedAt = new Map<string, { t: number; bytes: number }>();

listen<{ transfer: string; file: string; filesDone: number; filesTotal: number; bytes: number; total: number }>(
  "sftp-transfer",
  (e) => {
    const p = e.payload;
    const j = jobs.find((x) => x.key === p.transfer);
    if (!j) return;
    const now = performance.now();
    const prev = speedAt.get(j.key);
    if (prev && now - prev.t > 300) {
      const inst = ((p.bytes - prev.bytes) * 1000) / (now - prev.t);
      j.speed = j.speed ? j.speed * 0.6 + inst * 0.4 : inst;
      speedAt.set(j.key, { t: now, bytes: p.bytes });
    } else if (!prev) speedAt.set(j.key, { t: now, bytes: p.bytes });
    Object.assign(j, { bytes: p.bytes, total: p.total, filesDone: p.filesDone, filesTotal: p.filesTotal, file: p.file || j.file });
    changed();
  },
);

function pump(tabId: string) {
  if (jobs.some((j) => j.tabId === tabId && j.status === "running")) return;
  const j = jobs.find((x) => x.tabId === tabId && x.status === "queued");
  if (!j) return;
  j.status = "running";
  changed();
  api
    .sftpTransfer(j.key, j.tabId, j.upload, j.src, j.dest, !!j.skipExisting)
    .then((r) => {
      j.status = "done";
      j.skipped = r.skipped;
      j.bytes = r.bytes;
      if (!j.total) j.total = r.bytes;
      j.filesDone = r.files;
    })
    .catch((e) => {
      const msg = String(e);
      j.status = msg.includes("Đã huỷ") ? "cancelled" : "error";
      j.error = j.status === "error" ? msg : undefined;
    })
    .finally(() => {
      speedAt.delete(j.key);
      j.speed = 0;
      changed();
      j.finished?.();
      pump(tabId);
    });
}

export interface TransferItem {
  src: string;
  dest: string;
  name: string;
  skipExisting?: boolean;
}

/** Queues transfers; resolves with their jobs once all of them have ended (done, failed or cancelled). */
export function enqueue(tabId: string, upload: boolean, items: TransferItem[]): Promise<Job[]> {
  const added = items.map<Job>((it) => ({
    key: `t${Date.now().toString(36)}-${seq++}`,
    tabId,
    upload,
    ...it,
    status: "queued",
    bytes: 0,
    total: 0,
    filesDone: 0,
    filesTotal: 0,
    file: "",
    speed: 0,
  }));
  const done = Promise.all(added.map((j) => new Promise<void>((res) => (j.finished = res)))).then(() => added);
  jobs.push(...added);
  changed();
  pump(tabId);
  return done;
}

export function cancelJob(key: string) {
  const j = jobs.find((x) => x.key === key);
  if (!j) return;
  if (j.status === "queued") {
    j.status = "cancelled";
    changed();
    j.finished?.();
  } else if (j.status === "running") api.sftpTransferCancel(key);
}

export function cancelAll(tabId: string) {
  jobs.filter((j) => j.tabId === tabId && (j.status === "queued" || j.status === "running")).forEach((j) => cancelJob(j.key));
}

/** Runs a failed or cancelled transfer again. */
export function retryJob(key: string) {
  const j = jobs.find((x) => x.key === key);
  if (!j || (j.status !== "error" && j.status !== "cancelled")) return;
  Object.assign(j, { status: "queued", bytes: 0, filesDone: 0, error: undefined, finished: undefined });
  changed();
  pump(j.tabId);
}

export function clearFinished(tabId: string) {
  jobs = jobs.filter((j) => j.tabId !== tabId || j.status === "queued" || j.status === "running");
  changed();
}

export function useJobs(tabId: string): Job[] {
  const [, setTick] = useState(0);
  useEffect(() => {
    const f = () => setTick((n) => n + 1);
    subs.add(f);
    return () => void subs.delete(f);
  }, []);
  return jobs.filter((j) => j.tabId === tabId);
}

export interface Planned {
  name: string;
  /** Merging into an existing folder, keeping the files already there. */
  skipExisting?: boolean;
}

/**
 * Asks what to do with names that already exist at the destination (like Explorer).
 * Returns the destination for each source name (missing: skipped), or null when cancelled.
 */
export async function resolveConflicts(names: string[], taken: Set<string>, isDir: (name: string) => boolean): Promise<Map<string, Planned> | null> {
  const clash = names.filter((n) => taken.has(n));
  const out = new Map<string, Planned>(names.map((n) => [n, { name: n }]));
  if (!clash.length) return out;
  const anyDir = clash.some(isDir);
  const choice = await choiceDialog({
    title: clash.length === 1 ? `"${clash[0]}" đã có ở nơi nhận` : `${clash.length} mục đã có ở nơi nhận`,
    message:
      (clash.length > 1 ? clash.slice(0, 6).map((n) => "• " + n).join("\n") + (clash.length > 6 ? `\n… và ${clash.length - 6} mục khác` : "") + "\n\n" : "") +
      "Ghi đè: thay file cũ bằng file mới" +
      (anyDir ? " (thư mục trùng tên được gộp, file trùng bên trong bị thay)" : "") +
      ".\n" +
      (anyDir ? "Gộp, giữ file cũ: thư mục được gộp, file đã có bên trong giữ nguyên, chỉ chép file còn thiếu.\n" : "") +
      "Giữ cả hai: đặt tên mới kiểu \"tên - Copy\".\nBỏ qua: không chép các mục trùng tên.",
    choices: [
      { value: "skip", label: "Bỏ qua" },
      { value: "rename", label: "Giữ cả hai" },
      ...(anyDir ? [{ value: "merge", label: "Gộp, giữ file cũ" }] : []),
      { value: "overwrite", label: "Ghi đè", kind: "danger" as const },
    ],
  });
  if (!choice) return null;
  const used = new Set(taken);
  for (const n of clash) {
    if (choice === "skip") out.delete(n);
    else if (choice === "rename") {
      const to = freeName(n, used, isDir(n));
      used.add(to);
      out.set(n, { name: to });
    } else if (choice === "merge") {
      // A clashing plain file is kept as it is; a folder is merged without replacing files.
      if (isDir(n)) out.set(n, { name: n, skipExisting: true });
      else out.delete(n);
    }
  }
  return out;
}
