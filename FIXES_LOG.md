# AntiSky Dock Pro 2 — Nhật ký sửa lỗi & Ràng buộc tương thích (Win 10 & Win 11)

> **Quy tắc làm việc bắt buộc trước khi sửa code:**
> 1. Luôn `git fetch upstream` và `git pull` / `merge --ff-only upstream/main` để đồng bộ thay đổi mới nhất trước khi chỉnh sửa.
> 2. Mọi thay đổi Win32 / DWM / WebView2 / CSS **bắt buộc tương thích cả Windows 10 và Windows 11**.
> 3. Đọc kỹ các bất biến (invariants) dưới đây để không làm hỏng lại các lỗi đã khắc phục.

---

## 0. Autostart khi di chuyển thư mục Portable (PR #1)
- **Nguyên nhân:** `is_autostart_enabled()` trước đây chỉ kiểm tra khóa `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\antiSkyDock` có tồn tại hay không, không đối chiếu với `std::env::current_exe()`. Khi người dùng di chuyển thư mục portable sang vị trí mới, Windows không khởi chạy được app lúc boot nhưng Settings vẫn báo đang bật.
- **Đã sửa:**
  - `src-tauri/src/win/autostart.rs`: `is_autostart_enabled()` kiểm tra giá trị `REG_SZ` khớp `current_exe()`; thêm `sync_autostart_path_on_boot()` tự cập nhật Registry nếu phát hiện đường dẫn cũ bị lệch.
  - `src-tauri/src/lib.rs`: gọi `std::thread::spawn(win::autostart::sync_autostart_path_on_boot)` lúc khởi động.
- **Bất biến cần giữ:** Không hardcode đường dẫn `.exe`; luôn lấy động qua `std::env::current_exe()`.

---

## 1. Lỗi Windows 10 render thanh xám / viền lỗi khi hover Dock
- **Nguyên nhân:**
  1. `SetWindowRgn(..., true)` ép GDI Windows 10 vẽ lại (`WM_ERASEBKGND`) vùng nền xám trước khi WebView2 kịp composite frame trong suốt.
  2. Khi hover trong chế độ `pro2-unified` hoặc 3-pill, `syncHitRegionsNow()` mở rộng vùng hit-region lên tận `y = 0` toàn bộ chiều ngang Dock, tạo vùng GDI rỗng lớn phía trên Dock trên Win 10.
  3. Cửa sổ `preview` thiếu `apply_rounded_rgn_win10` ở `show_window_preview` và `show_tab_preview`.
- **Đã sửa:**
  - `src-tauri/src/win/vibrancy.rs`: đổi `bRedraw` từ `true` sang `false` trong mọi lệnh `SetWindowRgn` ở `apply_rounded_rgn_win10` và `set_window_hit_regions`.
  - `src/components/pro2-bar.ts` (`syncHitRegionsNow`): giữ capsule `pro2-unified` đúng chiều cao pill; khi hover chỉ thêm 1 rect nhỏ `centerHeadroomRect` phía trên `centerPill` (cao tối đa `42px` thay vì `y = 0`), và giới hạn tương tự cho 3-pill mode.
  - `src-tauri/src/commands/windows.rs`: gọi `apply_rounded_rgn_win10` cho `show_window_preview` và `show_tab_preview`.
- **Bất biến cần giữ:** Không bao giờ truyền `bRedraw = true` vào `SetWindowRgn` trên HWND chứa WebView2 trong suốt; không mở rộng hit-region lên `y = 0` toàn chiều rộng.

---

