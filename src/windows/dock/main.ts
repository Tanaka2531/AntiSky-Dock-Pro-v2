import "../../styles/tokens.css";
import "../../styles/dock-shell.css";
import "../../styles/pro2.css";
import { Pro2Bar } from "../../components/pro2-bar";

import {
  applyThemeTokens,
  type AppFolder,
  type AudioState,
  type CalendarState,
  type DockAppEntry,
  type DockSettings,
  type MediaState,
  type ShortcutItem,
  type SystemStatus,
  type TabItem,
} from "../../core/state";
import { AppStore } from "../../core/store";
import { GeometrySync } from "../../core/geometry-sync";
import {
  activateApp,
  applyBlurEffect,
  broadcastSettings,
  checkGithubUpdate,
  executeMacro,
  getAudioState,
  getBrightness,
  getDockApps,
  getMediaState,
  getSystemStatus,
  getWallpaperAccent,
  hideTabPreview,
  isTauri,
  listInstalledApps,
  mediaControl,
  pinApp,
  pushNotification,
  safeEmit,
  safeListen,
  sendBrowserCommand,
  setActiveWidgets,
  setAdaptiveGlass,
  setAudioVisualizer,
  setDockEcoMode,
  setDockOff,
  setDynamicIsland,
  setFullscreenAutoHide,
  setHideShortcutArrow,
  setHideTaskbarOnly,
  setReplaceTaskbar,
  syncDesktopWidget,
  syncGlobalHotkeys,
  toggleCalendarWindow,
  toggleLauncherWindow,
  toggleMute,
} from "../../core/tauri-bridge";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const shell = $("#shell");
const pro2BarEl = $("#pro2-bar");

const store = new AppStore();
let realApps: DockAppEntry[] = [];
let browserTabs: TabItem[] = [];
let browserConnected = false;
let currentAudio: AudioState = { volume: 65, muted: false };

function notify(title: string, body: string): void {
  if (store.settings.ecoMode) return;
  void pushNotification({ title, body }, store.settings.pos);
}

const geo = new GeometrySync({
  getSettings: () => store.settings,
  getShellEl: () => shell,
});

const pro2Bar = new Pro2Bar(pro2BarEl, store, () => {});

function pushHotkeysToOS(): void {
  if (!isTauri()) return;
  const bindings = store.shortcuts
    .filter((s) => !s.hidden && s.combo && s.combo.trim())
    .map((s) => ({ combo: s.combo.trim(), action: s.action || `macro:${s.label}` }));
  void syncGlobalHotkeys(bindings);
}

const ACTIONS: Record<string, () => void> = {
  play: () => void mediaControl("toggle"),
  next: () => void mediaControl("next"),
  prev: () => void mediaControl("prev"),
  mute: () => void toggleMute(),
  cal: () => {
    const r = pro2BarEl.getBoundingClientRect();
    void toggleCalendarWindow(Math.round(r.right - 140), store.settings.pos, undefined, Math.round(r.top));
  },
  launcher: () => void toggleLauncherWindow(),
};

function runShortcutItem(item: ShortcutItem): void {
  if (item.macroType && item.macroValue) {
    void executeMacro(item.macroType, item.macroValue);
    return;
  }
  if (item.action && ACTIONS[item.action]) {
    ACTIONS[item.action]();
  }
}

// Settings sync & native state
let lastOffState = false;
let lastHideTbOnly = false;
let lastReplaceState = false;
let lastThemeSent = "";
let lastFsAuto = true;
let lastAdaptiveGlass = false;
let lastAudioViz: boolean | null = null;
let lastWallpaperDyn = false;
let lastEdgeSent = "";
let lastIslandSig = "";
let lastHideShortcutArrow: boolean | null = null;
let lastDesktopWidgetSig = "";

