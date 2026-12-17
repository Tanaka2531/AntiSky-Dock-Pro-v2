# ✨ antiSky Dock

[![Latest Release](https://img.shields.io/github/v/release/antisky-stack/AntiSky-dock?style=for-the-badge&color=3ddbb0&label=Download)](https://github.com/antisky-stack/AntiSky-dock/releases/latest)
[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D6?style=for-the-badge&logo=windows)](https://github.com/antisky-stack/AntiSky-dock/releases/latest)
[![Built with Tauri v2](https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20TypeScript-FFC131?style=for-the-badge&logo=tauri)](https://v2.tauri.app/)

**antiSky Dock** là thanh Dock & thay thế Taskbar hiện đại, siêu nhẹ (~8 MB portable `.exe`, không cần cài đặt) dành cho **Windows 10 / 11**, tích hợp quản lý đa trình duyệt, điều khiển nhạc/YouTube đồng bộ thời gian thực, Live2D, Spotlight và tự cập nhật 1 chạm.

---

## ⬇️ Tải về & Chạy ngay (Không cần cài đặt)

1. Vào trang [**Releases mới nhất**](https://github.com/antisky-stack/AntiSky-dock/releases/latest) và tải **`antiSky-Dock-portable.zip`**.
2. Giải nén toàn bộ ra một thư mục (ví dụ `D:\antiSky_dock\`).
3. Mở **`antisky-dock.exe`** *(nếu Windows SmartScreen hiện cảnh báo lần đầu, bấm **More info → Run anyway**)*.

---

## 🧩 Cài Extension đồng bộ Tab trình duyệt (10 giây)

Thư mục **`browser-extension`** đã được đóng gói sẵn bên trong file `.zip`:

1. Mở `chrome://extensions` (hoặc `coccoc://extensions`, `edge://extensions`, `brave://extensions`).
2. Bật **Developer mode (Chế độ dành cho nhà phát triển)** ở góc trên phải.
3. Bấm **Load unpacked (Tải tiện ích đã giải nén)** → chọn thư mục **`browser-extension`** → Xong!

> Hỗ trợ quét đủ **mọi cửa sổ** và **gộp nhiều trình duyệt chạy song song** (Chrome + Cốc Cốc + Edge + Brave).

---

## 🚀 Tính năng nổi bật

- **4 cạnh màn hình linh hoạt (Trái / Phải / Trên / Dưới):** Hỗ trợ bố cục Lưới 2D Đầy đủ, Thu gọn (Mini 76px), và Ẩn thành thanh line.
- **Ghim AppBar & Tự động ẩn Taskbar Windows:** Các ứng dụng phóng to tự chừa đúng phần Dock; đi kèm `antisky-watchdog.exe` (0% CPU) đảm bảo luôn trả lại vùng làm việc & Taskbar nếu đóng đột ngột.
- **Kéo thả tự do & Responsive Container Queries:** Kéo thả vị trí/kích thước từng widget trên lưới, kéo thả sắp xếp thứ tự icon ứng dụng ghim.
- **Thanh Tab Đa Trình Duyệt:** Gộp tab từ Chrome, Cốc Cốc, Edge, Brave; có bộ lọc theo từng trình duyệt, tìm nhanh tab và xem trước ảnh chụp tab.
- **Khung Media / YouTube Sync / Live2D:** Đồng bộ video YouTube theo thời gian thực (đúng giây, Play/Pause, Tua), hỗ trợ nhân vật Live2D offline với 6 dáng pose dễ thương.
- **Nút Khay ứng dụng chạy nền (`^`) & Phím hệ thống:** Mở bảng System Tray thật của Windows ngay sát cạnh Dock, cùng Start, Wi-Fi, Task Manager, Bộ gõ.
- **Spotlight toàn năng (`Alt + Space`):** Tìm Ứng dụng, Tab trình duyệt, Lịch sử Clipboard, Máy tính nhanh và Lệnh hệ thống (`lock`, `settings`, `taskmgr`, `tray`, `edit`).
- **7 Theme Liquid Glass cao cấp:** Đêm, Dark Glass, Catppuccin Mocha, macOS Frost, Kính sáng, Than chì, Cực quang.
- **Cập nhật 1 chạm qua GitHub Releases:** Mở **Cài đặt → Hệ thống → Kiểm tra cập nhật → Cập nhật ngay** để tự tải và nâng cấp mà giữ nguyên 100% cấu hình.

---

## 🛠️ Phím tắt cứu hộ & Mặc định

| Phím tắt | Chức năng |
|---|---|
| `Alt + Space` | Mở Spotlight tìm nhanh |
| `Alt + C` | Thu gọn / Mở rộng Dock |
| `Alt + L` | Mở Lịch, Ghi chú & Nhắc nhở |
| `Alt + P` / `Alt + ←/→` | Phát / Dừng / Chuyển bài nhạc |
| `Ctrl + Alt + Shift + T` | Phím cứu hộ khẩn cấp: Khôi phục Taskbar Windows & AppBar |
