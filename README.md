# AoDesk

AoDesk (AnyOne Desk): terminal SSH nhiều tab, SFTP, quản lý SSH tunnel chạy nền dưới khay hệ thống và gọi API như Postman. Viết bằng Tauri 2 + React + TypeScript (Vite) + Rust.

## Phát triển

```sh
pnpm install
pnpm tauri dev
```

Kiểm tra: `pnpm build` (TypeScript + Vite), `cd src-tauri && cargo test --lib` (Rust).

## Phát hành

```sh
pnpm release <địa-chỉ-chứa-file> "ghi chú phiên bản"   # build, ký, tạo release/<version>/ và latest.json
```

Bản chính thức phát hành ở https://github.com/hbgiang2019dev/aodesk/releases. Mỗi bản:
1. Tăng `version` trong `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `package.json`.
2. `pnpm release https://github.com/hbgiang2019dev/aodesk/releases/download/v<version> "ghi chú"`
3. Tạo Release tag `v<version>` trên GitHub, đính kèm mọi file trong `release/<version>/` (msi, setup.exe, .sig, latest.json).

App đã cài tự tìm `https://github.com/hbgiang2019dev/aodesk/releases/latest/download/latest.json`. Xem chi tiết ở đầu `scripts/release.mjs`. Khoá ký nằm ngoài repo: `~/.tauri/aodesk-updater.key`.

## Cấu trúc thư mục

```
src/                       Frontend (React + TypeScript)
  main.tsx                 Điểm vào
  app/App.tsx              Khung app: thanh điều hướng, các trang
  styles/app.css           Toàn bộ CSS (biến màu ở đầu file)
  lib/                     Dùng chung, không phụ thuộc tính năng nào
    api.ts                 Gọi backend (Tauri invoke) + kiểu dữ liệu
    settings.ts            Cài đặt lưu trong localStorage
    selection.ts           Chọn nhiều + điều khiển bằng bàn phím kiểu Explorer
    files.ts, drag.ts      Định dạng kích thước/thời gian, kéo thả
    updates.ts             Kiểm tra / cài bản cập nhật
  ui/                      Thành phần giao diện dùng chung
    Icon.tsx               Bộ icon + logo
    Confirm, Prompt, ContextMenu, CollapsibleSide
  features/                Mỗi tính năng một thư mục
    terminal/              Trang Terminal: tab, chia khung, xterm, snippets, theme
    sessions/              Danh sách session, form session, import/export
    files/                 Panel SFTP, panel This PC, sửa file từ xa, copy/dán
    tunnels/               Trang Tunnels, biểu đồ lưu lượng, thông báo
    api-client/            Trang API (giống Postman)
    settings/              Trang Cài đặt

src-tauri/src/             Backend (Rust)
  lib.rs                   Khởi tạo app, plugin, đăng ký lệnh
  terminal.rs              Shell trên máy (PTY), trạng thái tab, ghi log
  http.rs                  Gửi request cho trang API
  ssh/                     Kết nối SSH, jump host, agent, shell từ xa
    sftp.rs                Duyệt / tải lên / tải xuống / sửa file
    tunnel.rs              Tunnel local / remote / SOCKS, đếm lưu lượng
  config/                  Dữ liệu đã lưu
    store.rs               Đọc/ghi JSON trong %APPDATA%\com.aotun.app
    sessions.rs            Session và thư mục session
    importer.rs            Import PuTTY / MobaXterm / ssh config, export cấu hình
  desktop/                 Tích hợp Windows
    tray.rs                Icon khay hệ thống
    update.rs              Tự cập nhật
    local_fs.rs            File trên máy, Thùng rác, clipboard

scripts/release.mjs        Build + tạo bản cập nhật
ROADMAP.md                 Việc đã làm / còn có thể làm
```

Quy ước: `lib/` và `ui/` không import từ `features/`. Một tính năng có thể dùng thành phần của tính năng khác khi cần (ví dụ trang Terminal chứa panel SFTP và danh sách session).
