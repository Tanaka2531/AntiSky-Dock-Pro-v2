import "../../styles/tokens.css";
import "../../styles/dock.css";
import "../../styles/widgets.css";
import "../../styles/character.css";

import {
  applyThemeTokens,
  DEFAULT_SETTINGS,
  esc,
  INITIAL_APPS,
  INITIAL_SCENES,
  INITIAL_TABS,
  INITIAL_TRACKS,
  pad,
  RESERVE_APPS,
  ymd,
  type AppItem,
  type AudioState,
  type CalendarState,
  type ClipItem,
  type DockAppEntry,
  type DockSettings,
  type MediaState,
  type SceneItem,
  type ShortcutItem,
  type SystemStats,
  type SystemStatus,
  type TabItem,
} from "../../core/state";
import { sortable } from "../../core/sortable";
import {
  applyCustomLayout,
  DEFAULT_PANEL_ORDER,
  initLayoutEditor,
  refreshResizeHandles,
} from "../../core/layout-editor";
import { mountLive2D, type Live2DInstance } from "../../core/live2d";
import {
  activateApp,
  applyBlurEffect,
  broadcastSettings,
  closeAppWindow,
  executeMacro,
  getAudioState,
  getBrightness,
  getDockApps,
  getMediaState,
  getSystemStatus,
  hideTabPreview,
  importLive2dFolder,
  isTauri,
  listInstalledApps,
  loadAppState,
  mediaControl,
  mediaPathUrl,
  mediaProtocolUrl,
  openStartMenu,
  openWifiSettings,
  pinApp,
  pushNotification,
  safeEmit,
  safeListen,
  saveAppState,
  saveMediaFile,
  sendBrowserCommand,
  setBrightness,
  setClipboardText,
  setDockOff,
  setFullscreenAutoHide,
  setHideTaskbarOnly,
  setMasterVolume,
  setReplaceTaskbar,
  showTabPreview,
  switchInputLanguage,
  syncDockGeometry,
  syncGlobalHotkeys,
  toggleCalendarWindow,
  toggleLauncherWindow,
  toggleMute,
  toggleSettingsWindow,
  unpinApp,
} from "../../core/tauri-bridge";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;

const S: DockSettings = { ...DEFAULT_SETTINGS };
const APPS: AppItem[] = INITIAL_APPS.map((a) => ({ ...a }));
const RES: AppItem[] = RESERVE_APPS.map((a) => ({ ...a }));
const TABS: TabItem[] = INITIAL_TABS.map((t) => ({ ...t }));
let act = 0;

const TR = INITIAL_TRACKS;
let ti = 0;
let tp = 57;
let play = true;

const ICONS = {
  p: '<svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>',
  n: '<svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
  min: '<svg viewBox="0 0 24 24"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>',
  max: '<svg viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
};

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

// Calendar state (authoritative copy lives in dock, synced with calendar window)
const CAL: CalendarState = { notes: {}, rem: [] };
let rid = 0;
function seedCalendar(): void {
  const n = new Date();
  const d = new Date(n.getTime() + 90_000);
  CAL.notes[ymd(n)] = ["Hoàn thiện giao diện dock", "Chọn model Live2D"];
  CAL.rem.push({
    id: ++rid,
    date: ymd(d),
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    text: "Nghỉ giải lao 5 phút",
    fired: false,
  });
}

function notify(title: string, body: string): void {
  void pushNotification({ title, body }, S.pos);
}

// Clock & reminders check
function clock(): void {
  const n = new Date();
  $("#t").textContent = n.toLocaleTimeString("vi-VN", { hour12: false, hour: "2-digit", minute: "2-digit" });
  $("#d").textContent = n.toLocaleDateString("vi-VN", { weekday: "long", day: "numeric", month: "long" });
  const k = ymd(n);
  const c = CAL.rem.filter((r) => !r.fired && r.date === k).length;
  $("#bd").textContent = c ? `🔔 ${c} nhắc hôm nay` : "";
}

function checkReminders(): void {
  const n = new Date();
  const k = `${ymd(n)} ${pad(n.getHours())}:${pad(n.getMinutes())}`;
  let changed = false;
  CAL.rem.forEach((r) => {
    if (!r.fired && `${r.date} ${r.time}` <= k) {
      r.fired = true;
      changed = true;
      notify(`⏰ Nhắc nhở · ${r.time}`, r.text);
    }
  });
  if (changed) {
    clock();
    void safeEmit("calendar:state", CAL);
  }
}

// Apps (real Windows apps when running in Tauri, fallback mock in browser)
const R = $("#ar");
const AP = $("#apps");
const appTip = $("#app-tip");
const appCtx = $("#app-ctx");
let REAL_APPS: DockAppEntry[] = [];
const useRealApps = isTauri();

function hideAppTip(): void {
  appTip.classList.remove("s");
}

function showAppTip(el: HTMLElement, text: string): void {
  const r = el.getBoundingClientRect();
  appTip.textContent = text;
  const cx = Math.max(60, Math.min(window.innerWidth - 60, r.left + r.width / 2));
  appTip.style.left = `${cx}px`;
  appTip.style.top = `${Math.max(4, r.top - 28)}px`;
  appTip.classList.add("s");
}

let ctxExtraHeight = 0;

function hideAppCtx(): void {
  if (!appCtx.classList.contains("s")) return;
  appCtx.classList.remove("s");
  if (ctxExtraHeight > 0) {
    ctxExtraHeight = 0;
    syncWindowSizeNow();
  }
}

function showAppCtx(el: HTMLElement, app: DockAppEntry): void {
  hideAppTip();
  const wins = app.windows || [];
  let html = `<div class="ctx-hdr">${esc(app.name)}</div>`;
  if (wins.length > 0) {
    html += wins
      .map(
        (w) =>
          `<div class="ctx-row" data-ctx-focus="${w.hwnd}">` +
          `<span title="${esc(w.title)}">${w.active ? "● " : ""}${esc(w.title)}</span>` +
          `<u data-ctx-close="${w.hwnd}" title="Đóng cửa sổ">×</u>` +
          `</div>`
      )
      .join("");
    html += '<div class="ctx-sep"></div>';
  }
  html += `<button class="ctx-row" data-ctx-new="${esc(app.path)}"><span>＋ Mở cửa sổ mới</span></button>`;
  html += `<button class="ctx-row" data-ctx-pin="${esc(app.id)}" data-ctx-name="${esc(app.name)}" data-ctx-path="${esc(app.path)}" data-ctx-pinned="${app.pinned ? "1" : "0"}"><span>${app.pinned ? "📌 Bỏ ghim khỏi Dock" : "📌 Ghim lên Dock"}</span></button>`;
  if (wins.length > 0) {
    const hwnds = wins.map((w) => w.hwnd).join(",");
    html += `<button class="ctx-row danger" data-ctx-close-all="${hwnds}"><span>✕ Đóng ứng dụng</span></button>`;
  }

  appCtx.innerHTML = html;
  appCtx.classList.add("s");

  // Measure menu height and expand transparent dock window vertically if needed so menu is never clipped
  const cw = appCtx.offsetWidth || 220;
  const ch = appCtx.offsetHeight || 160;
  const dockH = getDockHeight();
  const neededExtra = Math.max(0, ch + 20 - (dockH - 28));
  ctxExtraHeight = neededExtra > 0 ? neededExtra + 12 : 0;
  if (ctxExtraHeight > 0) {
    syncWindowSizeNow();
  }

  requestAnimationFrame(() => {
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - cw - 8, r.left + r.width / 2 - cw / 2));
    const top =
      S.pos === "top"
        ? Math.min(window.innerHeight - ch - 8, r.bottom + 8)
        : Math.max(6, r.top - ch - 8);
    appCtx.style.left = `${left}px`;
    appCtx.style.top = `${top}px`;
  });
}

appCtx.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  const closeOne = target.closest<HTMLElement>("[data-ctx-close]");
  if (closeOne) {
    void closeAppWindow(Number(closeOne.dataset.ctxClose));
    hideAppCtx();
    return;
  }
  const focusOne = target.closest<HTMLElement>("[data-ctx-focus]");
  if (focusOne) {
    void activateApp(Number(focusOne.dataset.ctxFocus), "");
    hideAppCtx();
    window.setTimeout(collapseOrHideAfterSwitch, 140);
    return;
  }
  const newWin = target.closest<HTMLElement>("[data-ctx-new]");
  if (newWin?.dataset.ctxNew) {
    void activateApp(null, newWin.dataset.ctxNew);
    hideAppCtx();
    window.setTimeout(collapseOrHideAfterSwitch, 140);
    return;
  }
  const pinBtn = target.closest<HTMLElement>("[data-ctx-pin]");
  if (pinBtn) {
    const isPinned = pinBtn.dataset.ctxPinned === "1";
    const id = pinBtn.dataset.ctxPin || "";
    const name = pinBtn.dataset.ctxName || "";
    const path = pinBtn.dataset.ctxPath || "";
    if (isPinned) {
      void unpinApp(id);
      notify("📌 Đã bỏ ghim", name);
    } else {
      void pinApp(name, path);
      notify("📌 Đã ghim lên Dock", name);
    }
    hideAppCtx();
    return;
  }
  const closeAll = target.closest<HTMLElement>("[data-ctx-close-all]");
  if (closeAll?.dataset.ctxCloseAll) {
    closeAll.dataset.ctxCloseAll.split(",").forEach((h) => void closeAppWindow(Number(h)));
    hideAppCtx();
  }
});

document.addEventListener("mousedown", (e) => {
  if (appCtx.classList.contains("s") && !(e.target as HTMLElement | null)?.closest("#app-ctx")) {
    hideAppCtx();
  }
});

function ovf(): void {
  R.classList.toggle("ov", R.scrollWidth > R.clientWidth + 1);
}

