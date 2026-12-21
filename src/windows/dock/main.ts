import "../../styles/tokens.css";
import "../../styles/dock-shell.css";
import "../../styles/layout-grid.css";
import "../../styles/widgets-responsive.css";
import "../../styles/character.css";
import "../../styles/pro2.css";
import { Pro2Bar } from "../../components/pro2-bar";

import {
  applyThemeTokens,
  isVerticalEdge,
  pad,
  ymd,
  type AppFolder,
  type AudioState,
  type CalendarState,
  type DockAppEntry,
  type DockSettings,
  type LayoutPresetId,
  type MediaState,
  type ShortcutItem,
  type SystemStats,
  type SystemStatus,
  type TabItem,
  type WidgetId,
} from "../../core/state";
import { AppStore } from "../../core/store";
import { VisibilityStateMachine, type VisibilityLock } from "../../core/visibility-fsm";
import { GeometrySync } from "../../core/geometry-sync";
import {
  isWidgetEnabled,
  LayoutEngine,
  MINI_COMPATIBLE_WIDGETS,
  WIDGET_LIST,
  WIDGET_META,
} from "../../core/layout-engine";
import {
  activateApp,
  applyBlurEffect,
  broadcastSettings,
  checkGithubUpdate,
  getAudioState,
  getBrightness,
  getMediaState,
  getSystemStatus,
  getWallpaperAccent,
  hideTabPreview,
  isTauri,
  listInstalledApps,
  pinApp,
  pushNotification,
  resizeDockLive,
  safeEmit,
  safeListen,
  sendBrowserCommand,
  setActiveWidgets,
  setAdaptiveGlass,
  setAudioVisualizer,
  setDockEcoMode,
  setDockHitRegions,
  setDockOff,
  setDynamicIsland,
  setFullscreenAutoHide,
  setHideShortcutArrow,
  setHideTaskbarOnly,
  setIntellihide,
  setReplaceTaskbar,
  syncDesktopWidget,
  toggleLauncherWindow,
  toggleSettingsWindow,
} from "../../core/tauri-bridge";

import { ClockWidget } from "../../components/widgets/clock-widget";
import { AppsWidget } from "../../components/widgets/apps-widget";
import { TabsWidget } from "../../components/widgets/tabs-widget";
import { NowPlayingWidget } from "../../components/widgets/now-playing-widget";
import { ShortcutsWidget } from "../../components/widgets/shortcuts-widget";
import { MediaCharWidget } from "../../components/widgets/media-char-widget";
import { ScenesWidget } from "../../components/widgets/scenes-widget";
import { SysInfoWidget } from "../../components/widgets/sysinfo-widget";
import { WeatherWidget } from "../../components/widgets/weather-widget";
import { VolumeWidget } from "../../components/widgets/volume-widget";
import { ClipboardWidget } from "../../components/widgets/clipboard-widget";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;

const ICONS = {
  min: '<svg viewBox="0 0 24 24"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>',
  max: '<svg viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
};

const shell = $("#shell");
const pro2BarEl = $("#pro2-bar");
const dock = $("#dock");
const grid = $("#dock-grid");
const editBar = $("#edit-bar");
const compDrawer = $("#comp-drawer");
const compPicker = $("#comp-picker");
const undoBtn = $<HTMLButtonElement>("#ed-undo");
const edgeResizeEl = $("#dock-edge-resize");
const edgeBadgeEl = $("#dock-edge-badge");
const tipEl = $("#app-tip");
const ctxEl = $("#app-ctx");

const store = new AppStore();
let ctxExtraHeight = 0;

function notify(title: string, body: string): void {
  if (store.settings.ecoMode) return;
  void pushNotification({ title, body }, store.settings.pos);
}

// 1. Visibility State Machine (Single Source of Truth for Auto-Hide & Eco Mode)
const fsm = new VisibilityStateMachine({
  getSettings: () => store.settings,
  onSetCollapsed: (collapsed) => {
    store.settings.col = collapsed;
    applyAll();
  },
  onHideToLine: () => hideDockSmoothly(),
});

// 2. Geometry Sync (4-edge aware, pure math, loop-free)
const geo = new GeometrySync({
  getSettings: () => store.settings,
  getDockEl: () => dock,
  getEditBarEl: () => editBar,
  isEditMode: () => layoutEngine.isEditMode(),
  getExtraHeight: () => ctxExtraHeight,
  getAppCount: () => (appsWidget ? appsWidget.getAppCount() : 6),
  hasActiveMedia: () => (nowPlayingWidget ? nowPlayingWidget.hasActiveMedia() : false),
});

// 3. Layout Engine 2D (Free Drag-Drop + 2D Snap Resize + Undo)
const layoutEngine = new LayoutEngine(
  grid,
  store,
  () => {
    layoutEngine.applyLayout(widgetElements);
    undoBtn.disabled = !store.canUndoLayout();
    geo.schedule(30);
    mediaCharWidget.refreshLive2D();
  },
  (wid) => {
    const meta = WIDGET_META[wid];
    if (!meta.settingKey) return;
    const S = store.settings;
    if (S.col || S.layout === "mini") {
      const cur: WidgetId[] = Array.isArray(S.miniWidgets) ? S.miniWidgets : ["clk", "apps", "np"];
      store.patchSettings({ miniWidgets: cur.filter((id) => id !== wid) });
      applyAll();
      notify("👁️ Đã ẩn khỏi chế độ Thu gọn", `Bạn có thể bật lại "${meta.label}" khi bấm Sửa hoặc trong Cài đặt`);
      return;
    }
    store.patchSettings({ [meta.settingKey]: false } as Partial<DockSettings>);
    applyAll();
    notify("👁️ Đã ẩn thành phần", `Bạn có thể bật lại "${meta.label}" trong Cài đặt → Thành phần`);
  }
);