function applyAll(fromRemote = false): void {
  const S = store.settings;
  // Always horizontal Pro 2 (top or bottom)
  if (S.pos !== "top" && S.pos !== "bottom") {
    S.pos = "bottom";
  }
  S.pro2Bar = true;

  shell.classList.add("pro2-active");
  shell.style.setProperty("--p2-icon", `${Math.max(32, Math.min(60, S.size || 42))}px`);
  shell.style.setProperty("--p2-pad", `${Math.max(4, Math.min(20, S.dockPad ?? 10))}px`);
  shell.style.setProperty("--p2-icon-pad", `${Math.max(0, Math.min(12, S.iconPad ?? 4))}px`);
  shell.style.setProperty("--p2-offset", `${Math.max(0, Math.min(36, S.dockOffset ?? 10))}px`);
  shell.style.setProperty("--p2-radius", `${S.iconRadius ?? 22}%`);

  applyThemeTokens(S);
  void hideTabPreview();
  pro2Bar.setUnified(Boolean(S.pro2UnifiedBar));
  pro2Bar.renderRightActions(S.rightActions);
  pro2Bar.scheduleHitRegionsSync();

  const isEco = Boolean(S.off || S.ecoMode || S.lowEndMode);
  void setDockEcoMode(isEco);

  const wantIsland = Boolean(S.dynamicIsland) && !S.off;
  const wantIslandAutoHide = Boolean(S.dynamicIslandAutoHide || S.dynamicIslandReportsOnly);
  const islandSig = `${Number(wantIsland)}:${Number(wantIslandAutoHide)}`;
  if (islandSig !== lastIslandSig) {
    lastIslandSig = islandSig;
    void setDynamicIsland(wantIsland, false, wantIsland && !wantIslandAutoHide);
  }

  const wantHideArrow = S.hideShortcutArrow !== false;
  if (wantHideArrow !== lastHideShortcutArrow) {
    const wasInit = lastHideShortcutArrow !== null;
    lastHideShortcutArrow = wantHideArrow;
    void setHideShortcutArrow(wantHideArrow).then(() => {
      if (wasInit) {
        void listInstalledApps(true).then((installed) => {
          if (!installed || !store.settings.appFolders?.length) return;
          const byPath = new Map(installed.map((i) => [i.path.toLowerCase(), i.iconDataUrl]));
          const updated = store.settings.appFolders.map((f) => ({
            ...f,
            apps: f.apps.map((a) => {
              const fresh = byPath.get(a.path.toLowerCase());
              return fresh ? { ...a, iconDataUrl: fresh } : a;
            }),
          }));
          store.patchSettings({ appFolders: updated });
          pro2Bar.setApps(realApps);
          void broadcastSettings(store.settings);
        });
      }
    });
  }

  const blurKey = `${S.th}:${S.blur > 0 ? 1 : 0}`;
  if (blurKey !== lastThemeSent) {
    lastThemeSent = blurKey;
    void applyBlurEffect(S.blur > 0, S.th);
  }
  if (S.off !== lastOffState) {
    lastOffState = S.off;
    void setDockOff(S.off, S.pos, S.monitorIndex);
  }
  if (S.autoHideFullscreen !== lastFsAuto) {
    lastFsAuto = S.autoHideFullscreen;
    void setFullscreenAutoHide(S.autoHideFullscreen);
  }
  if (Boolean(S.adaptiveGlass) !== lastAdaptiveGlass) {
    lastAdaptiveGlass = Boolean(S.adaptiveGlass);
    void setAdaptiveGlass(lastAdaptiveGlass);
  }
  const wantViz = Boolean(S.audioVisualizer) && !S.off && !S.lowEndMode;
  if (wantViz !== lastAudioViz) {
    lastAudioViz = wantViz;
    void setAudioVisualizer(wantViz);
  }
  void setActiveWidgets({
    sysinfo: Boolean(S.desktopWidget && S.desktopWidgetShowSys),
    media: true,
    volume: true,
    clipboard: false,
    clock: true,
  });

  if (Boolean(S.dynamicWallpaperAccent) !== lastWallpaperDyn) {
    lastWallpaperDyn = Boolean(S.dynamicWallpaperAccent);
    if (lastWallpaperDyn) void refreshWallpaperAccent();
  }

  const wantHideTb = Boolean(S.hideTaskbarOnly) && !S.off;
  if (wantHideTb !== lastHideTbOnly) {
    lastHideTbOnly = wantHideTb;
    void setHideTaskbarOnly(wantHideTb);
  }

  const edgeUpdated = S.pos !== lastEdgeSent;
  lastEdgeSent = S.pos;

  const wantReplace = Boolean(S.replaceTaskbar) && !S.off;
  if (wantReplace !== lastReplaceState || (wantReplace && edgeUpdated)) {
    lastReplaceState = wantReplace;
    void setReplaceTaskbar(wantReplace, S.pos, 48, S.monitorIndex);
  }

  const dwEnabled = Boolean(S.desktopWidget) && !S.off;
  const dwSig = `${Number(dwEnabled)}:${S.desktopWidgetPos || "center"}`;
  if (dwSig !== lastDesktopWidgetSig) {
    lastDesktopWidgetSig = dwSig;
    void syncDesktopWidget(dwEnabled, S.desktopWidgetPos || "center", false);
  }

  if (edgeUpdated) {
    geo.syncNow(true);
  } else {
    geo.schedule(24);
  }

  if (!fromRemote) {
    void broadcastSettings(S);
  }
}