function renderApps(): void {
  if (useRealApps) {
    const runningCount = REAL_APPS.filter((a) => a.running).length;
    $("#ah").textContent = `Ứng dụng · ${runningCount} đang chạy`;
    let h = "";
    REAL_APPS.forEach((a, i) => {
      if (i && REAL_APPS[i - 1].running && !a.running) h += '<div class="sp"></div>';
      const cls = `ai real-app${a.running ? " run" : ""}${a.active ? " act" : ""}`;
      const label = a.windowCount > 1 ? `${a.name} · ${a.windowCount} cửa sổ` : a.name;
      const inner = a.iconDataUrl
        ? `<img class="app-ico" src="${a.iconDataUrl}" alt="" />`
        : `<span>${esc(a.name.slice(0, 2).toUpperCase())}</span>`;
      h += `<div class="${cls}" data-i="${i}" data-lbl="${esc(label)}" draggable="true">${inner}</div>`;
    });
    h += '<div class="ai" data-i="+" data-lbl="Ghim thêm ứng dụng" style="background:var(--ov2)">＋</div>';
    R.innerHTML = h;
    ovf();
    return;
  }

  $("#ah").textContent = `Ứng dụng · ${APPS.filter((a) => a.running).length} đang chạy`;
  let h = "";
  APPS.forEach((a, i) => {
    if (i && APPS[i - 1].running && !a.running) h += '<div class="sp"></div>';
    h += `<div class="ai${a.running ? " run" : ""}" data-i="${i}" data-lbl="${esc(a.name)}" draggable="true" style="background:linear-gradient(145deg,${a.color},${a.color}99)">${a.icon}</div>`;
  });
  if (RES.length) {
    h += '<div class="ai" data-i="+" data-lbl="Thêm app" style="background:var(--ov2)">＋</div>';
  }
  R.innerHTML = h;
  ovf();
}

async function loadRealApps(): Promise<void> {
  if (!useRealApps) return;
  const list = await getDockApps();
  if (list) {
    REAL_APPS = list;
    renderApps();
  }
}

let magRaf = 0;
let lastMagX: number | null = null;
function applyMag(px: number | null): void {
  const list = [...R.querySelectorAll<HTMLElement>(".ai")];
  const Z = S.size;
  const isMini = S.col || S.layout === "mini";
  const M = isMini ? Math.min(S.mag, 1.32) : S.mag;
  const sc = list.map((e) => {
    if (px == null) return 1;
    const c = e.offsetLeft + e.offsetWidth / 2;
    let k = Math.max(0, 1 - Math.abs(px - c) / (Z * 2.2));
    k = k * k * (3 - 2 * k);
    return 1 + (M - 1) * k;
  });
  const ex = sc.map((s) => (s - 1) * Z);
  const tot = ex.reduce((a, b) => a + b, 0);
  let acc = 0;
  list.forEach((e, i) => {
    const sh = acc + ex[i] / 2 - tot / 2;
    acc += ex[i];
    e.style.transformOrigin = "center center";
    e.style.transform = `translateX(${sh}px) scale(${sc[i]})`;
  });
}

function scheduleMag(px: number | null): void {
  lastMagX = px;
  if (magRaf) return;
  magRaf = requestAnimationFrame(() => {
    magRaf = 0;
    applyMag(lastMagX);
  });
}

let isHoveringApps = false;
let pendingAppsSync: DockAppEntry[] | null = null;

AP.addEventListener("mouseenter", () => {
  isHoveringApps = true;
});

AP.addEventListener("mousemove", (e) => {
  const r = R.getBoundingClientRect();
  scheduleMag(e.clientX - r.left - R.clientLeft + R.scrollLeft);
});

R.addEventListener(
  "wheel",
  (e) => {
    if (R.scrollWidth > R.clientWidth) {
      e.preventDefault();
      R.scrollLeft += e.deltaY + e.deltaX;
    }
  },
  { passive: false }
);

new ResizeObserver(ovf).observe(R);
AP.addEventListener("mouseleave", () => {
  isHoveringApps = false;
  hideAppTip();
  scheduleMag(null);
  if (pendingAppsSync) {
    REAL_APPS = pendingAppsSync;
    pendingAppsSync = null;
    renderApps();
  }
});

R.addEventListener("mouseover", (e) => {
  const a = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai");
  if (a?.dataset.lbl && !appCtx.classList.contains("s")) {
    showAppTip(a, a.dataset.lbl);
  }
});

R.addEventListener("mouseout", (e) => {
  const to = e.relatedTarget as HTMLElement | null;
  if (!to?.closest(".ai")) {
    hideAppTip();
  }
});

function bounce(a: HTMLElement | null): void {
  if (!a) return;
  a.classList.add("bn");
  a.addEventListener("animationend", () => a.classList.remove("bn"), { once: true });
}

R.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai");
  if (!a) return;
  if (a.dataset.i === "+") {
    if (useRealApps) {
      void broadcastSettings(S);
      void safeEmit("scenes:sync", { scenes: SCN, active: sci });
      void toggleSettingsWindow(true).then(() => safeEmit("settings:focus-apps"));
      return;
    }
    const next = RES.shift();
    if (next) {
      APPS.push(next);
      renderApps();
      R.scrollLeft = R.scrollWidth;
    }
    return;
  }
  const i = Number(a.dataset.i);
  if (useRealApps) {
    const app = REAL_APPS[i];
    if (!app) return;
    hideAppTip();
    if (app.windowCount > 1 && app.windows && app.windows.length > 1) {
      showAppCtx(a, app);
      return;
    }
    bounce(a);
    void activateApp(app.hwnd, app.path);
    window.setTimeout(collapseOrHideAfterSwitch, 140);
    return;
  }
  if (!APPS[i].running) {
    APPS[i].running = true;
    renderApps();
  }
  bounce(R.querySelector<HTMLElement>(`[data-i="${i}"]`));
});

R.addEventListener("contextmenu", (e) => {
  if (!useRealApps) return;
  const a = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai");
  if (!a || !a.dataset.i || a.dataset.i === "+") return;
  e.preventDefault();
  const app = REAL_APPS[Number(a.dataset.i)];
  if (!app) return;
  showAppCtx(a, app);
});

// Tabs (live Chrome/Edge via Extension WebSocket when connected, fallback demo tabs)
const sp = $("#strip");
let browserConnected = false;
let browserLabel = "Chrome";

const mkTab = (t: TabItem) =>
  t.previewDataUrl
    ? `<div class="mk" style="--c:${t.color}"><img class="mk-img" src="${t.previewDataUrl}" alt="" /></div>`
    : `<div class="mk" style="--c:${t.color}"><i></i><i></i><i></i></div>`;

function renderTabs(): void {
  $("#th").textContent = `${browserLabel} · ${TABS.length} tab đang mở${browserConnected ? " · ●" : ""}`;
  sp.innerHTML =
    TABS.map((t, i) => {
      const fav = t.favIconUrl
        ? `<img class="tb-fav" src="${esc(t.favIconUrl)}" alt="" onerror="this.style.display='none'" />`
        : "<s></s>";
      return `<div class="tb${i === act ? " on" : ""}" data-i="${i}" draggable="true">${mkTab(t)}<div class="tt" style="--c:${t.color}">${fav}<em>${esc(t.title)}</em><u data-x="${i}" title="Đóng tab">×</u></div></div>`;
    }).join("") || '<span class="th">Không có tab nào</span>';
}

function triggerPreview(el: HTMLElement): void {
  const t = TABS[Number(el.dataset.i)];
  if (!t) return;
  if (browserConnected && t.active && t.id !== undefined && t.windowId !== undefined && !t.previewDataUrl) {
    void sendBrowserCommand({ cmd: "capture", tabId: t.id, windowId: t.windowId });
  }
  const r = el.getBoundingClientRect();
  void showTabPreview(
    {
      tabId: t.id ?? null,
      title: t.title,
      url: t.url,
      color: t.color,
      previewDataUrl: t.previewDataUrl ?? null,
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top),
    },
    S.pos
  );
}

sp.addEventListener("mouseover", (e) => {
  const t = (e.target as HTMLElement | null)?.closest<HTMLElement>(".tb");
  if (t) triggerPreview(t);
});
sp.addEventListener("mouseleave", () => void hideTabPreview());
sp.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    sp.scrollLeft += e.deltaY + e.deltaX;
    void hideTabPreview();
  },
  { passive: false }
);
sp.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  const x = target?.closest<HTMLElement>("[data-x]");
  if (x) {
    const i = Number(x.dataset.x);
    const removed = TABS[i];
    if (browserConnected && removed?.id !== undefined) {
      void sendBrowserCommand({ cmd: "close", tabId: removed.id });
    }
    TABS.splice(i, 1);
    if (act >= TABS.length) act = Math.max(0, TABS.length - 1);
    else if (i < act) act--;
    void hideTabPreview();
    renderTabs();
    return;
  }
  const t = target?.closest<HTMLElement>(".tb");
  if (t) {
    act = Number(t.dataset.i);
    const chosen = TABS[act];
    if (browserConnected && chosen?.id !== undefined) {
      void sendBrowserCommand({ cmd: "activate", tabId: chosen.id, windowId: chosen.windowId });
      // Bring the browser window itself to the foreground via Win32 (bypasses Chrome background focus lock)
      const bl = browserLabel.toLowerCase();
      const browserApp = REAL_APPS.find(
        (a) =>
          a.running &&
          (a.name.toLowerCase().includes(bl) ||
            a.path.toLowerCase().includes("chrome.exe") ||
            a.path.toLowerCase().includes("msedge.exe") ||
            a.path.toLowerCase().includes("brave.exe"))
      );
      if (browserApp?.hwnd) {
        void activateApp(browserApp.hwnd, browserApp.path, true);
      }
    }
    renderTabs();
    void hideTabPreview();
    window.setTimeout(collapseOrHideAfterSwitch, 140);
  }
});

