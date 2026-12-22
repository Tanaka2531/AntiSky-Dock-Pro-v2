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

---

## 13. Lỗi tắt cửa sổ phụ / popup làm tắt luôn cả Dock
- **Nguyên nhân:**
  1. `--renderer-process-limit=2` trong `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` ép nhiều cửa sổ WebView2 dùng chung renderer process với `dock`; khi đóng/destroy cửa sổ phụ có thể kéo theo renderer của `dock` hoặc kích hoạt `RunEvent::ExitRequested { code: None }`.
  2. Gọi `win.destroy()` đồng bộ ngay bên trong luồng Tauri IPC (`toggle_settings_window`, `hide_window`, `toggle_video_player`, `sync_desktop_widget`, `position_dynamic_island`) dễ gây lỗi giải phóng COM WebView2.
  3. `lib.rs` trước đó không chặn `RunEvent::ExitRequested { code: None }` và `WindowEvent::CloseRequested` trên cửa sổ `dock`.
- **Đã sửa:**
  - `src-tauri/src/main.rs`: bỏ `--renderer-process-limit=2` khỏi `configure_webview2_args()` (chỉ giữ `--disable-features=...`).
  - `src-tauri/src/lib.rs`: chặn `RunEvent::ExitRequested` khi `code.is_none()` (`api.prevent_exit()`) và chặn `CloseRequested` trên `"dock"` (`api.prevent_close()`), ghi log `[lifecycle]`.
  - `src-tauri/src/core/window_manager.rs` & `src-tauri/src/commands/windows.rs`: thêm `destroy_window_deferred()` (ẩn ngay, đợi 60ms rồi mới `destroy()` trên main thread ngoài IPC stack).
- **Bất biến cần giữ:** Không bao giờ dùng `--renderer-process-limit` ép `dock` dùng chung renderer với cửa sổ hay `destroy()`; luôn giữ `api.prevent_exit()` cho `ExitRequested { code: None }`.

---

## 14. Fix gốc rễ `WS_POPUP` cho vệt 24px Win10 khi hover, 3 nút popup, delay Settings & focus `Alt + Space`
- **Nguyên nhân gốc rễ:**
  1. Cửa sổ frameless của Tauri trên Windows mặc định mang style `WS_OVERLAPPED` (chứ không phải `WS_POPUP`), nên khi mở rộng `SetWindowRgn` lên `y = 0` hoặc hiện popup/settings mới, DWM Windows 10/11 vẫn dự trữ vùng non-client 24px trên cùng → gây ra thanh xanh nhạt 24px ở `y = 0` khi hover Dock và làm nháy 3 nút `— □ ×` ở góc trên phải khi popup vừa hiện.
  2. `trim_hidden_window_memory` gọi `SetIsVisible(false)` lên `contextmenu` / `preview` / `launcher`, khiến lúc mở lại cửa sổ bị lộ 1–3 frame nền trắng/khung cũ trước khi WebView2 composite lại.
  3. `settings` bị `destroy()` mỗi lần đóng và `show()` ngay trước khi JS kịp `drawS()`, tạo cảm giác delay + khung trắng "not responding".
  4. `bring_popup_above_dock` gửi `VIRTUAL_KEY(0)` trong `SendInput` (bị Windows bỏ qua nên không mở khóa foreground lock), và focus trước khi Chromium xử lý xong `WM_SYSKEYUP(VK_MENU)`.
- **Đã sửa:**
  - `src-tauri/src/win/vibrancy.rs` (`strip_native_caption_buttons`): bật `WS_POPUP` và xóa `WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE`.
  - `src-tauri/src/core/window_manager.rs`: bỏ `SetIsVisible(false)` ở `trim_hidden_window_memory` cho `contextmenu`, `preview`, `launcher`, `settings`; dùng `VK_MENU` (`KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP`) trong `SendInput` fallback.
  - `src-tauri/src/commands/windows.rs`, `src-tauri/src/lib.rs`, `src/windows/settings/main.ts`: thêm `show_settings_ready` (chỉ `show()` sau khi `drawS()` render xong hoặc fallback 1.5s), giữ `settings` warm (`hide()` thay vì `destroy()` khi đóng); `toggle_launcher_window` đợi `VK_MENU` nhả + `50ms` rồi mới focus + `w.eval(...)` vào `#ln-q`.
- **Bất biến cần giữ:** Mọi cửa sổ frameless (`dock`, popup, `settings`) phải giữ style `WS_POPUP`; không gọi `SetIsVisible(false)` lên 4 popup tương tác nhanh.

---

## 15. Định vị & co giãn popup theo phần tử cha thay cho fix cứng pixel
- **Nguyên nhân:**
  1. `pro2-bar.ts` từng cộng bù pixel cứng (`dockLeftEdge + 169`, `dockLeftEdge + 178`, `dockRightEdge - 16`) để căn popup Thời tiết/Media/Lịch, dễ lệch khi đổi kích thước popup hoặc trên màn hình nhỏ.
  2. Các lệnh `show_*_popup`, `toggle_calendar_window`, `toggle_launcher_window` nhân thẳng kích thước logic với `m.scale` mà không kẹp theo kích thước màn hình (`m.w`, `m.h`), có thể tràn màn hình 1280×720 / 1366×768 hoặc DPI 150%+.
