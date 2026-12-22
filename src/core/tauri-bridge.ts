import { invoke } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppFolder,
  AudioOutputDevice,
  AudioState,
  DockAppEntry,
  DockPos,
  DockSettings,
  DockWidthMode,
  InstalledAppEntry,
  MediaState,
  MonitorInfo,
  NotificationPayload,
  PersistedAppState,
  QuickTogglesState,
  SystemStatus,
  TabPreviewPayload,
  WeatherForecastPayload,
} from "./state";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function safeInvoke<T = void>(cmd: string, args?: Record<string, unknown>): Promise<T | undefined> {
  if (!isTauri()) return undefined;
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    console.warn(`[tauri-bridge] invoke(${cmd}) failed:`, err);
    return undefined;
  }
}

export async function safeEmit<T>(event: string, payload?: T): Promise<void> {
  if (!isTauri()) return;
  try {
    await emit(event, payload);
  } catch (err) {
    console.warn(`[tauri-bridge] emit(${event}) failed:`, err);
  }
}

export async function safeListen<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<T>(event, (e) => cb(e.payload));
}

// High-level window & dock commands
export function syncDockGeometry(
  height: number,
  pos: DockPos,
  mini: boolean,
  width?: number,
  monitorIndex = 0,
  widthMode: DockWidthMode = "compact",
  pinnedBar = false
): Promise<void> {
  return safeInvoke("sync_dock_geometry", {
    height,
    pos,
    mini,
    width: width ?? null,
    monitorIndex,
    widthMode,
    pinnedBar,
  });
}

export function setHideTaskbarOnly(hidden: boolean): Promise<void> {
  return safeInvoke("set_hide_taskbar_only", { hidden });
}

export function setDockOff(off: boolean, pos: DockPos, monitorIndex = 0): Promise<void> {
  return safeInvoke("set_dock_off", { off, pos, monitorIndex });
}

export function setDockEcoMode(eco: boolean): Promise<void> {
  return safeInvoke("set_dock_eco_mode", { eco });
}

export function setDockResizable(resizable: boolean): Promise<void> {
  return safeInvoke("set_dock_resizable", { resizable });
}

export function resizeDockLive(
  width: number,
  pos: DockPos,
  monitorIndex = 0,
  pinnedBar = false
): Promise<void> {
  return safeInvoke("resize_dock_live", { width, pos, monitorIndex, pinnedBar });
}

export function listMonitors(): Promise<MonitorInfo[] | undefined> {
  return safeInvoke<MonitorInfo[]>("list_monitors");
}

export function setReplaceTaskbar(
  enabled: boolean,
  pos: DockPos,
  height: number,
  monitorIndex = 0
): Promise<void> {
  return safeInvoke("set_replace_taskbar", { enabled, pos, height, monitorIndex });
}

export function setFullscreenAutoHide(enabled: boolean): Promise<void> {
  return safeInvoke("set_fullscreen_auto_hide", { enabled });
}

export function setIntellihide(enabled: boolean): Promise<void> {
  return safeInvoke("set_intellihide", { enabled });
}

export function setAdaptiveGlass(enabled: boolean): Promise<void> {
  return safeInvoke("set_adaptive_glass", { enabled });
}

export function setAudioVisualizer(enabled: boolean): Promise<void> {
  return safeInvoke("set_audio_visualizer", { enabled });
}

export function setActiveWidgets(flags: {
  sysinfo: boolean;
  media: boolean;
  volume: boolean;
  clipboard: boolean;
  clock: boolean;
}): Promise<void> {
  return safeInvoke("set_active_widgets", flags);
}

export function getWallpaperAccent(): Promise<string | undefined> {
  return safeInvoke<string>("get_wallpaper_accent");
}

export function restoreSystemTaskbar(): Promise<void> {
  return safeInvoke("restore_system_taskbar");
}

export function getDockApps(): Promise<DockAppEntry[] | undefined> {
  return safeInvoke<DockAppEntry[]>("get_dock_apps");
}

export function activateApp(hwnd: number | null, path: string, forceFocus = false): Promise<void> {
  return safeInvoke("activate_app", { hwnd, path, forceFocus });
}

export function pinApp(name: string, path: string): Promise<DockAppEntry[] | undefined> {
  return safeInvoke<DockAppEntry[]>("pin_app", { name, path });
}