// Now Playing (real Windows SMTC when active, fallback to demo track when idle)
let REAL_MEDIA: MediaState | null = null;

function isPlayingNow(): boolean {
  return REAL_MEDIA?.hasSession ? REAL_MEDIA.playing : play;
}

function updateProgress(): void {
  const p = document.querySelector<HTMLElement>("#pg");
  const tc = document.querySelector<HTMLElement>("#tc");
  if (!p || !tc) return;
  if (REAL_MEDIA?.hasSession) {
    const dur = Math.max(1, REAL_MEDIA.duration);
    const pos = Math.min(dur, REAL_MEDIA.position);
    p.style.width = `${(pos / dur) * 100}%`;
    tc.textContent = fmt(pos);
    return;
  }
  p.style.width = `${(tp / TR[ti].duration) * 100}%`;
  tc.textContent = fmt(tp);
}

function renderNowPlaying(): void {
  const playingNow = isPlayingNow();
  $("#np").className = `p np${playingNow ? " pl" : ""}`;
  $("#mc").classList.toggle("beat", playingNow);

  if (REAL_MEDIA?.hasSession) {
    const m = REAL_MEDIA;
    const coverHtml = m.coverDataUrl
      ? `<div class="cv" style="background:var(--ov)"><img class="cv-img" src="${m.coverDataUrl}" alt="" /><div class="eq"><i></i><i></i><i></i></div></div>`
      : `<div class="cv" style="background:linear-gradient(140deg,var(--acc),#1e293b)"><div class="eq"><i></i><i></i><i></i></div></div>`;
    const durText = m.duration > 0 ? fmt(m.duration) : "Live";
    $("#np").innerHTML =
      coverHtml +
      `<div class="inf"><div><b>${esc(m.title || "Đang phát")}</b><span>${esc(m.artist || "Windows Media")}</span></div>` +
      `<div class="ct"><button data-m="p" title="Bài trước">${ICONS.p}</button>` +
      `<button class="pp" data-m="t" title="Phát/Dừng">${m.playing ? ICONS.pause : ICONS.play}</button>` +
      `<button data-m="n" title="Bài sau">${ICONS.n}</button></div>` +
      `<div class="bar"><span id="tc">${fmt(m.position)}</span><div class="bt" id="bt"><i id="pg"></i></div><span>${durText}</span></div></div>`;
    updateProgress();
    return;
  }

  const t = TR[ti];
  $("#np").innerHTML =
    `<div class="cv" style="background:linear-gradient(140deg,${t.colors[0]},${t.colors[1]})"><div class="eq"><i></i><i></i><i></i></div></div>` +
    `<div class="inf"><div><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></div>` +
    `<div class="ct"><button data-m="p" title="Bài trước">${ICONS.p}</button>` +
    `<button class="pp" data-m="t" title="Phát/Dừng">${play ? ICONS.pause : ICONS.play}</button>` +
    `<button data-m="n" title="Bài sau">${ICONS.n}</button></div>` +
    `<div class="bar"><span id="tc">${fmt(tp)}</span><div class="bt" id="bt"><i id="pg"></i></div><span>${fmt(t.duration)}</span></div></div>`;
  updateProgress();
}

$("#np").addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  const m = target?.closest<HTMLElement>("[data-m]");
  const b = target?.closest<HTMLElement>("#bt");
  if (REAL_MEDIA?.hasSession) {
    if (m) {
      const k = m.dataset.m;
      if (k === "t") void mediaControl("toggle");
      if (k === "n") void mediaControl("next");
      if (k === "p") void mediaControl("prev");
    } else if (b && REAL_MEDIA.duration > 0) {
      const r = b.getBoundingClientRect();
      const targetSec = Math.max(0, Math.min(REAL_MEDIA.duration, Math.round(((e.clientX - r.left) / r.width) * REAL_MEDIA.duration)));
      REAL_MEDIA.position = targetSec;
      updateProgress();
      void mediaControl("seek", targetSec);
    }
    return;
  }
  if (m) {
    const k = m.dataset.m;
    if (k === "t") play = !play;
    if (k === "n") {
      ti = (ti + 1) % TR.length;
      tp = 0;
    }
    if (k === "p") {
      ti = (ti + TR.length - 1) % TR.length;
      tp = 0;
    }
    renderNowPlaying();
  } else if (b) {
    const r = b.getBoundingClientRect();
    tp = Math.max(0, Math.min(TR[ti].duration, Math.round(((e.clientX - r.left) / r.width) * TR[ti].duration)));
    updateProgress();
  }
});

// Shortcuts
let recI = -1;
const SC: ShortcutItem[] = [
  { label: "Phát / Dừng nhạc", combo: "Alt+P", action: "play" },
  { label: "Bài sau", combo: "Alt+ArrowRight", action: "next" },
  { label: "Bài trước", combo: "Alt+ArrowLeft", action: "prev" },
  { label: "Tab sau", combo: "Alt+]", action: "tnext" },
  { label: "Tab trước", combo: "Alt+[", action: "tprev" },
  { label: "Thu gọn dock", combo: "Alt+C", action: "col" },
  { label: "Đổi cảnh", combo: "Alt+S", action: "scene" },
  { label: "Tắt / bật tiếng", combo: "Alt+M", action: "mute" },
  { label: "Mở lịch", combo: "Alt+L", action: "cal" },
  { label: "Tìm nhanh (Spotlight)", combo: "Alt+Space", action: "launcher" },
];

const dispKey = (k: string) => k.replace("ArrowRight", "→").replace("ArrowLeft", "←");

function renderShortcuts(): void {
  const visible = SC.map((s, idx) => ({ s, idx })).filter(({ s }) => !s.hidden);
  $("#sc").innerHTML =
    '<div class="sh"><span class="th">Phím tắt & Macro · bấm tên để chạy, bấm phím để cài</span><button class="sb" data-add="1">+ Quản lý / Macro</button></div>' +
    '<div class="sg">' +
    visible
      .map(
        ({ s, idx }) =>
          `<div class="ch${recI === idx ? " rec" : ""}" data-i="${idx}">` +
          `<em>${s.macroType ? "⚡ " : ""}${esc(s.label)}</em>` +
          `<div class="ch-r"><span class="kb" data-rec="${idx}" title="Bấm để đổi phím tắt">${recI === idx ? "Nhấn phím…" : esc(dispKey(s.combo))}</span><u class="ch-del" data-del="${idx}" title="Xóa">×</u></div>` +
          `</div>`
      )
      .join("") +
    "</div>";
  void safeEmit("shortcuts:sync", SC);
}

function runShortcutItem(item: ShortcutItem): void {
  if (item.macroType && item.macroValue) {
    void executeMacro(item.macroType, item.macroValue);
    notify("⚡ Đã chạy Macro", item.label);
    return;
  }
  if (item.action && ACTIONS[item.action]) {
    ACTIONS[item.action]();
  }
}

$("#sc").addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  const del = target?.closest<HTMLElement>("[data-del]");
  if (del) {
    const idx = Number(del.dataset.del);
    SC.splice(idx, 1);
    if (recI === idx) recI = -1;
    renderShortcuts();
    pushHotkeysToOS();
    schedulePersistState();
    return;
  }
  const add = target?.closest<HTMLElement>("[data-add]");
  if (add) {
    void broadcastSettings(S);
    void safeEmit("shortcuts:sync", SC);
    void toggleSettingsWindow(true).then(() => safeEmit("settings:focus-shortcuts"));
    return;
  }
  const rec = target?.closest<HTMLElement>("[data-rec]");
  if (rec) {
    recI = Number(rec.dataset.rec);
    renderShortcuts();
    return;
  }
  const c = target?.closest<HTMLElement>(".ch");
  if (!c) return;
  const item = SC[Number(c.dataset.i)];
  if (!item) return;
  if (item.macroType && item.macroValue) {
    runShortcutItem(item);
  } else if (item.action && ACTIONS[item.action]) {
    runShortcutItem(item);
  } else {
    recI = Number(c.dataset.i);
    renderShortcuts();
  }
});

function formatCombo(e: KeyboardEvent): string {
  if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return "";
  const p: string[] = [];
  if (e.ctrlKey) p.push("Ctrl");
  if (e.altKey) p.push("Alt");
  if (e.shiftKey) p.push("Shift");
  if (e.metaKey) p.push("Cmd");
  p.push(
    e.code === "Space"
      ? "Space"
      : /^(Digit|Key)/.test(e.code)
        ? e.code.slice(-1)
        : e.key.length === 1
          ? e.key.toUpperCase()
          : e.key
  );
  return p.join("+");
}

// Character / Dynamic media (#mc)
const CHAR_SVG = `<svg class="cr" viewBox="0 0 120 150"><g class="chb"><g class="bz"><path d="M26 150Q26 106 60 102Q94 106 94 150Z" fill="#46567d"/><path d="M48 103L60 120L72 103Z" fill="#e9edf7"/><g id="hd"><path d="M24 64Q24 16 60 16Q96 16 96 64L98 100Q84 88 60 88Q36 88 22 100Z" fill="#2d2a4a"/><ellipse cx="60" cy="64" rx="31" ry="29" fill="#ffe3d1"/><path d="M28 62Q32 22 62 24Q90 24 92 62Q80 42 60 46Q42 42 28 62Z" fill="#2d2a4a"/><path d="M25 64Q25 12 60 12Q95 12 95 64" fill="none" stroke="var(--acc)" stroke-width="5"/><rect x="18" y="54" width="13" height="24" rx="6" fill="var(--acc)"/><rect x="89" y="54" width="13" height="24" rx="6" fill="var(--acc)"/><g class="eye"><ellipse cx="47" cy="67" rx="6" ry="7" fill="#fff"/><g class="pp"><circle cx="47" cy="68" r="4" fill="#1f2a44"/><circle cx="48.5" cy="66" r="1.3" fill="#fff"/></g></g><g class="eye"><ellipse cx="73" cy="67" rx="6" ry="7" fill="#fff"/><g class="pp"><circle cx="73" cy="68" r="4" fill="#1f2a44"/><circle cx="74.5" cy="66" r="1.3" fill="#fff"/></g></g><ellipse cx="40" cy="78" rx="5" ry="3" fill="#ff9aa2" opacity=".55"/><ellipse cx="80" cy="78" rx="5" ry="3" fill="#ff9aa2" opacity=".55"/><path id="mth" d="M54 79Q60 84 66 79" fill="none" stroke="#c0545a" stroke-width="2" stroke-linecap="round"/></g></g></g></svg>`;