- **Đã sửa:**
  - `src-tauri/src/core/state.rs` & `src-tauri/src/commands/dock.rs`: lưu dải hiển thị thực tế của thanh Dock (`LAST_BAR_SPAN_X`) từ `set_dock_hit_regions`.
  - `src-tauri/src/core/window_manager.rs`: thêm `PopupAlign::{Left, Center, Right}` và `clamp_popup_size(m, logical_w, logical_h)` kẹp kích thước tối đa theo `m.w - 16*scale` và `m.h - 80*scale`; `compute_anchored_popup_pos` căn **giữa phần tử cha** (`PopupAlign::Center`) và ưu tiên kẹp trong **rìa thanh Dock/Taskbar (`LAST_BAR_SPAN_X`) trước**, sau đó mới kẹp tới rìa màn hình (`m.x + pad .. m.x + m.w - pw - pad`).
  - `src-tauri/src/commands/windows.rs` & `src/components/pro2-bar.ts`: chuyển toàn bộ popup (Weather, Media, Calendar, Quick Settings, Systray, Volume, Folder/Ghim app, Context, Preview, Start Menu) sang `PopupAlign::Center` với tọa độ tâm nút cha `r.left + r.width / 2` — đủ chỗ thì nằm giữa nút cha, sát rìa Taskbar thì tự bám sát mép trái/phải của Taskbar.
- **Bất biến cần giữ:** Không cộng/trừ bù pixel cứng ở frontend; mọi popup phải truyền tâm phần tử cha và qua `compute_anchored_popup_pos` + `clamp_popup_size`.

---

## 16. Chặn triệt để thanh tiêu đề GDI cổ điển Win10 (`_ □ ×` & vệt 24px khi hover) bằng `SetWindowSubclass`
- **Nguyên nhân:** Trên Windows 10, gọi `SetWindowRgn` (để bo góc popup hoặc cắt hit-region của `dock`) khiến Windows tắt DWM non-client và chuyển sang vẽ non-client bằng GDI cổ điển. Khi popup active (`WM_NCACTIVATE` / `WM_NCPAINT`) hoặc khi `dock` mở rộng vùng hit-region lên `y = 0` lúc hover icon, `DefWindowProcW` tự vẽ thanh tiêu đề 24px kèm 3 nút `_ □ ×` đè lên phần trên cửa sổ.
- **Đã sửa:**
  - `src-tauri/src/win/vibrancy.rs`: thêm `install_frameless_subclass(hwnd)` dùng `SetWindowSubclass` chặn `WM_NCPAINT` (`0`), `WM_NCACTIVATE` (`1`), `WM_NCCALCSIZE` (`0` khi `wparam != 0`), và tự gỡ khi `WM_NCDESTROY`; gọi trong `strip_native_caption_buttons` và cuối `configure_overlay_window`.
  - `src-tauri/src/core/window_manager.rs` (`sync_dock_geometry`): gọi lại `strip_native_caption_buttons(&dock, false)` sau `set_size` để `tao` không giữ cờ `WS_CAPTION` trên `dock`.
  - Mọi cửa sổ lazy-create (`island`, `desktopwidget`, `settings`, `snip`, `videoplayer`) đều gọi `strip_native_caption_buttons` / `install_frameless_subclass` bên trong `run_on_main_thread` vì `SetWindowSubclass` chỉ thành công trên thread sở hữu HWND.
- **Bất biến cần giữ:** Mọi cửa sổ frameless dùng `SetWindowRgn` trên Win 10 đều phải đi qua `install_frameless_subclass` trên main UI thread.

---

## 17. Chặn lỗi Dock tự ẩn mất dạng khi `autoHideMode = "line"`
- **Nguyên nhân:** `state.json` còn lưu `autoHideMode: "line"`, nhưng cửa sổ `"restore"` đã bị gỡ bỏ từ `v2.0.1`, khiến sau ~6s idle hoặc chuyển cửa sổ thì `visibility-fsm.ts` gọi `set_dock_off(true)` làm `dock` ẩn đi (`VIS=False`) và không có thanh khôi phục để bật lại.
- **Đã sửa:**
  - `src/core/store.ts` (`hydrate`): tự động migrate `autoHideMode === "line"` về `"off"`.
  - `src-tauri/src/core/window_manager.rs` (`set_dock_off`): nếu `off == true` mà không có cửa sổ `"restore"`, ghi log và bỏ qua thay vì ẩn `dock`.
- **Bất biến cần giữ:** Không bao giờ cho phép `set_dock_off(true)` ẩn `dock` khi không tồn tại cửa sổ `"restore"`.

---

