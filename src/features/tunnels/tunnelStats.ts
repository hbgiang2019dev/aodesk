import { api, TunnelStats } from "../../lib/api";

/** Seconds of traffic history kept for the charts. */
export const HISTORY = 60;

export interface Rate {
  sent: number;
  received: number;
}

let last: { at: number; stats: Record<string, TunnelStats> } | null = null;
/** Per tunnel: bytes/second, oldest first. Kept while the app runs (survives leaving the page). */
export const history = new Map<string, Rate[]>();

/** Reads the counters and appends the rate since the previous reading. */
export async function sample(): Promise<Record<string, TunnelStats>> {
  const stats = await api.tunnelStats();
  const now = Date.now();
  if (last) {
    const secs = Math.max(0.2, (now - last.at) / 1000);
    for (const [id, s] of Object.entries(stats)) {
      const prev = last.stats[id];
      const rate = prev
        ? { sent: Math.max(0, (s.sent - prev.sent) / secs), received: Math.max(0, (s.received - prev.received) / secs) }
        : { sent: 0, received: 0 };
      const h = history.get(id) ?? [];
      h.push(rate);
      if (h.length > HISTORY) h.splice(0, h.length - HISTORY);
      history.set(id, h);
    }
  }
  last = { at: now, stats };
  return stats;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