const MF: {
  video: string | null;
  img: string | null;
  videoFile: string | null;
  imgFile: string | null;
  yt: string | null;
  live2dUrl: string | null;
  live2dFile: string | null;
} = { video: null, img: null, videoFile: null, imgFile: null, yt: null, live2dUrl: null, live2dFile: null };
let mm: "char" | "video" | "img" | "yt" | "live2d" = "char";
let ytManualInput = false;
let sayT: number | undefined;
let live2dInst: Live2DInstance | null = null;

function destroyLive2D(): void {
  if (live2dInst) {
    live2dInst.destroy();
    live2dInst = null;
  }
}

function extractYtId(url: string): string | null {
  return (url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/) || [])[1] ?? null;
}

function detectPlayingYouTubeId(): string | null {
  // Prefer tab matching currently playing SMTC title, then active YT tab, then any open YT video tab
  const ytTabs = TABS.map((t) => ({ tab: t, id: extractYtId(t.url) })).filter((x) => x.id);
  if (!ytTabs.length) return null;
  if (REAL_MEDIA?.hasSession && REAL_MEDIA.title) {
    const mediaTitle = REAL_MEDIA.title.toLowerCase();
    const matched = ytTabs.find((x) => x.tab.title.toLowerCase().includes(mediaTitle.slice(0, 18)));
    if (matched) return matched.id;
  }
  const activeYt = ytTabs.find((x) => x.tab.active);
  return (activeYt || ytTabs[0]).id;
}

function renderMc(): void {
  destroyLive2D();
  const m = $("#mc");
  const modes: Array<[typeof mm, string, string]> = [
    ["char", "🧍", "Nhân vật"],
    ["video", "🎞️", "Video nền"],
    ["img", "🖼️", "Ảnh nền"],
  ];
  const autoYtId = mm === "yt" && !ytManualInput ? MF.yt || detectPlayingYouTubeId() : MF.yt;
  const hasLive2D = Boolean(MF.live2dFile || MF.live2dUrl);
  const canChange =
    (mm === "video" && Boolean(MF.video)) ||
    (mm === "img" && Boolean(MF.img)) ||
    (mm === "yt" && Boolean(autoYtId) && !ytManualInput) ||
    (mm === "live2d" && hasLive2D);
  const md =
    '<div class="md">' +
    (canChange
      ? `<button data-mchg="1" title="${mm === "yt" ? "Nhập link YouTube khác" : "Đổi model / file khác"}">${mm === "yt" ? "＋" : "🔄"}</button>`
      : "") +
    modes.map((b) => `<button class="${mm === b[0] ? "on" : ""}" data-mm="${b[0]}" title="${b[2]}">${b[1]}</button>`).join("") +
    `<button class="${mm === "yt" ? "on" : ""}" data-mm="yt" title="YouTube">▶</button>` +
    `<button class="${mm === "live2d" ? "on" : ""}" data-mm="live2d" title="Live2D Offline">✨</button></div>`;

  let c: string;
  if (mm === "char") {
    c = `<div class="bg"></div>${CHAR_SVG}<div class="bub" id="bub"></div>`;
  } else if (mm === "live2d") {
    if (MF.live2dFile || (MF.live2dUrl && /\.json(\?|$)/i.test(MF.live2dUrl))) {
      c = '<div class="bg"></div><div class="ph l2-loading" style="background:transparent"><span>⏳ Đang nạp Live2D…</span></div>';
    } else if (MF.live2dUrl) {
      c = `<iframe src="${esc(MF.live2dUrl)}" allow="autoplay"></iframe>`;
    } else {
      c =
        '<div class="ph"><div class="yb">' +
        '<button id="l2f">📁 Chọn thư mục Live2D</button>' +
        '<input id="l2u" placeholder="Hoặc dán URL .model3.json">' +
        '<button id="l2g">Nạp URL</button>' +
        "</div></div>";
    }
  } else if (mm === "yt") {
    c =
      autoYtId && !ytManualInput
        ? `<iframe src="https://www.youtube-nocookie.com/embed/${autoYtId}?autoplay=1&mute=1&loop=1&playlist=${autoYtId}&controls=0&modestbranding=1" allow="autoplay; encrypted-media" referrerpolicy="strict-origin-when-cross-origin"></iframe>`
        : '<div class="ph yt"><div class="yb"><input id="yu" placeholder="Dán link YouTube"><button id="yg">Phát</button></div></div>';
  } else if (MF[mm]) {
    c =
      mm === "video"
        ? `<video src="${MF.video}" autoplay loop muted playsinline></video>`
        : `<img class="mi" src="${MF.img}" alt="" />`;
  } else {
    c = `<div class="ph"><span>${mm === "video" ? "Bấm để chọn video (mp4, webm)" : "Bấm để chọn ảnh nền"}</span></div>`;
  }
  m.innerHTML = c + md;
  m.classList.toggle("wide", mm !== "char" && mm !== "live2d");
  m.classList.toggle("beat", isPlayingNow());

  if (mm === "live2d") {
    const modelSrc = MF.live2dFile
      ? mediaPathUrl(MF.live2dFile)
      : MF.live2dUrl && /\.json(\?|$)/i.test(MF.live2dUrl)
        ? MF.live2dUrl
        : null;
    if (modelSrc) {
      void mountLive2D(m, modelSrc)
        .then((inst) => {
          if (mm === "live2d") {
            live2dInst = inst;
          } else {
            inst.destroy();
          }
        })
        .catch((err) => {
          notify("⚠️ Lỗi nạp Live2D", String(err?.message || err));
        });
    }
  }
}

function say(t: string, mood: "happy" | "wow"): void {
  const s = document.querySelector<SVGSVGElement>("#mc svg.cr");
  const b = document.querySelector<HTMLElement>("#bub");
  const mo = document.querySelector<SVGPathElement>("#mth");
  if (!s || !b || !mo) return;
  b.textContent = t;
  b.classList.add("s");
  const chb = s.querySelector<SVGGElement>(".chb");
  if (chb) {
    chb.classList.remove("hop");
    void chb.getBoundingClientRect();
    chb.classList.add("hop");
  }
  if (mood === "happy") {
    s.classList.add("happy");
    mo.setAttribute("d", "M51 77Q60 91 69 77Z");
    mo.setAttribute("fill", "#c0545a");
  } else {
    mo.setAttribute("d", "M57 79a3 3.5 0 1 0 6 0a3 3.5 0 1 0 -6 0");
    mo.setAttribute("fill", "#c0545a");
  }
  clearTimeout(sayT);
  sayT = window.setTimeout(() => {
    b.classList.remove("s");
    s.classList.remove("happy");
    mo.setAttribute("d", "M54 79Q60 84 66 79");
    mo.setAttribute("fill", "none");
  }, 1600);
}

function pickLocalMedia(): void {
  const kind = mm === "video" ? "video" : "img";
  const i = document.createElement("input");
  i.type = "file";
  i.accept = kind === "video" ? "video/*" : "image/*";
  i.onchange = async () => {
    const f = i.files?.[0];
    if (!f) return;
    if (useRealApps) {
      try {
        const buf = await f.arrayBuffer();
        const ext = (f.name.split(".").pop() || (kind === "video" ? "mp4" : "png")).toLowerCase();
        const savedName = await saveMediaFile(kind, ext, Array.from(new Uint8Array(buf)));
        if (savedName) {
          const url = mediaProtocolUrl(savedName);
          if (kind === "video") {
            MF.videoFile = savedName;
            MF.video = url;
          } else {
            MF.imgFile = savedName;
            MF.img = url;
          }
          renderMc();
          schedulePersistState();
          notify("💾 Đã lưu nền", `Đã lưu ${f.name} cho lần mở sau`);
          return;
        }
      } catch (err) {
        console.warn("saveMediaFile failed, falling back to objectURL", err);
      }
    }
    MF[kind] = URL.createObjectURL(f);
    renderMc();
  };
  i.click();
}

