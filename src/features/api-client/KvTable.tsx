import { open } from "@tauri-apps/plugin-dialog";
import Icon from "../../ui/Icon";
import type { KV } from "./apiClient";

interface Props {
  rows: KV[];
  onChange: (rows: KV[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  /** Allow a row's value to be a file (multipart). */
  files?: boolean;
  /** id of a <datalist> suggesting keys. */
  datalist?: string;
}

/** Editable key/value table with an always-present empty row at the end. */
export default function KvTable({ rows, onChange, keyPlaceholder = "Key", valuePlaceholder = "Value", files, datalist }: Props) {
  const set = (i: number, patch: Partial<KV>) => {
    if (i === rows.length) onChange([...rows, { key: "", value: "", enabled: true, ...patch }]);
    else onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  const remove = (i: number) => onChange(rows.filter((_, j) => j !== i));
  const all = [...rows, { key: "", value: "", enabled: true } as KV];

  const pickFile = async (i: number) => {
    const path = await open({ multiple: false, directory: false, title: "Chọn file" });
    if (typeof path === "string") set(i, { value: path, isFile: true });
  };

  return (
    <div className="kv">
      {all.map((r, i) => {
        const ghost = i === rows.length;
        return (
          <div key={i} className={"kv-row" + (ghost ? " ghost" : "") + (!r.enabled ? " off" : "")}>
            <input
              type="checkbox"
              checked={r.enabled}
              disabled={ghost}
              onChange={(e) => set(i, { enabled: e.target.checked })}
              title="Bật/tắt"
            />
            <input
              className="mono"
              value={r.key}
              placeholder={keyPlaceholder}
              list={datalist}
              onChange={(e) => set(i, { key: e.target.value })}
            />
            {files && r.isFile ? (
              <div className="kv-file mono" title={r.value}>
                <Icon name="paperclip" size={13} /> {r.value.split(/[\\/]/).pop() || "(chưa chọn)"}
              </div>
            ) : (
              <input className="mono" value={r.value} placeholder={valuePlaceholder} onChange={(e) => set(i, { value: e.target.value })} />
            )}
            {files && (
              <select
                value={r.isFile ? "file" : "text"}
                onChange={(e) => (e.target.value === "file" ? pickFile(i) : set(i, { isFile: false, value: "" }))}
                title="Kiểu giá trị"
              >
                <option value="text">Text</option>
                <option value="file">File</option>
              </select>
            )}
            <button className="kv-del icon-btn" disabled={ghost} onClick={() => remove(i)} title="Xoá"><Icon name="x" size={13} /></button>
          </div>
        );
      })}
    </div>
  );
}