## 18. Bấm lần 2 vào app đang mở để thu nhỏ (`SW_MINIMIZE`) & toggle đóng popup khi bấm lại
- **Nguyên nhân:**
  1. Khi bấm vào icon app trên Dock, cửa sổ `dock` tạm nhận focus hoặc `pro2-bar.ts` truyền `forceFocus = true` nên `activate_or_launch_app` luôn gọi `ShowWindow(SW_SHOW)` thay vì `SW_MINIMIZE`.
  2. Khi popup (`contextmenu` / `calendar` / `folder`) đang mở và người dùng bấm lại chính nút mở đó trên Dock, `outside-click` watcher (40ms) hoặc `blur` đóng popup ngay trước khi sự kiện `click` tới `pro2-bar.ts`, khiến `openPopupKey` vừa bị reset về `null` và click lại mở popup thêm lần nữa (repeat).
- **Đã sửa:**
  - `src-tauri/src/core/state.rs`, `src-tauri/src/workers/mod.rs`, `src-tauri/src/win/windows_tracker.rs`: lưu `LAST_EXTERNAL_FG_HWND`; khi `activate_or_launch_app` nhận `!force_focus` và cửa sổ đích đang active (hoặc là cửa sổ ngoài gần nhất trước khi bấm Dock), gọi `ShowWindow(hwnd, SW_MINIMIZE)`. `src/components/pro2-bar.ts` truyền `wins.length > 1` cho `forceFocus`.
  - `src/components/pro2-bar.ts`: thêm `lastClosedPopup` + `shouldToggleClose(key)` (cửa sổ 380ms chống mở lại ngay sau khi `outside-click`/`blur` vừa đóng) và áp dụng cho toàn bộ popup (Weather, Media, Folder/Ghim app, Systray, Volume, Calendar, Quick Settings).
- **Bất biến cần giữ:** Mọi nút mở popup trên `Pro2Bar` phải đi qua `shouldToggleClose(key)` và gán `this.openPopupKey` khi mở.

---

## 19. Khắc phục triệt để focus `Alt + Space` vào ô tìm kiếm `#ln-q`
- **Nguyên nhân:**
  1. `SetFocus(Chrome_RenderWidgetHostHWND)` trước đó gọi thẳng từ main thread nhưng `Chrome_RenderWidgetHostHWND` của WebView2 có thể chạy trên thread khác, nên `SetFocus` cross-thread bị Windows bỏ qua nếu chưa `AttachThreadInput`.
  2. `focus_webview_controller` trước đó bọc lại trong `app.run_on_main_thread` nên bị trễ 1 tick sau `SetForegroundWindow`, đồng thời không chặn `WM_SYSCOMMAND(SC_KEYMENU)` khi nhả phím `Alt`.
  3. `SendInput` fallback chỉ gửi mỗi `KEYEVENTF_KEYUP` khi `SetForegroundWindow` thất bại.
- **Đã sửa:**
  - `src-tauri/src/win/hotkey.rs`: gọi `AllowSetForegroundWindow(std::process::id())` ngay trong `WM_HOTKEY` khi nhận phím tắt `launcher` trước khi dispatch sang main thread.
  - `src-tauri/src/win/vibrancy.rs` (`install_frameless_subclass`): chặn `WM_SYSCOMMAND` khi `(wparam & 0xFFF0) == SC_KEYMENU` (`0xF100`) để nhả `Alt` không cướp focus.
  - `src-tauri/src/core/window_manager.rs`: `bring_popup_above_dock` thêm fallback `SwitchToThisWindow(hwnd, true)` khi `SetForegroundWindow` trả về `false` lúc phím `Alt` vẫn đang giữ; `focus_webview_controller_now` giữ `MoveFocus(0)` và chỉ chạy `AttachThreadInput` + `SetFocus(Chrome_RenderWidgetHostHWND)` nếu `GetFocus()` vẫn rỗng hoặc nằm trên `TaoWindowClass`.
  - `src-tauri/src/commands/windows.rs` (`toggle_launcher_window`) & `src/windows/launcher/main.ts`: bỏ guard `document.activeElement !== el` (vì `activeElement` có thể đã là `#ln-q` dù `document.hasFocus()` vẫn `false`), luôn gọi `window.focus(); el.focus();` và chạy lại `bring_popup_above_dock` ở pass trễ `90ms` sau khi nhả `Alt`.
- **Bất biến cần giữ:** Luôn giữ `SC_KEYMENU` filter trong `install_frameless_subclass`, `AllowSetForegroundWindow` trong `WM_HOTKEY`, và `SwitchToThisWindow` fallback trong `bring_popup_above_dock`.

---

