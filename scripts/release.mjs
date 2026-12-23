// Builds signed installers and the update manifest (latest.json) for AoDesk.
//
//   pnpm release <base-url> ["release notes"] [--no-build]
//
// --no-build: only (re)write latest.json for installers already built (e.g. to change the URL).
//
// <base-url> is where the installer files will be downloadable, e.g.
//   https://github.com/<owner>/<repo>/releases/download/v0.3.0
//   https://files.example.com/aodesk/0.3.0
// Output: release/<version>/ with the .msi, the -setup.exe, their .sig files and latest.json.
// Upload all of them to <base-url>, and latest.json also to the address set in
// Settings → "Địa chỉ kiểm tra cập nhật" (e.g. .../releases/latest/download/latest.json).
//
// Signing key: TAURI_SIGNING_PRIVATE_KEY (path or key text), else ~/.tauri/aodesk-updater.key.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const noBuild = args.includes("--no-build");
const [baseArg, rawNotes = ""] = args.filter((a) => a !== "--no-build");
// "\n" in the notes means a line break (handy on a one-line command).
const notes = rawNotes.replace(/\\n/g, "\n");
if (!baseArg || !/^https?:\/\//.test(baseArg)) {
  console.error('Cách dùng: pnpm release <base-url> ["ghi chú phiên bản"]');
  process.exit(1);
}
const base = baseArg.replace(/\/+$/, "");
const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const conf = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const version = conf.version;

const env = { ...process.env };
if (!env.TAURI_SIGNING_PRIVATE_KEY) {
  const key = join(homedir(), ".tauri", "aodesk-updater.key");
  if (!existsSync(key)) {
    console.error(`Không thấy khoá ký ${key}. Đặt TAURI_SIGNING_PRIVATE_KEY hoặc tạo bằng: pnpm tauri signer generate -w "${key}"`);
    process.exit(1);
  }
  env.TAURI_SIGNING_PRIVATE_KEY = key;
}
env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= "";

if (!noBuild) {
  console.log(`Build AoDesk ${version}…`);
  const build = spawnSync("pnpm", ["tauri", "build"], { cwd: root, env, stdio: "inherit", shell: true });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const bundle = join(root, "src-tauri", "target", "release", "bundle");
const find = (dir, test) => {
  const d = join(bundle, dir);
  const f = existsSync(d) ? readdirSync(d).find((n) => n.includes(`_${version}_`) && test(n)) : undefined;
  return f ? join(d, f) : null;
};
const msi = find("msi", (n) => n.endsWith(".msi"));
const nsis = find("nsis", (n) => n.endsWith("-setup.exe"));
if (!msi && !nsis) {
  console.error("Không tìm thấy bộ cài vừa build.");
  process.exit(1);
}

const out = join(root, "release", version);
mkdirSync(out, { recursive: true });
const platforms = {};
for (const [kind, file] of [["msi", msi], ["nsis", nsis]]) {
  if (!file) continue;
  const name = file.split(/[\\/]/).pop();
  if (!existsSync(file + ".sig")) {
    console.error(`Thiếu chữ ký ${name}.sig (createUpdaterArtifacts phải bật).`);
    process.exit(1);
  }
  copyFileSync(file, join(out, name));
  copyFileSync(file + ".sig", join(out, name + ".sig"));
  platforms[`windows-x86_64-${kind}`] = {
    signature: readFileSync(file + ".sig", "utf8").trim(),
    url: `${base}/${encodeURIComponent(name)}`,
  };
}
// Fallback for updaters that don't know their bundle type: the MSI (how AoDesk is usually installed).
platforms["windows-x86_64"] = platforms["windows-x86_64-msi"] ?? platforms["windows-x86_64-nsis"];

const manifest = { version, notes, pub_date: new Date().toISOString(), platforms };
writeFileSync(join(out, "latest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`\nXong: ${out}`);
console.log("Tải tất cả file trong thư mục đó lên", base);
