import {
  esc,
  normalizeRightActions,
  type AudioState,
  type DockAppEntry,
  type MediaState,
  type RightActionId,
  type SystemStatus,
  type TabItem,
  type WeatherForecastPayload,
} from "../core/state";
import type { AppStore } from "../core/store";
import {
  activateApp,
  broadcastSettings,
  getAudioState,
  hideTabPreview,
  invokeSystrayIcon,
  isTauri,
  listSystrayIconsInline,
  mediaControl,
  minimizeAppWindow,
  openNotificationCenter,
  openRecycleBin,
  openTaskManager,
  pushNotification,
  reorderPinnedApps,
  safeEmit,
  safeInvoke,
  safeListen,
  setDockHitRegions,
  setMasterVolume,
  showAppContextPopup,
  showFolderPopupWindow,
  showMediaPopupWindow,
  showMultiWindowPreview,
  showNotificationsPopupWindow,
  showQuickSettingsPopupWindow,
  showSystrayPopupWindow,
  showVolumePopupWindow,
  showWeatherPopupWindow,
  showWindowPreview,
  switchInputLanguage,
  toggleCalendarWindow,
  toggleSettingsWindow,
  type TrayIconEntry,
} from "../core/tauri-bridge";

function wmoToEn(code: number): [string, string] {
  if (code === 0) return ["☀️", "clear"];
  if (code <= 2) return ["⛅", "partly cloudy"];
  if (code === 3) return ["☁️", "cloudy"];
  if (code <= 48) return ["🌫️", "foggy"];
  if (code <= 67) return ["🌦️", "rainy"];
  if (code <= 82) return ["🌧️", "showers"];
  return ["⛈️", "storm"];
}

const MEDIA_SVG = {
  prev: '<svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
};

const TRASH_SVG =
  '<svg viewBox="0 0 36 36" style="filter:drop-shadow(0 3px 6px rgba(0,0,0,0.4))">' +
  '<defs><linearGradient id="trG" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#8ec5fc"/><stop offset="100%" stop-color="#3b5268"/></linearGradient></defs>' +
  '<rect x="6" y="7" width="24" height="24" rx="7" fill="rgba(255,255,255,0.12)" stroke="rgba(255,255,255,0.28)" stroke-width="1"/>' +
  '<path d="M12 13h12M15 13v-1.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1V13M13.5 13l.8 12.2a1.4 1.4 0 0 0 1.4 1.3h4.6a1.4 1.4 0 0 0 1.4-1.3L22.5 13" fill="url(#trG)" fill-opacity="0.35" stroke="#d8e6f8" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M16.5 16.5v6.5M19.5 16.5v6.5" stroke="#d8e6f8" stroke-width="1.3" stroke-linecap="round"/></svg>';

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const RIGHT_ACTION_HTML: Record<RightActionId, string> = {
  notif:
    `<button type="button" class="pro2-icon-btn" data-p2="notif" title="Thông báo Windows">` +
    `<svg viewBox="0 0 24 24"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg></button>`,
  qs:
    `<button type="button" class="pro2-icon-btn" data-p2="qs" title="Quick Settings">` +
    `<svg viewBox="0 0 24 24"><line x1="4" y1="8" x2="20" y2="8"/><circle cx="9" cy="8" r="2.2" fill="currentColor"/><line x1="4" y1="16" x2="20" y2="16"/><circle cx="15" cy="16" r="2.2" fill="currentColor"/></svg></button>`,
  taskmgr:
    `<button type="button" class="pro2-icon-btn" data-p2="taskmgr" title="Task Manager">` +
    `<svg viewBox="0 0 24 24"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg></button>`,
  settings:
    `<button type="button" class="pro2-icon-btn" data-p2="settings" title="antiSky dock pro 2 Settings">` +
    `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button>`,
};

export class Pro2Bar {
  private apps: DockAppEntry[] = [];
  private media: MediaState | null = null;
  private tabs: TabItem[] = [];
  private status: SystemStatus = { online: true, layout: "VIE" };
  private audio: AudioState = { volume: 50, muted: false };
  private brightness = 100;
  private trayIcons: TrayIconEntry[] = [];
  private weather: WeatherForecastPayload = {
    city: "TP. Hồ Chí Minh",
    temp: 31,
    condition: "partly cloudy",
    icon: "⛅",
    high: 33,
    low: 25,
    humidity: 72,
    wind: 11,
    hourly: [
      { label: "Today", icon: "⛅", temp: 31 },
      { label: "13", icon: "⛅", temp: 32 },
      { label: "14", icon: "⛅", temp: 33 },
      { label: "15", icon: "🌦️", temp: 31 },
      { label: "16", icon: "🌦️", temp: 29 },
      { label: "17", icon: "☁️", temp: 28 },
    ],
  };

