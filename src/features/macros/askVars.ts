import { ask } from "../../ui/Prompt";
import { confirmDialog } from "../../ui/Confirm";
import { Macro, parseScript } from "./macroScript";

/** Asks the # ask / # secret values of a macro. Null when cancelled or the script has errors. */
export async function askVars(m: Macro): Promise<{ vars: Record<string, string>; secrets: string[] } | null> {
  const { vars, errors } = parseScript(m.script);
  if (errors.length) {
    await confirmDialog({ title: "Script có lỗi", message: errors.join("\n"), okText: "OK" });
    return null;
  }
  const out: Record<string, string> = {};
  const secrets: string[] = [];
  for (const v of vars) {
    const val = await ask({ title: m.name, label: v.prompt + (v.prompt !== v.name ? ` ({{${v.name}}})` : ""), initial: v.def, password: v.secret, okText: "Tiếp" });
    if (val === null) return null;
    out[v.name] = val;
    if (v.secret) secrets.push(val);
  }
  return { vars: out, secrets };
}