export function unpinApp(id: string): Promise<DockAppEntry[] | undefined> {
  return safeInvoke<DockAppEntry[]>("unpin_app", { id });
}

export function reorderPinnedApps(ids: string[]): Promise<DockAppEntry[] | undefined> {
  return safeInvoke<DockAppEntry[]>("reorder_pinned_apps", { ids });
}

export function listInstalledApps(forceRefresh = false): Promise<InstalledAppEntry[] | undefined> {
  return safeInvoke<InstalledAppEntry[]>("list_installed_apps", { forceRefresh });
}

export function setHideShortcutArrow(hide: boolean): Promise<void> {
  return safeInvoke("set_hide_shortcut_arrow", { hide });
}

export function getMediaState(): Promise<MediaState | undefined> {
  return safeInvoke<MediaState>("get_media_state");
}

export function mediaControl(cmd: "toggle" | "next" | "prev" | "seek", seekSecs?: number): Promise<void> {
  return safeInvoke("media_control", { cmd, seekSecs: seekSecs ?? null });
}

export function getAudioState(): Promise<AudioState | undefined> {
  return safeInvoke<AudioState>("get_audio_state");
}

export function setMasterVolume(volume: number): Promise<AudioState | undefined> {
  return safeInvoke<AudioState>("set_master_volume", { volume });
}

export function toggleMute(): Promise<AudioState | undefined> {
  return safeInvoke<AudioState>("toggle_mute");
}

export interface AppAudioSession {
  pid: number;
  name: string;
  volume: number;
  muted: boolean;
}

export function listAudioSessions(): Promise<AppAudioSession[] | undefined> {
  return safeInvoke<AppAudioSession[]>("list_audio_sessions");
}

export function setAppVolume(appName: string, volume: number, muted?: boolean): Promise<void> {
  return safeInvoke("set_app_volume", { appName, volume, muted: muted ?? null });
}

export function getBrightness(): Promise<number | undefined> {
  return safeInvoke<number>("get_brightness");
}

export function setBrightness(percent: number): Promise<number | undefined> {
  return safeInvoke<number>("set_brightness", { percent });
}

export interface MonitorBrightnessInfo {
  id: string;
  name: string;
  isPrimary: boolean;
  brightness: number;
  method: string;
}

export function listBrightnessMonitors(): Promise<MonitorBrightnessInfo[] | undefined> {
  return safeInvoke<MonitorBrightnessInfo[]>("list_brightness_monitors");
}

export function setMonitorBrightness(monitorId: string, percent: number): Promise<number | undefined> {
  return safeInvoke<number>("set_monitor_brightness", { monitorId, percent });
}

export interface WifiNetworkInfo {
  ssid: string;
  signal: number;
  secured: boolean;
  connected: boolean;
  saved: boolean;
  auth: string;
}

export function listWifiNetworks(): Promise<WifiNetworkInfo[] | undefined> {
  return safeInvoke<WifiNetworkInfo[]>("list_wifi_networks");
}

export function connectWifiNetwork(ssid: string, password?: string): Promise<void> {
  return safeInvoke("connect_wifi_network", { ssid, password: password ?? null });
}

export function disconnectWifi(): Promise<void> {
  return safeInvoke("disconnect_wifi");
}

export function syncGlobalHotkeys(bindings: Array<{ combo: string; action: string }>): Promise<void> {
  return safeInvoke("sync_global_hotkeys", { bindings });
}

export function loadAppState(): Promise<PersistedAppState | undefined> {
  return safeInvoke<PersistedAppState>("load_app_state");
}

export function saveAppState(state: PersistedAppState): Promise<void> {
  return safeInvoke("save_app_state", { state });
}

export function saveMediaFile(kind: "video" | "img", ext: string, bytes: number[]): Promise<string | undefined> {
  return safeInvoke<string>("save_media_file", { kind, ext, bytes });
}

export function setClipboardText(text: string): Promise<void> {
  return safeInvoke("set_clipboard_text", { text });
}

export function sendBrowserCommand(payload: Record<string, unknown>): Promise<void> {
  return safeInvoke("browser_command", { payload });
}