// 4. Instantiate all 11 modular Widgets
const sysInfoWidget = new SysInfoWidget();
const weatherWidget = new WeatherWidget();
const volumeWidget = new VolumeWidget(() => store.settings.pos);
const clockWidget = new ClockWidget(store, () => ({
  volume: volumeWidget.volume,
  muted: volumeWidget.muted,
  brightness: volumeWidget.brightness,
}));
const clipboardWidget = new ClipboardWidget(store, notify);

const appsWidget = new AppsWidget(store, tipEl, ctxEl, {
  onNotify: notify,
  onAppActivated: () => window.setTimeout(() => fsm.onExternalWindowSwitched(), 160),
  onContextMenuToggle: (open, extraH) => {
    fsm.setLock("contextMenu", open);
    ctxExtraHeight = extraH;
    geo.syncNow(true);
  },
});

const tabsWidget = new TabsWidget(
  store,
  () => appsWidget.realApps,
  () => window.setTimeout(() => fsm.onExternalWindowSwitched(), 160),
  () => {
    mediaCharWidget.onBrowserTabsChanged();
    nowPlayingWidget.onBrowserTabsChanged();
    void safeEmit("tabs:sync", tabsWidget.tabs);
  }
);

let mcRef: MediaCharWidget | null = null;

const nowPlayingWidget = new NowPlayingWidget(
  (playing) => {
    mcRef?.setBeat(playing);
  },
  () => {
    geo.schedule(40);
  },
  () => tabsWidget.tabs
);

const mediaCharWidget = new MediaCharWidget(
  store,
  () => tabsWidget.tabs,
  () => nowPlayingWidget.realMedia,
  () => nowPlayingWidget.isPlaying(),
  (locked) => fsm.setLock("fileDialog", locked),
  notify
);
mcRef = mediaCharWidget;

const scenesWidget = new ScenesWidget(store, applyScene, saveScene);
const pro2Bar = new Pro2Bar(pro2BarEl, store, () =>
  window.setTimeout(() => fsm.onExternalWindowSwitched(), 160)
);

const ACTIONS: Record<string, () => void> = {
  play: () => nowPlayingWidget.command("toggle"),
  next: () => nowPlayingWidget.command("next"),
  prev: () => nowPlayingWidget.command("prev"),
  tnext: () => tabsWidget.cycleTab(1),
  tprev: () => tabsWidget.cycleTab(-1),
  col: () => {
    store.settings.col = !store.settings.col;
    applyAll();
  },
  scene: () => applyScene((store.activeScene + 1) % store.scenes.length),
  mute: () => {
    void volumeWidget.toggleMuteAction().then((st) => {
      notify(st.muted ? "🔇 Đã tắt tiếng" : "🔊 Đã bật tiếng", `Âm lượng ${st.volume}%`);
    });
  },
  cal: () => clockWidget.openCalendar(),
  launcher: () => {
    void broadcastSettings(store.settings);
    void safeEmit("shortcuts:sync", store.shortcuts);
    void safeEmit("tabs:sync", tabsWidget.tabs);
    void safeEmit("clips:sync", store.clips);
    void toggleLauncherWindow();
  },
};

const shortcutsWidget = new ShortcutsWidget(store, ACTIONS, notify);

const widgetElements = new Map<WidgetId, HTMLElement>([
  ["mc", mediaCharWidget.el],
  ["clk", clockWidget.el],
  ["apps", appsWidget.el],
  ["tabs", tabsWidget.el],
  ["np", nowPlayingWidget.el],
  ["sc", shortcutsWidget.el],
  ["wscn", scenesWidget.el],
  ["wsys", sysInfoWidget.el],
  ["wwx", weatherWidget.el],
  ["wvol", volumeWidget.el],
  ["wclip", clipboardWidget.el],
]);

// 5. Scenes Logic
function applyScene(idx: number): void {
  const s = store.scenes[idx];
  if (!s) return;
  store.activeScene = idx;
  store.patchSettings({ ...s.cfg, col: false });
  appsWidget.demoApps.forEach((a) => {
    a.running = s.apps.includes(a.name);
  });
  appsWidget.render();
  scenesWidget.update();
  applyAll();
  notify(`${s.i} Cảnh: ${s.n}`, "Đã áp dụng bố cục, theme và mở app của cảnh");

  if (isTauri() && s.apps.length) {
    void listInstalledApps().then((installed) => {
      if (!installed) return;
      s.apps.forEach((wanted) => {
        const wl = wanted.toLowerCase();
        const alreadyRunning = appsWidget.realApps.some(
          (r) => r.running && r.name.toLowerCase().includes(wl)
        );
        if (alreadyRunning) return;
        const match = installed.find((a) => a.name.toLowerCase().includes(wl));
        if (match) void activateApp(null, match.path);
      });
    });
  }
}