async function refreshWallpaperAccent(): Promise<void> {
  if (!isTauri() || !store.settings.dynamicWallpaperAccent) return;
  const hex = await getWallpaperAccent();
  if (hex && hex !== store.settings.wallpaperAccentHex) {
    store.settings.wallpaperAccentHex = hex;
    applyThemeTokens(store.settings);
    void broadcastSettings(store.settings);
    store.schedulePersist();
  }
}

window.setInterval(() => {
  if (store.settings.dynamicWallpaperAccent && !store.settings.off) {
    void refreshWallpaperAccent();
  }
}, 30_000);

// Tauri Cross-Window Events
void safeListen<{
  action: "rename" | "color" | "remove-app" | "extract-app" | "reorder-apps" | "delete" | "toggle-names";
  folderId: string;
  name?: string;
  color?: string;
  showNames?: boolean;
  index?: number;
  apps?: AppFolder["apps"];
}>("folder:mutate", (p) => {
  const cur = store.settings.appFolders || [];
  let next = cur;
  if (p.action === "rename" && p.name) {
    next = cur.map((f) => (f.id === p.folderId ? { ...f, name: p.name! } : f));
    notify("✎ Đã đổi tên thư mục", p.name);
  } else if (p.action === "color" && p.color) {
    next = cur.map((f) => (f.id === p.folderId ? { ...f, color: p.color } : f));
  } else if (p.action === "toggle-names" && typeof p.showNames === "boolean") {
    next = cur.map((f) => (f.id === p.folderId ? { ...f, showNames: p.showNames } : f));
  } else if ((p.action === "remove-app" || p.action === "extract-app") && typeof p.index === "number") {
    const targetFolder = cur.find((f) => f.id === p.folderId);
    const extracted = targetFolder?.apps[p.index];
    next = cur
      .map((f) =>
        f.id === p.folderId ? { ...f, apps: f.apps.filter((_, i) => i !== p.index) } : f
      )
      .filter((f) => !(f.id === p.folderId && f.apps.length === 0 && /^Nhóm\s+\d+$/i.test(f.name)));
    if (extracted) {
      if (isTauri() && extracted.path) {
        const alreadyVisible = realApps.some(
          (ra) => ra.path.toLowerCase() === extracted.path.toLowerCase()
        );
        if (!alreadyVisible) {
          void pinApp(extracted.name, extracted.path);
        }
      }
      notify("📤 Đã đưa về thanh Dock", extracted.name);
    }
  } else if (p.action === "reorder-apps" && Array.isArray(p.apps)) {
    next = cur.map((f) => (f.id === p.folderId ? { ...f, apps: p.apps! } : f));
  } else if (p.action === "delete") {
    next = cur.filter((f) => f.id !== p.folderId);
    notify("🗑️ Đã xóa thư mục", "Các ứng dụng gốc đã trở lại thanh Dock");
  }
  store.patchSettings({ appFolders: next });
  pro2Bar.setApps(realApps);
  void broadcastSettings(store.settings);
});