## 2. Dời Lịch & Popup Thời tiết / Media vào trong cho cân đối
- **Nguyên nhân:** `weather` dùng offset `dockLeftEdge + 134` (lệch trái vì popup rộng `322px`, nửa chiều rộng là `161px`), `cal` bám sát mép phải icon lịch nên nhô ra ngoài mép Dock, và nhánh `"top"` trong `compute_anchored_popup_pos` không trừ `pw` khi `center_on_anchor = false`.
- **Đã sửa:**
  - `src/components/pro2-bar.ts`: chỉnh `weather` sang `dockLeftEdge + 169` (`161 + 8px` lùi vào trong), `media` sang `dockLeftEdge + 178` (`170 + 8px`), và `cal` kẹp `Math.min(Math.round(r.right), dockRightEdge - 16)`.
  - `src-tauri/src/core/window_manager.rs` (`compute_anchored_popup_pos`): nhánh `"top"` dùng `ax - pw` khi `!center_on_anchor`.
- **Bất biến cần giữ:** Khi đổi kích thước popup `weather` (`322px`) hoặc `media` (`340px`), phải cập nhật lại offset tương ứng ở `pro2-bar.ts`.

---

## 3. Lỗi mất Widget nhạc & đồng hồ Desktop khi bấm `Win + D`
- **Nguyên nhân:** `desktopwidget` đặt `HWND_BOTTOM`, nên khi bấm `Win + D` (Show Desktop), Windows đẩy/ẩn cửa sổ hoặc đưa `WorkerW`/`Progman` lên trước `desktopwidget` mà không có cơ chế khôi phục Z-order tương đối trên Desktop.
- **Đã sửa:**
  - `src-tauri/src/core/state.rs`: thêm `DESKTOP_WIDGET_ON: AtomicBool`.
  - `src-tauri/src/commands/windows.rs`: `sync_desktop_widget` cập nhật `DESKTOP_WIDGET_ON`; thêm `keep_desktop_widget_visible_on_desktop(app)` — nếu `desktopwidget` bị thu nhỏ/ẩn thì gọi `ShowWindow(..., SW_SHOWNOACTIVATE)`, và nếu cửa sổ foreground là `WorkerW` hoặc `Progman` (Desktop đang active) thì đặt `desktopwidget` ngay phía trên `WorkerW`/`Progman` qua `GetWindow(fg, GW_HWNDPREV)` + `SetWindowPos(..., SWP_NOACTIVATE)` (không bao giờ đè lên app thường).
  - `src-tauri/src/workers/mod.rs`: gọi `keep_desktop_widget_visible_on_desktop(&app)` trong worker `apps` (event-driven) và worker `fullscreen`.
- **Bất biến cần giữ:** Chỉ nâng `desktopwidget` khi foreground là `WorkerW` hoặc `Progman` và luôn dùng `SWP_NOACTIVATE` / `SW_SHOWNOACTIVATE`.

---

## 4. Lỗi Popup bị hiện 3 nút mặc định của Windows (`— □ ×`)
- **Nguyên nhân:** Tauri v2 trên Windows (đặc biệt Win 10 và Win 11 24H2) có thể giữ hoặc khôi phục style `WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_THICKFRAME` trên HWND frameless khi khởi tạo hoặc đổi backdrop/size.
- **Đã sửa:**
  - `src-tauri/src/win/vibrancy.rs`: thêm `strip_native_caption_buttons(window, keep_thickframe)` xóa các cờ caption/system-menu/min/max (và `WS_THICKFRAME` nếu `!keep_thickframe`) kèm `SWP_FRAMECHANGED`; gọi tự động trong `apply_acrylic_backdrop`.
  - `src-tauri/src/lib.rs`: gọi `strip_native_caption_buttons(&w, false)` cho toàn bộ các cửa sổ lúc `.setup`.
  - `src-tauri/src/commands/windows.rs`: gọi `strip_native_caption_buttons` cho các cửa sổ lazy-create (`settings`, `snip`, `videoplayer` với `keep_thickframe = true`) và `launcher`.
- **Bất biến cần giữ:** Mọi cửa sổ frameless tạo mới qua `WebviewWindowBuilder` đều phải gọi `strip_native_caption_buttons`.

---