function saveScene(): void {
  const S = store.settings;
  store.scenes.push({
    n: `Cảnh ${store.scenes.length + 1}`,
    i: "⭐",
    cfg: {
      layout: S.layout,
      th: S.th,
      lg: S.lg,
      mc: S.mc,
      np: S.np,
      sc: S.sc,
      wsys: S.wsys,
      wwx: S.wwx,
      wvol: S.wvol,
      wclip: S.wclip,
      wscn: S.wscn,
    },
    apps: isTauri()
      ? appsWidget.realApps.filter((a) => a.running).map((a) => a.name)
      : appsWidget.demoApps.filter((a) => a.running).map((a) => a.name),
  });
  store.activeScene = store.scenes.length - 1;
  scenesWidget.update();
  store.schedulePersist();
  notify("⭐ Đã lưu cảnh", store.scenes[store.activeScene].n);
}

function renderComponentPicker(): void {
  const S = store.settings;
  const isMini = Boolean(S.col || S.layout === "mini");
  const list = isMini ? MINI_COMPATIBLE_WIDGETS : WIDGET_LIST;
  const miniList = Array.isArray(S.miniWidgets) ? S.miniWidgets : ["clk", "apps", "np"];
  compPicker.innerHTML = list
    .map((wid) => {
      const meta = WIDGET_META[wid];
      if (!meta.settingKey) {
        return `<button class="comp-chip on locked" disabled title="Ứng dụng luôn hiển thị trên Dock">${meta.icon} ${meta.label} ✓</button>`;
      }
      const on = isMini ? miniList.includes(wid) : Boolean(S[meta.settingKey]);
      return `<button class="comp-chip${on ? " on" : ""}" data-comp-toggle="${wid}">${meta.icon} ${meta.label} ${on ? "✓" : "＋"}</button>`;
    })
    .join("");
}

function setCompDrawerOpen(open: boolean): void {
  compDrawer.classList.toggle("s", open);
  if (open) renderComponentPicker();
}

// 6. Edit Mode & Animations
function setEditMode(on: boolean): void {
  layoutEngine.setEditMode(on);
  shell.classList.toggle("edit-active", on);
  editBar.classList.toggle("s", on);
  $("#cbe").classList.toggle("on", on);
  undoBtn.disabled = !store.canUndoLayout();
  if (!on) setCompDrawerOpen(false);
  else renderComponentPicker();
  fsm.setLock("editMode", on);
  if (on) {
    appsWidget.hideTip();
    appsWidget.hideCtx();
  }
  geo.schedule(30);
}

function playDockReveal(): void {
  dock.classList.remove("dock-leave", "dock-enter");
  void dock.offsetWidth;
  dock.classList.add("dock-enter");
  window.setTimeout(() => dock.classList.remove("dock-enter"), 400);
}

function hideDockSmoothly(): void {
  if (store.settings.off) return;
  dock.classList.remove("dock-enter");
  dock.classList.add("dock-leave");
  window.setTimeout(() => {
    dock.classList.remove("dock-leave");
    store.settings.off = true;
    lastOffState = true;
    lastReplaceState = false;
    // QA safety: always restore Windows Taskbar if antiSky Dock hid it before hiding Dock to slim line
    if (lastHideTbOnly) {
      lastHideTbOnly = false;
      void setHideTaskbarOnly(false);
    }
    mediaCharWidget.setEcoPaused(true);
    fsm.syncEcoState();
    void setDockOff(true, store.settings.pos, store.settings.monitorIndex);
    void broadcastSettings(store.settings);
  }, 220);
}

// 7. Apply All Settings & Sync to Native Backend
let lastOffState = false;
let lastHideTbOnly = false;
let lastReplaceState = false;
let lastThemeSent = "";
let lastFsAuto = true;
let lastIntellihide = false;
let lastAdaptiveGlass = false;
let lastAudioViz: boolean | null = null;
let lastActiveWidgetsSig = "";
let lastWallpaperDyn = false;
let lastEdgeSent = "";
let lastLayoutModeSent = "";
let lastIslandSig = "";
let lastHideShortcutArrow: boolean | null = null;