$("#mc").addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target || target.id === "yu" || target.id === "l2u") return;
  if (target.id === "l2f") {
    isPickingDialog = true;
    void importLive2dFolder()
      .then((rel) => {
        if (rel) {
          MF.live2dFile = rel;
          MF.live2dUrl = null;
          renderMc();
          schedulePersistState();
          notify("✨ Đã nạp Live2D", "Model Live2D offline đã sẵn sàng");
        }
      })
      .finally(() => {
        justRestoredUntil = Date.now() + 1500;
        isPickingDialog = false;
      });
    return;
  }
  if (target.id === "l2g") {
    const val = document.querySelector<HTMLInputElement>("#l2u")?.value.trim() || "";
    if (/^https?:\/\//i.test(val)) {
      MF.live2dUrl = val;
      MF.live2dFile = null;
      renderMc();
      schedulePersistState();
    } else {
      notify("Live2D", "Vui lòng nhập URL hợp lệ (https://...)");
    }
    return;
  }
  if (target.closest("[data-mchg]")) {
    if (mm === "yt") {
      ytManualInput = true;
      MF.yt = null;
      renderMc();
      schedulePersistState();
    } else if (mm === "live2d") {
      MF.live2dUrl = null;
      MF.live2dFile = null;
      renderMc();
      schedulePersistState();
    } else if (mm === "video" || mm === "img") {
      pickLocalMedia();
    }
    return;
  }
  if (target.id === "yg") {
    const inp = document.querySelector<HTMLInputElement>("#yu");
    const m = extractYtId(inp?.value || "");
    if (m) {
      ytManualInput = false;
      MF.yt = m;
      renderMc();
      schedulePersistState();
    } else {
      notify("YouTube", "Link chưa đúng");
    }
    return;
  }
  const b = target.closest<HTMLElement>("[data-mm]");
  if (b?.dataset.mm) {
    mm = b.dataset.mm as typeof mm;
    if (mm === "yt") ytManualInput = false;
    renderMc();
    schedulePersistState();
    return;
  }
  if (mm === "live2d" && live2dInst) {
    live2dInst.tap(e.clientX, e.clientY);
    return;
  }
  if (mm !== "char") {
    if ((mm === "video" || mm === "img") && !MF[mm]) pickLocalMedia();
    return;
  }
  const h = target.closest("#hd");
  if (h) say("Hihi, xoa đầu mình à?", "happy");
  else say("Á! Nhột quá!", "wow");
});

// Row 3 Widgets: System, Weather, Volume/Brightness, Clipboard, Scenes
const SY: { cpu: number; ram: number; gpu: number | null; tmp: number | null } = {
  cpu: 23,
  ram: 58,
  gpu: null,
  tmp: null,
};
let hasRealSysinfo = false;
const VOL = { v: 65, m: false };
let BR = 100;
const CLIP: ClipItem[] = [
  { t: "php artisan migrate:fresh --seed", pin: true },
  { t: "https://claude.ai/new", pin: false },
  { t: "npm run dev", pin: false },
];
const SCN: SceneItem[] = INITIAL_SCENES.map((s) => ({ ...s, cfg: { ...s.cfg }, apps: [...s.apps] }));
let sci = -1;
let wk = "";

let wxHtml =
  '<div class="p wd" id="wx-box" data-pid="wwx"><div class="th">Thời tiết · TP. Hồ Chí Minh</div><div class="wr"><div class="wi">⛅</div><div class="wm"><b>31°</b><span>Ít mây · cảm giác 36°</span><span>Độ ẩm 74% · gió 12 km/h</span></div></div><div class="wh2"><span>15h 🌤 32°</span><span>18h 🌦 29°</span><span>21h 🌙 27°</span></div></div>';

function wmoToInfo(code: number): [string, string] {
  if (code === 0) return ["☀️", "Trời quang"];
  if (code <= 2) return ["🌤", "Ít mây"];
  if (code === 3) return ["☁️", "Nhiều mây"];
  if (code <= 48) return ["🌫️", "Sương mù"];
  if (code <= 67) return ["🌦", "Có mưa"];
  if (code <= 82) return ["🌧️", "Mưa rào"];
  return ["⛈️", "Dông bão"];
}

async function fetchRealWeather(): Promise<void> {
  const cacheKey = "antisky_wx_v1";
  try {
    const cachedRaw = localStorage.getItem(cacheKey);
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw) as { ts: number; html: string };
      if (Date.now() - cached.ts < 15 * 60_000) {
        wxHtml = cached.html;
        const box = document.querySelector("#wx-box");
        if (box) box.outerHTML = wxHtml;
        return;
      }
    }
    const url =
      "https://api.open-meteo.com/v1/forecast?latitude=10.8231&longitude=106.6297&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&hourly=temperature_2m,weather_code&timezone=Asia%2FHo_Chi_Minh&forecast_days=1";
    const res = await fetch(url);
    if (!res.ok) return;
    const data = await res.json();
    const cur = data.current;
    const [ico, desc] = wmoToInfo(cur.weather_code ?? 1);
    const nowH = new Date().getHours();
    const slots = [nowH + 3, nowH + 6, nowH + 9].map((h) => {
      const idx = Math.min(23, h);
      const t = Math.round(data.hourly.temperature_2m[idx] ?? cur.temperature_2m);
      const [si] = wmoToInfo(data.hourly.weather_code[idx] ?? 1);
      return `<span>${idx}h ${si} ${t}°</span>`;
    });
    wxHtml =
      `<div class="p wd" id="wx-box" data-pid="wwx"><div class="th">Thời tiết · TP. Hồ Chí Minh</div>` +
      `<div class="wr"><div class="wi">${ico}</div><div class="wm"><b>${Math.round(cur.temperature_2m)}°</b>` +
      `<span>${desc} · cảm giác ${Math.round(cur.apparent_temperature)}°</span>` +
      `<span>Độ ẩm ${Math.round(cur.relative_humidity_2m)}% · gió ${Math.round(cur.wind_speed_10m)} km/h</span></div></div>` +
      `<div class="wh2">${slots.join("")}</div></div>`;
    localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), html: wxHtml }));
    const box = document.querySelector("#wx-box");
    if (box) box.outerHTML = wxHtml;
  } catch {
    // Keep fallback weather quietly when offline
  }
}

function renderSysStats(): void {
  if (!document.querySelector("#s-cpu")) return;
  const rows: Array<[string, number | null, string]> = [
    ["cpu", SY.cpu, "%"],
    ["ram", SY.ram, "%"],
    ["gpu", SY.gpu, "%"],
    ["tmp", SY.tmp, "°C"],
  ];
  rows.forEach(([k, val, unit]) => {
    const txt = document.querySelector<HTMLElement>(`#s-${k}`);
    const bar = document.querySelector<HTMLElement>(`#b-${k}`);
    if (!txt || !bar) return;
    if (val === null) {
      txt.textContent = "–";
      bar.style.width = "0%";
    } else {
      const v = Math.round(val);
      txt.textContent = `${v}${unit}`;
      bar.style.width = `${Math.min(100, v)}%`;
    }
  });
}

function wtick(): void {
  if (hasRealSysinfo || useRealApps) {
    renderSysStats();
    return;
  }
  if (!document.querySelector("#s-cpu")) return;
  const w = (v: number, lo: number, hi: number, s: number) => Math.max(lo, Math.min(hi, v + (Math.random() - 0.5) * s));
  SY.cpu = w(SY.cpu, 4, 96, 14);
  SY.ram = w(SY.ram, 40, 88, 3);
  SY.gpu = w(SY.gpu ?? 12, 2, 90, 10);
  SY.tmp = w(SY.tmp ?? 54, 40, 82, 2);
  renderSysStats();
}

function volUi(): void {
  const i = document.querySelector<HTMLElement>("#vm");
  const vv = document.querySelector<HTMLElement>("#vv");
  const vr = document.querySelector<HTMLInputElement>("#vr");
  if (!i || !vv || !vr) return;
  i.textContent = VOL.m || !VOL.v ? "🔇" : VOL.v < 35 ? "🔈" : "🔊";
  vv.textContent = VOL.m ? "tắt" : String(VOL.v);
  vr.value = String(VOL.v);
}

function drawClip(): void {
  const el = document.querySelector<HTMLElement>("#cl");
  const cn = document.querySelector<HTMLElement>("#cn");
  if (!el || !cn) return;
  cn.textContent = String(CLIP.length);
  const sorted = CLIP.slice().sort((a, b) => Number(b.pin) - Number(a.pin));
  el.innerHTML =
    sorted
      .map((c) => {
        const i = CLIP.indexOf(c);
        return `<div class="cp"><button data-pn="${i}" class="${c.pin ? "on" : ""}" title="Ghim">📌</button><span data-cc="${i}" title="Bấm để sao chép">${esc(c.t)}</span><u data-cx="${i}">×</u></div>`;
      })
      .join("") || '<div class="em">Chưa có mục nào. Bôi đen chữ rồi Ctrl+C.</div>';
}

function addClip(t: string): void {
  const i = CLIP.findIndex((c) => c.t === t);
  if (i >= 0) CLIP.splice(i, 1);
  CLIP.unshift({ t, pin: false });
  if (CLIP.length > 20) CLIP.length = 20;
  drawClip();
}

function drawScenes(): void {
  const el = document.querySelector<HTMLElement>("#sn");
  if (el) {
    el.innerHTML =
      SCN.map((s, i) => `<button class="sch${sci === i ? " on" : ""}" data-sn="${i}">${s.i} ${esc(s.n)}</button>`).join("") +
      '<button class="sch" data-sv="1">+ Lưu</button>';
  }
  void safeEmit("scenes:sync", { scenes: SCN, active: sci });
}

function drawWidgets(): void {
  const k = [S.wsys, S.wwx, S.wvol, S.wclip, S.wscn].join();
  if (k === wk) return;
  wk = k;
  let h = "";
  if (S.wscn) h += '<div class="p wd" data-pid="wscn"><div class="th">Cảnh</div><div class="sn" id="sn"></div></div>';
  if (S.wsys) {
    h +=
      '<div class="p wd" data-pid="wsys"><div class="th">Hệ thống</div><div class="sy">' +
      [
        ["cpu", "CPU"],
        ["ram", "RAM"],
        ["gpu", "GPU"],
        ["tmp", "Nhiệt độ"],
      ]
        .map((a) => `<div class="si"><span>${a[1]}</span><b id="s-${a[0]}">–</b><i><s id="b-${a[0]}"></s></i></div>`)
        .join("") +
      "</div></div>";
  }
  if (S.wwx) h += wxHtml;
  if (S.wvol) {
    h += `<div class="p wd" data-pid="wvol"><div class="th">Âm lượng và độ sáng</div><div class="sl"><button id="vm" data-v="mute"></button><input type="range" id="vr" min="0" max="100" value="${VOL.v}"><b id="vv"></b></div><div class="sl"><span>☀️</span><input type="range" id="br" min="20" max="100" value="${BR}"><b id="bv">${BR}</b></div></div>`;
  }
  if (S.wclip) {
    h += '<div class="p wd" data-pid="wclip"><div class="th">Clipboard · <span id="cn"></span> mục</div><div class="cl" id="cl"></div></div>';
  }
  $("#r3").innerHTML = h;
  volUi();
  drawClip();
  drawScenes();
  wtick();
  applyCustomLayout(dock, S);
  refreshResizeHandles(dock, editMode);
  scheduleGeometrySync();
}