## 5. `Alt + Space` mở Quick Launcher bị mất focus
- **Nguyên nhân:**
  1. `Alt + Space` đi qua đường dynamic hotkey → emit `"hotkey:fired"` về JS `dock` rồi mới IPC ngược lại Rust `toggle_launcher_window` (tốn thêm round-trip và dễ mất quyền `SetForegroundWindow`).
  2. Lúc mở `launcher`, `wake_webview_visibility` chạy bất đồng bộ qua `run_on_main_thread` trong khi `win.show()` và `bring_popup_above_dock` chạy trước; ngoài ra khi phím `Alt` nhả ra, Windows có thể trả focus về menu bar/cửa sổ nền.
- **Đã sửa:**
  - `src-tauri/src/win/hotkey.rs`: xử lý `action == "launcher"` trực tiếp trên main thread trong `WM_HOTKEY` (giống `Alt+V`, `Alt+S`).
  - `src-tauri/src/commands/windows.rs` (`toggle_launcher_window`): gọi `SetIsVisible(true)` đồng bộ trước `win.show()`, chờ phím `Alt` (`VK_MENU`) nhả ra (tối đa 450ms) rồi ép lại `bring_popup_above_dock` và emit `"launcher:focus"`.
  - `src/windows/dock/main.ts`: `launcher:opened` đồng bộ luôn `settings` và `shortcuts`.
  - `src/windows/launcher/main.ts`: lắng nghe `"launcher:focus"` để focus `#ln-q`, tăng grace window chống auto-blur lúc mới mở lên `800ms`.
- **Bất biến cần giữ:** Không chuyển `launcher` hotkey qua round-trip JS; luôn chờ `VK_MENU` nhả trước khi chốt focus cuối.

---

## 6. Ảnh thumbnail YouTube đôi lúc lấy nhầm logo Cốc Cốc
- **Nguyên nhân:** Trình duyệt (nhất là Cốc Cốc / Chrome) thường đẩy logo trình duyệt qua Windows GSMTC trong vài giây đầu khi đổi video, trước khi tải xong ảnh bìa YouTube. `win/media.rs` trước đây cache vĩnh viễn `cover_data_url` đầu tiên theo `title|artist`, và `pro2-bar.ts` chưa ưu tiên `i.ytimg.com/vi/<id>/hqdefault.jpg` từ tab trình duyệt như `now-playing-widget.ts`.
- **Đã sửa:**
  - `src-tauri/src/win/media.rs`: cache lưu kèm `(first_seen_secs, raw_bytes_len)`; trong 12 giây đầu hoặc khi ảnh nhỏ `< 12KB` vẫn re-poll GSMTC để thay thế ngay khi trình duyệt cập nhật ảnh bìa thật.
  - `src-tauri/src/workers/mod.rs`: `msig` dùng độ dài `cover_data_url` thay vì chỉ `is_some()` để phát hiện khi ảnh bìa được thay thế.
  - `src/components/pro2-bar.ts`: lắng nghe `tabs:sync` / `browser:tabs` và ưu tiên `https://i.ytimg.com/vi/<id>/hqdefault.jpg` (fallback về `m.coverDataUrl` nếu lỗi tải).
- **Bất biến cần giữ:** `msig` phải phân biệt được hai `cover_data_url` khác nhau cùng `Some(...)`.

---

## 7. Bỏ 2 tùy chọn "Ghim cố định sát cạnh" và "Tạm ẩn Taskbar gốc"
- **Đã sửa:**
  - `src/windows/settings/main.ts`: gỡ bỏ 2 dòng toggle `pinnedBar` và `hideTaskbarOnly` khỏi mục *Thanh Taskbar Windows* (chỉ giữ *Thay thế hoàn toàn* và *Tự ẩn dock khi chơi game / xem phim*).
  - `src/core/store.ts`: ép `pinnedBar = false` và `hideTaskbarOnly = false` khi hydrate `state.json` cũ để người dùng từng bật trước đó không bị kẹt trạng thái ẩn.

---