function applyAll(fromRemote = false): void {
  const S = store.settings;
  const effLayout = S.col ? "mini" : S.layout;
  const edgeChanged = Boolean(lastEdgeSent) && S.pos !== lastEdgeSent;
  const layoutModeChanged = Boolean(lastLayoutModeSent) && effLayout !== lastLayoutModeSent;

  // Trigger atomic 1-frame transition when switching edge or Full <-> Mini so ZERO 2D squish is visible
  if (edgeChanged || layoutModeChanged) {
    geo.beginAtomicTransition();
  }
  lastLayoutModeSent = effLayout;

  const isSingleRow =
    effLayout === "row" ||
    (effLayout === "full" &&
      S.widgetLayout.reduce(
        (m, w) => (isWidgetEnabled(w.id, S) ? Math.max(m, w.row + w.rowSpan - 1) : m),
        1
      ) === 1);

  const isPro2 = S.pro2Bar !== false && !isVerticalEdge(S.pos);
  shell.classList.toggle("pro2-active", isPro2);
  if (isPro2) {
    pro2Bar.scheduleHitRegionsSync();
  } else {
    void setDockHitRegions([]);
  }
  shell.classList.toggle("pinned", Boolean(S.pinnedBar));
  shell.classList.toggle("is-mini", effLayout === "mini");
  dock.className = `dock l-${effLayout}${S.pinnedBar ? " pinned" : ""}${isSingleRow ? " single-row" : ""}${S.compactControls ? " compact-ctl" : ""}${S.centerApps ? " center-apps" : ""}`;
  dock.style.setProperty("--s", `${S.size}px`);
  dock.style.setProperty("--icon-r", `${S.iconRadius ?? 22}%`);
  // Propagate live icon size, padding, vertical offset & radius to Pro 2 3-Pill Bar as well!
  shell.style.setProperty("--p2-icon", `${Math.max(32, Math.min(56, S.size || 40))}px`);
  shell.style.setProperty("--p2-pad", `${Math.max(4, Math.min(20, S.dockPad ?? 10))}px`);
  shell.style.setProperty("--p2-offset", `${Math.max(0, Math.min(36, S.dockOffset ?? 10))}px`);
  shell.style.setProperty("--p2-radius", `${S.iconRadius ?? 24}%`);

  applyThemeTokens(S);
  layoutEngine.applyLayout(widgetElements);
  if (layoutEngine.isEditMode()) renderComponentPicker();

  const cbc = $("#cbc");
  cbc.innerHTML = S.col ? ICONS.max : ICONS.min;
  cbc.title = S.col ? "Mở rộng" : "Thu gọn";

  const cbp = $("#cbp");
  if (cbp) {
    cbp.classList.toggle("on", Boolean(S.pinnedBar));
    cbp.title = S.pinnedBar
      ? "Đang ghim cố định (bấm để bỏ ghim)"
      : "Ghim cố định (app mở ra tự chừa chỗ cho Dock)";
  }

  appsWidget.resetMagnification();
  void hideTabPreview();

  const isEco = Boolean(S.off || S.col || S.layout === "mini" || S.ecoMode);
  mediaCharWidget.setEcoPaused(isEco);
  if (isEco) {
    mediaCharWidget.pauseYouTubeIfIdle();
  } else {
    window.setTimeout(() => mediaCharWidget.refreshLive2D(), 120);
  }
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
          appsWidget.render();
          pro2Bar.setApps(appsWidget.realApps);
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
  const wantIntellihide = S.autoHideMode === "intellihide" && !S.off && !S.pinnedBar;
  if (wantIntellihide !== lastIntellihide) {
    lastIntellihide = wantIntellihide;
    void setIntellihide(wantIntellihide);
  }
  const wantAdaptive = Boolean(S.adaptiveGlass) && !S.off;
  if (wantAdaptive !== lastAdaptiveGlass) {
    lastAdaptiveGlass = wantAdaptive;
    void setAdaptiveGlass(wantAdaptive);
    if (!wantAdaptive) document.documentElement.classList.remove("has-max-win");
  }
  const wantViz = Boolean(S.audioVisualizer ?? true) && !S.off;
  if (wantViz !== lastAudioViz) {
    lastAudioViz = wantViz;
    void setAudioVisualizer(wantViz);
  }
  const activeWidgetsFlags = {
    sysinfo: isWidgetEnabled("wsys", S) || Boolean(S.desktopWidget && S.desktopWidgetShowSys),
    media: isWidgetEnabled("np", S) || Boolean(S.pro2Bar !== false) || Boolean(S.desktopWidget && S.desktopWidgetShowMusic !== false),
    volume: isWidgetEnabled("wvol", S),
    clipboard: isWidgetEnabled("wclip", S),
    clock: isWidgetEnabled("clk", S),
  };
  const activeWidgetsSig = `${Number(activeWidgetsFlags.sysinfo)}${Number(activeWidgetsFlags.media)}${Number(activeWidgetsFlags.volume)}${Number(activeWidgetsFlags.clipboard)}${Number(activeWidgetsFlags.clock)}`;
  if (activeWidgetsSig !== lastActiveWidgetsSig) {
    lastActiveWidgetsSig = activeWidgetsSig;
    void setActiveWidgets(activeWidgetsFlags);
  }
  if (Boolean(S.dynamicWallpaperAccent) !== lastWallpaperDyn) {
    lastWallpaperDyn = Boolean(S.dynamicWallpaperAccent);
    if (lastWallpaperDyn) void refreshWallpaperAccent();
  }
  appsWidget.render();
  const wantHideTb = Boolean(S.hideTaskbarOnly || S.pinnedBar) && !S.off;
  if (wantHideTb !== lastHideTbOnly) {
    lastHideTbOnly = wantHideTb;
    void setHideTaskbarOnly(wantHideTb);
  }

  const edgeUpdated = S.pos !== lastEdgeSent;
  lastEdgeSent = S.pos;

  // Only `replaceTaskbar` hides Windows Taskbar; `pinnedBar` reserves AppBar space cleanly via sync_dock_geometry!
  const wantReplace = Boolean(S.replaceTaskbar) && !S.off;
  if (wantReplace !== lastReplaceState || (wantReplace && edgeUpdated)) {
    lastReplaceState = wantReplace;
    void setReplaceTaskbar(wantReplace, S.pos, geo.measureThickness(), S.monitorIndex);
  }

  void syncDesktopWidget(Boolean(S.desktopWidget) && !S.off, S.desktopWidgetPos || "center", false);
  pro2Bar.setUnified(Boolean(S.pro2UnifiedBar));

  if (edgeUpdated || layoutModeChanged) {
    geo.syncNow(true);
  } else {
    geo.schedule(24);
  }
  fsm.onSettingsChanged();

  if (!fromRemote) {
    void broadcastSettings(S);
  }
}