void safeListen<Partial<DockSettings>>("settings:update", (patch) => {
  store.patchSettings(patch);
  applyAll();
});

void safeListen<boolean>("dock:maximized-state", (maximized) => {
  document.documentElement.classList.toggle("has-max-win", maximized && Boolean(store.settings.adaptiveGlass));
  shell.classList.toggle("pro2-maximized", Boolean(maximized));
  if (maximized) {
    pro2Bar.syncHitRegionsNow();
  } else {
    pro2Bar.scheduleHitRegionsSync();
  }
});

void safeListen<{ paths?: string[] }>("dock:file-drop", (payload) => {
  const paths = Array.isArray(payload.paths) ? payload.paths : [];
  for (const p of paths) {
    const lower = p.toLowerCase();
    if (lower.endsWith(".exe") || lower.endsWith(".lnk")) {
      const base = p.split(/[\\/]/).pop() || "App";
      const name = base.replace(/\.(exe|lnk)$/i, "");
      void pinApp(name, p).then(() => notify("📌 Đã ghim lên Dock", name));
    }
  }
});

void safeListen("dock:restore", async () => {
  store.settings.off = false;
  lastOffState = false;
  await setDockOff(false, store.settings.pos, store.settings.monitorIndex);
  geo.invalidate();
  applyAll(false);
});

void safeListen("dock:safe-reset", () => {
  store.safeResetAllPositionAndLayout();
  geo.invalidate();
  applyAll(false);
  notify("🛡️ Đã khôi phục mặc định", "Vị trí và cấu hình Dock đã được đặt lại an toàn");
});

void safeListen("backup:restored", () => {
  void hydrateAndSync();
  void getDockApps().then((list) => {
    if (list) {
      realApps = list;
      pro2Bar.setApps(list);
    }
  });
  notify("💾 Đã khôi phục bản sao lưu", "Toàn bộ cấu hình đã được nạp lại");
});

void safeListen("taskbar:restored", () => {
  store.patchSettings({ replaceTaskbar: false, hideTaskbarOnly: false, pinnedBar: false });
  lastHideTbOnly = false;
  lastReplaceState = false;
  applyAll();
  notify("🛡️ Đã khôi phục Taskbar", "Windows Taskbar gốc đã được bật lại an toàn");
});

void safeListen("dock:reposition", () => {
  geo.invalidate();
  geo.schedule(60);
});

void safeListen<DockAppEntry[]>("apps:sync", (nextApps) => {
  realApps = nextApps;
  pro2Bar.setApps(nextApps);
});

void safeListen<{ title: string; body: string }>("app:ctx-toast", (p) => notify(p.title, p.body));
void safeListen<MediaState>("media:sync", (m) => pro2Bar.setMedia(m));
void safeListen<AudioState>("audio:sync", (a) => {
  currentAudio = a;
  pro2Bar.setAudio(a);
});
void safeListen<SystemStatus>("status:sync", (st) => pro2Bar.setSystemStatus(st));

// Forward YouTube browser extension tabs to contextmenu & videoplayer
void safeListen<{ tabs?: TabItem[] }>("browser:tabs", (payload) => {
  if (Array.isArray(payload.tabs)) {
    browserConnected = true;
    browserTabs = payload.tabs;
    void safeEmit("tabs:sync", browserTabs);
  }
});

void safeListen<CalendarState>("calendar:update", (nextCal) => {
  store.calendar.notes = nextCal.notes;
  store.calendar.rem = nextCal.rem;
  store.schedulePersist();
});

void safeListen<ShortcutItem[]>("shortcuts:update", (nextList) => {
  store.shortcuts.splice(0, store.shortcuts.length, ...nextList);
  pushHotkeysToOS();
  store.schedulePersist();
});

void safeListen<string>("hotkey:fired", (action) => {
  if (ACTIONS[action]) {
    ACTIONS[action]();
    return;
  }
  const found = store.shortcuts.find((s) => s.action === action || `macro:${s.label}` === action);
  if (found) runShortcutItem(found);
});