## 8. Triệt để lỗi nháy 3 nút mặc định Windows (`— □ ×`) trước khi tự ẩn trên mọi popup/form riêng
- **Nguyên nhân:** Ở một số popup/form (`settings`, `calendar`, `contextmenu`, `preview`, v.v.), `strip_native_caption_buttons` trước đó chỉ chạy lúc `.setup` hoặc sau khi `.show()`, và vẫn còn cờ `WS_BORDER | WS_DLGFRAME` hoặc DWM transition animation nên Windows kịp vẽ 1 frame thanh tiêu đề có 3 nút `— □ ×` rồi mới ẩn.
- **Đã sửa:**
  - `src-tauri/src/win/vibrancy.rs` (`strip_native_caption_buttons`): xóa thêm `WS_BORDER | WS_DLGFRAME` và set `DWMWA_TRANSITIONS_FORCEDISABLED = 1` để tắt animation chuyển cảnh non-client của DWM.
  - `src-tauri/src/commands/windows.rs` & `src-tauri/src/core/window_manager.rs` (`position_and_show_settings`): gọi `strip_native_caption_buttons` **trước** `.show()` trên tất cả popup/form (`settings`, `calendar`, `preview`, `contextmenu` các loại).
- **Bất biến cần giữ:** Mọi lệnh `.show()` cho cửa sổ frameless (hoặc tạo mới qua `WebviewWindowBuilder`) đều phải gọi `strip_native_caption_buttons` **trước** khi hiện cửa sổ.

---

## 9. Lỗi hover vào thanh icon Dock bị cắt chữ / cắt góc trên
- **Nguyên nhân:** Khi giới hạn `centerHeadroomRect` / `centerTop` ở mức `cr.top - 42` và lề ngang `18px–26px`, phần chữ tooltip và icon phóng đại (`mag`) nổi lên trên bị `SetWindowRgn` cắt mất phần đỉnh.
- **Đã sửa:**
  - `src/components/pro2-bar.ts` (`syncHitRegionsNow`): khi `isCenterHovered = true`, mở `headTop = 0` và mở rộng ngang `±48px` **chỉ riêng** cho `centerPill` (vẫn giữ `capsuleRect` sát pill trong `pro2-unified`, kết hợp `SetWindowRgn(..., false)` để không bị vệt xám Win 10).
- **Bất biến cần giữ:** Không giới hạn chiều cao vùng `centerHeadroomRect` khi `isCenterHovered = true` dưới chiều cao phóng đại + tooltip (`~60px+`).

---

## 10. Lỗi nút "Khởi động lại với quyền Admin" không tự mở lại
- **Nguyên nhân:** `restart_as_admin` gọi `ShellExecuteW("runas")` rồi `app.exit(0)`. Tiến trình mới (Admin) chạy song song khi tiến trình cũ chưa kịp thoát và giải phóng mutex `Local\antiSky_Dock_SingleInstance_v1`, khiến tiến trình Admin tưởng đã có instance chạy nên tự thoát ngay (`AlreadyRunning => return`), đồng thời không dọn AppBar/Taskbar trước khi thoát.
- **Đã sửa:**
  - `src-tauri/src/commands/system.rs` (`restart_as_admin`): truyền tham số `--restart-admin` cho `ShellExecuteW`, dọn `remove_appbar()` và khôi phục Taskbar (nếu đang ẩn) trước `app.exit(0)`.
  - `src-tauri/src/main.rs`: nếu có cờ `--restart-admin`, retry `acquire_single_instance_lock()` tối đa 40 lần × 100ms (4 giây) để chờ tiến trình cũ thoát hẳn thay vì thoát sớm.
- **Bất biến cần giữ:** Luôn giữ cơ chế retry mutex với `--restart-admin` khi đổi logic single-instance.

---