// 8. DOM Event Bindings
dock.addEventListener("mouseenter", () => {
  fsm.setLock("mouseInside", true);
  dock.style.setProperty("--spec-op", "0.65");
});
dock.addEventListener("mousemove", (e) => {
  if (!store.settings.lg) return;
  const r = dock.getBoundingClientRect();
  dock.style.setProperty("--mx", `${Math.round(e.clientX - r.left)}px`);
  dock.style.setProperty("--my", `${Math.round(e.clientY - r.top)}px`);
});
dock.addEventListener("mouseleave", () => {
  fsm.setLock("mouseInside", false);
  dock.style.setProperty("--spec-op", "0");
});

dock.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-c]");
  if (!b) return;
  const c = b.dataset.c;
  const ctlEl = $("#ctl");
  if (c === "more") {
    ctlEl.classList.toggle("menu-open");
    b.classList.toggle("on", ctlEl.classList.contains("menu-open"));
    return;
  }
  ctlEl.classList.remove("menu-open");
  $("#cb-more")?.classList.remove("on");
  if (c === "off") {
    if (layoutEngine.isEditMode()) setEditMode(false);
    hideDockSmoothly();
  } else if (c === "pin") {
    const nextPinned = !store.settings.pinnedBar;
    store.patchSettings({ pinnedBar: nextPinned });
    geo.invalidate();
    applyAll();
    notify(
      nextPinned ? "📌 Đã ghim cố định & ẩn Taskbar" : "📌 Đã bỏ ghim & hiện lại Taskbar",
      nextPinned
        ? "Taskbar Windows đã ẩn và các cửa sổ tự chừa chỗ cho Dock"
        : "Dock trở về chế độ nổi và Windows Taskbar đã bật lại"
    );
  } else if (c === "col") {
    if (layoutEngine.isEditMode()) setEditMode(false);
    store.settings.col = !store.settings.col;
    applyAll();
  } else if (c === "edit") {
    const nextEdit = !layoutEngine.isEditMode();
    const isMini = Boolean(store.settings.col || store.settings.layout === "mini");
    if (nextEdit && isMini && isVerticalEdge(store.settings.pos)) {
      // Vertical 76px Mini strip is too narrow for an inline edit bar; jump straight to Settings → Thành phần!
      void broadcastSettings(store.settings);
      void safeEmit("scenes:sync", { scenes: store.scenes, active: store.activeScene });
      void safeEmit("shortcuts:sync", store.shortcuts);
      void toggleSettingsWindow(true).then(() => safeEmit("settings:focus-widgets"));
      return;
    }
    setEditMode(nextEdit);
    if (nextEdit && isMini) {
      setCompDrawerOpen(true);
    }
  } else if (c === "set") {
    void broadcastSettings(store.settings);
    void safeEmit("scenes:sync", { scenes: store.scenes, active: store.activeScene });
    void safeEmit("shortcuts:sync", store.shortcuts);
    void toggleSettingsWindow();
  }
});

editBar.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-ed]");
  if (!btn) return;
  const act = btn.dataset.ed;
  if (act === "drawer") {
    setCompDrawerOpen(!compDrawer.classList.contains("s"));
  } else if (act === "done") {
    setEditMode(false);
  } else if (act === "undo") {
    if (store.undoLayout()) {
      layoutEngine.applyLayout(widgetElements);
      undoBtn.disabled = !store.canUndoLayout();
      renderComponentPicker();
      geo.schedule(30);
    }
  } else if (act === "reset") {
    store.resetLayout();
    layoutEngine.applyLayout(widgetElements);
    undoBtn.disabled = !store.canUndoLayout();
    renderComponentPicker();
    geo.schedule(30);
    notify("↺ Đã đặt lại bố cục", "Tất cả vị trí và kích thước đã về mặc định");
  }
});

compDrawer.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;

  const compBtn = target.closest<HTMLElement>("[data-comp-toggle]");
  if (compBtn?.dataset.compToggle) {
    const wid = compBtn.dataset.compToggle as WidgetId;
    const meta = WIDGET_META[wid];
    if (!meta.settingKey) return;
    const S = store.settings;
    if (S.col || S.layout === "mini") {
      const cur: WidgetId[] = Array.isArray(S.miniWidgets) ? [...S.miniWidgets] : ["clk", "apps", "np"];
      const exists = cur.includes(wid);
      const nextMini: WidgetId[] = exists ? cur.filter((id) => id !== wid) : [...cur, wid];
      store.patchSettings({ miniWidgets: nextMini });
      applyAll();
      return;
    }
    const nextVal = !S[meta.settingKey];
    store.pushLayoutUndoSnapshot();
    store.patchSettings({ [meta.settingKey]: nextVal, layout: "full" } as Partial<DockSettings>);
    if (nextVal) {
      layoutEngine.ensureVisibleSlotFor(wid);
    }
    undoBtn.disabled = !store.canUndoLayout();
    applyAll();
    return;
  }

  const presetBtn = target.closest<HTMLElement>("[data-preset]");
  if (presetBtn?.dataset.preset) {
    store.applyPreset(presetBtn.dataset.preset as LayoutPresetId);
    undoBtn.disabled = !store.canUndoLayout();
    applyAll();
    setCompDrawerOpen(false);
  }
});

document.addEventListener("mousedown", (e) => {
  const t = e.target as HTMLElement | null;
  if (!t?.closest("#ctl")) {
    $("#ctl")?.classList.remove("menu-open");
    $("#cb-more")?.classList.remove("on");
  }
  if (
    compDrawer.classList.contains("s") &&
    !t?.closest("#comp-drawer") &&
    !t?.closest("#btn-comp-drawer")
  ) {
    setCompDrawerOpen(false);
  }
});