export function executeMacro(macroType: "app" | "url" | "keys", value: string): Promise<void> {
  return safeInvoke("execute_macro", { macroType, value });
}

export function getAutostart(): Promise<boolean | undefined> {
  return safeInvoke<boolean>("get_autostart");
}

export function setAutostart(enabled: boolean): Promise<boolean | undefined> {
  return safeInvoke<boolean>("set_autostart", { enabled });
}

export function toggleLauncherWindow(open?: boolean): Promise<void> {
  return safeInvoke("toggle_launcher_window", { open: open ?? null });
}

export function setDynamicIsland(enabled: boolean, expanded = false, visible?: boolean): Promise<void> {
  return safeInvoke("set_dynamic_island", { enabled, expanded, visible: visible ?? enabled });
}

export function exportBackup(): Promise<string | undefined> {
  return safeInvoke<string>("export_backup");
}

export function importBackup(jsonStr: string): Promise<void> {
  return safeInvoke("import_backup", { jsonStr });
}

export function closeAppWindow(hwnd: number): Promise<void> {
  return safeInvoke("close_app_window", { hwnd });
}

export function minimizeAppWindow(hwnd: number): Promise<void> {
  return safeInvoke("minimize_app_window", { hwnd });
}

export function openFilesWithApp(appPath: string, files: string[]): Promise<void> {
  return safeInvoke("open_files_with_app", { appPath, files });
}

export function showAppContextMenu(entry: DockAppEntry): Promise<void> {
  return safeInvoke("show_app_context_menu", { entry });
}

export function getSystemStatus(): Promise<SystemStatus | undefined> {
  return safeInvoke<SystemStatus>("get_system_status");
}

export function openStartMenu(): Promise<void> {
  return safeInvoke("open_start_menu");
}

export function switchInputLanguage(): Promise<void> {
  return safeInvoke("switch_input_language");
}

export function openWifiSettings(): Promise<void> {
  return safeInvoke("open_wifi_settings");
}

export function openTaskManager(): Promise<void> {
  return safeInvoke("open_task_manager");
}

export interface WinNotificationItem {
  id: string;
  app: string;
  primaryId: string;
  tag: string;
  group: string;
  title: string;
  body: string;
  timestampMs: number;
}

export function openNotificationCenter(): Promise<void> {
  return safeInvoke("open_notification_center");
}

export function listWindowsNotifications(): Promise<WinNotificationItem[]> {
  return safeInvoke<WinNotificationItem[]>("list_windows_notifications").then((v) =>
    Array.isArray(v) ? v : []
  );
}

export function dismissWindowsNotification(
  primaryId: string,
  tag: string,
  group: string
): Promise<boolean> {
  return safeInvoke<boolean>("dismiss_windows_notification", { primaryId, tag, group }).then(
    (v) => Boolean(v)
  );
}

export function clearAllWindowsNotifications(primaryIds: string[]): Promise<number> {
  return safeInvoke<number>("clear_all_windows_notifications", { primaryIds }).then((v) =>
    typeof v === "number" ? v : 0
  );
}

export function showNotificationsPopupWindow(
  anchorX: number,
  anchorY: number,
  pos: string
): Promise<void> {
  return safeInvoke("show_notifications_popup", { anchorX, anchorY, pos });
}

export function openTrayOverflow(
  anchorX?: number,
  anchorY?: number,
  pos?: DockPos
): Promise<void> {
  return safeInvoke("open_tray_overflow", {
    anchorX: anchorX ?? null,
    anchorY: anchorY ?? null,
    pos: pos ?? null,
  });
}

export function showAppContextPopup(
  entry: DockAppEntry,
  anchorX: number,
  anchorY: number,
  pos: DockPos
): Promise<void> {
  return safeInvoke("show_app_context_popup", { entry, anchorX, anchorY, pos });
}

export function showFolderPopupWindow(
  folder: AppFolder,
  anchorX: number,
  anchorY: number,
  pos: DockPos
): Promise<void> {
  return safeInvoke("show_folder_popup", { folder, anchorX, anchorY, pos });
}

export function showVolumePopupWindow(
  volume: number,
  muted: boolean,
  brightness: number,
  anchorX: number,
  anchorY: number,
  pos: DockPos
): Promise<void> {
  return safeInvoke("show_volume_popup", { volume, muted, brightness, anchorX, anchorY, pos });
}

