import { useEffect, useState } from "react";
import { api } from "../../lib/api";

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif)$/i;

const MIME: Record<string, string> = { jpg: "jpeg", jpeg: "jpeg", png: "png", gif: "gif", webp: "webp", bmp: "bmp", ico: "x-icon", svg: "svg+xml", avif: "avif" };

/** Shows an image from the server (read over SFTP). */
export default function ImagePreview({ tabId, path, onClose }: { tabId: string; path: string; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [size, setSize] = useState<[number, number] | null>(null);
  useEffect(() => {
    const ext = path.split(".").pop()!.toLowerCase();
    api.sftpReadBase64(tabId, path).then((b) => setSrc(`data:image/${MIME[ext] ?? ext};base64,${b}`), (e) => setError(String(e)));
  }, [tabId, path]);
  return (
    <div className="modal-backdrop" onMouseDown={onClose} onKeyDown={(e) => e.key === "Escape" && onClose()} tabIndex={-1}>
      <div className="modal wide image-preview" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="mono">{path.split("/").pop()}</h2>
        <div className="image-box">
          {error ? <div className="alert">{error}</div> : src ? <img src={src} alt="" onLoad={(e) => setSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])} /> : <span className="muted">Đang tải…</span>}
        </div>
        <div className="modal-actions">
          <span className="muted mono">{path}{size ? ` · ${size[0]}×${size[1]}` : ""}</span>
          <span className="spacer" />
          <button className="primary" autoFocus onClick={onClose}>
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}
