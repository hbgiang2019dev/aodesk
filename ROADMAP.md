# AoDesk: việc còn có thể làm

Danh sách ghi lại ngày 2026-12-22. Đánh dấu [x] khi xong.

## Ưu tiên
- [x] Mật khẩu, passphrase, token mã hoá bằng Windows DPAPI (cơ chế của Credential Manager)
- [x] Kiểm tra host key SSH (known_hosts): hỏi lần đầu, cảnh báo khi key đổi
- [x] Nhớ các tab và bố cục chia màn hình khi tắt mở lại app
- [x] Tự cập nhật (Tauri updater) + trang Giới thiệu có nút "Kiểm tra cập nhật"

## 1. Bảo mật
- [x] Mã hoá mọi bí mật (sessions.json, tunnels.json, api_workspaces.json) bằng DPAPI
- [x] Mật khẩu chính khoá app, tự khoá khi không dùng
- [x] Kiểm tra host key SSH
- [ ] Ký số bộ cài (hết cảnh báo SmartScreen)

## 2. Độ ổn định (cần thử với server thật)
- [ ] Jump host, tải/xoá cả thư mục, chọn nhiều file, sửa file từ xa, mở bằng ứng dụng ngoài rồi tự tải lên
- [ ] Tunnel tự chạy khi mở máy (thử qua một lần khởi động lại Windows)
- [x] Ghi file SFTP an toàn: ghi ra file tạm rồi đổi tên, giữ quyền file cũ (tải lên, sửa file, mở bằng ứng dụng ngoài; tải xuống cũng vậy)

## 3. SFTP và truyền file
- [x] Thanh tiến độ %, tốc độ, thời gian còn lại, nút huỷ / chạy lại
- [x] Hỏi khi trùng tên: ghi đè / bỏ qua / giữ cả hai
- [x] Hàng đợi truyền file (lần lượt theo từng tab SSH)
- [x] chmod (cả thư mục con), cột chủ sở hữu, sắp xếp theo cột, ẩn/hiện file ẩn
- [x] Kéo file từ SFTP (và This PC) ra thẳng Explorer
- [x] Thư mục trùng tên: thêm lựa chọn "Gộp, giữ file cũ"
- [x] Xem trước ảnh, đánh dấu thư mục, so sánh / đồng bộ thư mục với This PC

## 4. Terminal
- [x] Ctrl+click mở link, tô màu error/warning/OK, rz/sz (ZMODEM) trong tab SSH
- [x] Nhớ tab và bố cục khi mở lại app
- [x] Tìm trong terminal (Ctrl+Shift+F), chỉnh font/cỡ chữ, theme màu, kiểu con trỏ, zoom Ctrl+lăn chuột
- [x] Gửi lệnh cùng lúc tới nhiều tab (multi-exec)
- [x] Ghi log terminal ra file (từng tab hoặc tự động vào thư mục)
- [x] Snippets
- [x] Thêm WSL, Git Bash, PowerShell 7 (tự dò); chọn terminal mặc định cho nút +

## 5. Session SSH
- [x] Session RDP (mstsc), VNC (viewer đã cài), Telnet, Serial (COM)
- [x] Trang Công cụ mạng: ping, traceroute, pathping, DNS, kiểm tra cổng
- [x] Bảng lệnh Ctrl+K, đồng bộ cấu hình qua thư mục (OneDrive/Git)
- [x] Import từ MobaXterm (.ini/.mxtsessions), PuTTY (registry), ~/.ssh/config
- [x] SSH agent / Pageant
- [x] Màu cho session (tab và danh sách có màu)
- [x] Export / import toàn bộ cấu hình (tuỳ chọn kèm mật khẩu, gộp hoặc thay thế)

