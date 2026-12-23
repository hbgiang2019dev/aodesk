# AoDesk: việc còn có thể làm

Danh sách ghi lại ngày 2026-12-22. Đánh dấu [x] khi xong.

## Ưu tiên
- [ ] Lưu mật khẩu, passphrase, token vào Windows Credential Manager (hiện là chữ thường trong JSON)
- [ ] Kiểm tra host key SSH (known_hosts): hỏi lần đầu, cảnh báo khi key đổi
- [x] Nhớ các tab và bố cục chia màn hình khi tắt mở lại app
- [x] Tự cập nhật (Tauri updater) + trang Giới thiệu có nút "Kiểm tra cập nhật"

## 1. Bảo mật
- [ ] Credential Manager cho mọi bí mật (sessions.json, tunnels.json, api_workspaces.json)
- [ ] Kiểm tra host key SSH
- [ ] Ký số bộ cài (hết cảnh báo SmartScreen)

## 2. Độ ổn định (cần thử với server thật)
- [ ] Jump host, tải/xoá cả thư mục, chọn nhiều file, sửa file từ xa, mở bằng ứng dụng ngoài rồi tự tải lên
- [ ] Tunnel tự chạy khi mở máy (thử qua một lần khởi động lại Windows)
- [ ] Ghi file SFTP an toàn: ghi ra file tạm rồi đổi tên (tránh hỏng file khi mất mạng giữa chừng)

## 3. SFTP và truyền file
- [ ] Thanh tiến độ %, tốc độ, nút huỷ
- [ ] Hỏi khi trùng tên: ghi đè / bỏ qua / đổi tên
- [ ] Hàng đợi truyền file
- [ ] chmod, chủ sở hữu, sắp xếp theo cột, ẩn/hiện file ẩn
- [ ] Kéo file từ SFTP ra thẳng Explorer

## 4. Terminal
- [x] Nhớ tab và bố cục khi mở lại app
- [x] Tìm trong terminal (Ctrl+Shift+F), chỉnh font/cỡ chữ, theme màu, kiểu con trỏ, zoom Ctrl+lăn chuột
- [x] Gửi lệnh cùng lúc tới nhiều tab (multi-exec)
- [x] Ghi log terminal ra file (từng tab hoặc tự động vào thư mục)
- [x] Snippets
- [x] Thêm WSL, Git Bash, PowerShell 7 (tự dò); chọn terminal mặc định cho nút +

## 5. Session SSH
- [x] Import từ MobaXterm (.ini/.mxtsessions), PuTTY (registry), ~/.ssh/config
- [x] SSH agent / Pageant
- [x] Màu cho session (tab và danh sách có màu)
- [x] Export / import toàn bộ cấu hình (tuỳ chọn kèm mật khẩu, gộp hoặc thay thế)

## 6. API client
- [ ] Import / export collection Postman
- [ ] Lịch sử request
- [ ] Cookie jar giữa các request
- [ ] Script trước/sau request, test
- [ ] Tô màu cú pháp ô body
- [ ] Gọi API qua tunnel / proxy SOCKS

## 7. Tunnels
- [x] Biểu đồ lưu lượng 60s, số kết nối đang mở / tổng
- [x] Thông báo Windows khi tunnel rớt / nối lại / không chạy được
- [x] Nhóm tunnel, bật/tắt cả nhóm, thu gọn nhóm

## 8. Phát hành
- [x] Tự cập nhật (Tauri updater): `pnpm release <base-url> "ghi chú"` tạo bộ cài đã ký + latest.json trong release/<version>/
- [x] Trang Giới thiệu (phiên bản, kiểm tra cập nhật) trong Cài đặt
- [x] Phát hành qua GitHub Releases (https://github.com/hbgiang2019dev/aodesk): app tự kiểm tra `releases/latest/download/latest.json` khi địa chỉ trong Cài đặt để trống
- [ ] Giao diện sáng
- [ ] Tiếng Anh (cần tách toàn bộ chữ trong giao diện ra file ngôn ngữ)
- [ ] Cho phép địa chỉ cập nhật http:// trong mạng nội bộ (hiện chỉ https)

## Ghi chú kỹ thuật
- Mã định danh `com.aotun.app` giữ nguyên để không mất dữ liệu (%APPDATA%\com.aotun.app).
- MSI dùng lại UpgradeCode `{E64E1728-43B2-5E7F-A5F0-68F1F6E6BF3E}` của bản aotun cũ (tauri.conf.json → bundle.windows.wix.upgradeCode). Mỗi bản phát hành phải tăng version.
- Khoá ký bản cập nhật: C:\Users\Admin\.tauri\aodesk-updater.key (không mật khẩu, KHÔNG đưa vào git). Mất khoá thì các bản đã cài không nhận cập nhật được nữa: phải sao lưu. Public key nằm trong tauri.conf.json → plugins.updater.pubkey.
- Logo gốc: src-tauri/icons/aodesk.svg; tạo lại bộ icon: `pnpm tauri icon src-tauri/icons/aodesk.svg`.