## 20. Sửa System Tray (`Shell_TrayWnd` forwarding, mở app từ tray không tắt/thao tác được, Zalo ẩn tray & thông báo)
- **Nguyên nhân:**
  1. `tray_wnd_proc` luôn trả về `LRESULT(1)` thay vì trả về kết quả thật từ `SendMessageTimeoutW` tới `Shell_TrayWnd` của `explorer.exe`, làm `Shell_NotifyIconGetRect` (`dwData == 3`, dùng bởi Zalo/Electron để định vị thông báo) và `Shell_NotifyIconW` nhận sai kết quả.
  2. `taskbar.rs` và `status.rs` gọi `FindWindowW("Shell_TrayWnd", None)` nên bị trúng cửa sổ host `0x0` của chính antiSky Dock thay vì `explorer.exe`.
  3. `invoke_tray_icon` gọi `SetForegroundWindow` lên cửa sổ tray ẩn (như `TTrayIcon` của XAMPP) khi click trái, gửi `WM_LBUTTONDBLCLK` mù ngay sau 25ms và gửi thừa `WM_CONTEXTMENU` cho icon `v0/v3` khi chuột phải, đồng thời chạy đồng bộ trước khi `contextmenu` kịp ẩn xong.
  4. `pro2-bar.ts` chỉ poll inline tray mỗi 5s nên app mới thu nhỏ vào tray (như Zalo) không hiện ngay.
- **Đã sửa:**
  - `src-tauri/src/win/systray.rs`: xuất `find_real_explorer_tray_hwnd()`, trả về `LRESULT(res as isize)` từ Explorer trong `tray_wnd_proc`, chỉ parse icon khi `cds.dwData == 1`, phát sự kiện `systray:changed` (throttle 250ms) khi có thay đổi icon; viết lại `invoke_tray_icon` để không `SetForegroundWindow` lên hidden tray HWND khi click trái, chỉ double-click fallback khi `v0/v3` chưa bật được cửa sổ chính, tìm và focus cửa sổ hiển thị thật của `target_pid` (`EnumWindows` + `SW_RESTORE` + `SetForegroundWindow`), chỉ gửi `WM_CONTEXTMENU` với `v4`, và kiểm tra lỗi UIPI từ `PostMessageW`.
  - `src-tauri/src/commands/windows.rs`: chuyển `invoke_systray_icon` sang `async` + `spawn_blocking` với độ trễ 35ms để `hide_window("contextmenu")` hoàn tất trước.
  - `src-tauri/src/win/taskbar.rs`, `src-tauri/src/win/status.rs`: thay `FindWindowW("Shell_TrayWnd", None)` bằng `find_real_explorer_tray_hwnd()`.
  - `src/components/pro2-bar.ts`: lắng nghe `systray:changed` để cập nhật inline tray tức thì.
- **Bất biến cần giữ:** Mọi thao tác tới `Shell_TrayWnd` gốc của Windows phải đi qua `find_real_explorer_tray_hwnd()`, và `tray_wnd_proc` phải trả về `LRESULT(res as isize)` từ Explorer.

---

## 21. Sửa không bấm dừng được YouTube từ Dock trên một số máy / trình duyệt Chromium
- **Nguyên nhân:**
  1. `media_command` chỉ gọi `TryTogglePlayPauseAsync()` và bỏ qua kết quả `false`; nhiều trình duyệt Chromium (Chrome / Edge / Cốc Cốc) trên Win 10/11 đặt `IsPlayPauseToggleEnabled = false` dù vẫn hỗ trợ `TryPauseAsync()` / `TryPlayAsync()`.
  2. `GetCurrentSession()` có thể trỏ sang session khác đang pause thay vì tab YouTube đang phát; đồng thời `commands/media.rs` đọc lại `get_media_state()` ngay ở `0ms` trước khi trình duyệt kịp cập nhật `PlaybackStatus`.
- **Đã sửa:**
  - `src-tauri/src/win/media.rs`: thêm `pick_best_session` ưu tiên session đang `Playing` trong `GetSessions()`; `media_command("toggle")` gọi trực tiếp `TryPauseAsync()` / `TryPlayAsync()` theo `PlaybackStatus` hiện tại, fallback sang `TryTogglePlayPauseAsync()`, rồi cuối cùng fallback sang `VK_MEDIA_PLAY_PAUSE` (`SendInput`). `next`/`prev` cũng fallback sang `VK_MEDIA_NEXT_TRACK`/`VK_MEDIA_PREV_TRACK` nếu GSMTC trả về `false`.
  - `src-tauri/src/commands/media.rs`: chờ `75ms` sau `media_command` rồi mới đọc lại `get_media_state()` và phát `media:sync`.
- **Bất biến cần giữ:** Luôn giữ chuỗi `TryPauseAsync`/`TryPlayAsync` → `TryTogglePlayPauseAsync` → `VK_MEDIA_PLAY_PAUSE` fallback để tương thích cả Chromium lẫn app media UWP/Win32 trên Win 10 & Win 11.

---

## 22. Loại bỏ vùng "bóng ma" vô hình (`HWND_TOPMOST`) chặn click vào app khác
- **Nguyên nhân:**
  1. `Pro2Bar` mở rộng vùng `SetWindowRgn` của cửa sổ `dock` lên `y = 0` (`160–340px` phía trên thanh Dock) khi `isCenterHovered = true`; nếu chuột rời khỏi Dock nhanh hoặc chuyển app mà `pointerleave` bị hụt, `isCenterHovered` bị kẹt `true`, tạo vùng trong suốt chặn click ngay phía trên Dock.
  2. `show_start_menu_popup` thiếu `spawn_ctxmenu_outside_click_watcher(&app)`, và `contextmenu` có thể còn hiển thị rỗng nếu đóng/mở nhanh lệch nhịp.
  3. Cửa sổ `preview` không có OS-level watcher tự ẩn nếu bị hụt sự kiện `mouseleave` từ `dock`/`preview`, nên có thể kẹt `visible` (hoặc trống) ở trên cùng.
  4. Cửa sổ `island` (`380×116` `HWND_TOPMOST`) không gắn `SetWindowRgn` theo kích thước pill thật (`218×40` khi thu gọn, `372×112` khi mở rộng), nên phần nền trong suốt hai bên pill chặn click vào thanh tiêu đề/nút của app nằm phía dưới.