## 11. Tối ưu `Alt + Space` (focus chắc chắn + mở tức thì, không nặng)
- **Nguyên nhân:**
  1. Cửa sổ `launcher` bị `trim_hidden_window_memory` (`K32EmptyWorkingSet`) sau khi boot, mỗi 5 phút, và mỗi lần đóng → mở lại bị page-fault WebView2 gây khựng/nặng.
  2. `launcher:opened` gọi `buildResults()` nhiều lần liên tiếp cho từng event (`tabs:sync`, `clips:sync`, `shortcuts:sync`, `opened`) và spam 3 timer `focusSearchInput()` qua IPC.
  3. Windows có thể chặn `SetForegroundWindow` nếu chưa có input event mở khóa foreground lock.
- **Đã sửa:**
  - `src-tauri/src/lib.rs`, `src-tauri/src/workers/mod.rs`, `src-tauri/src/commands/windows.rs`: bỏ `"launcher"` khỏi `trim_hidden_window_memory` để giữ WebView2 warm trong RAM.
  - `src-tauri/src/core/window_manager.rs` (`bring_popup_above_dock`): nếu `SetForegroundWindow` trả về `false`, gửi 1 `SendInput` `KEYEVENTF_KEYUP` (`VIRTUAL_KEY(0)`) rồi gọi lại `BringWindowToTop` + `SetForegroundWindow`.
  - `src-tauri/src/commands/windows.rs` (`toggle_launcher_window`): `win.show()` và `bring_popup_above_dock` trước khi emit `launcher:opened`, rồi chỉ 1 pass focus sau khi `VK_MENU` nhả.
  - `src/windows/launcher/main.ts`: gộp các lần `buildResults()` vào `scheduleBuildResults()` (`requestAnimationFrame`) và bỏ 3 `setTimeout` spam IPC.

---

## 12. Tối ưu WebView2 (giảm RAM/GPU, 0% gây khựng khi thao tác)
- **Mục tiêu:** Giảm số lượng WebView2 thường trực từ 7 xuống 4 (`dock`, `launcher`, `contextmenu`, `preview`), loại bỏ page-fault khi mở popup và hạ tải GPU khi idle.
- **Đã sửa:**
  - **Gộp `calendar` vào `contextmenu`:** Tạo `src/windows/contextmenu/calendar-view.ts`, thêm mode `"calendar"` trong `src/windows/contextmenu/main.ts`, điều hướng `toggle_calendar_window` và `hide_window("calendar")` trong `src-tauri/src/commands/windows.rs` sang `contextmenu`, cập nhật `closeActivePopup()` ở `src/components/pro2-bar.ts`.
  - **Lazy-create + `destroy()` cho `island` & `desktopwidget`:** Bỏ `calendar`, `island`, `desktopwidget` khỏi `src-tauri/tauri.conf.json`. `position_dynamic_island` (`src-tauri/src/core/window_manager.rs`) và `sync_desktop_widget` (`src-tauri/src/commands/windows.rs`) chỉ tạo WebView2 khi bật và `destroy()` ngay khi tắt. `src/windows/island/main.ts` gửi `settings:request` sau khi khởi tạo.
  - **Giới hạn Renderer Process & tắt module thừa của Edge:** `configure_webview2_args()` ở đầu `src-tauri/src/main.rs` set `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` (`--renderer-process-limit=2 --disable-features=Translate,OptimizationHints,msEdgeEnableNurturingFramework,msWebOOUI,msPdfOOUI`).
  - **Bỏ `K32EmptyWorkingSet`:** `trim_hidden_window_memory` (`src-tauri/src/core/window_manager.rs`) chỉ gọi `SetIsVisible(false)` để dừng GPU compositing mà không đẩy RAM ra pagefile.
  - **Hạ FPS canvas idle:** `src/windows/desktopwidget/main.ts` hạ `loop()` xuống ~12fps (`80ms/frame`) khi không phát nhạc và giữ 60fps khi có nhạc (hoặc ~20fps ở `lowEndMode`).
- **Bất biến cần giữ:** Không `destroy()` 4 cửa sổ giữ sống (`dock`, `launcher`, `contextmenu`, `preview`) để đảm bảo phản hồi `<16ms`; không dùng lại `K32EmptyWorkingSet` trên `browser_pid`.