export interface TrayIconEntry {
  id: string;
  hwnd: number;
  uid: number;
  callbackMsg: number;
  version: number;
  tooltip: string;
  processName: string;
  iconDataUrl: string | null;
}

export function showSystrayPopupWindow(anchorX: number, anchorY: number, pos: DockPos): Promise<void> {
  return safeInvoke("show_systray_popup", { anchorX, anchorY, pos });
}

export async function invokeSystrayIcon(
  hwnd: number,
  uid: number,
  callbackMsg: number,
  version: number,
  button: "left" | "right" | "double"
): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    await invoke("invoke_systray_icon", { hwnd, uid, callbackMsg, version, button });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export function refreshSystrayIcons(): Promise<void> {
  return safeInvoke("refresh_systray_icons");
}

export function showStartMenuPopupWindow(anchorX: number, anchorY: number, pos: DockPos): Promise<void> {
  return safeInvoke("show_start_menu_popup", { anchorX, anchorY, pos });
}

export function showQuickSettingsPopupWindow(
  payload: {
    online: boolean;
    layout: string;
    volume: number;
    muted: boolean;
    brightness: number;
    ecoMode: boolean;
    dynamicIsland: boolean;
  },
  anchorX: number,
  anchorY: number,
  pos: DockPos
): Promise<void> {
  return safeInvoke("show_quick_settings_popup", { ...payload, anchorX, anchorY, pos });
}

export function importLive2dFolder(): Promise<string | undefined> {
  return safeInvoke<string>("import_live2d_folder");
}

export function openLogsFolder(): Promise<void> {
  return safeInvoke("open_logs_folder");
}

export function getRecentLogs(): Promise<string | undefined> {
  return safeInvoke<string>("get_recent_logs");
}

export function mediaPathUrl(relPath: string): string {
  const encoded = relPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `http://antiskymedia.localhost/${encoded}`;
}

export function mediaProtocolUrl(filename: string): string {
  return `http://antiskymedia.localhost/${encodeURIComponent(filename)}?t=${Date.now()}`;
}

export function toggleSettingsWindow(open?: boolean): Promise<void> {
  return safeInvoke("toggle_settings_window", { open: open ?? null });
}

export function focusWindowInput(label: string): Promise<void> {
  return safeInvoke("focus_window_input", { label });
}

export function toggleCalendarWindow(
  anchorX: number,
  pos: DockPos,
  open?: boolean,
  anchorY = 0
): Promise<void> {
  return safeInvoke("toggle_calendar_window", { anchorX, anchorY, pos, open: open ?? null });
}

export function showTabPreview(payload: TabPreviewPayload, pos: DockPos): Promise<void> {
  return safeInvoke("show_tab_preview", {
    tabId: payload.tabId ?? null,
    title: payload.title,
    url: payload.url,
    color: payload.color,
    previewDataUrl: payload.previewDataUrl ?? null,
    anchorX: payload.x,
    anchorY: payload.y,
    pos,
  });
}

export function showWindowPreview(
  hwnd: number,
  title: string,
  anchorX: number,
  anchorY: number,
  pos: DockPos
): Promise<void> {
  return safeInvoke("show_window_preview", {
    hwnd,
    title,
    anchorX,
    anchorY,
    pos,
  });
}

export function showMultiWindowPreview(
  windows: Array<{ hwnd: number; title: string; active: boolean }>,
  anchorX: number,
  anchorY: number,
  pos: DockPos
): Promise<void> {
  return safeInvoke("show_multi_window_preview", {
    windows,
    anchorX,
    anchorY,
    pos,
  });
}

export function hideTabPreview(): Promise<void> {
  return safeInvoke("hide_tab_preview");
}

