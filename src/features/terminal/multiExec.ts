/** Tabs that receive what is typed in any one of them (MobaXterm's "multi-execution"). */
export const multiExec = {
  active: false,
  ids: new Set<string>(),
};

/** Sends text typed in tab `from` to the other tabs taking part. */
export function writeMulti(from: string, data: string, write: (id: string, data: string) => void) {
  if (!multiExec.active || !multiExec.ids.has(from)) return;
  for (const id of multiExec.ids) if (id !== from) write(id, data);
}
