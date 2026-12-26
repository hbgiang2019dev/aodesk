import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../../lib/api";
import { choiceDialog } from "../../ui/Confirm";

/** Asks the format and a file, then writes the result there. */
export async function exportResult(name: string, render: (format: "csv" | "json" | "sql") => string) {
  const f = (await choiceDialog({
    title: "Xuất dữ liệu đang hiện",
    choices: [
      { value: "csv", label: "CSV (Excel)", kind: "primary" },
      { value: "json", label: "JSON" },
      { value: "sql", label: "Câu INSERT" },
    ],
  })) as "csv" | "json" | "sql" | null;
  if (!f) return;
  const path = await save({ title: "Lưu file", defaultPath: `${name}.${f}`, filters: [{ name: f.toUpperCase(), extensions: [f] }] });
  if (!path) return;
  // BOM so Excel reads UTF-8 CSV correctly.
  await api.writeText(path, (f === "csv" ? String.fromCharCode(0xfeff) : "") + render(f));
}