  private leftPill!: HTMLElement;
  private centerPill!: HTMLElement;
  private rightPill!: HTMLElement;
  private tipEl!: HTMLElement;
  private clockTimeEl!: HTMLElement;
  private clockDateEl!: HTMLElement;
  private volBtn!: HTMLElement;
  private trayInlineEl!: HTMLElement;
  private rightActionsEl!: HTMLElement;
  private rightActionsSep!: HTMLElement;
  private lastRightActionsSig = "";
  private magRaf = 0;
  private hitRegionTimer = 0;
  private lastHitSig = "";
  private isCenterHovered = false;
  private centerHoverWatchdog = 0;
  private previewTimer = 0;
  private previewHideTimer = 0;
  private previewHovered = false;
  private previewHwnd: number | null = null;
  private openPopupKey: string | null = null;
  private lastClosedPopup: { key: string; at: number } | null = null;
  private multiCycle = new Map<
    string,
    { order: number[]; phase: "open" | "close"; idx: number; lastAt: number }
  >();
  private lastWheelSwitchAt = 0;
  private wheelIdxByApp = new Map<string, number>();
  private dragReorder: {
    pointerId: number;
    fromIdx: number;
    startX: number;
    active: boolean;
  } | null = null;
  private suppressAppClick = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly store: AppStore,
    private readonly onAppActivated: () => void
  ) {
    this.mount();
    this.bindEvents();
    void this.fetchWeather();
    void this.refreshInlineTray();
    window.setInterval(() => this.updateClock(), 1000);
    window.setInterval(() => void this.refreshInlineTray(), 5000);
    void safeListen<string[]>("systray:pins-changed", () => void this.refreshInlineTray());
    void safeListen("systray:changed", () => void this.refreshInlineTray());
    void safeListen<TabItem[]>("tabs:sync", (list) => {
      if (Array.isArray(list)) {
        this.tabs = list;
        if (this.media?.hasSession) this.renderLeftPill();
      }
    });
    void safeListen<{ tabs?: TabItem[] }>("browser:tabs", (p) => {
      if (Array.isArray(p.tabs)) {
        this.tabs = p.tabs;
        if (this.media?.hasSession) this.renderLeftPill();
      }
    });
    void safeListen<boolean>("preview:hovered", (hovered) => {
      this.previewHovered = Boolean(hovered);
      if (this.previewHovered) {
        window.clearTimeout(this.previewHideTimer);
      } else {
        this.scheduleHidePreview(160);
      }
    });
    void safeListen<{ label: string; open: boolean }>("popup:visibility", ({ label, open }) => {
      if (!open && this.openPopupKey) {
        if (
          (label === "calendar" && this.openPopupKey === "cal") ||
          (label === "contextmenu" && this.openPopupKey !== "cal")
        ) {
          this.lastClosedPopup = { key: this.openPopupKey, at: Date.now() };
          this.openPopupKey = null;
        }
      }
    });
    void safeListen("window:switched", () => {
      this.resetCenterHover();
    });
    window.addEventListener("blur", () => {
      this.resetCenterHover();
    });
    document.addEventListener("mouseleave", () => {
      this.resetCenterHover();
    });
    void safeListen("dock:toggle-video-card", () => {
      const r = this.leftPill.getBoundingClientRect();
      const ax = Math.round(r.left + r.width / 2);
      const ay = Math.round(r.top);
      void broadcastSettings(this.store.settings);
      const payload = {
        ...(this.media || {
          hasSession: false,
          title: "Video Player",
          artist: "Alt+V để ẩn/hiện",
          sourceApp: "Video",
          playing: false,
          position: 0,
          duration: 0,
          coverDataUrl: null,
        }),
        openVideo: true,
      };
      void showMediaPopupWindow(payload as MediaState, ax, ay, this.store.settings.pos);
    });
  }

  private mount(): void {
    this.root.innerHTML =
      `<div class="pro2-pill pro2-left" id="p2-left"></div>` +
      `<div class="pro2-center-wrap"><div class="pro2-pill pro2-center" id="p2-center"></div></div>` +
      `<div class="pro2-pill pro2-right" id="p2-right">` +
      `<button type="button" class="pro2-icon-btn" data-p2="tray" title="System Tray">` +
      `<svg viewBox="0 0 24 24"><polyline points="6 15 12 9 18 15"/></svg></button>` +
      `<div class="pro2-tray-inline" id="p2-tray-inline"></div>` +
      `<button type="button" class="pro2-icon-btn" id="p2-vol" data-p2="vol" title="Volume & Output Device">` +
      `<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg></button>` +
      `<span class="pro2-sep"></span>` +
      `<button type="button" class="pro2-clock-btn" data-p2="cal" title="Calendar & Lunar Date">` +
      `<span class="pro2-clock-time" id="p2-time">18:01</span>` +
      `<span class="pro2-clock-date" id="p2-date">Fri 18/12/2026</span></button>` +
      `<span class="pro2-sep" id="p2-actions-sep"></span>` +
      `<div id="p2-actions" style="display:contents"></div>` +
      `</div>`;

    this.tipEl = document.createElement("div");
    this.tipEl.className = "pro2-dock-tip";
    document.body.appendChild(this.tipEl);

    this.leftPill = this.root.querySelector("#p2-left")!;
    this.centerPill = this.root.querySelector("#p2-center")!;
    this.rightPill = this.root.querySelector("#p2-right")!;
    this.clockTimeEl = this.root.querySelector("#p2-time")!;
    this.clockDateEl = this.root.querySelector("#p2-date")!;
    this.volBtn = this.root.querySelector("#p2-vol")!;
    this.trayInlineEl = this.root.querySelector("#p2-tray-inline")!;
    this.rightActionsEl = this.root.querySelector("#p2-actions")!;
    this.rightActionsSep = this.root.querySelector("#p2-actions-sep")!;

    this.renderLeftPill();
    this.renderCenterPill();
    this.renderRightActions();
    this.updateClock();
    this.scheduleHitRegionsSync();
    window.addEventListener("resize", () => this.scheduleHitRegionsSync());
  }

  private resetCenterHover(): void {
    window.clearTimeout(this.centerHoverWatchdog);
    window.cancelAnimationFrame(this.magRaf);
    this.applyMagnification(null);
    if (this.isCenterHovered) {
      this.isCenterHovered = false;
      this.syncHitRegionsNow();
    }
  }

  private bumpCenterHoverWatchdog(): void {
    window.clearTimeout(this.centerHoverWatchdog);
    this.centerHoverWatchdog = window.setTimeout(() => {
      if (this.isCenterHovered && !this.centerPill.matches(":hover")) {
        this.resetCenterHover();
      }
    }, 1500);
  }

  public scheduleHitRegionsSync(): void {
    if (!isTauri()) return;
    window.clearTimeout(this.hitRegionTimer);
    this.hitRegionTimer = window.setTimeout(() => this.syncHitRegionsNow(), 80);
  }

  private getAnchorTop(pill: HTMLElement): number {
    const shell = document.querySelector<HTMLElement>("#shell");
    const target =
      shell?.classList.contains("pro2-maximized") || this.root.classList.contains("pro2-unified")
        ? this.root
        : pill;
    return Math.round(target.getBoundingClientRect().top);
  }

  public renderRightActions(raw?: RightActionId[]): void {
    const list = normalizeRightActions(raw ?? this.store.settings.rightActions);
    const sig = list.join(",");
    if (sig === this.lastRightActionsSig) return;
    this.lastRightActionsSig = sig;
    this.rightActionsEl.innerHTML = list.map((id) => RIGHT_ACTION_HTML[id]).join("");
    this.rightActionsSep.style.display = list.length > 0 ? "" : "none";
    this.lastHitSig = "";
    this.scheduleHitRegionsSync();
  }

  public setUnified(unified: boolean): void {
    const changed = this.root.classList.toggle("pro2-unified", unified);
    if (changed) {
      this.lastHitSig = "";
      this.scheduleHitRegionsSync();
    }
  }

  public syncHitRegionsNow(): void {
    if (!isTauri()) return;
    const shell = document.querySelector<HTMLElement>("#shell");
    if (!shell?.classList.contains("pro2-active")) return;

    // When maximized, compute exact bottom 48px bar mathematically (never read mid-transition DOM!)
    // so there is ZERO 1-second half-cut clipping glitch during Desktop -> Maximized transition!
    if (shell.classList.contains("pro2-maximized")) {
      const barH = 48;
      const rect = {
        x: 0,
        y: Math.max(0, Math.floor(window.innerHeight - barH)),
        w: Math.ceil(window.innerWidth),
        h: barH + 4,
        r: 0,
      };
      const sig = `MAX:${rect.y},${rect.w},${rect.h}`;
      if (sig === this.lastHitSig) return;
      this.lastHitSig = sig;
      void setDockHitRegions([rect]);
      return;
    }

    if (this.root.classList.contains("pro2-unified")) {
      const br = this.root.getBoundingClientRect();
      if (br.width < 10) return;
      const capsuleTop = Math.max(0, Math.floor(br.top - 4));
      const capsuleRect = {
        x: Math.max(0, Math.floor(br.left - 4)),
        y: capsuleTop,
        w: Math.ceil(br.width + 8),
        h: Math.ceil(br.bottom - capsuleTop + 8),
        r: 26,
      };
      const rects = [capsuleRect];
      if (this.isCenterHovered) {
        const cr = this.centerPill.getBoundingClientRect();
        if (cr.width >= 10) {
          rects.push({
            x: Math.max(0, Math.floor(cr.left - 48)),
            y: 0,
            w: Math.ceil(cr.width + 96),
            h: Math.ceil(cr.bottom + 6),
            r: 18,
          });
        }
      }
      const sig = `UNI:${rects.map((r) => `${r.x},${r.y},${r.w},${r.h}`).join("|")}`;
      if (sig === this.lastHitSig) return;
      this.lastHitSig = sig;
      void setDockHitRegions(rects);
      return;
    }

    const lr = this.leftPill.getBoundingClientRect();
    const cr = this.centerPill.getBoundingClientRect();
    const rr = this.rightPill.getBoundingClientRect();
    if (cr.width < 10) return;

    // Only expand Center Pill hit region upward while actively hovered for magnification/tooltip;
    // when idle, keep exact pill bounds so there is ZERO invisible dead zone above the dock!
    const centerTop = this.isCenterHovered ? 0 : Math.max(0, Math.floor(cr.top - 4));
    const centerSidePad = this.isCenterHovered ? 48 : 4;

    const rects = [
      {
        x: Math.max(0, Math.floor(lr.left - 4)),
        y: Math.max(0, Math.floor(lr.top - 4)),
        w: Math.ceil(lr.width + 8),
        h: Math.ceil(lr.height + 8),
        r: 19,
      },
      {
        x: Math.max(0, Math.floor(cr.left - centerSidePad)),
        y: centerTop,
        w: Math.ceil(cr.width + centerSidePad * 2),
        h: Math.ceil(cr.bottom - centerTop + 8),
        r: 18,
      },
      {
        x: Math.max(0, Math.floor(rr.left - 4)),
        y: Math.max(0, Math.floor(rr.top - 4)),
        w: Math.ceil(rr.width + 8),
        h: Math.ceil(rr.height + 8),
        r: 19,
      },
    ];
    const sig = rects.map((r) => `${r.x},${r.y},${r.w},${r.h}`).join("|");
    if (sig === this.lastHitSig) return;
    this.lastHitSig = sig;
    void setDockHitRegions(rects);
  }

  private resolveMediaCover(m: MediaState): { src: string | null; fallback: string } {
    if (this.tabs.length) {
      const ytTabs = this.tabs
        .map((t) => ({
          tab: t,
          id: (t.url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/) || [])[1] ?? null,
        }))
        .filter((x): x is { tab: TabItem; id: string } => Boolean(x.id));
      if (ytTabs.length) {
        const titleLower = (m.title || "").toLowerCase().trim();
        const matched =
          (titleLower
            ? ytTabs.find((x) => x.tab.title.toLowerCase().includes(titleLower.slice(0, 18)))
            : undefined) || ytTabs.find((x) => x.tab.active);
        if (matched) {
          return {
            src: `https://i.ytimg.com/vi/${matched.id}/hqdefault.jpg`,
            fallback: m.coverDataUrl || "",
          };
        }
      }
    }
    return { src: m.coverDataUrl || null, fallback: "" };
  }

  public setApps(apps: DockAppEntry[]): void {
    this.apps = apps;
    this.renderCenterPill();
  }

  public setMedia(media: MediaState | null): void {
    this.media = media;
    this.renderLeftPill();
  }

  public setSystemStatus(status: SystemStatus): void {
    this.status = status;
  }

  public setAudio(audio: AudioState, brightness?: number): void {
    this.audio = audio;
    if (typeof brightness === "number") this.brightness = brightness;
    this.volBtn.title = audio.muted ? "Muted" : `Volume ${audio.volume}%`;
    this.volBtn.innerHTML =
      audio.muted || audio.volume === 0
        ? `<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
        : audio.volume < 45
          ? `<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`
          : `<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
  }

  public updateClock(): void {
    const n = new Date();
    const hh = String(n.getHours()).padStart(2, "0");
    const mm = String(n.getMinutes()).padStart(2, "0");
    const dd = String(n.getDate()).padStart(2, "0");
    const mo = String(n.getMonth() + 1).padStart(2, "0");
    const yy = n.getFullYear();
    this.clockTimeEl.textContent = `${hh}:${mm}`;
    this.clockDateEl.textContent = `${DAY_SHORT[n.getDay()]} ${dd}/${mo}/${yy}`;
  }

  private async refreshInlineTray(): Promise<void> {
    if (!isTauri()) return;
    const list = await listSystrayIconsInline();
    if (!list) return;
    let pinned: string[] = [];
    try {
      const raw = localStorage.getItem("antisky_pro2_pinned_tray_v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) pinned = parsed.map((s) => String(s).toLowerCase());
      }
    } catch {
      // ignore
    }
    if (pinned.length > 0) {
      const matched = list.filter((ic) => pinned.includes((ic.processName || ic.id).toLowerCase()));
      this.trayIcons = matched.length > 0 ? matched.slice(0, 6) : list.slice(0, 3);
    } else {
      this.trayIcons = list.slice(0, 3);
    }
    this.trayInlineEl.innerHTML = this.trayIcons
      .map(
        (ic, i) =>
          `<button type="button" class="pro2-tray-ico" data-tray-idx="${i}" title="${esc(ic.tooltip || ic.processName)}">` +
          (ic.iconDataUrl
            ? `<img src="${ic.iconDataUrl}" alt="" />`
            : `<span style="font-size:10px;font-weight:700">${esc((ic.processName || "A").slice(0, 2))}</span>`) +
          `</button>`
      )
      .join("");
    this.scheduleHitRegionsSync();
  }

  private async fetchWeather(): Promise<void> {
    const cacheKey = "antisky_pro2_wx_hcm_v2";
    try {
      const raw = localStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { ts: number; data: WeatherForecastPayload };
        if (Date.now() - parsed.ts < 8 * 60 * 60_000 && parsed.data) {
          this.weather = parsed.data;
          this.renderLeftPill();
          return;
        }
      }
      // Fixed Ho Chi Minh City (TP. Hồ Chí Minh) coordinates
      const url =
        "https://api.open-meteo.com/v1/forecast?latitude=10.8231&longitude=106.6297&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&hourly=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=Asia%2FHo_Chi_Minh&forecast_days=1";
      const res = await fetch(url);
      if (!res.ok) return;
      const d = await res.json();
      const cur = d.current;
      const [icon, condition] = wmoToEn(cur.weather_code ?? 2);
      const nowH = new Date().getHours();
      const hourly: Array<{ label: string; icon: string; temp: number }> = [
        { label: "Today", icon, temp: Math.round(cur.temperature_2m) },
      ];
      for (let step = 1; step <= 5; step++) {
        const h = Math.min(23, nowH + step);
        const [hi] = wmoToEn(d.hourly?.weather_code?.[h] ?? 2);
        const ht = Math.round(d.hourly?.temperature_2m?.[h] ?? cur.temperature_2m);
        hourly.push({ label: String(h), icon: hi, temp: ht });
      }
      this.weather = {
        city: "TP. Hồ Chí Minh",
        temp: Math.round(cur.temperature_2m),
        condition,
        icon,
        high: Math.round(d.daily?.temperature_2m_max?.[0] ?? cur.temperature_2m),
        low: Math.round(d.daily?.temperature_2m_min?.[0] ?? cur.temperature_2m - 4),
        humidity: Math.round(cur.relative_humidity_2m ?? 70),
        wind: Math.round(cur.wind_speed_10m ?? 10),
        hourly,
      };
      localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data: this.weather }));
      this.renderLeftPill();
    } catch {
      // Keep graceful default offline
    }
  }

  private renderLeftPill(): void {
    const cloudSvg =
      `<svg class="pro2-wx-svg" viewBox="0 0 24 24" width="16" height="16" fill="currentColor">` +
      `<path d="M18.5 18H7a4.5 4.5 0 0 1-.5-8.97A5.5 5.5 0 0 1 17.2 7.6 4.2 4.2 0 0 1 18.5 18Z"/></svg>`;
    const wxHtml =
      `<button type="button" class="pro2-wx-btn" data-p2="weather" title="${esc(this.weather.city)} · ${this.weather.temp}°C ${esc(this.weather.condition)}">` +
      `${cloudSvg}` +
      `<span>${this.weather.temp}°C</span>` +
      `</button>`;

    const hasMedia = Boolean(this.media?.hasSession);
    if (!hasMedia || !this.media) {
      // Keep Left Pill 100% pure & minimal like the reference screenshot (Weather only when idle)
      this.leftPill.innerHTML = wxHtml;
      this.scheduleHitRegionsSync();
      return;
    }

    const m = this.media;
    const { src: coverSrc, fallback: coverFallback } = this.resolveMediaCover(m);
    const artHtml = coverSrc
      ? `<img class="pro2-media-art" src="${esc(coverSrc)}"${coverFallback ? ` onerror="this.onerror=null;this.src='${esc(coverFallback)}'"` : ""} alt="" />`
      : `<div class="pro2-media-art"></div>`;

    this.leftPill.innerHTML =
      wxHtml +
      `<span class="pro2-sep"></span>` +
      `<div class="pro2-media-mini">` +
      `<button type="button" class="pro2-media-info" data-p2="media" title="${esc(m.title)} — ${esc(m.artist)}">` +
      artHtml +
      `<div class="pro2-media-txt"><b>${esc(m.title || "Now Playing")}</b><span>${esc(m.artist || m.sourceApp || "Media")}</span></div>` +
      `</button>` +
      `<div class="pro2-media-ctl">` +
      `<button type="button" class="pro2-mbtn" data-p2-media="prev" title="Previous">${MEDIA_SVG.prev}</button>` +
      `<button type="button" class="pro2-mbtn" data-p2-media="toggle" title="Play / Pause">${m.playing ? MEDIA_SVG.pause : MEDIA_SVG.play}</button>` +
      `<button type="button" class="pro2-mbtn" data-p2-media="next" title="Next">${MEDIA_SVG.next}</button>` +
      `</div></div>`;
    this.scheduleHitRegionsSync();
  }

  private renderCenterPill(): void {
    const folders = this.store.settings.appFolders || [];
    const groupedPaths = new Set<string>();
    for (const f of folders) {
      for (const fa of f.apps || []) {
        if (fa.path) groupedPaths.add(fa.path.toLowerCase());
      }
    }

    const visibleApps = this.apps.filter((a) => !groupedPaths.has((a.path || "").toLowerCase()));
    const itemsHtml = visibleApps
      .map((app) => {
        const origIdx = this.apps.indexOf(app);
        const ico = app.iconDataUrl
          ? `<img src="${app.iconDataUrl}" alt="" />`
          : `<div class="pro2-app-fallback">${esc((app.name || "A").slice(0, 2).toUpperCase())}</div>`;
        const dot = app.running ? `<i class="pro2-app-dot"></i>` : "";
        const winBadge =
          app.windowCount > 1
            ? `<span class="pro2-win-cnt" title="${app.windowCount} cửa sổ đang mở">${app.windowCount}</span>`
            : "";
        return (
          `<button type="button" class="pro2-app-item${app.active ? " active" : ""}" data-app-idx="${origIdx}" data-tip="${esc(app.name)}">` +
          ico +
          winBadge +
          dot +
          `</button>`
        );
      })
      .join("");

    const foldersHtml = folders
      .filter((f) => f.apps && f.apps.length > 0)
      .map((f) => {
        const miniIcons = f.apps
          .slice(0, 4)
          .map((fa) => {
            const live = this.apps.find((a) => a.path.toLowerCase() === fa.path.toLowerCase());
            const src = live?.iconDataUrl || fa.iconDataUrl;
            return src ? `<img src="${src}" alt="" />` : `<span></span>`;
          })
          .join("");
        const anyRunning = f.apps.some((fa) =>
          this.apps.some((a) => a.path.toLowerCase() === fa.path.toLowerCase() && a.running)
        );
        return (
          `<button type="button" class="pro2-app-item" data-folder-id="${esc(f.id)}" data-tip="${esc(f.name)}">` +
          `<div class="pro2-folder-grid" style="${f.color ? `border-color:${esc(f.color)}66` : ""}">${miniIcons}</div>` +
          (anyRunning ? `<i class="pro2-app-dot"></i>` : "") +
          `</button>`
        );
      })
      .join("");

    this.centerPill.innerHTML =
      itemsHtml +
      foldersHtml +
      `<span class="pro2-sep"></span>` +
      `<button type="button" class="pro2-app-item pro2-trash-btn" data-p2="trash" data-tip="Recycle Bin">${TRASH_SVG}</button>`;
    this.scheduleHitRegionsSync();
  }

  private applyMagnification(clientX: number | null): void {
    const items = Array.from(this.centerPill.querySelectorAll<HTMLElement>(".pro2-app-item"));
    if (clientX === null) {
      for (const el of items) {
        el.style.transform = "";
        el.style.margin = "";
      }
      this.tipEl.classList.remove("show");
      return;
    }

    const shell = document.querySelector<HTMLElement>("#shell");
    const isMax = Boolean(shell?.classList.contains("pro2-maximized"));
    let closest: HTMLElement | null = null;
    let minDist = Infinity;
    const radius = isMax ? 70 : 120;
    const maxScale = isMax ? 1.14 : Math.max(1.0, Math.min(1.85, this.store.settings.mag || 1.54));

    for (const el of items) {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const dist = Math.abs(clientX - cx);
      if (dist < minDist) {
        minDist = dist;
        closest = el;
      }
      if (dist < radius) {
        const ratio = Math.cos((dist / radius) * (Math.PI / 2));
        const scale = 1 + (maxScale - 1) * ratio * ratio;
        const lift = isMax ? -2 * ratio * ratio : -15 * ratio * ratio;
        const extraMargin = isMax ? 0 : Math.round((scale - 1) * 14);
        el.style.transform = `translateY(${lift.toFixed(1)}px) scale(${scale.toFixed(3)})`;
        el.style.margin = extraMargin ? `0 ${extraMargin}px` : "";
      } else {
        el.style.transform = "";
        el.style.margin = "";
      }
    }

    if (closest && minDist < 42) {
      const label = closest.dataset.tip || "";
      if (label) {
        const r = closest.getBoundingClientRect();
        this.tipEl.textContent = label;
        this.tipEl.style.left = `${Math.round(r.left + r.width / 2)}px`;
        this.tipEl.style.top = `${Math.max(4, Math.round(r.top - 32))}px`;
        this.tipEl.classList.add("show");
      }
    } else {
      this.tipEl.classList.remove("show");
    }
  }

  private closeActivePopup(): void {
    if (!this.openPopupKey) return;
    this.lastClosedPopup = { key: this.openPopupKey, at: Date.now() };
    this.openPopupKey = null;
    void safeInvoke("hide_window", { label: "contextmenu" });
  }

  private shouldToggleClose(key: string): boolean {
    if (this.openPopupKey === key) {
      this.closeActivePopup();
      return true;
    }
    if (this.lastClosedPopup?.key === key && Date.now() - this.lastClosedPopup.at < 380) {
      this.lastClosedPopup = null;
      return true;
    }
    return false;
  }

  private scheduleHidePreview(delayMs = 340): void {
    window.clearTimeout(this.previewTimer);
    window.clearTimeout(this.previewHideTimer);
    if (this.previewHwnd === null) return;
    this.previewHideTimer = window.setTimeout(() => {
      if (this.previewHovered) return;
      this.previewHwnd = null;
      void hideTabPreview();
    }, delayMs);
  }

  private bindEvents(): void {
    // Center Pill Magnification + dynamic hit-region headroom
    this.centerPill.addEventListener("pointerenter", () => {
      if (!this.isCenterHovered) {
        this.isCenterHovered = true;
        this.syncHitRegionsNow();
      }
      this.bumpCenterHoverWatchdog();
    });
    this.centerPill.addEventListener("pointermove", (e) => {
      if (this.dragReorder?.active) return;
      if (!this.isCenterHovered) {
        this.isCenterHovered = true;
        this.syncHitRegionsNow();
      }
      this.bumpCenterHoverWatchdog();
      const x = e.clientX;
      window.cancelAnimationFrame(this.magRaf);
      this.magRaf = window.requestAnimationFrame(() => this.applyMagnification(x));
    });
    this.centerPill.addEventListener("pointerleave", () => {
      this.resetCenterHover();
      // Give 340ms grace so the user can move cursor UP onto the Live Preview cards without it vanishing!
      this.scheduleHidePreview(340);
    });

    // Live DWM Window Preview on hover for ALL running apps (click multi-window app to pick window)
    this.centerPill.addEventListener("mouseover", (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-app-idx]");
      window.clearTimeout(this.previewTimer);
      if (!btn) {
        this.scheduleHidePreview(380);
        return;
      }
      const app = this.apps[Number(btn.dataset.appIdx)];
      if (!app?.running || !app.hwnd) {
        this.scheduleHidePreview(380);
        return;
      }
      window.clearTimeout(this.previewHideTimer);
      const wins = app.windows || [];
      const targetHwnd = app.hwnd;
      if (this.previewHwnd === targetHwnd) return;
      const delay = this.previewHwnd !== null ? 70 : 320;
      this.previewTimer = window.setTimeout(() => {
        const r = btn.getBoundingClientRect();
        this.previewHwnd = targetHwnd;
        if (wins.length > 1) {
          const stableWins = [...wins].sort((a, b) => a.hwnd - b.hwnd).slice(0, 4);
          void showMultiWindowPreview(
            stableWins,
            Math.round(r.left + r.width / 2),
            Math.round(r.top),
            this.store.settings.pos
          );
        } else {
          void showWindowPreview(
            targetHwnd,
            app.title || app.name,
            Math.round(r.left + r.width / 2),
            Math.round(r.top),
            this.store.settings.pos
          );
        }
      }, delay);
    });

    // Mouse wheel over multi-window app icon rapidly cycles through its windows/tabs
    this.centerPill.addEventListener(
      "wheel",
      (e) => {
        const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-app-idx]");
        if (!btn) return;
        const app = this.apps[Number(btn.dataset.appIdx)];
        const wins = app?.windows || [];
        if (!app || wins.length <= 1) return;
        e.preventDefault();
        const now = Date.now();
        if (now - this.lastWheelSwitchAt < 150) return;
        this.lastWheelSwitchAt = now;

        const sorted = [...wins].sort((a, b) => a.hwnd - b.hwnd);
        let curIdx = sorted.findIndex((w) => w.active);
        if (curIdx < 0) {
          const saved = this.wheelIdxByApp.get(app.id);
          curIdx = typeof saved === "number" && saved < sorted.length ? saved : 0;
        }
        const step = e.deltaY > 0 ? 1 : -1;
        const nextIdx = (curIdx + step + sorted.length) % sorted.length;
        const nextWin = sorted[nextIdx];
        this.wheelIdxByApp.set(app.id, nextIdx);
        this.apps = this.apps.map((a) =>
          a.id === app.id
            ? {
                ...a,
                hwnd: nextWin.hwnd,
                windows: sorted.map((w, i) => ({ ...w, active: i === nextIdx })),
              }
            : a
        );
        void activateApp(nextWin.hwnd, app.path, true);
        if (this.previewHwnd !== null) {
          const r = btn.getBoundingClientRect();
          this.previewHwnd = nextWin.hwnd;
          void showMultiWindowPreview(
            sorted.slice(0, 4).map((w) => ({ ...w, active: w.hwnd === nextWin.hwnd })),
            Math.round(r.left + r.width / 2),
            Math.round(r.top),
            this.store.settings.pos
          );
        }
      },
      { passive: false }
    );

    // Center Pill App & Folder Clicks & Right-Click Context Menu
    this.centerPill.addEventListener("click", (e) => {
      if (this.suppressAppClick) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>(
        "[data-app-idx], [data-folder-id], [data-p2]"
      );
      if (!target) return;
      if (target.dataset.p2 === "trash") {
        void openRecycleBin();
        return;
      }
      if (target.dataset.folderId) {
        this.resetCenterHover();
        const fKey = `folder:${target.dataset.folderId}`;
        if (this.shouldToggleClose(fKey)) return;
        if (this.openPopupKey) this.closeActivePopup();
        const folder = (this.store.settings.appFolders || []).find(
          (f) => f.id === target.dataset.folderId
        );
        if (folder) {
          this.openPopupKey = fKey;
          const enriched = {
            ...folder,
            mode: "view",
            apps: folder.apps.map((fa) => {
              const live = this.apps.find((a) => a.path.toLowerCase() === fa.path.toLowerCase());
              return {
                ...fa,
                iconDataUrl: live?.iconDataUrl || fa.iconDataUrl || null,
                hwnd: live?.hwnd ?? fa.hwnd ?? null,
                running: live?.running ?? false,
                active: live?.active ?? false,
              };
            }),
          };
          const r = target.getBoundingClientRect();
          void broadcastSettings(this.store.settings);
          void showFolderPopupWindow(
            enriched,
            Math.round(r.left + r.width / 2),
            this.getAnchorTop(this.centerPill),
            this.store.settings.pos
          );
        }
        return;
      }
      const idx = Number(target.dataset.appIdx);
      const app = this.apps[idx];
      if (!app) return;
      window.clearTimeout(this.previewTimer);
      window.clearTimeout(this.previewHideTimer);
      if (this.previewHwnd !== null) {
        this.previewHwnd = null;
        void hideTabPreview();
      }
      // Left-click: single-window toggles/activates; multi-window cycles open sequentially then minimize sequentially!
      const wins = app.windows || [];
      if (wins.length > 1) {
        const sorted = [...wins].sort((a, b) => a.hwnd - b.hwnd);
        const now = Date.now();
        let entry = this.multiCycle.get(app.id);
        const sameSet =
          entry &&
          entry.order.length === sorted.length &&
          sorted.every((w) => entry!.order.includes(w.hwnd));
        if (!entry || !sameSet || now - entry.lastAt > 8000) {
          const activeWin = sorted.find((w) => w.active);
          if (activeWin) {
            const order = [activeWin.hwnd, ...sorted.filter((w) => w.hwnd !== activeWin.hwnd).map((w) => w.hwnd)];
            entry = { order, phase: "open", idx: 1, lastAt: now };
          } else {
            entry = { order: sorted.map((w) => w.hwnd), phase: "open", idx: 0, lastAt: now };
          }
        }
        if (entry.phase === "open") {
          void activateApp(entry.order[entry.idx], app.path, true);
          entry.idx += 1;
          if (entry.idx >= entry.order.length) {
            entry.phase = "close";
            entry.idx = entry.order.length - 1;
          }
        } else {
          void minimizeAppWindow(entry.order[entry.idx]);
          entry.idx -= 1;
          if (entry.idx < 0) {
            entry.phase = "open";
            entry.idx = 0;
          }
        }
        entry.lastAt = now;
        this.multiCycle.set(app.id, entry);
      } else {
        void activateApp(app.hwnd, app.path, false);
      }
      this.resetCenterHover();
      this.onAppActivated();
    });

    this.centerPill.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const folderBtn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-folder-id]");
      if (folderBtn?.dataset.folderId) {
        const folder = (this.store.settings.appFolders || []).find(
          (f) => f.id === folderBtn.dataset.folderId
        );
        if (folder) {
          const enriched = {
            ...folder,
            mode: "edit",
            apps: folder.apps.map((fa) => {
              const live = this.apps.find((a) => a.path.toLowerCase() === fa.path.toLowerCase());
              return {
                ...fa,
                iconDataUrl: live?.iconDataUrl || fa.iconDataUrl || null,
                hwnd: live?.hwnd ?? fa.hwnd ?? null,
                running: live?.running ?? false,
                active: live?.active ?? false,
              };
            }),
          };
          const r = folderBtn.getBoundingClientRect();
          void broadcastSettings(this.store.settings);
          void showFolderPopupWindow(
            enriched,
            Math.round(r.left + r.width / 2),
            this.getAnchorTop(this.centerPill),
            this.store.settings.pos
          );
        }
        return;
      }
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-app-idx]");
      if (!target) {
        void toggleSettingsWindow(true);
        return;
      }
      const idx = Number(target.dataset.appIdx);
      const app = this.apps[idx];
      if (!app) return;
      const r = target.getBoundingClientRect();
      void broadcastSettings(this.store.settings);
      void showAppContextPopup(app, Math.round(r.left + r.width / 2), Math.round(r.top), this.store.settings.pos);
    });

    // Drag-to-reorder app icons directly on Center Pill
    this.centerPill.addEventListener("pointerdown", (e) => {
      if (this.openPopupKey && !(e.target as HTMLElement | null)?.closest("[data-folder-id]")) {
        this.closeActivePopup();
      }
      if (e.button !== 0) return;
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-app-idx]");
      if (!btn || btn.dataset.appIdx === undefined) return;
      this.dragReorder = {
        pointerId: e.pointerId,
        fromIdx: Number(btn.dataset.appIdx),
        startX: e.clientX,
        active: false,
      };
    });

    window.addEventListener("pointermove", (e) => {
      const dr = this.dragReorder;
      if (!dr || e.pointerId !== dr.pointerId) return;
      if (!dr.active) {
        if (Math.abs(e.clientX - dr.startX) < 8) return;
        dr.active = true;
        this.suppressAppClick = true;
      }
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-app-idx]");
      if (!el || el.dataset.appIdx === undefined) return;
      const toIdx = Number(el.dataset.appIdx);
      if (toIdx === dr.fromIdx || !this.apps[dr.fromIdx] || !this.apps[toIdx]) return;
      const [moved] = this.apps.splice(dr.fromIdx, 1);
      this.apps.splice(toIdx, 0, moved);
      dr.fromIdx = toIdx;
      this.renderCenterPill();
    });

    const finishDrag = (e: PointerEvent) => {
      const dr = this.dragReorder;
      if (!dr || e.pointerId !== dr.pointerId) return;
      const wasActive = dr.active;
      this.dragReorder = null;
      if (wasActive) {
        const pinnedIds = this.apps.filter((a) => a.pinned).map((a) => a.id);
        if (pinnedIds.length > 0) {
          void reorderPinnedApps(pinnedIds);
        }
        window.setTimeout(() => {
          this.suppressAppClick = false;
        }, 120);
      }
    };
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);

    // Left Pill Clicks (Weather & Media — click same button again to toggle closed!)
    this.leftPill.addEventListener("click", (e) => {
      const mediaBtn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-p2-media]");
      if (mediaBtn) {
        const cmd = mediaBtn.dataset.p2Media as "toggle" | "next" | "prev";
        void mediaControl(cmd);
        return;
      }
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-p2]");
      if (!btn) {
        this.closeActivePopup();
        return;
      }
      const key = btn.dataset.p2 || "";
      if (this.shouldToggleClose(key)) return;
      if (this.openPopupKey) this.closeActivePopup();
      const br = btn.getBoundingClientRect();
      const ax = Math.round(br.left + br.width / 2);
      const ay = this.getAnchorTop(this.leftPill);
      void broadcastSettings(this.store.settings);
      if (key === "weather") {
        this.openPopupKey = "weather";
        void showWeatherPopupWindow(this.weather, ax, ay, this.store.settings.pos);
      } else if (key === "video") {
        void safeInvoke("toggle_video_player", { open: null, payload: null });
      } else if (key === "media" && this.media) {
        this.openPopupKey = "media";
        const resolved = this.resolveMediaCover(this.media);
        const mediaPayload = resolved.src
          ? { ...this.media, coverDataUrl: resolved.src }
          : this.media;
        void showMediaPopupWindow(mediaPayload, ax, ay, this.store.settings.pos);
      }
    });

    // Right Pill Clicks (Tray, Lang, Volume, Calendar, Quick Settings, Settings — toggle on re-click!)
    this.rightPill.addEventListener("click", (e) => {
      const trayIco = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tray-idx]");
      if (trayIco) {
        this.closeActivePopup();
        const ic = this.trayIcons[Number(trayIco.dataset.trayIdx)];
        if (ic) {
          void invokeSystrayIcon(ic.hwnd, ic.uid, ic.callbackMsg, ic.version, "left").then((err) => {
            if (err) {
              void pushNotification(
                {
                  title: "🔒 Cần quyền Admin",
                  body: "App này đang chạy quyền Admin — hãy bật 'Khởi động lại với quyền Admin' trong Cài đặt → Game & Hệ thống (hoặc bấm ↗ khay gốc).",
                },
                this.store.settings.pos
              );
            }
          });
        }
        return;
      }
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-p2]");
      if (!btn) {
        this.closeActivePopup();
        return;
      }
      const key = btn.dataset.p2 || "";
      if (["tray", "vol", "cal", "qs", "notif"].includes(key) && this.shouldToggleClose(key)) {
        return;
      }
      if (this.openPopupKey) this.closeActivePopup();
      const r = btn.getBoundingClientRect();
      const ax = Math.round(r.left + r.width / 2);
      const ay = this.getAnchorTop(this.rightPill);
      const pos = this.store.settings.pos;
      void broadcastSettings(this.store.settings);

      switch (key) {
        case "tray":
          this.openPopupKey = "tray";
          void showSystrayPopupWindow(ax, ay, pos);
          break;
        case "lang":
          void switchInputLanguage();
          break;
        case "vol":
          this.openPopupKey = "vol";
          void showVolumePopupWindow(
            this.audio.volume,
            this.audio.muted,
            this.brightness,
            ax,
            ay,
            pos
          );
          break;
        case "cal": {
          this.openPopupKey = "cal";
          void safeEmit("calendar:state", this.store.calendar);
          void toggleCalendarWindow(ax, pos, true, ay);
          break;
        }
        case "qs":
          this.openPopupKey = "qs";
          void showQuickSettingsPopupWindow(
            {
              online: this.status.online,
              layout: this.status.layout || "VIE",
              volume: this.audio.volume,
              muted: this.audio.muted,
              brightness: this.brightness,
              ecoMode: Boolean(this.store.settings.ecoMode),
              dynamicIsland: Boolean(this.store.settings.dynamicIsland),
            },
            ax,
            ay,
            pos
          );
          break;
        case "taskmgr":
          void openTaskManager();
          break;
        case "noti":
          void pushNotification(
            { title: "antiSky dock pro 2", body: "Không có thông báo mới · Nhấn Alt+V mở Video" },
            pos
          );
          break;
        case "settings":
          void toggleSettingsWindow();
          break;
        case "notif":
          this.openPopupKey = "notif";
          void showNotificationsPopupWindow(ax, ay, pos);
          break;
      }
    });

    // Right-click inline tray icon -> native tray context menu; right-click right pill -> settings
    this.rightPill.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const trayIco = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tray-idx]");
      if (trayIco) {
        const ic = this.trayIcons[Number(trayIco.dataset.trayIdx)];
        if (ic) {
          void invokeSystrayIcon(ic.hwnd, ic.uid, ic.callbackMsg, ic.version, "right").then((err) => {
            if (err) {
              void pushNotification(
                {
                  title: "🔒 Cần quyền Admin",
                  body: "App này đang chạy quyền Admin — hãy bật 'Khởi động lại với quyền Admin' trong Cài đặt → Game & Hệ thống (hoặc bấm ↗ khay gốc).",
                },
                this.store.settings.pos
              );
            }
          });
        }
        return;
      }
      void toggleSettingsWindow(true);
    });

    // Scroll wheel on Volume icon adjusts master volume ±5%
    this.volBtn.addEventListener(
      "wheel",
      (e) => {
        if (!isTauri()) return;
        e.preventDefault();
        const delta = e.deltaY < 0 ? 5 : -5;
        void getAudioState().then((st) => {
          const cur = st ? st.volume : this.audio.volume;
          const next = Math.max(0, Math.min(100, cur + delta));
          this.setAudio({ volume: next, muted: next === 0 });
          void setMasterVolume(next);
        });
      },
      { passive: false }
    );
  }
}