document.addEventListener("keydown", (e) => shortcutsWidget.handleKeyDown(e));
document.addEventListener("copy", () => {
  const t = String(getSelection()).trim();
  if (t) clipboardWidget.addEntry(t);
});

// Custom Edge Resize Handle for vertical Left / Right Dock (smooth 60fps, zero Win32 WS_THICKFRAME clipping!)
let edgeDrag: {
  pointerId: number;
  startScreenX: number;
  startWidth: number;
  targetWidth: number;
  edge: "left" | "right";
} | null = null;
let edgeResizeRaf = 0;

function applyLiveEdgeWidth(nextW: number): void {
  const S = store.settings;
  S.verticalWidth = nextW;
  edgeBadgeEl.textContent = `${nextW} px`;
  layoutEngine.applyLayout(widgetElements);
  void resizeDockLive(nextW, S.pos, S.monitorIndex, S.pinnedBar);
}

edgeResizeEl.addEventListener("pointerdown", (e) => {
  const S = store.settings;
  if (
    e.button !== 0 ||
    !layoutEngine.isEditMode() ||
    S.off ||
    S.col ||
    S.layout === "mini" ||
    !isVerticalEdge(S.pos)
  ) {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  const startWidth = Math.max(220, Math.min(560, Math.round(S.verticalWidth || window.innerWidth || 310)));
  edgeDrag = {
    pointerId: e.pointerId,
    startScreenX: e.screenX,
    startWidth,
    targetWidth: startWidth,
    edge: S.pos as "left" | "right",
  };
  edgeResizeEl.classList.add("dragging");
  edgeBadgeEl.textContent = `${startWidth} px`;
  grid.classList.add("is-interacting");
  fsm.setLock("editMode", true);
  try {
    edgeResizeEl.setPointerCapture(e.pointerId);
  } catch {
    // ignore
  }
});

edgeResizeEl.addEventListener("pointermove", (e) => {
  if (!edgeDrag) return;
  const dx = e.screenX - edgeDrag.startScreenX;
  const rawW = edgeDrag.edge === "left" ? edgeDrag.startWidth + dx : edgeDrag.startWidth - dx;
  const clamped = Math.max(220, Math.min(560, Math.round(rawW)));
  if (clamped === edgeDrag.targetWidth) return;
  edgeDrag.targetWidth = clamped;
  if (edgeResizeRaf) return;
  edgeResizeRaf = requestAnimationFrame(() => {
    edgeResizeRaf = 0;
    if (!edgeDrag) return;
    applyLiveEdgeWidth(edgeDrag.targetWidth);
  });
});

const finishEdgeResize = () => {
  if (!edgeDrag) return;
  const finalW = edgeDrag.targetWidth;
  const pid = edgeDrag.pointerId;
  edgeDrag = null;
  if (edgeResizeRaf) {
    cancelAnimationFrame(edgeResizeRaf);
    edgeResizeRaf = 0;
  }
  try {
    edgeResizeEl.releasePointerCapture(pid);
  } catch {
    // ignore
  }
  edgeResizeEl.classList.remove("dragging");
  grid.classList.remove("is-interacting");
  fsm.setLock("editMode", layoutEngine.isEditMode());

  const S = store.settings;
  S.verticalWidth = finalW;
  layoutEngine.applyLayout(widgetElements);
  geo.invalidate();
  geo.syncNow(true);
  void broadcastSettings(S);
  store.schedulePersist();
  mediaCharWidget.refreshLive2D();
};

edgeResizeEl.addEventListener("pointerup", finishEdgeResize);
edgeResizeEl.addEventListener("pointercancel", finishEdgeResize);
window.addEventListener("pointerup", finishEdgeResize);

edgeResizeEl.addEventListener("dblclick", (e) => {
  const S = store.settings;
  if (S.off || S.col || S.layout === "mini" || !isVerticalEdge(S.pos)) return;
  e.preventDefault();
  e.stopPropagation();
  S.verticalWidth = 310;
  layoutEngine.applyLayout(widgetElements);
  geo.invalidate();
  geo.syncNow(true);
  void broadcastSettings(S);
  store.schedulePersist();
  mediaCharWidget.refreshLive2D();
  notify("↔️ Đã đặt lại độ rộng", "Độ rộng thanh Dock đã về mặc định 310px");
});

// Persist external window resize in vertical mode (ignored while dragging custom edge handle)
let nativeResizeTimer = 0;
window.addEventListener("resize", () => {
  const S = store.settings;
  if (edgeDrag || S.off || S.col || S.layout === "mini" || !isVerticalEdge(S.pos) || geo.isTransitioning()) {
    return;
  }
  window.clearTimeout(nativeResizeTimer);
  nativeResizeTimer = window.setTimeout(() => {
    const cur = store.settings;
    if (edgeDrag || cur.off || cur.col || cur.layout === "mini" || !isVerticalEdge(cur.pos) || geo.isTransitioning()) {
      return;
    }
    const nextW = Math.max(220, Math.min(560, Math.round(window.innerWidth)));
    if (Math.abs(nextW - (cur.verticalWidth || 310)) >= 4) {
      cur.verticalWidth = nextW;
      layoutEngine.applyLayout(widgetElements);
      geo.syncNow(true);
      void broadcastSettings(cur);
      store.schedulePersist();
    }
  }, 160);
});

// 9. Reminders & 1-second Ticker
function checkReminders(): void {
  const n = new Date();
  const k = `${ymd(n)} ${pad(n.getHours())}:${pad(n.getMinutes())}`;
  let changed = false;
  store.calendar.rem.forEach((r) => {
    if (!r.fired && `${r.date} ${r.time}` <= k) {
      r.fired = true;
      changed = true;
      notify(`⏰ Nhắc nhở · ${r.time}`, r.text);
    }
  });
  if (changed) {
    clockWidget.update();
    void safeEmit("calendar:state", store.calendar);
    store.schedulePersist();
  }
}

window.setInterval(() => {
  const S = store.settings;
  if (S.off) return;
  if (S.showClock) clockWidget.update();
  pro2Bar.updateClock();
  checkReminders();
  if (S.wsys && !S.col && S.layout !== "mini") sysInfoWidget.tickDemo();
  if (S.np) nowPlayingWidget.tickSecond();
}, 1000);

// 10. Tauri Cross-Window Events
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
      // Ensure extracted app is pinned on Dock if it isn't currently running/pinned
      if (isTauri() && extracted.path) {
        const alreadyVisible = appsWidget.realApps.some(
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
  appsWidget.render();
  pro2Bar.setApps(appsWidget.realApps);
  void broadcastSettings(store.settings);
});

void safeListen<Partial<DockSettings>>("settings:update", (patch) => {
  store.patchSettings(patch);
  applyAll();
});

void safeListen<{ label: string; open: boolean }>("popup:visibility", ({ label, open }) => {
  if (label === "settings" || label === "calendar" || label === "launcher") {
    fsm.setLock(label as VisibilityLock, open);
  } else if (label === "contextmenu") {
    fsm.setLock("contextMenu", open);
    if (!open) appsWidget.clearOpenPopupKey();
  }
});

void safeListen<boolean>("dock:fullscreen-state", (hidden) => {
  fsm.setFullscreenHidden(hidden);
  mediaCharWidget.setEcoPaused(hidden);
});

void safeListen<boolean>("dock:overlap-state", (overlapped) => {
  fsm.onOverlapChanged(overlapped);
});

void safeListen<boolean>("dock:maximized-state", (maximized) => {
  document.documentElement.classList.toggle("has-max-win", maximized && Boolean(store.settings.adaptiveGlass));
  const isPro2 = store.settings.pro2Bar !== false && !isVerticalEdge(store.settings.pos);
  shell.classList.toggle("pro2-maximized", Boolean(maximized && isPro2));
  if (isPro2) {
    if (maximized) {
      pro2Bar.syncHitRegionsNow();
    } else {
      pro2Bar.scheduleHitRegionsSync();
    }
  }
});

void safeListen<number[]>("audio:spectrum", (bands) => {
  if (Array.isArray(bands)) {
    nowPlayingWidget.setAudioSpectrum(bands);
  }
});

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

void safeListen<{ x?: number; y?: number }>("dock:file-drag-over", (payload) => {
  if (typeof payload.x === "number" && typeof payload.y === "number") {
    appsWidget.handleFileDragOver(payload.x, payload.y);
  }
});

void safeListen<{ paths?: string[]; x?: number; y?: number }>("dock:file-drop", (payload) => {
  const paths = Array.isArray(payload.paths) ? payload.paths : [];
  if (paths.length === 0) return;
  const x = typeof payload.x === "number" ? payload.x : -1;
  const y = typeof payload.y === "number" ? payload.y : -1;
  // 1. If dropped directly on an app icon, open the files with that app!
  if (x >= 0 && y >= 0 && appsWidget.handleFileDrop(paths, x, y)) {
    return;
  }
  // 2. Otherwise, pin any dropped .exe / .lnk shortcuts onto the Dock
  for (const p of paths) {
    const lower = p.toLowerCase();
    if (lower.endsWith(".exe") || lower.endsWith(".lnk")) {
      const base = p.split(/[\\/]/).pop() || "App";
      const name = base.replace(/\.(exe|lnk)$/i, "");
      void pinApp(name, p).then(() => notify("📌 Đã ghim lên Dock", name));
    }
  }
});

void safeListen<boolean>("dock:lock-state", (locked) => {
  mediaCharWidget.setEcoPaused(locked);
  if (locked) {
    mediaCharWidget.pauseYouTubeIfIdle();
  }
});

void safeListen("dock:restore", async () => {
  store.settings.off = false;
  lastOffState = false;
  dock.classList.remove("dock-leave", "dock-enter");
  await setDockOff(false, store.settings.pos, store.settings.monitorIndex);
  geo.invalidate();
  applyAll(false);
  playDockReveal();
  fsm.onRestored();
  window.setTimeout(() => mediaCharWidget.refreshLive2D(), 160);
});

void safeListen("dock:safe-reset", () => {
  store.safeResetAllPositionAndLayout();
  geo.invalidate();
  applyAll(false);
  notify("🛡️ Đã khôi phục mặc định", "Vị trí và bố cục Dock đã được đặt lại an toàn");
});

void safeListen<number>("scenes:apply", (idx) => applyScene(idx));
void safeListen("scenes:save", () => saveScene());

void safeListen("backup:restored", () => {
  void hydrateAndSync();
  void appsWidget.loadRealApps();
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
  appsWidget.onAppsSynced(nextApps);
  pro2Bar.setApps(nextApps);
});
void safeListen<{ title: string; body: string }>("app:ctx-toast", (p) => notify(p.title, p.body));
void safeListen<MediaState>("media:sync", (m) => {
  nowPlayingWidget.setMediaState(m);
  mediaCharWidget.syncYouTubeMedia(m);
  pro2Bar.setMedia(m);
});
void safeListen<AudioState>("audio:sync", (a) => {
  volumeWidget.setAudio(a);
  pro2Bar.setAudio(a);
});
void safeListen<SystemStats>("sysinfo:sync", (st) => sysInfoWidget.setRealStats(st));
void safeListen<SystemStatus>("status:sync", (st) => {
  clockWidget.setSystemStatus(st);
  pro2Bar.setSystemStatus(st);
});
void safeListen<string>("clipboard:new", (text) => clipboardWidget.addEntry(text));

void safeListen<{ browser?: string; clientId?: number; tabs?: TabItem[] }>(
  "browser:tabs",
  (payload) => {
    if (Array.isArray(payload.tabs)) {
      tabsWidget.setBrowserTabs(payload.browser, payload.tabs, payload.clientId);
    }
  }
);

void safeListen<{ clientId?: number }>("browser:disconnect", (payload) => {
  if (typeof payload.clientId === "number") {
    tabsWidget.removeBrowserClient(payload.clientId);
  }
});

void safeListen<{ tabId?: number; clientId?: number; dataUrl?: string }>(
  "browser:preview",
  (payload) => {
    if (typeof payload.tabId === "number" && payload.dataUrl) {
      tabsWidget.setTabPreview(payload.tabId, payload.dataUrl, payload.clientId);
    }
  }
);

void safeListen<CalendarState>("calendar:update", (nextCal) => {
  store.calendar.notes = nextCal.notes;
  store.calendar.rem = nextCal.rem;
  clockWidget.update();
  store.schedulePersist();
});

void safeListen<ShortcutItem[]>("shortcuts:update", (nextList) => {
  store.shortcuts.splice(0, store.shortcuts.length, ...nextList);
  shortcutsWidget.update();
  shortcutsWidget.pushHotkeysToOS();
  store.schedulePersist();
});

void safeListen<string>("hotkey:fired", (action) => {
  if (ACTIONS[action]) {
    ACTIONS[action]();
    return;
  }
  const found = store.shortcuts.find((s) => s.action === action);
  if (found) shortcutsWidget.runItem(found);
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

void safeListen("window:switched", () => fsm.onExternalWindowSwitched());

void safeListen("settings:request", () => {
  void broadcastSettings(store.settings);
  void safeEmit("scenes:sync", { scenes: store.scenes, active: store.activeScene });
  void safeEmit("shortcuts:sync", store.shortcuts);
  void safeEmit("tabs:sync", tabsWidget.tabs);
  void safeEmit("clips:sync", store.clips);
});

void safeListen("launcher:opened", () => {
  void broadcastSettings(store.settings);
  void safeEmit("shortcuts:sync", store.shortcuts);
  void safeEmit("tabs:sync", tabsWidget.tabs);
  void safeEmit("clips:sync", store.clips);
});

void safeListen("calendar:request", () => {
  void broadcastSettings(store.settings);
  void safeEmit("calendar:state", store.calendar);
});

void safeListen("layout:edit", () => setEditMode(!layoutEngine.isEditMode()));
void safeListen("layout:reset", () => {
  store.resetLayout();
  layoutEngine.applyLayout(widgetElements);
  geo.schedule(30);
});

// 11. Boot
async function hydrateAndSync(): Promise<void> {
  await store.hydrate();
  clockWidget.update();
  shortcutsWidget.update();
  mediaCharWidget.render();
  clipboardWidget.update();
  scenesWidget.update();
  applyAll();
  shortcutsWidget.pushHotkeysToOS();
  window.setTimeout(() => geo.syncNow(true), 160);
  window.setTimeout(() => geo.syncNow(true), 420);
}

geo.attach();
// Disable default WebView2 browser context menu ("Inspect", "Reload", etc.) across Dock
document.addEventListener("contextmenu", (e) => {
  e.preventDefault();
});
void hydrateAndSync();

if (isTauri()) {
  void sendBrowserCommand({ cmd: "sync" });
  window.setTimeout(() => {
    if (!tabsWidget.browserConnected) void sendBrowserCommand({ cmd: "sync" });
  }, 1500);
  void getMediaState().then((m) => {
    if (m) {
      nowPlayingWidget.setMediaState(m);
      mediaCharWidget.syncYouTubeMedia(m);
      pro2Bar.setMedia(m);
    }
  });
  void getAudioState().then((a) => {
    if (a) {
      volumeWidget.setAudio(a);
      pro2Bar.setAudio(a);
    }
  });
  void getBrightness().then((b) => {
    if (typeof b === "number") {
      volumeWidget.setBrightnessValue(b);
      pro2Bar.setAudio({ volume: volumeWidget.volume, muted: volumeWidget.muted }, b);
    }
  });
  void getSystemStatus().then((st) => {
    if (st) {
      clockWidget.setSystemStatus(st);
      pro2Bar.setSystemStatus(st);
    }
  });
  void appsWidget.loadRealApps().then(() => {
    if (appsWidget.realApps.length) pro2Bar.setApps(appsWidget.realApps);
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