function applyScene(i: number): void {
  const s = SCN[i];
  if (!s) return;
  sci = i;
  Object.assign(S, s.cfg, { col: false });
  APPS.forEach((a) => {
    a.running = s.apps.includes(a.name);
  });
  renderApps();
  applySettings();
  drawScenes();
  notify(`${s.i} Cảnh: ${s.n}`, "Đã áp dụng bố cục, theme và mở app của cảnh");

  // Launch any assigned scene apps that aren't currently running on Windows
  if (useRealApps && s.apps.length) {
    void listInstalledApps().then((installed) => {
      if (!installed) return;
      s.apps.forEach((wanted) => {
        const wl = wanted.toLowerCase();
        const alreadyRunning = REAL_APPS.some((r) => r.running && r.name.toLowerCase().includes(wl));
        if (alreadyRunning) return;
        const match = installed.find((a) => a.name.toLowerCase().includes(wl));
        if (match) {
          void activateApp(null, match.path);
        }
      });
    });
  }
}

function saveScene(): void {
  const cfg: Partial<DockSettings> = {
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
  };
  SCN.push({
    n: `Cảnh ${SCN.length + 1}`,
    i: "⭐",
    cfg,
    apps: APPS.filter((a) => a.running).map((a) => a.name),
  });
  sci = SCN.length - 1;
  drawScenes();
  notify("⭐ Đã lưu cảnh", SCN[sci].n);
}

$("#r3").addEventListener("click", (e) => {
  const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("button,span,u");
  const d = target?.dataset;
  if (!d) return;
  if (d.pn !== undefined) {
    CLIP[Number(d.pn)].pin = !CLIP[Number(d.pn)].pin;
    drawClip();
    schedulePersistState();
  } else if (d.cx !== undefined) {
    CLIP.splice(Number(d.cx), 1);
    drawClip();
    schedulePersistState();
  } else if (d.cc !== undefined) {
    const t = CLIP[Number(d.cc)].t;
    if (useRealApps) {
      void setClipboardText(t);
    } else {
      navigator.clipboard?.writeText(t).catch(() => {});
    }
    notify("📋 Đã sao chép", t.length > 46 ? `${t.slice(0, 46)}…` : t);
  } else if (d.sn !== undefined) {
    applyScene(Number(d.sn));
  } else if (d.sv) {
    saveScene();
  } else if (d.v === "mute") {
    if (useRealApps) {
      void toggleMute().then((st) => {
        if (st) {
          VOL.v = st.volume;
          VOL.m = st.muted;
          volUi();
        }
      });
    } else {
      VOL.m = !VOL.m;
      volUi();
    }
  }
});

let volDebounce = 0;
let brDebounce = 0;
$("#r3").addEventListener("input", (e) => {
  const target = e.target as HTMLInputElement;
  if (target.id === "vr") {
    VOL.v = Number(target.value);
    VOL.m = false;
    volUi();
    if (useRealApps) {
      clearTimeout(volDebounce);
      volDebounce = window.setTimeout(() => {
        void setMasterVolume(VOL.v);
      }, 45);
    }
  }
  if (target.id === "br") {
    BR = Number(target.value);
    const bv = document.querySelector<HTMLElement>("#bv");
    if (bv) bv.textContent = String(BR);
    if (useRealApps) {
      clearTimeout(brDebounce);
      brDebounce = window.setTimeout(() => {
        void setBrightness(BR);
      }, 80);
    }
  }
});

document.addEventListener("copy", () => {
  const t = String(getSelection()).trim();
  if (t) addClip(t);
});

// Dock settings & dynamic native geometry
const shell = $("#shell");
const dock = $("#dock");
const editBar = $("#edit-bar");
let editMode = false;
let geoTimer = 0;
let lastDockHeight = 260;

function setEditMode(on: boolean): void {
  editMode = on;
  dock.classList.toggle("edit-mode", on);
  editBar.classList.toggle("s", on);
  $("#cbe")?.classList.toggle("on", on);
  refreshResizeHandles(dock, on);
  if (on) {
    clearTimeout(idleTimer);
    hideAppTip();
    hideAppCtx();
  } else {
    armAutoCollapse();
  }
  scheduleGeometrySync();
}

function resetCustomLayout(): void {
  S.mcSide = "left";
  S.panelSizes = {};
  S.panelOrder = {
    r1: [...DEFAULT_PANEL_ORDER.r1],
    r2: [...DEFAULT_PANEL_ORDER.r2],
    r3: [...DEFAULT_PANEL_ORDER.r3],
  };
  applyCustomLayout(dock, S);
  scheduleGeometrySync();
  schedulePersistState();
  notify("↺ Đã đặt lại bố cục", "Tất cả vị trí và kích thước đã về mặc định");
}

editBar.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-ed]");
  if (!btn) return;
  const act = btn.dataset.ed;
  if (act === "done") setEditMode(false);
  else if (act === "reset") resetCustomLayout();
  else if (act === "flip") {
    S.mcSide = S.mcSide === "right" ? "left" : "right";
    applyCustomLayout(dock, S);
    schedulePersistState();
  }
});

function getDockHeight(): number {
  const rect = dock.getBoundingClientRect();
  const trueH = Math.max(Math.ceil(rect.height), dock.scrollHeight, dock.offsetHeight);
  const editH = editMode ? Math.ceil(editBar.offsetHeight) + 10 : 0;
  const pad = S.pinnedBar ? 4 : 28;
  return Math.max(76, trueH + editH + pad + ctxExtraHeight);
}

function syncWindowSizeNow(): void {
  const h = getDockHeight();
  lastDockHeight = h;
  const isMini = !S.pinnedBar && (S.col || S.layout === "mini");
  const measuredW = Math.ceil(Math.max(dock.offsetWidth, dock.scrollWidth)) + 34;
  const w = isMini ? Math.max(460, measuredW) : undefined;
  void syncDockGeometry(h, S.pos, isMini, w, S.monitorIndex, S.widthMode, S.pinnedBar);
}

function scheduleGeometrySync(): void {
  clearTimeout(geoTimer);
  geoTimer = window.setTimeout(syncWindowSizeNow, 24);
}

new ResizeObserver(scheduleGeometrySync).observe(dock);

function playDockReveal(): void {
  dock.classList.remove("dock-leave", "dock-enter", "dock-hidden-pre");
  void dock.offsetWidth;
  dock.classList.add("dock-enter");
  window.setTimeout(() => {
    dock.classList.remove("dock-enter", "dock-hidden-pre");
  }, 460);
}

function hideDockSmoothly(): void {
  dock.classList.remove("dock-enter", "dock-hidden-pre");
  dock.classList.add("dock-leave");
  window.setTimeout(() => {
    dock.classList.remove("dock-leave", "dock-hidden-pre");
    S.off = true;
    lastOffState = true;
    lastReplaceState = false;
    void setDockOff(true, S.pos, S.monitorIndex);
    void broadcastSettings(S);
  }, 230);
}

let lastOffState = false;
let lastHideTbOnly = false;
let lastReplaceState = false;
let lastPinnedState = false;
let lastWidthMode = "compact";
let lastThemeSent = "";
let lastFsAuto = true;

function applySettings(fromRemote = false, reveal = false): void {
  const l = S.col && !S.pinnedBar ? "mini" : S.layout;
  const keepPre = dock.classList.contains("dock-hidden-pre");
  shell.classList.toggle("pinned", Boolean(S.pinnedBar));
  dock.className =
    `dock l-${l}` +
    `${S.pinnedBar ? " pinned" : ""}` +
    `${editMode ? " edit-mode" : ""}` +
    `${S.mcSide === "right" ? " mc-right" : ""}` +
    `${S.sc ? "" : " no-sc"}` +
    `${S.np ? "" : " no-np"}` +
    `${S.mc ? "" : " no-mc"}` +
    `${S.showTabs ? "" : " no-tabs"}` +
    `${S.showClock ? "" : " no-clk"}` +
    `${keepPre ? " dock-hidden-pre" : ""}`;
  dock.style.setProperty("--s", `${S.size}px`);
  dock.style.setProperty("--mc-w", `${S.mcWidth || 220}px`);
  dock.style.setProperty("--np-w", `${S.npWidth || 280}px`);
  applyThemeTokens(S);
  applyCustomLayout(dock, S);
  refreshResizeHandles(dock, editMode);

  const cbc = $("#cbc");
  cbc.innerHTML = S.col ? ICONS.max : ICONS.min;
  cbc.title = S.col ? "Mở rộng" : "Thu gọn";

  scheduleMag(null);
  void hideTabPreview();
  drawWidgets();
  scheduleGeometrySync();

  if (S.th !== lastThemeSent) {
    lastThemeSent = S.th;
    void applyBlurEffect(true, S.th);
  }
  if (S.off !== lastOffState) {
    lastOffState = S.off;
    void setDockOff(S.off, S.pos, S.monitorIndex);
  }
  if (S.autoHideFullscreen !== lastFsAuto) {
    lastFsAuto = S.autoHideFullscreen;
    void setFullscreenAutoHide(S.autoHideFullscreen);
  }
  if (S.hideTaskbarOnly !== lastHideTbOnly) {
    lastHideTbOnly = S.hideTaskbarOnly;
    void setHideTaskbarOnly(S.hideTaskbarOnly);
  }
  const wantReplace = (S.replaceTaskbar || S.pinnedBar) && !S.off;
  if (wantReplace !== lastReplaceState) {
    lastReplaceState = wantReplace;
    void setReplaceTaskbar(wantReplace, S.pos, getDockHeight(), S.monitorIndex);
  }
  if (S.pinnedBar !== lastPinnedState || S.widthMode !== lastWidthMode) {
    lastPinnedState = S.pinnedBar;
    lastWidthMode = S.widthMode;
    window.setTimeout(syncWindowSizeNow, 90);
    window.setTimeout(syncWindowSizeNow, 220);
  }

  if (reveal && !S.off) {
    playDockReveal();
  }

  if (!fromRemote) {
    void broadcastSettings(S);
  }
  if (mm === "live2d" && live2dInst && !S.off && !S.col && S.layout !== "mini") {
    window.setTimeout(() => live2dInst?.refresh(), 120);
  }
  schedulePersistState();
}

