import { useState } from "react";
import { formatBytes, HISTORY, Rate } from "./tunnelStats";

/** Series colours, per theme in app.css (--series-sent/-received). Both pairs pass the palette checks
 * (lightness band, CVD separation, contrast): dark #6d8dff/#d4881a on #131720, light #4263eb/#c26a00 on #fff. */
export const SENT_COLOR = "var(--series-sent)";
export const RECEIVED_COLOR = "var(--series-received)";

const W = 150;
const H = 34;

/** Last minute of a tunnel's traffic: two 2px lines on one shared scale, with a hover readout. */
export default function TrafficChart({ data }: { data: Rate[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((r) => Math.max(r.sent, r.received)));
  // Right-aligned: the newest sample is at the right edge.
  const x = (i: number) => W - 2 - (data.length - 1 - i) * ((W - 4) / (HISTORY - 1));
  const y = (v: number) => H - 3 - (v / max) * (H - 6);
  const path = (key: keyof Rate) => data.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(r[key]).toFixed(1)}`).join("");
  const h = hover !== null ? data[hover] : null;

  return (
    <div className="traffic-chart">
      <svg
        width={W}
        height={H}
        onMouseMove={(e) => {
          if (!data.length) return;
          const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
          const step = (W - 4) / (HISTORY - 1);
          const i = Math.round(data.length - 1 - (W - 2 - px) / step);
          setHover(Math.max(0, Math.min(data.length - 1, i)));
        }}
        onMouseLeave={() => setHover(null)}
      >
        <line x1={0} x2={W} y1={H - 2.5} y2={H - 2.5} className="traffic-base" />
        {data.length > 1 && (
          <>
            <path d={path("received")} stroke={RECEIVED_COLOR} />
            <path d={path("sent")} stroke={SENT_COLOR} />
          </>
        )}
        {hover !== null && h && (
          <>
            <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="traffic-cross" />
            <circle cx={x(hover)} cy={y(h.received)} r={3} fill={RECEIVED_COLOR} className="traffic-dot" />
            <circle cx={x(hover)} cy={y(h.sent)} r={3} fill={SENT_COLOR} className="traffic-dot" />
          </>
        )}
      </svg>
      {h && hover !== null && (
        <div className="traffic-tip">
          <div className="muted">{data.length - 1 - hover === 0 ? "bây giờ" : `${data.length - 1 - hover}s trước`}</div>
          <div>
            <i style={{ background: SENT_COLOR }} /> Gửi {formatBytes(h.sent)}/s
          </div>
          <div>
            <i style={{ background: RECEIVED_COLOR }} /> Nhận {formatBytes(h.received)}/s
          </div>
        </div>
      )}
    </div>
  );
}
