import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { api, TunnelStatusEvent } from "../../lib/api";
import { getSettings } from "../../lib/settings";

interface Track {
  running: boolean;
  /** Was running, then lost: the next "running" is a reconnect. */
  dropped: boolean;
  /** Never got up and the failure was already reported. */
  failReported: boolean;
}

async function notify(title: string, body: string) {
  if (!getSettings().tunnelNotify) return;
  let ok = await isPermissionGranted();
  if (!ok) ok = (await requestPermission()) === "granted";
  if (ok) sendNotification({ title, body });
}

/** Windows notifications for tunnel drops and reconnects (works while the window is in the tray). */
export default function TunnelNotifier() {
  useEffect(() => {
    const track = new Map<string, Track>();
    const name = async (id: string) => (await api.listTunnels().catch(() => [])).find((t) => t.id === id)?.name ?? "Tunnel";
    const unlisten = listen<TunnelStatusEvent>("tunnel-status", async ({ payload: { id, status } }) => {
      const t = track.get(id) ?? { running: false, dropped: false, failReported: false };
      track.set(id, t);
      if (status.state === "running") {
        if (t.dropped) notify(`${await name(id)}: đã kết nối lại`, "Tunnel chạy bình thường trở lại.");
        Object.assign(t, { running: true, dropped: false, failReported: false });
      } else if (status.state === "error") {
        if (t.running) {
          Object.assign(t, { running: false, dropped: true });
          notify(`${await name(id)}: mất kết nối`, status.message);
        } else if (!t.dropped && !t.failReported) {
          t.failReported = true;
          notify(`${await name(id)}: không chạy được`, status.message);
        }
      } else if (status.state === "stopped") {
        track.delete(id);
      }
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);
  return null;
}
