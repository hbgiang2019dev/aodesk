import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

const SCRIPT =
  "export LC_ALL=C; head -1 /proc/stat; grep -E '^(MemTotal|MemAvailable):' /proc/meminfo; df -kP / | tail -1; cat /proc/loadavg; cat /proc/uptime; nproc 2>/dev/null";

export interface Stats {
  cpu: number | null;
  memUsed: number;
  memTotal: number;
  diskUsed: number;
  diskTotal: number;
  load: string;
  uptime: number;
  cores: number;
}

/** Parses the output of SCRIPT. `prev`: last /proc/stat totals, for the CPU percentage. */
export function parseStats(out: string, prev: { idle: number; total: number } | null): { stats: Stats; cpuTimes: { idle: number; total: number } } | null {
  const lines = out.split("\n");
  const cpuLine = lines.find((l) => l.startsWith("cpu "));
  if (!cpuLine) return null;
  const nums = cpuLine.trim().split(/\s+/).slice(1).map(Number);
  const idle = nums[3] + (nums[4] || 0);
  const total = nums.reduce((a, b) => a + b, 0);
  const cpu = prev && total > prev.total ? Math.max(0, Math.min(100, (1 - (idle - prev.idle) / (total - prev.total)) * 100)) : null;
  const kb = (re: RegExp) => Number(out.match(re)?.[1] ?? 0) * 1024;
  const memTotal = kb(/MemTotal:\s+(\d+)/);
  const memUsed = memTotal - kb(/MemAvailable:\s+(\d+)/);
  const df = lines.find((l) => /^\S+\s+\d+\s+\d+\s+\d+\s+\d+%/.test(l))?.trim().split(/\s+/);
  const load = lines.find((l) => /^\d+\.\d+ \d+\.\d+ \d+\.\d+ /.test(l)) ?? "";
  const upLine = lines.find((l) => /^\d+\.\d+ \d+\.\d+\s*$/.test(l));
  const cores = Number(lines.filter((l) => /^\d+\s*$/.test(l)).pop() ?? 0);
  return {
    stats: {
      cpu,
      memUsed,
      memTotal,
      diskUsed: df ? Number(df[2]) * 1024 : 0,
      diskTotal: df ? Number(df[1]) * 1024 : 0,
      load: load.split(" ").slice(0, 3).join(" "),
      uptime: upLine ? Number(upLine.split(" ")[0]) : 0,
      cores,
    },
    cpuTimes: { idle, total },
  };
}

const gb = (n: number) => (n >= 1 << 30 ? (n / (1 << 30)).toFixed(1) + "G" : (n / (1 << 20)).toFixed(0) + "M");
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const ago = (s: number) => {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};
const level = (p: number) => (p >= 90 ? "crit" : p >= 75 ? "warn" : "");

/** Small bar in the corner of an SSH tab: CPU, RAM, disk /, load, uptime (Linux servers). */
export default function ServerStats({ id, active }: { id: string; active: boolean }) {
  const [s, setS] = useState<Stats | null>(null);
  const [failed, setFailed] = useState(false);
  const prev = useRef<{ idle: number; total: number } | null>(null);
  useEffect(() => {
    if (!active || failed) return;
    let stop = false;
    const tick = async () => {
      try {
        const [out] = await invoke<[string, number]>("ssh_side_exec", { id, command: SCRIPT, timeoutMs: 8000 });
        const r = parseStats(out, prev.current);
        if (!r) return setFailed(true); // not Linux
        prev.current = r.cpuTimes;
        if (!stop) setS(r.stats);
      } catch {
        /* connection busy or lost: try next time */
      }
    };
    tick();
    const t = window.setInterval(tick, 5000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [id, active, failed]);
  if (!s || failed) return null;
  const mem = pct(s.memUsed, s.memTotal);
  const disk = pct(s.diskUsed, s.diskTotal);
  return (
    <div className="term-stats" title={`RAM ${gb(s.memUsed)}/${gb(s.memTotal)} · Ổ / ${gb(s.diskUsed)}/${gb(s.diskTotal)} · load (1/5/15 phút) ${s.load}${s.cores ? " trên " + s.cores + " CPU" : ""}`}>
      <span className={level(s.cpu ?? 0)}>CPU {s.cpu === null ? "…" : Math.round(s.cpu) + "%"}</span>
      <span className={level(mem)}>RAM {mem}%</span>
      <span className={level(disk)}>/ {disk}%</span>
      <span>load {s.load.split(" ")[0]}</span>
      <span>up {ago(s.uptime)}</span>
    </div>
  );
}
