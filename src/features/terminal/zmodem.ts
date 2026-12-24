import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { downloadDir, join } from "@tauri-apps/api/path";
// zmodem.js has no types.
// @ts-expect-error untyped CommonJS module
import Zmodem from "zmodem.js/src/zmodem_browser";

const b64ToBytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function bytesToB64(chunks: Uint8Array[]): string {
  let s = "";
  for (const c of chunks) for (let i = 0; i < c.length; i += 0x8000) s += String.fromCharCode(...c.subarray(i, i + 0x8000));
  return btoa(s);
}
const kb = (n: number) => (n < 1048576 ? (n / 1024).toFixed(0) + " KB" : (n / 1048576).toFixed(1) + " MB");

/**
 * rz / sz in SSH terminals (ZMODEM, as in MobaXterm or SecureCRT): `sz file` on the server saves
 * into Downloads\AoDesk, `rz` asks which files of this PC to send. Other output goes to the
 * terminal unchanged.
 */
export function createZmodem(id: string, write: (d: Uint8Array) => void, status: (text: string) => void) {
  let sentry: any;
  try {
    sentry = new Zmodem.Sentry({
      to_terminal: (octets: number[]) => write(new Uint8Array(octets)),
      sender: (octets: number[]) => invoke("term_write_bytes", { id, data: Array.from(octets) }).catch(() => {}),
      on_retract: () => {},
      on_detect: (detection: any) => {
        const session = detection.confirm();
        if (session.type === "receive") receive(session);
        else send(session);
      },
    });
  } catch {
    sentry = null;
  }

  function receive(session: any) {
    status("ZMODEM: đang nhận file từ server…");
    const saved: string[] = [];
    session.on("offer", (xfer: any) => {
      const d = xfer.get_details();
      const chunks: Uint8Array[] = [];
      let got = 0;
      let last = 0;
      xfer.on("input", (payload: number[]) => {
        chunks.push(new Uint8Array(payload));
        got += payload.length;
        if (Date.now() - last > 300) {
          last = Date.now();
          status(`ZMODEM: ${d.name} ${kb(got)}${d.size ? " / " + kb(d.size) : ""}`);
        }
      });
      xfer.accept().then(async () => {
        const dir = await join(await downloadDir(), "AoDesk");
        const path = await invoke<string>("local_save_base64", { dir, name: d.name, data: bytesToB64(chunks) });
        saved.push(path);
      });
    });
    session.on("session_end", () => status(saved.length ? `ZMODEM: đã lưu ${saved.length} file vào ${saved[0].replace(/[\\/][^\\/]*$/, "")}` : "ZMODEM: kết thúc"));
    session.start();
  }

  async function send(session: any) {
    const picked = await open({ multiple: true, title: "Chọn file gửi lên server (rz)" });
    const paths = !picked ? [] : Array.isArray(picked) ? picked : [picked];
    if (!paths.length) {
      session.abort();
      status("ZMODEM: đã huỷ");
      return;
    }
    try {
      const files: File[] = [];
      for (const p of paths) {
        const [data, mtime] = await invoke<[string, number]>("local_read_base64", { path: p });
        files.push(new File([b64ToBytes(data)], p.split(/[\\/]/).pop()!, { lastModified: mtime * 1000 }));
      }
      await Zmodem.Browser.send_files(session, files, {
        on_progress: (_o: unknown, xfer: any) => {
          const d = xfer.get_details();
          status(`ZMODEM: gửi ${d.name} ${kb(xfer.get_offset())} / ${kb(d.size)}`);
        },
      });
      await session.close();
      status(`ZMODEM: đã gửi ${files.length} file`);
    } catch (e) {
      try {
        session.abort();
      } catch {
        /* already ended */
      }
      status("ZMODEM lỗi: " + String((e as Error)?.message ?? e));
    }
  }

  return {
    consume(d: Uint8Array) {
      if (!sentry) return write(d);
      try {
        sentry.consume(d);
      } catch (e) {
        // A broken transfer: show the bytes rather than lose output.
        write(d);
        status("ZMODEM lỗi: " + String((e as Error)?.message ?? e));
      }
    },
  };
}