- **Đã sửa:**
  - `src/components/pro2-bar.ts`: thêm `resetCenterHover()` + watchdog `1500ms`, gọi reset ngay khi `blur`, `document mouseleave`, `window:switched` và khi bấm mở app/folder.
  - `src/windows/contextmenu/main.ts`, `src-tauri/src/commands/windows.rs`: tự `closeMenu()` nếu click/pointerdown vào `contextmenu` lúc `innerHTML` rỗng; bổ sung `spawn_ctxmenu_outside_click_watcher(&app)` cho `show_start_menu_popup`; thêm `spawn_preview_auto_hide_watcher(&app)` (120ms, tự ẩn `preview` sau 480ms chuột nằm ngoài cả `preview` & `dock` hoặc khi click ra ngoài).
  - `src-tauri/src/core/window_manager.rs` (`position_dynamic_island`): cắt `set_window_hit_regions` cho `island` đúng bằng kích thước pill thật (`218×40` hoặc `372×112`) để toàn bộ phần trong suốt xung quanh click-through 100%.
- **Bất biến cần giữ:** Mọi cửa sổ `HWND_TOPMOST` có vùng trong suốt (`dock`, `island`) phải luôn giới hạn `SetWindowRgn` sát phần tử hiển thị và mọi popup (`contextmenu`, `preview`) đều phải có outside-click/auto-hide watcher phía Win32.

---

## 23. Sửa thiếu icon System Tray (Zalo/Figma/Bluetooth), kẹt app Delphi (XAMPP) & sự kiện `Win + D`
- **Nguyên nhân:**
  1. `antiSky Tray Host` (`Shell_TrayWnd`) dùng `WINDOW_STYLE(0)` và không mở `ChangeWindowMessageFilterEx(WM_COPYDATA, MSGFLT_ALLOW)`, nên khi Dock chạy Admin hoặc sau khi `explorer.exe` nâng lại Z-order, các app quyền thường (`Zalo`, `Figma`, `Bluetooth`) bị UIPI chặn `WM_COPYDATA` hoặc `FindWindowW("Shell_TrayWnd")` rơi về Explorer.
  2. Với app `v0/v3` như `xampp-control` (Delphi `TTrayIcon`), gửi `WM_LBUTTONDOWN` + `WM_LBUTTONUP` trước khi gửi `WM_LBUTTONDBLCLK` kích hoạt `TrackPopupMenu` ẩn làm treo vòng lặp thông điệp của `TfMain` (không thao tác/bấm `X` được).
  3. Khi nhấn `Win + D` (Show Desktop), Windows nâng `WorkerW`/`Progman` (chứa `SHELLDLL_DefView`) lên trên các cửa sổ thường nhưng không thu nhỏ `IsIconic` một số cửa sổ, nên `EnumWindows` trong `fullscreen.rs` vẫn đếm các cửa sổ nằm *dưới* Desktop làm Dock kẹt `pro2-maximized` / intellihide; đồng thời `keep_desktop_widget_visible_on_desktop` chỉ chạy khi `GetForegroundWindow()` là `WorkerW`/`Progman`.
- **Đã sửa:**
  - `src-tauri/src/win/systray.rs`: tạo `antiSky Tray Host` với `WS_POPUP` + `ChangeWindowMessageFilterEx(hwnd, WM_COPYDATA, MSGFLT_ALLOW, None)`; thêm `ensure_host_above_explorer_tray()` gọi trước `TaskbarCreated` (`SendNotifyMessageW` + `PostMessageW`) và trong `list_tray_icons()`; trong `invoke_tray_icon`, gửi thẳng `WM_LBUTTONDBLCLK` + `WM_LBUTTONUP` (không gửi `WM_LBUTTONUP` trước) cho app `v0/v3` không phải IME/hệ thống, và gửi `WM_NULL` sau chuột phải (`KB135788`).
  - `src-tauri/src/win/fullscreen.rs`: thêm `is_desktop_shell_window` dừng `EnumWindows` (`return BOOL(0)`) ngay khi gặp `WorkerW`/`Progman` sở hữu `SHELLDLL_DefView` để mọi cửa sổ nằm dưới Desktop sau `Win + D` không kích hoạt `maximized`/`overlap`.
  - `src-tauri/src/commands/windows.rs` (`keep_desktop_widget_visible_on_desktop`): định vị trực tiếp Desktop host (`Progman`/`WorkerW` có `SHELLDLL_DefView`) và neo `desktopwidget` ngay phía trên nó bất kể `GetForegroundWindow()` có đang là Dock hay không.