export function pushNotification(payload: NotificationPayload, _pos: DockPos): Promise<void> {
  return safeEmit("island:alert", {
    id: `noti_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: payload.title,
    body: payload.body,
    urgency: "info",
  });
}

export function applyBlurEffect(enabled: boolean, theme: string): Promise<void> {
  return safeInvoke("apply_blur_effect", { enabled, theme });
}

export function startScreenshotSnip(): Promise<void> {
  return safeInvoke("start_screenshot_snip");
}

export function startColorPicker(): Promise<void> {
  return safeInvoke("start_color_picker");
}

export function areDesktopIconsVisible(): Promise<boolean> {
  return safeInvoke<boolean>("are_desktop_icons_visible").then((v) => v !== false);
}

export function toggleDesktopIcons(show?: boolean): Promise<boolean> {
  return safeInvoke<boolean>("toggle_desktop_icons", { show: show ?? null }).then((v) => Boolean(v));
}

export function syncDesktopWidget(enabled: boolean, pos: string, interactive = false): Promise<void> {
  return safeInvoke("sync_desktop_widget", { enabled, pos, interactive });
}

export function getDesktopLuminance(rx?: number, ry?: number, rw?: number, rh?: number): Promise<number> {
  return safeInvoke<number>("get_desktop_luminance", {
    rx: rx ?? null,
    ry: ry ?? null,
    rw: rw ?? null,
    rh: rh ?? null,
  }).then((v) => (typeof v === "number" ? v : 40));
}

export function isRunningAsAdmin(): Promise<boolean> {
  return safeInvoke<boolean>("is_running_as_admin").then((v) => Boolean(v));
}

export async function restartAsAdmin(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    await invoke("restart_as_admin");
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export function quitDockApp(): Promise<void> {
  return safeInvoke("quit_dock_app");
}

export function broadcastSettings(settings: DockSettings): Promise<void> {
  return safeEmit("settings:sync", settings);
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  downloadUrl: string | null;
  assetName: string | null;
  notes: string;
  publishedAt: string;
  message: string;
}

export function checkGithubUpdate(repo?: string): Promise<UpdateCheckResult | undefined> {
  return safeInvoke<UpdateCheckResult>("check_github_update", { repo: repo || null });
}

export function installGithubUpdate(downloadUrl: string, assetName: string): Promise<void> {
  return safeInvoke("install_github_update", { downloadUrl, assetName });
}

// antiSky dock pro 2 — Audio Output, Quick Settings, Weather & Media Popups
export function listAudioOutputDevices(): Promise<AudioOutputDevice[] | undefined> {
  return safeInvoke<AudioOutputDevice[]>("list_audio_output_devices");
}

export function setDefaultAudioOutput(deviceId: string): Promise<AudioOutputDevice[] | undefined> {
  return safeInvoke<AudioOutputDevice[]>("set_default_audio_output", { deviceId });
}

export function openSoundSettings(): Promise<void> {
  return safeInvoke("open_sound_settings");
}

export function getQuickToggles(): Promise<QuickTogglesState | undefined> {
  return safeInvoke<QuickTogglesState>("get_quick_toggles");
}

export function openQuickSettingUri(key: string): Promise<void> {
  return safeInvoke("open_quick_setting_uri", { key });
}

export function openRecycleBin(): Promise<void> {
  return safeInvoke("open_recycle_bin");
}

export function listSystrayIconsInline(): Promise<TrayIconEntry[] | undefined> {
  return safeInvoke<TrayIconEntry[]>("list_systray_icons_inline");
}

export function showWeatherPopupWindow(
  weather: WeatherForecastPayload,
  anchorX: number,
  anchorY: number,
  pos: DockPos
): Promise<void> {
  return safeInvoke("show_weather_popup", { weather, anchorX, anchorY, pos });
}

export function showMediaPopupWindow(
  media: MediaState,
  anchorX: number,
  anchorY: number,
  pos: DockPos
): Promise<void> {
  return safeInvoke("show_media_popup", { media, anchorX, anchorY, pos });
}

export interface DockHitRect {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

export function setDockHitRegions(rects: DockHitRect[]): Promise<void> {
  return safeInvoke("set_dock_hit_regions", { rects });
}

export interface DesktopRegionColor {
  r: number;
  g: number;
  b: number;
  lum: number;
}

export function getDesktopRegionColor(
  rx?: number,
  ry?: number,
  rw?: number,
  rh?: number
): Promise<DesktopRegionColor> {
  return safeInvoke<DesktopRegionColor>("get_desktop_region_color", {
    rx: rx ?? null,
    ry: ry ?? null,
    rw: rw ?? null,
    rh: rh ?? null,
  }).then((v) => v ?? { r: 18, g: 22, b: 32, lum: 22 });
}