// Auto collapse (supports "off" | "mini" | "line")
let idleTimer = 0;
let wasAutoCollapsed = false;
let isPickingDialog = false;

function armAutoCollapse(): void {
  clearTimeout(idleTimer);
  if (S.pinnedBar || editMode || isPickingDialog) return;
  const mode = S.autoHideMode || (S.auto ? "mini" : "off");
  if (mode === "off" || S.off) return;
  const delayMs = Math.max(2000, (S.autoHideDelay || 6) * 1000);
  if (mode === "mini" && !S.col) {
    idleTimer = window.setTimeout(() => {
      wasAutoCollapsed = true;
      S.col = true;
      applySettings();
    }, delayMs);
  } else if (mode === "line") {
    idleTimer = window.setTimeout(() => {
      if (!S.off) hideDockSmoothly();
    }, delayMs);
  }
}

dock.addEventListener("mouseenter", () => {
  clearTimeout(idleTimer);
  if (S.col && (S.autoHideMode === "mini" || wasAutoCollapsed)) {
    wasAutoCollapsed = false;
    S.col = false;
    applySettings();
  }
});
dock.addEventListener("mouseleave", armAutoCollapse);

let justRestoredUntil = 0;

function collapseOrHideAfterSwitch(): void {
  if (!S.autoHideOnSwitch || S.off || S.pinnedBar || editMode || isPickingDialog) return;
  if (S.autoHideMode === "off") return;
  if (Date.now() < justRestoredUntil) return;
  if (S.autoHideMode === "line") {
    hideDockSmoothly();
  } else if (S.autoHideMode === "mini" && !S.col && S.layout !== "mini") {
    wasAutoCollapsed = true;
    S.col = true;
    applySettings();
  }
}

// Debounced persistent state saving to %APPDATA%\antiSky_dock\state.json
let isHydrating = false;
let hasHydrated = false;
let persistTimer = 0;

function persistStateNow(): void {
  if (!useRealApps || isHydrating || !hasHydrated) return;
  clearTimeout(persistTimer);
  void saveAppState({
    settings: { ...S, off: false, col: false },
    calendar: CAL,
    mediaFrame: {
      mode: mm,
      videoFile: MF.videoFile,
      imgFile: MF.imgFile,
      yt: MF.yt,
      live2dUrl: MF.live2dUrl,
      live2dFile: MF.live2dFile,
    },
    shortcuts: SC,
    scenes: SCN,
    activeScene: sci,
    clips: CLIP.slice(0, 20),
  });
}

function schedulePersistState(): void {
  if (!useRealApps || isHydrating || !hasHydrated) return;
  clearTimeout(persistTimer);
  persistTimer = window.setTimeout(persistStateNow, 180);
}

// Mouse tracking for character eyes & Live2D focus (rAF throttled)
let moveRaf = 0;
let lastMouse = { x: 0, y: 0 };
document.addEventListener("mousemove", (e) => {
  if (mm !== "char" && mm !== "live2d") return;
  lastMouse = { x: e.clientX, y: e.clientY };
  if (moveRaf) return;
  moveRaf = requestAnimationFrame(() => {
    moveRaf = 0;
    if (mm === "live2d" && live2dInst) {
      live2dInst.lookAt(lastMouse.x, lastMouse.y);
      return;
    }
    const hd = document.querySelector<SVGGElement>("#hd");
    if (hd) {
      const r = $("#mc").getBoundingClientRect();
      const dx = Math.max(-1, Math.min(1, (lastMouse.x - r.left - r.width / 2) / 400));
      const dy = Math.max(-1, Math.min(1, (lastMouse.y - r.top - r.height * 0.4) / 250));
      document.querySelectorAll<SVGGElement>("#mc .pp").forEach((p) => {
        p.style.transform = `translate(${dx * 2.6}px,${dy * 2.2}px)`;
      });
      hd.style.transform = `translate(${dx * 2.5}px,${dy * 1.5}px) rotate(${dx * 3}deg)`;
    }
  });
});

// Control strip buttons & Clock click
dock.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-c]");
  if (!b) return;
  const c = b.dataset.c;
  if (c === "off") {
    if (editMode) setEditMode(false);
    hideDockSmoothly();
  } else if (c === "col") {
    if (editMode) setEditMode(false);
    S.col = !S.col;
    applySettings();
  } else if (c === "edit") {
    if (S.col || S.layout === "mini") {
      S.col = false;
      S.layout = "full";
      applySettings();
    }
    setEditMode(!editMode);
  } else if (c === "set") {
    void broadcastSettings(S);
    void safeEmit("scenes:sync", { scenes: SCN, active: sci });
    void toggleSettingsWindow();
  }
});

$("#clk").addEventListener("click", (e) => {
  const sysBtn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-sys]");
  if (sysBtn) {
    e.stopPropagation();
    const k = sysBtn.dataset.sys;
    if (k === "win") void openStartMenu();
    else if (k === "wifi") void openWifiSettings();
    else if (k === "lang") void switchInputLanguage();
    return;
  }
  const r = $("#clk").getBoundingClientRect();
  void safeEmit("calendar:state", CAL);
  void broadcastSettings(S);
  void toggleCalendarWindow(Math.round(r.left), S.pos);
});

function applySystemStatus(st: SystemStatus): void {
  const wifi = document.querySelector<HTMLElement>("#sys-wifi");
  const lang = document.querySelector<HTMLElement>("#sys-lang");
  if (wifi) {
    wifi.classList.toggle("off", !st.online);
    wifi.title = st.online ? "Đã kết nối mạng (bấm để mở Cài đặt Wi-Fi)" : "Mất kết nối mạng";
  }
  if (lang) {
    lang.textContent = st.layout || "VIE";
  }
}

// Keyboard shortcuts (synced to real Windows Global Hotkeys)
function pushHotkeysToOS(): void {
  if (!useRealApps) return;
  const bindings = SC.filter((s) => s.action && s.combo && s.combo !== "—").map((s) => ({
    combo: s.combo,
    action: s.action!,
  }));
  void syncGlobalHotkeys(bindings);
}

const ACTIONS: Record<string, () => void> = {
  play: () => {
    if (REAL_MEDIA?.hasSession) {
      void mediaControl("toggle");
    } else {
      play = !play;
      renderNowPlaying();
    }
  },
  next: () => {
    if (REAL_MEDIA?.hasSession) {
      void mediaControl("next");
    } else {
      ti = (ti + 1) % TR.length;
      tp = 0;
      renderNowPlaying();
    }
  },
  prev: () => {
    if (REAL_MEDIA?.hasSession) {
      void mediaControl("prev");
    } else {
      ti = (ti + TR.length - 1) % TR.length;
      tp = 0;
      renderNowPlaying();
    }
  },
  tnext: () => {
    if (TABS.length) {
      act = (act + 1) % TABS.length;
      if (browserConnected && TABS[act]?.id !== undefined) {
        void sendBrowserCommand({ cmd: "activate", tabId: TABS[act].id, windowId: TABS[act].windowId });
      }
      renderTabs();
    }
  },
  tprev: () => {
    if (TABS.length) {
      act = (act + TABS.length - 1) % TABS.length;
      if (browserConnected && TABS[act]?.id !== undefined) {
        void sendBrowserCommand({ cmd: "activate", tabId: TABS[act].id, windowId: TABS[act].windowId });
      }
      renderTabs();
    }
  },
  col: () => {
    S.col = !S.col;
    applySettings();
  },
  scene: () => applyScene((sci + 1) % SCN.length),
  mute: () => {
    if (useRealApps) {
      void toggleMute().then((st) => {
        if (st) {
          VOL.v = st.volume;
          VOL.m = st.muted;
          volUi();
          notify(VOL.m ? "🔇 Đã tắt tiếng" : "🔊 Đã bật tiếng", `Âm lượng ${VOL.v}%`);
        }
      });
    } else {
      VOL.m = !VOL.m;
      volUi();
      notify(VOL.m ? "🔇 Đã tắt tiếng" : "🔊 Đã bật tiếng", `Âm lượng ${VOL.v}`);
    }
  },
  cal: () => $("#clk").click(),
  launcher: () => {
    void broadcastSettings(S);
    void safeEmit("shortcuts:sync", SC);
    void toggleLauncherWindow();
  },
};