- **Bất biến cần giữ:** Luôn giữ `ChangeWindowMessageFilterEx(WM_COPYDATA, MSGFLT_ALLOW)` + `ensure_host_above_explorer_tray()` trong `systray.rs` và điểm dừng `is_desktop_shell_window` trong `fullscreen.rs`.

---

## 24. Highlight thẻ tab khi hover & mở/thu nhỏ tuần tự khi ứng dụng có nhiều cửa sổ
- **Nguyên nhân:**
  1. `.pv-multi-card` chưa có trạng thái `:hover` rõ ràng nên khi rê chuột vào 1 trong nhiều thẻ preview của cùng app, người dùng khó nhận biết thẻ nào đang được chọn.
  2. `app.windows` theo thứ tự Z-order của `EnumWindows` nên thứ tự thẻ preview bị đảo khi chuyển cửa sổ, và click vào icon nhiều cửa sổ chỉ xoay vòng focus mãi mà không thu nhỏ tuần tự từng cửa sổ xuống.
- **Đã sửa:**
  - `src/styles/popups.css`: thêm `.pv-multi:hover .pv-multi-card:not(:hover)` mờ nhẹ (`opacity: 0.72`), `.pv-multi-card:hover` viền xanh nổi bật + glow + sáng thanh tiêu đề `.pu`.
  - `src-tauri/src/win/windows_tracker.rs`, `src-tauri/src/commands/apps.rs`, `src-tauri/src/lib.rs`, `src/core/tauri-bridge.ts`: thêm lệnh `minimize_app_window(hwnd)` gọi `ShowWindow(SW_MINIMIZE)`.
  - `src/components/pro2-bar.ts`: sắp xếp `wins` cố định theo `hwnd` cho `showMultiWindowPreview` để thẻ không nhảy vị trí; thêm `multiCycle` theo `app.id` khi click trái vào icon nhiều cửa sổ: lần lượt mở/focus tuần tự từng cửa sổ (`phase: "open"`), sau khi qua hết tất cả cửa sổ sẽ chuyển sang thu nhỏ tuần tự từng cửa sổ (`phase: "close"` via `minimizeAppWindow`).
- **Bất biến cần giữ:** Giữ thứ tự sắp xếp ổn định theo `hwnd` trong `multiCycle` và `showMultiWindowPreview`, và luôn giữ `minimize_app_window` trong `tauri::generate_handler!`.

---

## 25. Khử giật 1 tick khi hover qua lại giữa các preview ứng dụng trên Dock
- **Nguyên nhân:**
  1. `show_window_preview` và `show_multi_window_preview` gọi `pv.set_size(...)` rồi `pv.set_position(...)` tách rời trước khi `attach_thumbnail`, khiến Windows vẽ 1 frame ở kích thước/vị trí cũ rồi mới nhảy sang vị trí mới.
  2. `pro2-bar.ts` dùng cùng độ trễ `340ms` khi chuyển từ app này sang app khác lúc preview đang mở, nên khi chuột lướt qua khe 4px giữa 2 icon, `scheduleHidePreview(280)` thắng `previewTimer(340)` gây nháy ẩn/hiện 1 tick.
- **Đã sửa:**
  - `src-tauri/src/commands/windows.rs`: thêm `position_preview_atomic` dùng 1 lệnh `SetWindowPos` nguyên tử (vừa đổi vị trí + kích thước + `HWND_TOPMOST`) và chỉ gọi `show()`/`wake_webview_visibility` khi `!already_visible`.
  - `src/components/pro2-bar.ts`: khi `previewHwnd !== null` (preview đang mở), giảm debounce chuyển app xuống `70ms` (giữ `320ms` khi mở mới) và tăng `scheduleHidePreview` trên khe icon lên `380ms`.
- **Bất biến cần giữ:** Luôn dùng `position_preview_atomic` cho `show_window_preview` / `show_multi_window_preview` và tránh gọi `pv.show()` lại khi preview đã hiển thị.

---

## 26. Khắc phục bật app sau `Win + D` & thông báo UIPI cho app Admin ở traybar
- **Nguyên nhân:**
  1. Sau `Win + D` (Show Desktop), Windows đưa `WorkerW`/`Progman` (`SHELLDLL_DefView`) lên trên các cửa sổ app mà không thu nhỏ một số cửa sổ, nên `activate_or_launch_app` tưởng app đang `was_active` (hoặc gọi `ShowWindow(SW_SHOW)` / `SetForegroundWindow` bị giữ nguyên thứ tự nằm *dưới* Desktop), khiến app chỉ sáng trên Dock/Taskbar mà không hiện lên giao diện.
  2. Các app chạy quyền Admin (`xampp-control`, `EVKey`, `Windows Security`) bị Windows UIPI chặn `PostMessageW` khi antiSky Dock chạy quyền thường, nhưng `safeInvoke` nuốt lỗi nên người dùng không biết lý do.
