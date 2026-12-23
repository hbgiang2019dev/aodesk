import { api } from "../../lib/api";

/**
 * Copy / cut / paste between the SFTP panel, This PC and Windows Explorer.
 * Local files go on the Windows clipboard (Explorer can paste them, and files copied in Explorer can be
 * pasted here). Server files can't: they are kept here, with their paths as text on the clipboard.
 */
export type Clip =
  | { kind: "remote"; tabId: string; dir: string; names: string[]; cut: boolean }
  | { kind: "local"; paths: string[]; cut: boolean };

let clip: Clip | null = null;
let marker = "";
const subs = new Set<() => void>();
const changed = () => subs.forEach((f) => f());

export function onClipChange(f: () => void) {
  subs.add(f);
  return () => void subs.delete(f);
}

/** Paths currently cut (shown dimmed until pasted). */
export function cutPaths(): Set<string> {
  const c = clip;
  if (!c?.cut) return new Set();
  return new Set(c.kind === "local" ? c.paths : c.names.map((n) => remoteJoin(c.dir, n)));
}

export const remoteJoin = (dir: string, name: string) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);

export async function copyRemote(tabId: string, dir: string, names: string[], cut: boolean) {
  clip = { kind: "remote", tabId, dir, names, cut };
  marker = names.map((n) => remoteJoin(dir, n)).join("\n");
  await navigator.clipboard.writeText(marker).catch(() => {});
  changed();
}

export async function copyLocal(paths: string[], cut: boolean) {
  clip = { kind: "local", paths, cut };
  await api.clipboardSetFiles(paths);
  changed();
}

/** What a paste would bring in: the latest copy, here or in Explorer. */
export async function currentClip(): Promise<Clip | null> {
  if (clip?.kind === "remote") {
    const text = await navigator.clipboard.readText().catch(() => "");
    if (text === marker) return clip;
  }
  const files = await api.clipboardFiles().catch(() => [] as string[]);
  if (!files.length) return null;
  const same = clip?.kind === "local" && clip.paths.length === files.length && clip.paths.every((p, i) => p === files[i]);
  return { kind: "local", paths: files, cut: same ? clip!.cut : false };
}

/** After a cut has been pasted, it can't be pasted again. */
export function clipDone(c: Clip) {
  if (c.cut && clip && clip.kind === c.kind) {
    clip = null;
    changed();
  }
}

/** Explorer-style free name: "a.txt" → "a - Copy.txt" → "a - Copy (2).txt". */
export function freeName(name: string, taken: Set<string>, isDir: boolean): string {
  if (!taken.has(name)) return name;
  const dot = isDir ? -1 : name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 1; ; i++) {
    const n = `${stem} - Copy${i > 1 ? ` (${i})` : ""}${ext}`;
    if (!taken.has(n)) return n;
  }
}

export const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p;