## 6. API client
- [x] Import / export collection Postman (v2.1, cả environment; script pm.* giữ nguyên)
- [x] Lịch sử request (200 lần gửi gần nhất mỗi workspace)
- [x] Cookie jar theo workspace, lưu giữa các lần mở app, xem/xoá được
- [x] Script trước/sau request (API pm.* như Postman), pm.test / pm.expect, cấp workspace và request
- [x] Tô màu cú pháp ô body (JSON, XML) và ô script, tô {{biến}}
- [x] Gọi API qua tunnel SOCKS của AoDesk hoặc proxy bất kỳ (tự bật tunnel)
- [x] pm.sendRequest, chạy cả collection (Runner)
- [x] Sinh code (curl, fetch, axios, Python, PowerShell, C#, Go), dán lệnh curl vào ô URL
- [x] WebSocket (URL ws:// hoặc wss://)
- [ ] gRPC

## 7. Tunnels
- [x] Biểu đồ lưu lượng 60s, số kết nối đang mở / tổng
- [x] Thông báo Windows khi tunnel rớt / nối lại / không chạy được
- [x] Nhóm tunnel, bật/tắt cả nhóm, thu gọn nhóm

## 8. Phát hành
- [x] Tự cập nhật (Tauri updater): `pnpm release <base-url> "ghi chú"` tạo bộ cài đã ký + latest.json trong release/<version>/
- [x] Trang Giới thiệu (phiên bản, kiểm tra cập nhật) trong Cài đặt
- [x] Phát hành qua GitHub Releases (https://github.com/hbgiang2019dev/aodesk): app tự kiểm tra `releases/latest/download/latest.json` khi địa chỉ trong Cài đặt để trống
- [x] Giao diện sáng / tối / theo Windows (Cài đặt → Giao diện); mọi màu nằm trong biến ở đầu styles/app.css
- [ ] Tiếng Anh (cần tách toàn bộ chữ trong giao diện ra file ngôn ngữ)
- [x] Cho phép địa chỉ cập nhật http:// trong mạng nội bộ

## Ghi chú kỹ thuật
- Mã định danh `com.aotun.app` giữ nguyên để không mất dữ liệu (%APPDATA%\com.aotun.app).
- MSI dùng lại UpgradeCode `{E64E1728-43B2-5E7F-A5F0-68F1F6E6BF3E}` của bản aotun cũ (tauri.conf.json → bundle.windows.wix.upgradeCode). Mỗi bản phát hành phải tăng version.
- Khoá ký bản cập nhật: C:\Users\Admin\.tauri\aodesk-updater.key (không mật khẩu, KHÔNG đưa vào git). Mất khoá thì các bản đã cài không nhận cập nhật được nữa: phải sao lưu. Public key nằm trong tauri.conf.json → plugins.updater.pubkey.
- Logo gốc: src-tauri/icons/aodesk.svg; tạo lại bộ icon: `pnpm tauri icon src-tauri/icons/aodesk.svg`.

## 9. Đợt 0.4 (tự lên kế hoạch)
- [x] Database client (như Navicat): MySQL/MariaDB, PostgreSQL, SQLite; đi qua session SSH; cây database/bảng; tab SQL (Ctrl+Enter chạy đoạn chọn, nhiều kết quả); xem/sửa/xoá/thêm dòng (bảng có khoá chính, chạy trong transaction); cấu trúc, DDL; xuất CSV/JSON/INSERT; cảnh báo UPDATE/DELETE không WHERE
- [x] Macro: script lệnh chạy nền trên nhiều server (mỗi server một shell, biết mã thoát), hoặc gõ vào tab terminal; # wait / expect / ask / secret / confirm / begin…end; ghi macro từ terminal; lên lịch tự chạy; có trong Ctrl+K
- [x] Quản lý khoá SSH: tạo khoá ed25519/RSA, chép public key lên server (ssh-copy-id), xem fingerprint
- [x] Tài nguyên server (CPU, RAM, ổ đĩa, uptime) ở thanh dưới tab SSH
- [x] Docker qua SSH: danh sách container, start/stop/restart, log, mở shell vào container
- [x] Lịch sử lệnh theo session, tìm và chạy lại; trigger (output khớp → gửi lệnh / thông báo)
- [x] Redis trong Database client
- [x] Oracle (qua Oracle Instant Client): service name / SID, schema, PL/SQL, DDL, function/procedure/package
- [x] Database: chọn loại DB dạng danh sách có logo; cây Bảng / View / Function; gợi ý từ khoá, bảng, cột khi viết SQL; SQL Generator (chuột phải bảng); chọn schema cho tab SQL (PostgreSQL)
- [x] Bảng dữ liệu kiểu Excel: chọn vùng, Ctrl+A/C/V, nhiều dòng, sửa trực tiếp, thêm dòng ngay trong bảng, nhân bản dòng, Ctrl+S lưu; bảng không có khoá chính sửa theo ctid/rowid/ROWID; độ rộng cột kéo được; chỉ vẽ dòng đang thấy (đỡ RAM)
- [x] Sửa cấu trúc bảng (thêm/đổi tên/đổi kiểu/NULL/mặc định/xoá cột → ALTER TABLE)
- [x] Giao diện: Tunnels / Công cụ / Cài đặt mở dạng bảng nổi; menu chuột phải có menu con; menu đóng tab (khác, tất cả, trái, phải)
- [ ] Bản tiếng Anh (i18n)