void safeListen("dock:toggle-profile", () => {
  const S = store.settings;
  const nextMode: "work" | "game" = S.activeProfile === "game" ? "work" : "game";
  const patch: Partial<DockSettings> =
    nextMode === "game"
      ? {
          activeProfile: "game",
          preGameDesktopWidget: Boolean(S.desktopWidget),
          preGameDynamicIsland: Boolean(S.dynamicIsland),
          preGameAudioVisualizer: Boolean(S.audioVisualizer),
          ecoMode: true,
          audioVisualizer: false,
          desktopWidget: false,
          dynamicIsland: false,
        }
      : {
          activeProfile: "work",
          ecoMode: false,
          audioVisualizer: S.preGameAudioVisualizer ?? true,
          desktopWidget: S.preGameDesktopWidget ?? true,
          dynamicIsland: S.preGameDynamicIsland ?? true,
        };
  store.patchSettings(patch);
  applyAll();
  void safeEmit("island:alert", {
    id: `prof_${Date.now()}`,
    title: nextMode === "game" ? "🎮 Chế độ Chơi game (Alt+G)" : "💼 Chế độ Làm việc (Alt+G)",
    body:
      nextMode === "game"
        ? "Đã tắt Widget & hiệu ứng nền"
        : "Đã khôi phục Widget Desktop & Dynamic Island",
    urgency: "info",
  });
});

void safeListen<boolean>("dock:fullscreen-state", (fs) => {
  const S = store.settings;
  if (!fs && S.desktopWidget && !S.off) {
    window.setTimeout(() => {
      void syncDesktopWidget(true, S.desktopWidgetPos || "center", false);
    }, 220);
  }
});

void safeListen("settings:request", () => {
  void broadcastSettings(store.settings);
  void safeEmit("shortcuts:sync", store.shortcuts);
  void safeEmit("tabs:sync", browserTabs);
  void safeEmit("clips:sync", store.clips);
});

void safeListen("launcher:opened", () => {
  void broadcastSettings(store.settings);
  void safeEmit("shortcuts:sync", store.shortcuts);
  void safeEmit("tabs:sync", browserTabs);
  void safeEmit("clips:sync", store.clips);
});

void safeListen("calendar:request", () => {
  void broadcastSettings(store.settings);
  void safeEmit("calendar:state", store.calendar);
});

// Prevent browser default context menu
document.addEventListener("contextmenu", (e) => e.preventDefault());

// Boot
async function hydrateAndSync(): Promise<void> {
  await store.hydrate();
  applyAll();
  pushHotkeysToOS();
  window.setTimeout(() => geo.syncNow(true), 160);
  window.setTimeout(() => geo.syncNow(true), 420);
}

geo.attach();
void hydrateAndSync();

if (isTauri()) {
  void sendBrowserCommand({ cmd: "sync" });
  window.setTimeout(() => {
    if (!browserConnected) void sendBrowserCommand({ cmd: "sync" });
  }, 1500);
  void getMediaState().then((m) => {
    if (m) pro2Bar.setMedia(m);
  });
  void getAudioState().then((a) => {
    if (a) {
      currentAudio = a;
      pro2Bar.setAudio(a);
    }
  });
  void getBrightness().then((b) => {
    if (typeof b === "number") pro2Bar.setAudio(currentAudio, b);
  });
  void getSystemStatus().then((st) => {
    if (st) pro2Bar.setSystemStatus(st);
  });
  void getDockApps().then((list) => {
    if (list?.length) {
      realApps = list;
      pro2Bar.setApps(list);
    }
  });
  window.setTimeout(() => {
    if (!store.settings.autoCheckUpdate) return;
    void checkGithubUpdate(store.settings.githubRepo).then((res) => {
      if (res?.hasUpdate) {
        notify(
          `🎉 Có bản cập nhật v${res.latestVersion}`,
          "Mở Cài đặt → Hệ thống để cập nhật 1 chạm từ GitHub"
        );
      }
    });
  }, 8000);
}

// Unused import guard for activateApp if needed by future dock helpers
void activateApp;