document.addEventListener("keydown", (e) => {
  const c = formatCombo(e);
  if (!c) return;
  if (recI >= 0) {
    e.preventDefault();
    if (c !== "Escape") {
      SC[recI].combo = c;
      pushHotkeysToOS();
      schedulePersistState();
    }
    recI = -1;
    renderShortcuts();
    return;
  }
  const s = SC.find((item) => item.combo === c && item.action);
  if (s && s.action && ACTIONS[s.action]) {
    e.preventDefault();
    ACTIONS[s.action]();
  }
});

// Listen to events from secondary windows (settings, calendar, restore, tray)
void safeListen<Partial<DockSettings>>("settings:update", (patch) => {
  Object.assign(S, patch);
  armAutoCollapse();
  applySettings();
});

void safeListen<number>("scenes:apply", (idx) => {
  applyScene(idx);
});

void safeListen("scenes:save", () => {
  saveScene();
});

void safeListen("dock:restore", async () => {
  justRestoredUntil = Date.now() + 1800;
  S.off = false;
  lastOffState = false;
  dock.classList.remove("dock-leave", "dock-enter", "dock-hidden-pre");
  await setDockOff(false, S.pos, S.monitorIndex);
  applySettings(false, false);
  playDockReveal();
  armAutoCollapse();
  window.setTimeout(() => live2dInst?.refresh(), 120);
  window.setTimeout(() => live2dInst?.refresh(), 420);
});

void safeListen("backup:restored", () => {
  void hydratePersistedState();
  void loadRealApps();
  notify("💾 Đã khôi phục bản sao lưu", "Toàn bộ cấu hình đã được nạp lại");
});

void safeListen("taskbar:restored", () => {
  S.replaceTaskbar = false;
  S.hideTaskbarOnly = false;
  S.pinnedBar = false;
  lastHideTbOnly = false;
  lastReplaceState = false;
  applySettings();
  notify("🛡️ Đã khôi phục Taskbar", "Windows Taskbar gốc đã được bật lại an toàn");
});

void safeListen("dock:reposition", () => {
  window.setTimeout(syncWindowSizeNow, 60);
});

let lastMediaRenderKey = "";

void safeListen<DockAppEntry[]>("apps:sync", (nextApps) => {
  if (!useRealApps) return;
  if (isHoveringApps && nextApps.length === REAL_APPS.length) {
    pendingAppsSync = nextApps;
    return;
  }
  REAL_APPS = nextApps;
  pendingAppsSync = null;
  renderApps();
});

void safeListen<MediaState>("media:sync", (nextMedia) => {
  REAL_MEDIA = nextMedia;
  const key = `${nextMedia.hasSession}|${nextMedia.title}|${nextMedia.artist}|${nextMedia.playing}|${Boolean(nextMedia.coverDataUrl)}`;
  if (key !== lastMediaRenderKey) {
    lastMediaRenderKey = key;
    renderNowPlaying();
  } else {
    updateProgress();
  }
});

void safeListen<AudioState>("audio:sync", (nextAudio) => {
  VOL.v = nextAudio.volume;
  VOL.m = nextAudio.muted;
  volUi();
});

void safeListen<string>("hotkey:fired", (action) => {
  if (ACTIONS[action]) {
    ACTIONS[action]();
    return;
  }
  const found = SC.find((s) => s.action === action);
  if (found) {
    runShortcutItem(found);
  }
});

void safeListen<ShortcutItem[]>("shortcuts:update", (nextList) => {
  SC.splice(0, SC.length, ...nextList);
  renderShortcuts();
  pushHotkeysToOS();
  schedulePersistState();
});

void safeListen("window:switched", () => {
  collapseOrHideAfterSwitch();
});

void safeListen<SystemStats>("sysinfo:sync", (stats) => {
  hasRealSysinfo = true;
  SY.cpu = stats.cpu;
  SY.ram = stats.ram;
  SY.gpu = stats.gpu;
  SY.tmp = stats.temp;
  renderSysStats();
});

void safeListen<SystemStatus>("status:sync", (st) => {
  applySystemStatus(st);
});

void safeListen<string>("clipboard:new", (text) => {
  if (!text) return;
  addClip(text);
  schedulePersistState();
});

void safeListen<{ browser?: string; tabs?: TabItem[] }>("browser:tabs", (payload) => {
  if (!Array.isArray(payload.tabs)) return;
  browserConnected = true;
  if (payload.browser) browserLabel = payload.browser;
  TABS.splice(0, TABS.length, ...payload.tabs);
  const activeIdx = TABS.findIndex((t) => t.active);
  act = activeIdx >= 0 ? activeIdx : Math.min(act, Math.max(0, TABS.length - 1));
  renderTabs();
  if (mm === "yt" && !MF.yt && !ytManualInput) {
    renderMc();
  }
});

void safeListen<{ tabId?: number; dataUrl?: string }>("browser:preview", (payload) => {
  if (typeof payload.tabId !== "number" || !payload.dataUrl) return;
  const found = TABS.find((t) => t.id === payload.tabId);
  if (found) {
    found.previewDataUrl = payload.dataUrl;
    renderTabs();
  }
});

void safeListen<CalendarState>("calendar:update", (nextCal) => {
  CAL.notes = nextCal.notes;
  CAL.rem = nextCal.rem;
  clock();
  schedulePersistState();
});

void safeListen("settings:request", () => {
  void broadcastSettings(S);
  void safeEmit("scenes:sync", { scenes: SCN, active: sci });
  void safeEmit("shortcuts:sync", SC);
});

void safeListen("calendar:request", () => {
  void broadcastSettings(S);
  void safeEmit("calendar:state", CAL);
});

void safeListen("layout:edit", () => {
  setEditMode(!editMode);
});

void safeListen("layout:reset", () => {
  resetCustomLayout();
});

// Drag-to-reorder
initLayoutEditor(
  dock,
  () => S,
  () => editMode,
  () => {
    scheduleGeometrySync();
    schedulePersistState();
  }
);
sortable(R, ".ai", APPS, () => renderApps(), undefined, () => scheduleMag(null));
sortable(
  sp,
  ".tb",
  TABS,
  (keep) => {
    if (keep) {
      const newIdx = Math.max(0, TABS.indexOf(keep));
      act = newIdx;
      if (browserConnected && keep.id !== undefined) {
        void sendBrowserCommand({ cmd: "move", tabId: keep.id, index: newIdx });
      }
    }
    renderTabs();
  },
  () => TABS[act],
  () => void hideTabPreview()
);

// Tick every second
setInterval(() => {
  clock();
  checkReminders();
  wtick();
  if (REAL_MEDIA?.hasSession) {
    if (REAL_MEDIA.playing && (REAL_MEDIA.duration === 0 || REAL_MEDIA.position < REAL_MEDIA.duration)) {
      REAL_MEDIA.position++;
      updateProgress();
    }
  } else if (play) {
    tp++;
    if (tp >= TR[ti].duration) {
      ti = (ti + 1) % TR.length;
      tp = 0;
      renderNowPlaying();
    }
    updateProgress();
  }
}, 1000);

async function hydratePersistedState(): Promise<void> {
  if (!useRealApps) {
    hasHydrated = true;
    return;
  }
  isHydrating = true;
  try {
    const saved = await loadAppState();
    if (!saved) return;

    if (saved.settings) {
      Object.assign(S, saved.settings, { off: false, col: false });
    }
    if (saved.calendar) {
      CAL.notes = saved.calendar.notes || {};
      CAL.rem = saved.calendar.rem || [];
    }
    if (saved.mediaFrame) {
      mm = saved.mediaFrame.mode || "char";
      MF.videoFile = saved.mediaFrame.videoFile || null;
      MF.imgFile = saved.mediaFrame.imgFile || null;
      MF.video = MF.videoFile ? mediaProtocolUrl(MF.videoFile) : null;
      MF.img = MF.imgFile ? mediaProtocolUrl(MF.imgFile) : null;
      MF.yt = saved.mediaFrame.yt || null;
      MF.live2dUrl = saved.mediaFrame.live2dUrl || null;
      MF.live2dFile = saved.mediaFrame.live2dFile || null;
    }
    if (Array.isArray(saved.shortcuts) && saved.shortcuts.length) {
      SC.splice(0, SC.length, ...saved.shortcuts);
    }
    if (Array.isArray(saved.scenes) && saved.scenes.length) {
      SCN.splice(0, SCN.length, ...saved.scenes);
      sci = typeof saved.activeScene === "number" ? saved.activeScene : -1;
    }
    if (Array.isArray(saved.clips) && saved.clips.length) {
      CLIP.splice(0, CLIP.length, ...saved.clips);
    }

    clock();
    renderShortcuts();
    renderMc();
    drawClip();
    drawScenes();
    applySettings();
    pushHotkeysToOS();
    armAutoCollapse();
    window.setTimeout(syncWindowSizeNow, 160);
    window.setTimeout(syncWindowSizeNow, 420);
  } finally {
    isHydrating = false;
    hasHydrated = true;
  }
}

// Boot
seedCalendar();
clock();
renderApps();
void loadRealApps();
renderTabs();
renderNowPlaying();
renderShortcuts();
renderMc();
applySettings();
pushHotkeysToOS();
void hydratePersistedState();
void fetchRealWeather();

if (useRealApps) {
  void getMediaState().then((m) => {
    if (m) {
      REAL_MEDIA = m;
      renderNowPlaying();
    }
  });
  void getAudioState().then((a) => {
    if (a) {
      VOL.v = a.volume;
      VOL.m = a.muted;
      volUi();
    }
  });
  void getBrightness().then((b) => {
    if (typeof b === "number") {
      BR = b;
      const br = document.querySelector<HTMLInputElement>("#br");
      const bv = document.querySelector<HTMLElement>("#bv");
      if (br) br.value = String(BR);
      if (bv) bv.textContent = String(BR);
    }
  });
  void getSystemStatus().then((st) => {
    if (st) applySystemStatus(st);
  });
}
