const KEY = (k: string) => "aodesk.history." + k;
const MAX = 500;

/** Commands typed in tabs of a session (key: session id, or "local"), newest first, no duplicates. */
export function getHistory(key: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(KEY(key)) ?? "[]");
  } catch {
    return [];
  }
}

export function addHistory(key: string, line: string) {
  const t = line.trim();
  if (!t || t.length > 2000) return;
  // Lines that look like secrets are not kept.
  if (/\b(password|passwd|token|secret)\s*[=:]/i.test(t)) return;
  const list = [t, ...getHistory(key).filter((x) => x !== t)].slice(0, MAX);
  localStorage.setItem(KEY(key), JSON.stringify(list));
}

export function removeHistory(key: string, line: string) {
  localStorage.setItem(KEY(key), JSON.stringify(getHistory(key).filter((x) => x !== line)));
}

export function clearHistory(key: string) {
  localStorage.removeItem(KEY(key));
}
