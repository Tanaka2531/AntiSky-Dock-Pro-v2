# antiSky Dock

Modern, ultra-lightweight Windows Desktop Dock & Taskbar Replacement built with **Tauri v2 + Rust + TypeScript + Vite**.

## Tính năng chính
- **4 cạnh màn hình (Trên / Dưới / Trái / Phải)** với bố cục Đầy đủ, Thu gọn (Mini) và Ẩn thành thanh line mượt mà.
- **Kéo thả & chỉnh kích thước 2D trực tiếp** trên lưới, tự động responsive nội dung từng widget (Đồng hồ, Ứng dụng đang chạy, Tab trình duyệt, Media/Live2D, Hệ thống, Thời tiết, Âm lượng/Độ sáng, Clipboard, Macro).
- **Ghim AppBar & Tự động ẩn Taskbar Windows** kèm tiến trình bảo vệ `antisky-watchdog.exe` (0% CPU) đảm bảo khôi phục AppBar + Taskbar ngay cả khi đóng đột ngột.
- **Tự động cập nhật 1 chạm qua GitHub Releases** ngay trong **Cài đặt → Hệ thống**.
- **Chặn chạy trùng (Single-Instance)** và tối ưu dung lượng (~6 MB portable `.exe`).

## Phát hành bản mới tự động (GitHub Actions)
Chỉ cần tăng version trong `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, commit rồi push tag:
```bash
git tag v1.0.1
git push origin v1.0.1
```
GitHub Actions sẽ tự động build `antiSky-Dock-portable.zip` và đăng lên **Releases** để nút **Cập nhật ngay** trong Cài đặt tải về!