- **Đã sửa:**
  - `src-tauri/src/win/windows_tracker.rs`: thêm `is_window_behind_desktop(hwnd)` kiểm tra Z-order trước `WorkerW`/`Progman` có `SHELLDLL_DefView`; không click-to-minimize khi `behind_desktop == true`; gọi `SwitchToThisWindow(hwnd, true)` + `SetWindowPos(hwnd, HWND_TOP, ...)` + `AllowSetForegroundWindow(ASFW_ANY)` để kéo cửa sổ lên trên Desktop ngay cả sau `Win + D`; `close_window` trả về `Err` nếu bị UIPI chặn.
  - `src/core/tauri-bridge.ts`, `src/components/pro2-bar.ts`, `src/windows/contextmenu/main.ts`: `invokeSystrayIcon` trả lỗi UIPI và hiển thị thông báo `🔒 Cần quyền Admin` hướng dẫn bật Admin trong Cài đặt → Game & Hệ thống (hoặc mở `↗` khay gốc).
- **Bất biến cần giữ:** Giữ `is_window_behind_desktop` + `SwitchToThisWindow(hwnd, true)` trong `activate_or_launch_app` để thoát trạng thái `Win + D` ổn định trên cả Win 10 và Win 11.

---

## 27. Sửa lỗi nút "Khởi động lại Admin" (mutex handoff, UAC async, working directory)
- **Nguyên nhân:**
  1. Trong `acquire_single_instance_lock` (`src-tauri/src/main.rs`), khi `CreateMutexW` trả về `ERROR_ALREADY_EXISTS`, code không gọi `CloseHandle(HANDLE(handle))` trước khi trả `AlreadyRunning`, khiến bản Admin mới tự giữ handle mutex cũ trong vòng retry 4 giây rồi tự thoát.
  2. `restart_as_admin` chạy đồng bộ trên UI thread với `lpDirectory = null`, chưa bỏ prefix `\\?\`, chưa ẩn `settings`/hạ `alwaysOnTop` trước UAC và chưa chủ động nhả `INSTANCE_MUTEX_HANDLE` trước `app.exit(0)`.
- **Đã sửa:**
  - `src-tauri/src/main.rs`, `src-tauri/src/core/state.rs`, `src-tauri/src/lib.rs`: đóng `handle` khi `ERROR_ALREADY_EXISTS`, lưu `INSTANCE_MUTEX_HANDLE` và thêm `release_instance_mutex()`.
  - `src-tauri/src/commands/system.rs`: chuyển `restart_as_admin` sang `async` + `spawn_blocking`, chuẩn hóa path bỏ `\\?\`, truyền `lpDirectory` là thư mục chứa `.exe`, ẩn `settings` + hạ `alwaysOnTop` trước UAC, nhả `release_instance_mutex()` ngay sau khi `ShellExecuteW("runas")` thành công, và thêm `std::process::exit(0)` dự phòng sau 1500ms.
  - `src/core/tauri-bridge.ts`, `src/windows/settings/main.ts`: hiển thị thông báo nếu người dùng hủy/lỗi UAC.
- **Bất biến cần giữ:** Mọi đường thoát `AlreadyRunning` trong `acquire_single_instance_lock` phải đóng `handle` mutex, và `restart_as_admin` phải gọi `release_instance_mutex()` ngay sau khi `ShellExecuteW("runas")` thành công.

---

## 28. Nút thoát hoàn toàn `Dr. Doom`, sửa Z-order `Alt+Tab`, giữ popup System Tray & lăn chuột đổi tab
- **Đã sửa:**
  1. **Nút `Dr. Doom` đóng hoàn toàn Dock:** thêm command `quit_dock_app` ([system.rs](src-tauri/src/commands/system.rs), [lib.rs](src-tauri/src/lib.rs), [tauri-bridge.ts](src/core/tauri-bridge.ts)) nhả `release_instance_mutex()`, gỡ AppBar, khôi phục Windows Taskbar nếu đang ẩn và `app.exit(0)` (+ fallback `std::process::exit(0)`); gắn nút `☠ Dr. Doom` ở sidebar Cài đặt ([settings/main.ts](src/windows/settings/main.ts), [settings-pro.css](src/styles/settings-pro.css)).
  2. **Lỗi `Alt + Tab` làm app đè Dock hoặc mất phần dưới:** trong `workers/mod.rs` (worker `apps`), mỗi lần `fg_seq != last_fg_seq` (`Alt + Tab` / chuyển foreground), tự kiểm tra nếu `replaceTaskbar` đang bật mà AppBar bị rớt (`!win::appbar::is_registered()`) thì đăng ký lại AppBar 48px và gọi `enforce_z_order` trên main thread.
  3. **Popup System Tray tự đóng khi click trái/phải:** bỏ `closeMenu()` ở click trái/phải trên tile tray và miễn auto-close `blur`/`window:switched` khi `popupMode === "systray"` ([contextmenu/main.ts](src/windows/contextmenu/main.ts)); popup chỉ đóng khi click ra ngoài (`ctxmenu:outside-click`), nhấn `Esc` hoặc bấm lại nút `^`.
  4. **Lăn chuột đổi nhanh tab/cửa sổ khi hover:** thêm listener `wheel` (throttle 150ms) trên icon nhiều cửa sổ ở Dock ([pro2-bar.ts](src/components/pro2-bar.ts)) và trên khung preview nhiều cửa sổ ([preview/main.ts](src/windows/preview/main.ts)) để cuộn lên/xuống chuyển nhanh giữa các cửa sổ và cập nhật highlight ngay.
- **Bất biến cần giữ:** `quit_dock_app` luôn phải gỡ AppBar + khôi phục Taskbar trước khi thoát; `popupMode === "systray"` chỉ đóng qua outside-click/Esc/toggle.

---

## 29. Bỏ nút ghim video YouTube & thêm icon mở Trung tâm Thông báo Windows ở góc phải
- **Đã sửa:**
  1. **Bỏ toàn bộ khung load Video/YouTube & nút ghim:** xóa slide `.p2-mc-vidpane`, YouTube `<iframe>`, `<video>`, nút chuyển slide camera (`data-mc-slide`), `File`/`YT`/`TikTok`/`📌 Ghim` và các helper đồng bộ YouTube iframe trong `src/windows/contextmenu/main.ts`, chỉ giữ lại phần điều hướng media (ảnh bìa, tên bài/nguồn, thanh tua, nút Trước/Phát-Tạm dừng/Sau).
  2. **Icon Trung tâm Thông báo Windows ở góc phải Dock:** thêm nút chuông (`data-p2="notif"`) ở cuối `#p2-right` trong `src/components/pro2-bar.ts`, nối với `openNotificationCenter` (`src/core/tauri-bridge.ts`) → `open_notification_center` (`src-tauri/src/commands/system.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/win/status.rs`), gửi `Win+N` trên Windows 11 và `Win+A` trên Windows 10.
- **Bất biến cần giữ:** Giữ phân nhánh `is_windows_11()` (`Win+N` vs `Win+A`) để nút thông báo hoạt động đúng trên cả Windows 10 và Windows 11.

### #30 · Tùy chỉnh thứ tự & bật/tắt icon chức năng góc phải Dock
- **Files:** `src/core/state.ts`, `src/components/pro2-bar.ts`, `src/windows/dock/main.ts`, `src/windows/settings/main.ts`.
- **Đã sửa:**
  1. Thêm `rightActions?: RightActionId[]` (`"notif" | "qs" | "taskmgr" | "settings"`) vào `DockSettings` với thứ tự mặc định `["notif", "qs", "taskmgr", "settings"]` (Thông báo → Quick Settings → Task Manager → Dock Settings) và helper `normalizeRightActions`.
  2. Chuyển 4 nút chức năng góc phải trong `Pro2Bar` sang render động qua `renderRightActions()` trong `#p2-actions` (`display:contents`), tự ẩn `#p2-actions-sep` nếu tắt hết và reset `lastHitSig` + gọi `scheduleHitRegionsSync()`.
  3. Thêm mục **Icon chức năng góc phải** trong `Cài đặt → Dock Ngang` (`▲`/`▼` đổi vị trí, công tắc bật/tắt từng icon, nút `↺ Đặt lại mặc định`).
- **Bất biến cần giữ:** Luôn giữ `display:contents` cho `#p2-actions` và reset `lastHitSig` + resync hit-region mỗi khi danh sách `rightActions` thay đổi để không lệch vùng click trên Win32.

### #31 · Popup Thông báo riêng kiểu Quick Settings
- **Files:** `src-tauri/Cargo.toml`, `src-tauri/src/win/mod.rs`, `src-tauri/src/win/notifications.rs`, `src-tauri/src/commands/system.rs`, `src-tauri/src/commands/windows.rs`, `src-tauri/src/lib.rs`, `src/core/tauri-bridge.ts`, `src/components/pro2-bar.ts`, `src/windows/contextmenu/main.ts`, `src/styles/popups.css`.
- **Đã sửa:**
  1. Thêm `win::notifications::list_windows_notifications(30)` đọc bản sao tạm của `%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db` bằng `winsqlite3.dll` (hỗ trợ cả Win 10 & Win 11), parse `<text>` XML toast thành danh sách `WinNotificationItem`.
  2. Thêm `show_notifications_popup` & `list_windows_notifications`, đổi nút chuông (`data-p2="notif"`) mở popup `.p2-qs-card` riêng (toggle khi bấm lại) có nút làm mới `↻`, xóa từng thông báo `×` / `Xóa hết` (vừa ẩn trong popup vừa xóa thật trong Action Center của Windows qua `ToastNotificationManager::History()` — `RemoveGroupedTagWithId` / `ClearWithId`) và nút `↗` mở Trung tâm thông báo gốc của Windows khi cần.
- **Bất biến cần giữ:** Luôn copy `wpndatabase.db` (+ `-wal`/`-shm`) ra thư mục tạm rồi đọc chỉ đọc (`SQLITE_OPEN_READONLY`) để không khóa service thông báo của Windows.










