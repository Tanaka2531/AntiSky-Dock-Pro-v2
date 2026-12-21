import "../../styles/tokens.css";
import "../../styles/popups.css";

import {
  applyThemeTokens,
  esc,
  type AppFolder,
  type AudioOutputDevice,
  type AudioState,
  type CalendarState,
  type DockAppEntry,
  type DockSettings,
  type InstalledAppEntry,
  type MediaState,
  type QuickTogglesState,
  type TabItem,
  type WeatherForecastPayload,
} from "../../core/state";
import {
  handleCalendarClick,
  handleCalendarKeydown,
  renderCalendarInto,
  setCalendarState,
} from "./calendar-view";
import {
  activateApp,
  closeAppWindow,
  connectWifiNetwork,
  disconnectWifi,
  executeMacro,
  focusWindowInput,
  getDockApps,
  getQuickToggles,
  invokeSystrayIcon,
  listBrightnessMonitors,
  listInstalledApps,
  listWifiNetworks,
  loadAppState,
  mediaControl,
  mediaProtocolUrl,
  openQuickSettingUri,
  openSoundSettings,
  openTaskManager,
  openTrayOverflow,
  openWifiSettings,
  pinApp,
  pushNotification,
  refreshSystrayIcons,
  safeEmit,
  safeInvoke,
  safeListen,
  saveMediaFile,
  setBrightness,
  setDefaultAudioOutput,
  setMasterVolume,
  setMonitorBrightness,
  switchInputLanguage,
  type MonitorBrightnessInfo,
  type WifiNetworkInfo,
  toggleMute,
  toggleSettingsWindow,
  unpinApp,
  type TrayIconEntry,
} from "../../core/tauri-bridge";

type PopupMode = "menu" | "folder" | "volume" | "systray" | "start" | "quick" | "weather" | "media" | "calendar";

const ctx = document.querySelector<HTMLElement>("#ctx")!;
let currentPos: DockSettings["pos"] = "bottom";
let popupMode: PopupMode = "menu";
let currentFolder: AppFolder | null = null;
let volMode = false;
let volState = { volume: 65, muted: false, brightness: 100 };
let outputDevices: AudioOutputDevice[] = [];
let quickToggles: QuickTogglesState = {
  wifi: true,
  bluetooth: true,
  airplane: false,
  batterySaver: false,
  nightLight: false,
  hotspot: false,
};
let weatherData: WeatherForecastPayload | null = null;
let mediaData: MediaState | null = null;
let mediaVideoSlide = false;
let mediaPinned = false;
let filePickerOpen = false;
let savedVideoUrl: string | null = null;
let savedYtId: string | null = null;
let showYtInput = false;

function extractYtId(url: string): string | null {
  return (url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/) || [])[1] ?? null;
}

void loadAppState().then((st) => {
  const mf = st?.mediaFrame;
  if (mf?.videoFile) savedVideoUrl = mediaProtocolUrl(mf.videoFile);
  if (mf?.yt) savedYtId = extractYtId(mf.yt);
});
let quickState = {
  online: true,
  layout: "VIE",
  ecoMode: false,
  dynamicIsland: false,
};
let trayIcons: TrayIconEntry[] = [];
let trayPinEditMode = false;
let startInstalled: InstalledAppEntry[] = [];
let startPinned: DockAppEntry[] = [];
let startQuery = "";
let powerConfirmKey: string | null = null;
let powerConfirmTimer = 0;
let volDebounce = 0;
let brDebounce = 0;
let qsSubView: "main" | "wifi" | "brightness" = "main";
let wifiNetworks: WifiNetworkInfo[] = [];
let wifiLoading = false;
let wifiStatusMsg = "";
let wifiPromptSsid: string | null = null;
let brMonitors: MonitorBrightnessInfo[] = [];
const monBrDebounces = new Map<string, number>();
let blurTimer = 0;
let openedAt = 0;
let suppressRowClick = false;
let folderDrag: {
  pointerId: number;
  fromIdx: number;
  rowEl: HTMLElement;
  startX: number;
  startY: number;
  active: boolean;
  extractOutside: boolean;
  overIdx: number | null;
  overPos: "above" | "below";
} | null = null;

function closeMenu(): void {
  window.clearTimeout(blurTimer);
  folderDrag = null;
  ctx.classList.remove("extract-ready");
  // Unload any YouTube iframe / video inside popup so WebView2 Subframe RAM (~50MB) is freed immediately!
  ctx.querySelectorAll<HTMLIFrameElement>("iframe").forEach((f) => {
    f.src = "about:blank";
    f.remove();
  });
  ctx.querySelectorAll<HTMLVideoElement>("video").forEach((v) => {
    v.pause();
    v.removeAttribute("src");
    v.load();
    v.remove();
  });
  ctx.innerHTML = "";
  void safeInvoke("hide_window", { label: "contextmenu" });
}

function renderMenu(app: DockAppEntry): void {
  popupMode = "menu";
  volMode = false;
  currentFolder = null;
  const wins = app.windows || [];
  let html =
    `<div class="ctxw-hdr">` +
    (app.iconDataUrl ? `<img class="ctxw-ico" src="${app.iconDataUrl}" alt="" />` : "") +
    `<span>${esc(app.name)}</span>` +
    `</div>`;

  if (wins.length > 0) {
    html += `<div class="ctxw-list">`;
    html += wins
      .map(
        (w) =>
          `<div class="ctxw-row" data-focus="${w.hwnd}">` +
          `<i class="ctxw-dot${w.active ? " on" : ""}"></i>` +
          `<span title="${esc(w.title)}">${esc(w.title)}</span>` +
          `<button class="ctxw-x" data-close="${w.hwnd}" title="Đóng cửa sổ">×</button>` +
          `</div>`
      )
      .join("");
    html += `</div><div class="ctxw-sep"></div>`;
  }

  html += `<button class="ctxw-row" data-new="${esc(app.path)}"><b>＋</b><span>Mở cửa sổ mới</span></button>`;
  html += `<button class="ctxw-row" data-pin="${esc(app.id)}" data-name="${esc(app.name)}" data-path="${esc(app.path)}" data-pinned="${app.pinned ? "1" : "0"}"><b>📌</b><span>${app.pinned ? "Bỏ ghim khỏi Dock" : "Ghim lên Dock"}</span></button>`;

  if (wins.length > 0) {
    const hwnds = wins.map((w) => w.hwnd).join(",");
    html += `<div class="ctxw-sep"></div>`;
    html += `<button class="ctxw-row danger" data-close-all="${hwnds}"><b>✕</b><span>Đóng ứng dụng</span></button>`;
  }

  ctx.innerHTML = html;
}

function renderFolderMenu(folder: AppFolder & { mode?: string }): void {
  popupMode = "folder";
  volMode = false;
  currentFolder = folder;
  ctx.classList.remove("extract-ready");

  // Left-click: sleek macOS-style Liquid Glass App Grid Drawer (clean title + Show Names toggle + 3-col app icons)
  if (folder.mode === "view") {
    let showNamesMap: Record<string, boolean> = {};
    try {
      showNamesMap = JSON.parse(localStorage.getItem("antisky_fld_show_names") || "{}") || {};
    } catch {
      showNamesMap = {};
    }
    const showNames =
      typeof folder.showNames === "boolean" ? folder.showNames : showNamesMap[folder.id] !== false;
    const n = folder.apps.length;
    const cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
    const gridHtml = n
      ? `<div class="p2-fld-grid${showNames ? "" : " no-names"}" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">` +
        folder.apps
          .map(
            (app) =>
              `<button type="button" class="p2-fld-tile" data-new="${esc(app.path)}"${app.hwnd ? ` data-hwnd="${app.hwnd}"` : ""} title="${esc(app.name)}">` +
              `<div class="p2-fld-ico">${
                app.iconDataUrl
                  ? `<img src="${app.iconDataUrl}" alt="" />`
                  : `<span>${esc((app.name || "A").slice(0, 2).toUpperCase())}</span>`
              }${app.running ? `<i class="p2-fld-dot${app.active ? " on" : ""}"></i>` : ""}</div>` +
              `<span class="p2-fld-lbl">${esc(app.name)}</span>` +
              `</button>`
          )
          .join("") +
        `</div>`
      : `<div class="st-empty">Thư mục trống</div>`;

    ctx.innerHTML =
      `<div class="p2-fld-card">` +
      `<div class="p2-fld-hdr"><span>${esc(folder.name)}</span>` +
      `<label class="p2-fld-chk" title="Bật/tắt hiển thị tên ứng dụng trong nhóm"><input type="checkbox" id="p2-fld-names-chk"${showNames ? " checked" : ""} />Hiện tên</label>` +
      `<span class="p2-fld-cnt">${folder.apps.length}</span></div>` +
      gridHtml +
      `</div>`;
    return;
  }

  // Right-click: full management popup (rename, color, reorder, extract, delete)
  const COLORS = ["#3ddbb0", "#60a5fa", "#a78bfa", "#f472b6", "#fbbf24", "#f87171"];
  let html =
    `<div class="fld-bar">` +
    `<input type="text" class="fld-name-inp" id="ctx-fld-inp" value="${esc(folder.name)}" autocomplete="off" spellcheck="false" title="Đổi tên thư mục (Enter để lưu)" />` +
    `</div>` +
    `<div class="fld-colors">` +
    COLORS.map(
      (c) =>
        `<button type="button" class="fld-dot${folder.color === c ? " on" : ""}" data-fcolor="${c}" style="background:${c}" title="Đổi màu thư mục"></button>`
    ).join("") +
    `</div>` +
    `<div class="ctxw-sep"></div>`;

  if (folder.apps.length === 0) {
    html += `<div class="ctxw-row"><span>Kéo thả app lên thư mục này để thêm</span></div>`;
  } else {
    html += `<div class="ctxw-list" id="fld-app-list">`;
    html += folder.apps
      .map(
        (app, idx) =>
          `<div class="ctxw-row fld-app-row" data-fidx="${idx}" data-new="${esc(app.path)}"${app.hwnd ? ` data-hwnd="${app.hwnd}"` : ""}>` +
          (app.running ? `<i class="ctxw-dot${app.active ? " on" : ""}" title="Đang chạy"></i>` : "") +
          (app.iconDataUrl ? `<img class="ctxw-ico" src="${app.iconDataUrl}" alt="" />` : `<b>📦</b>`) +
          `<span title="${esc(app.name)} (Kéo ra ngoài để đưa về Dock)">${esc(app.name)}</span>` +
          `<button class="ctxw-x" data-frm="${idx}" title="Tách ra thanh Dock">×</button>` +
          `</div>`
      )
      .join("");
    html += `</div>`;
    html += `<div class="fld-drag-hint" id="fld-drag-hint">↕ Kéo để sắp xếp · Kéo ra ngoài để đưa về Dock</div>`;
  }

  html += `<div class="ctxw-sep"></div>`;
  html += `<button class="ctxw-row danger" data-fdel="1"><b>🗑️</b><span>Xóa thư mục</span></button>`;
  ctx.innerHTML = html;
}

function renderVolumePopup(): void {
  popupMode = "volume";
  volMode = true;
  currentFolder = null;
  ctx.classList.remove("extract-ready");
  const muted = volState.muted || volState.volume === 0;
  const volSvg = muted
    ? `<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
    : `<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;

  const devsHtml = outputDevices.length
    ? outputDevices
        .map(
          (dev) =>
            `<button type="button" class="p2-dev-row${dev.isDefault ? " active" : ""}" data-dev-id="${esc(dev.id)}" title="${esc(dev.name)}">` +
            `<i class="p2-dev-bar"></i>` +
            `<span class="p2-dev-ico">🔊</span>` +
            `<span class="p2-dev-name">${esc(dev.name)}</span>` +
            `</button>`
        )
        .join("")
    : `<div class="p2-dev-empty">Default Audio Output</div>`;

  ctx.innerHTML =
    `<div class="p2-vol-card">` +
    `<div class="p2-slider-row p2-vol-slider-row">` +
    `<button type="button" class="p2-sico" data-vol-mute="1" title="Mute / Unmute">${volSvg}</button>` +
    `<input type="range" class="p2-range" id="ctx-vol-r" min="0" max="100" value="${volState.volume}" style="--pct:${volState.volume}%" />` +
    `<span class="p2-sval" id="ctx-vol-b">${muted ? "0" : volState.volume}</span>` +
    `</div>` +
    `<div class="p2-dev-lbl">Output device</div>` +
    `<div class="p2-dev-list">${devsHtml}</div>` +
    `<button type="button" class="p2-vol-more" data-sound-settings="1"><span>More sound settings</span><span>›</span></button>` +
    `</div>`;
}

const PINNED_TRAY_KEY = "antisky_pro2_pinned_tray_v1";

function loadPinnedTrayProcs(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_TRAY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String);
    }
  } catch {
    // ignore
  }
  return [];
}

function togglePinnedTrayProc(procName: string): string[] {
  const key = procName.toLowerCase();
  const cur = loadPinnedTrayProcs();
  const next = cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key];
  try {
    localStorage.setItem(PINNED_TRAY_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  void safeEmit("systray:pins-changed", next);
  return next;
}

function renderSystrayPopup(): void {
  popupMode = "systray";
  volMode = false;
  currentFolder = null;
  ctx.classList.remove("extract-ready");
  const pinned = loadPinnedTrayProcs();

  const gridHtml = trayIcons.length
    ? `<div class="p2-st-grid${trayPinEditMode ? " editing" : ""}">` +
      trayIcons
        .map((ic, i) => {
          const procKey = (ic.processName || ic.id).toLowerCase();
          const isPinned = pinned.includes(procKey);
          return (
            `<div class="p2-st-cell${isPinned && trayPinEditMode ? " pinned" : ""}">` +
            `<button type="button" class="p2-st-tile" data-st-i="${i}" data-st-pin-key="${esc(procKey)}" title="${esc(ic.tooltip || ic.processName)}">` +
            (ic.iconDataUrl
              ? `<img src="${ic.iconDataUrl}" alt="" />`
              : `<span>${esc((ic.processName || "A").slice(0, 2).toUpperCase())}</span>`) +
            `</button>` +
            (trayPinEditMode
              ? `<span class="p2-st-check${isPinned ? " on" : ""}">${isPinned ? "✓" : "+"}</span>`
              : "") +
            `</div>`
          );
        })
        .join("") +
      `</div>`
    : `<div class="st-empty">Chưa có icon nào.<br/>Bấm <b>↻</b> hoặc <b>↗ Gốc</b>.</div>`;

  ctx.innerHTML =
    `<div class="p2-st-card">` +
    `<div class="p2-st-hdr">` +
    `<span class="p2-st-title">Khay hệ thống <b class="p2-st-cnt">${trayIcons.length}</b></span>` +
    `<div class="p2-st-acts">` +
    `<button type="button" class="p2-st-chip${trayPinEditMode ? " on" : ""}" data-st-edit="1" title="Chọn icon ghim ra thanh Dock">${trayPinEditMode ? "✓ Xong" : "✎ Ghim"}</button>` +
    `<button type="button" class="p2-st-chip" data-st-ref="1" title="Quét lại">↻</button>` +
    `<button type="button" class="p2-st-chip" data-st-native="1" title="Mở khay Windows gốc">↗</button>` +
    `</div></div>` +
    gridHtml +
    `<div class="p2-st-foot" id="st-tip">${
      trayPinEditMode ? "Bấm vào icon để chọn / bỏ ghim ra thanh Dock" : "Trái: mở · Phải: menu ứng dụng"
    }</div>` +
    `</div>`;
}

function renderStartMenuList(): void {
  const listWrap = document.querySelector<HTMLElement>("#sm-body");
  if (!listWrap) return;
  const q = startQuery.trim().toLowerCase();

  let html = "";
  if (!q && startPinned.length > 0) {
    html += `<div class="sm-sec">Đã ghim trên Dock</div><div class="sm-pin-grid">`;
    html += startPinned
      .slice(0, 10)
      .map(
        (a, i) =>
          `<button type="button" class="sm-pin-tile" data-sm-launch="${esc(a.path)}" title="${esc(a.name)}" style="animation-delay:${i * 18}ms">` +
          `<div class="sm-pin-ico">${a.iconDataUrl ? `<img src="${a.iconDataUrl}" alt="" />` : `<span>${esc(a.name.slice(0, 2).toUpperCase())}</span>`}</div>` +
          `<span>${esc(a.name)}</span>` +
          `</button>`
      )
      .join("");
    html += `</div>`;
  }

  const filtered = q
    ? startInstalled
        .filter((a) => a.name.toLowerCase().includes(q))
        .sort((a, b) => {
          const as = a.name.toLowerCase().startsWith(q) ? 0 : 1;
          const bs = b.name.toLowerCase().startsWith(q) ? 0 : 1;
          return as - bs || a.name.localeCompare(b.name);
        })
        .slice(0, 40)
    : startInstalled.slice(0, 48);

  html += `<div class="sm-sec">${q ? `Kết quả (${filtered.length})` : `Tất cả ứng dụng (${startInstalled.length})`}</div>`;
  if (filtered.length === 0) {
    html += `<div class="st-empty">${startInstalled.length ? "Không tìm thấy ứng dụng phù hợp" : "Đang tải danh sách ứng dụng…"}</div>`;
  } else {
    html += `<div class="sm-app-grid">`;
    html += filtered
      .map(
        (a) =>
          `<button type="button" class="sm-app-row" data-sm-launch="${esc(a.path)}" title="${esc(a.name)}">` +
          (a.iconDataUrl ? `<img src="${a.iconDataUrl}" alt="" />` : `<b>📦</b>`) +
          `<span>${esc(a.name)}</span>` +
          `</button>`
      )
      .join("");
    html += `</div>`;
  }
  listWrap.innerHTML = html;
}

function renderStartMenuPopup(): void {
  popupMode = "start";
  volMode = false;
  currentFolder = null;
  powerConfirmKey = null;
  ctx.classList.remove("extract-ready");

  ctx.innerHTML =
    `<div class="sm-wrap">` +
    `<div class="sm-search-box">` +
    `<span>🔍</span>` +
    `<input type="text" id="sm-q" placeholder="Tìm ứng dụng trong Start Menu…" value="${esc(startQuery)}" autocomplete="off" spellcheck="false" />` +
    `</div>` +
    `<div class="sm-body" id="sm-body"></div>` +
    `<div class="sm-foot">` +
    `<button type="button" class="sm-pwr" data-sm-act="settings" title="Cài đặt antiSky Dock">⚙️ Cài đặt</button>` +
    `<div class="sm-pwr-grp">` +
    `<button type="button" class="sm-pwr" data-sm-act="lock" title="Khóa màn hình">🔒</button>` +
    `<button type="button" class="sm-pwr" data-sm-act="sleep" title="Ngủ (Sleep)">🌙</button>` +
    `<button type="button" class="sm-pwr" data-sm-act="restart" data-pwr="restart" title="Khởi động lại (bấm 2 lần)">🔄</button>` +
    `<button type="button" class="sm-pwr danger" data-sm-act="shutdown" data-pwr="shutdown" title="Tắt máy (bấm 2 lần)">⏻</button>` +
    `</div></div></div>`;

  renderStartMenuList();
  window.setTimeout(() => {
    const inp = document.querySelector<HTMLInputElement>("#sm-q");
    if (inp) {
      if (document.hasFocus()) inp.focus();
      else void focusWindowInput("contextmenu").then(() => inp.focus());
    }
  }, 60);
}

function renderQuickSettingsPopup(): void {
  popupMode = "quick";
  volMode = true;
  currentFolder = null;
  ctx.classList.remove("extract-ready");

  if (qsSubView === "wifi") {
    const listHtml = wifiLoading
      ? `<div class="p2-wifi-empty">⏳ Đang quét mạng Wi-Fi xung quanh…</div>`
      : wifiNetworks.length
        ? `<div class="p2-wifi-list">` +
          wifiNetworks
            .map((w) => {
              const bars = w.signal >= 75 ? "▂▄▆█" : w.signal >= 45 ? "▂▄▆" : w.signal >= 20 ? "▂▄" : "▂";
              const isPrompt = wifiPromptSsid === w.ssid;
              return (
                `<div class="p2-wifi-item${w.connected ? " connected" : ""}">` +
                `<button type="button" class="p2-wifi-row" data-wifi-ssid="${esc(w.ssid)}" data-wifi-conn="${w.connected ? "1" : "0"}" data-wifi-saved="${w.saved ? "1" : "0"}" data-wifi-sec="${w.secured ? "1" : "0"}">` +
                `<span class="p2-wifi-sig" title="${w.signal}%">${bars}</span>` +
                `<span class="p2-wifi-name">${esc(w.ssid)}${w.connected ? `<small>Đã kết nối</small>` : w.saved ? `<small>Đã lưu · ${w.signal}%</small>` : `<small>${w.secured ? "🔒 " : ""}${w.signal}%</small>`}</span>` +
                `<span class="p2-wifi-act">${w.connected ? "Ngắt" : "Kết nối"}</span>` +
                `</button>` +
                (isPrompt
                  ? `<div class="p2-wifi-pw">` +
                    `<input type="password" id="p2-wifi-pwinp" placeholder="Nhập mật khẩu Wi-Fi…" autocomplete="off" />` +
                    `<button type="button" class="p2-st-chip on" data-wifi-pwgo="${esc(w.ssid)}">Kết nối</button>` +
                    `</div>`
                  : "") +
                `</div>`
              );
            })
            .join("") +
          `</div>`
        : `<div class="p2-wifi-empty">Không tìm thấy mạng Wi-Fi nào.<br/>Hãy bật Wi-Fi hoặc bấm ↻ Quét lại.</div>`;

    ctx.innerHTML =
      `<div class="p2-qs-card">` +
      `<div class="p2-qs-subhdr">` +
      `<button type="button" class="p2-st-chip" data-qs-back="1">← Quay lại</button>` +
      `<b>Mạng Wi-Fi</b>` +
      `<div class="p2-st-acts">` +
      `<button type="button" class="p2-st-chip" data-wifi-scan="1" title="Quét lại">↻</button>` +
      `<button type="button" class="p2-st-chip" data-wifi-win="1" title="Mở Wi-Fi Windows">↗</button>` +
      `</div></div>` +
      (wifiStatusMsg ? `<div class="p2-wifi-msg">${esc(wifiStatusMsg)}</div>` : "") +
      listHtml +
      `</div>`;
    return;
  }

  if (qsSubView === "brightness") {
    const monRows = brMonitors.length
      ? brMonitors
          .map(
            (m) =>
              `<div class="p2-br-mon-row">` +
              `<div class="p2-br-mon-top"><span>${esc(m.name)}</span><b data-br-val="${esc(m.id)}">${m.brightness}%</b></div>` +
              `<input type="range" class="p2-range" data-br-mon="${esc(m.id)}" min="15" max="100" value="${m.brightness}" style="--pct:${m.brightness}%" />` +
              `</div>`
          )
          .join("")
      : `<div class="p2-wifi-empty">Đang nhận diện màn hình…</div>`;

    ctx.innerHTML =
      `<div class="p2-qs-card">` +
      `<div class="p2-qs-subhdr">` +
      `<button type="button" class="p2-st-chip" data-qs-back="1">← Quay lại</button>` +
      `<b>Độ sáng từng màn hình</b>` +
      `<span></span>` +
      `</div>` +
      `<div class="p2-br-mon-list">${monRows}</div>` +
      `</div>`;
    return;
  }

  const muted = volState.muted || volState.volume === 0;
  const volSvg = muted
    ? `<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
    : `<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`;
  const sunSvg = `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;

  const tiles = [
    {
      key: "wifi",
      label: "Wi-Fi",
      on: quickToggles.wifi || quickState.online,
      hasList: true,
      svg: `<svg viewBox="0 0 24 24"><path d="M5 12.55a11 11 0 0 1 14.08 0M1.42 9a16 16 0 0 1 21.16 0M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01"/></svg>`,
    },
    {
      key: "bluetooth",
      label: "Bluetooth",
      on: quickToggles.bluetooth,
      hasList: false,
      svg: `<svg viewBox="0 0 24 24"><polyline points="6.5 6.5 17.5 17.5 12 23 12 1 17.5 6.5 6.5 17.5"/></svg>`,
    },
    {
      key: "airplane",
      label: "Airplane",
      on: quickToggles.airplane,
      hasList: false,
      svg: `<svg viewBox="0 0 24 24"><path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/></svg>`,
    },
    {
      key: "battery",
      label: "Battery saver",
      on: quickToggles.batterySaver,
      hasList: false,
      svg: `<svg viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
    },
    {
      key: "nightlight",
      label: "Night light",
      on: quickToggles.nightLight,
      hasList: false,
      svg: `<svg viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
    },
    {
      key: "hotspot",
      label: "Hotspot",
      on: quickToggles.hotspot,
      hasList: false,
      svg: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49M7.76 16.24a6 6 0 0 1 0-8.49M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14"/></svg>`,
    },
  ];

  ctx.innerHTML =
    `<div class="p2-qs-card">` +
    `<div class="p2-qs-grid">` +
    tiles
      .map((t) =>
        t.hasList
          ? `<div class="p2-qs-split${t.on ? " on" : ""}">` +
            `<button type="button" class="p2-qs-tile p2-qs-main${t.on ? " on" : ""}" data-p2-qs="${t.key}">` +
            `<span class="p2-qs-ico">${t.svg}</span>` +
            `<span class="p2-qs-lbl">${t.label}</span>` +
            `</button>` +
            `<button type="button" class="p2-qs-arrow" data-qs-wifi-list="1" title="Chọn mạng Wi-Fi để kết nối">›</button>` +
            `</div>`
          : `<button type="button" class="p2-qs-tile${t.on ? " on" : ""}" data-p2-qs="${t.key}">` +
            `<span class="p2-qs-ico">${t.svg}</span>` +
            `<span class="p2-qs-lbl">${t.label}</span>` +
            `</button>`
      )
      .join("") +
    `</div>` +
    `<div class="p2-qs-sliders">` +
    `<div class="p2-slider-row">` +
    `<span class="p2-sico">${sunSvg}</span>` +
    `<input type="range" class="p2-range" id="ctx-br-r" min="15" max="100" value="${volState.brightness}" style="--pct:${volState.brightness}%" />` +
    `<span class="p2-sval" id="ctx-br-b">${volState.brightness}%</span>` +
    (brMonitors.length >= 2
      ? `<button type="button" class="p2-sico p2-br-more" data-qs-br-list="1" title="Chỉnh độ sáng riêng từng màn hình">›</button>`
      : "") +
    `</div>` +
    `<div class="p2-slider-row p2-vol-slider-row">` +
    `<button type="button" class="p2-sico" data-vol-mute="1" title="Mute / Unmute">${volSvg}</button>` +
    `<input type="range" class="p2-range" id="ctx-vol-r" min="0" max="100" value="${volState.volume}" style="--pct:${volState.volume}%" />` +
    `<button type="button" class="p2-sico" data-qs="win-settings" title="Dock Settings">⚙️</button>` +
    `</div>` +
    `</div>` +
    `</div>`;
}

function renderWeatherPopup(): void {
  popupMode = "weather";
  volMode = false;
  currentFolder = null;
  ctx.classList.remove("extract-ready");
  if (!weatherData) return;
  const w = weatherData;
  ctx.innerHTML =
    `<div class="p2-wx-card">` +
    `<div class="p2-wx-top">` +
    `<div><div class="p2-wx-city">${esc(w.city)}</div><div class="p2-wx-temp">${w.temp}°C</div></div>` +
    `<div class="p2-wx-right"><div class="p2-wx-bigico">${w.icon}</div><div class="p2-wx-cond">${esc(w.condition)}</div><div class="p2-wx-hl">C:${w.high}°C  T:${w.low}°C</div></div>` +
    `</div>` +
    `<div class="p2-wx-sep"></div>` +
    `<div class="p2-wx-hours">` +
    w.hourly
      .slice(0, 6)
      .map(
        (h) =>
          `<div class="p2-wx-h"><span>${esc(h.label)}</span><b>${h.icon}</b><em>${h.temp}°C</em></div>`
      )
      .join("") +
    `</div></div>`;
}

function fmtSec(s: number): string {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, "0")}`;
}

function renderMediaPopup(): void {
  popupMode = "media";
  volMode = false;
  currentFolder = null;
  ctx.classList.remove("extract-ready");
  const m: MediaState = mediaData || {
    hasSession: false,
    title: "Chưa phát nhạc",
    artist: "Mở Video hoặc phát nhạc",
    sourceApp: "Media",
    playing: false,
    position: 0,
    duration: 0,
    coverDataUrl: null,
  };
  const dur = Math.max(1, m.duration || 0);
  const pct = m.duration > 0 ? Math.min(100, (m.position / dur) * 100) : 0;
  const art = m.coverDataUrl
    ? `<img class="p2-mc-art" src="${esc(m.coverDataUrl)}" alt="" />`
    : `<div class="p2-mc-art">🎵</div>`;

  const activeYtId = resolveActiveYoutubeId(m);
  const effectiveYtId = savedYtId || activeYtId;
  const startSec = Math.max(0, Math.floor(m.position || 0));
  const videoStageHtml = savedVideoUrl
    ? `<video id="p2-inline-vid" class="p2-mc-videl" src="${esc(savedVideoUrl)}" autoplay loop playsinline controls preload="auto"></video>`
    : effectiveYtId
      ? `<iframe id="p2-inline-yt" class="p2-mc-videl" src="https://www.youtube.com/embed/${effectiveYtId}?autoplay=1&mute=${ytMuted ? 1 : 0}&enablejsapi=1&playsinline=1&rel=0&modestbranding=1&start=${startSec}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`
      : `<div class="p2-mc-vidempty">Mở tab YouTube (Extension) để tự đồng bộ, hoặc bấm <b>File</b> / <b>YouTube</b></div>`;

  ctx.innerHTML =
    `<div class="p2-mc-viewport">` +
    `<div class="p2-mc-track${mediaVideoSlide ? " slide-video" : ""}" id="p2-mc-track">` +
    // Slide 1: Music View (exact Screenshot 2)
    `<div class="p2-mc-pane p2-mc-card">` +
    `<div class="p2-mc-top">` +
    art +
    `<div class="p2-mc-info">` +
    `<div class="p2-mc-src">${esc(m.sourceApp || "Media")}</div>` +
    `<div class="p2-mc-title" title="${esc(m.title)}">${esc(m.title || "Now Playing")}</div>` +
    `<div class="p2-mc-artist">${esc(m.artist || "")}</div>` +
    `</div></div>` +
    `<div class="p2-mc-prog">` +
    `<div class="p2-mc-bar" data-mc-seek="1"><i id="p2-mc-pg" style="width:${pct.toFixed(1)}%"></i></div>` +
    `<div class="p2-mc-times"><span id="p2-mc-pos">${fmtSec(m.position)}</span><span>${m.duration > 0 ? fmtSec(m.duration) : "Live"}</span></div>` +
    `</div>` +
    `<div class="p2-mc-ctl">` +
    `<button type="button" data-mc-cmd="prev" title="Bài trước"><svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg></button>` +
    `<button type="button" class="play" data-mc-cmd="toggle" title="Phát / Tạm dừng">${
      m.playing
        ? `<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>`
        : `<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>`
    }</button>` +
    `<button type="button" data-mc-cmd="next" title="Bài sau"><svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg></button>` +
    `<button type="button" class="p2-mc-vid" data-mc-slide="video" title="Trượt sang khung Video (Alt+V)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="14" height="14" rx="2"/><polygon points="22 7 16 10.5 16 13.5 22 17 22 7" fill="currentColor" stroke="none"/></svg></button>` +
    `</div></div>` +
    // Slide 2: Video View (slides horizontally inside the exact same card!)
    `<div class="p2-mc-pane p2-mc-vidpane">` +
    `<div class="p2-mc-vidstage">${videoStageHtml}</div>` +
    (showYtInput
      ? `<div class="p2-mc-ytrow"><input id="p2-mc-ytinp" placeholder="Dán link YouTube…" autocomplete="off" /><button type="button" data-mc-ytgo="1">Phát</button></div>`
      : "") +
    `<div class="p2-mc-vidctl">` +
    `<button type="button" data-mc-slide="music" title="Quay lại Trình phát nhạc">← Nhạc</button>` +
    `<button type="button" data-mc-pickfile="1" title="Chọn file video trên máy (.mp4, .webm)">File</button>` +
    `<button type="button" class="${showYtInput ? "on" : ""}" data-mc-ytbar="1" title="Dán link YouTube">YT</button>` +
    `<button type="button" data-mc-tiktok="1" title="Mở khung lướt TikTok nổi">TikTok</button>` +
    (effectiveYtId && !savedVideoUrl
      ? `<button type="button" class="${ytMuted ? "" : "on"}" data-mc-ytmute="1" title="Bật/tắt tiếng video (tránh vọng 2 tiếng với trình duyệt)">${ytMuted ? "🔇" : "🔊"}</button>`
      : "") +
    `<button type="button" class="${mediaPinned ? "on" : ""}" data-mc-pin="1" title="Ghim nổi khung video độc lập (Alt+V)">📌 Ghim</button>` +
    `</div>` +
    `<input type="file" id="p2-mc-fileinp" accept="video/*" style="display:none" />` +
    `</div>` +
    `</div></div>`;
}

ctx.addEventListener("input", (e) => {
  const inp = e.target as HTMLInputElement | null;
  if (!inp) return;
  if (inp.id === "sm-q" && popupMode === "start") {
    startQuery = inp.value;
    renderStartMenuList();
    return;
  }
  if (!volMode) return;
  if (inp.id === "ctx-vol-r") {
    volState.volume = Number(inp.value);
    volState.muted = volState.volume === 0;
    inp.style.setProperty("--pct", `${volState.volume}%`);
    const b = document.querySelector<HTMLElement>("#ctx-vol-b");
    if (b) b.textContent = volState.muted ? "0" : `${volState.volume}`;
    window.clearTimeout(volDebounce);
    volDebounce = window.setTimeout(() => void setMasterVolume(volState.volume), 35);
  } else if (inp.id === "ctx-br-r") {
    volState.brightness = Number(inp.value);
    inp.style.setProperty("--pct", `${volState.brightness}%`);
    const b = document.querySelector<HTMLElement>("#ctx-br-b");
    if (b) b.textContent = `${volState.brightness}%`;
    brMonitors = brMonitors.map((m) => ({ ...m, brightness: volState.brightness }));
    window.clearTimeout(brDebounce);
    brDebounce = window.setTimeout(() => void setBrightness(volState.brightness), 60);
  } else if (inp.dataset.brMon) {
    const monId = inp.dataset.brMon;
    const val = Number(inp.value);
    inp.style.setProperty("--pct", `${val}%`);
    const lbl = ctx.querySelector<HTMLElement>(`[data-br-val="${CSS.escape(monId)}"]`);
    if (lbl) lbl.textContent = `${val}%`;
    brMonitors = brMonitors.map((m) => (m.id === monId ? { ...m, brightness: val } : m));
    const prevT = monBrDebounces.get(monId);
    if (prevT) window.clearTimeout(prevT);
    monBrDebounces.set(
      monId,
      window.setTimeout(() => void setMonitorBrightness(monId, val), 60)
    );
  }
});

ctx.addEventListener(
  "wheel",
  (e) => {
    if (!volMode) return;
    // Only adjust volume when cursor is directly over the volume slider row (never over device list or empty area)
    const onVolSlider = Boolean((e.target as HTMLElement | null)?.closest(".p2-vol-slider-row"));
    if (!onVolSlider) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 5 : -5;
    volState.volume = Math.max(0, Math.min(100, volState.volume + delta));
    volState.muted = volState.volume === 0;
    const inp = document.querySelector<HTMLInputElement>("#ctx-vol-r");
    const b = document.querySelector<HTMLElement>("#ctx-vol-b");
    if (inp) {
      inp.value = String(volState.volume);
      inp.style.setProperty("--pct", `${volState.volume}%`);
    }
    if (b) b.textContent = volState.muted ? "0" : `${volState.volume}`;
    window.clearTimeout(volDebounce);
    volDebounce = window.setTimeout(() => void setMasterVolume(volState.volume), 35);
  },
  { passive: false }
);

ctx.addEventListener("pointerdown", (e) => {
  if (ctx.innerHTML.trim() === "") {
    closeMenu();
    return;
  }
  if (e.button !== 0 || !currentFolder) return;
  const target = e.target as HTMLElement | null;
  if (!target || target.closest(".ctxw-x") || target.closest("input") || target.closest("button")) return;
  const rowEl = target.closest<HTMLElement>(".fld-app-row");
  if (!rowEl || rowEl.dataset.fidx === undefined) return;
  const fromIdx = Number(rowEl.dataset.fidx);
  if (!currentFolder.apps[fromIdx]) return;
  folderDrag = {
    pointerId: e.pointerId,
    fromIdx,
    rowEl,
    startX: e.clientX,
    startY: e.clientY,
    active: false,
    extractOutside: false,
    overIdx: null,
    overPos: "below",
  };
});

ctx.addEventListener("pointermove", (e) => {
  const st = folderDrag;
  if (!st || e.pointerId !== st.pointerId || !currentFolder) return;
  if (!st.active) {
    if (Math.hypot(e.clientX - st.startX, e.clientY - st.startY) < 6) return;
    st.active = true;
    st.rowEl.classList.add("dragging");
    try {
      ctx.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }

  const rect = ctx.getBoundingClientRect();
  const pad = 16;
  const outside =
    e.clientX < rect.left - pad ||
    e.clientX > rect.right + pad ||
    e.clientY < rect.top - pad ||
    e.clientY > rect.bottom + pad;

  st.extractOutside = outside;
  ctx.classList.toggle("extract-ready", outside);
  const hintEl = ctx.querySelector<HTMLElement>("#fld-drag-hint");
  if (hintEl) {
    const appName = currentFolder.apps[st.fromIdx]?.name || "App";
    hintEl.textContent = outside
      ? `📤 Thả chuột để đưa "${appName}" ra thanh Dock`
      : "↕ Kéo để sắp xếp · Kéo ra ngoài để đưa về Dock";
  }

  ctx.querySelectorAll<HTMLElement>(".fld-app-row").forEach((r) => {
    r.classList.remove("drop-above", "drop-below");
  });
  st.overIdx = null;

  if (!outside) {
    const rows = [...ctx.querySelectorAll<HTMLElement>(".fld-app-row")];
    for (const r of rows) {
      const idx = Number(r.dataset.fidx);
      if (idx === st.fromIdx) continue;
      const rr = r.getBoundingClientRect();
      if (e.clientY >= rr.top && e.clientY <= rr.bottom) {
        const pos = e.clientY < rr.top + rr.height / 2 ? "above" : "below";
        st.overIdx = idx;
        st.overPos = pos;
        r.classList.add(pos === "above" ? "drop-above" : "drop-below");
        break;
      }
    }
  }
});

const finishFolderDrag = (e: PointerEvent) => {
  const st = folderDrag;
  if (!st || e.pointerId !== st.pointerId) return;
  folderDrag = null;
  try {
    ctx.releasePointerCapture(e.pointerId);
  } catch {
    // ignore
  }
  st.rowEl.classList.remove("dragging");
  ctx.classList.remove("extract-ready");
  ctx.querySelectorAll<HTMLElement>(".fld-app-row").forEach((r) => {
    r.classList.remove("drop-above", "drop-below");
  });

  if (!st.active || !currentFolder) return;
  suppressRowClick = true;
  window.setTimeout(() => {
    suppressRowClick = false;
  }, 120);

  if (st.extractOutside) {
    const idx = st.fromIdx;
    const nextApps = currentFolder.apps.filter((_, i) => i !== idx);
    currentFolder = { ...currentFolder, apps: nextApps };
    void safeEmit("folder:mutate", {
      action: "extract-app",
      folderId: currentFolder.id,
      index: idx,
    });
    if (nextApps.length === 0) {
      closeMenu();
    } else {
      renderFolderMenu(currentFolder);
    }
    return;
  }

  if (st.overIdx !== null && st.overIdx !== st.fromIdx) {
    const list = [...currentFolder.apps];
    const [moved] = list.splice(st.fromIdx, 1);
    let insertAt = list.findIndex((_, origI) => {
      const actualIdx = origI >= st.fromIdx ? origI + 1 : origI;
      return actualIdx === st.overIdx;
    });
    if (insertAt < 0) insertAt = list.length;
    if (st.overPos === "below") insertAt += 1;
    list.splice(insertAt, 0, moved);
    currentFolder = { ...currentFolder, apps: list };
    renderFolderMenu(currentFolder);
    void safeEmit("folder:mutate", {
      action: "reorder-apps",
      folderId: currentFolder.id,
      apps: list,
    });
  } else {
    const hintEl = ctx.querySelector<HTMLElement>("#fld-drag-hint");
    if (hintEl) hintEl.textContent = "↕ Kéo để sắp xếp · Kéo ra ngoài để đưa về Dock";
  }
};

ctx.addEventListener("pointerup", finishFolderDrag);
ctx.addEventListener("pointercancel", finishFolderDrag);

ctx.addEventListener("click", (e) => {
  if (ctx.innerHTML.trim() === "") {
    closeMenu();
    return;
  }
  if (suppressRowClick) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const target = e.target as HTMLElement | null;
  if (!target) return;

  // Calendar interactions (merged into contextmenu to save 1 persistent WebView2)
  if (popupMode === "calendar") {
    if (handleCalendarClick(ctx, target)) return;
    return;
  }

  // Custom System Tray interactions
  if (popupMode === "systray") {
    if (target.closest("[data-st-edit]")) {
      e.stopPropagation();
      trayPinEditMode = !trayPinEditMode;
      renderSystrayPopup();
      return;
    }
    if (target.closest("[data-st-ref]")) {
      void refreshSystrayIcons();
      return;
    }
    if (target.closest("[data-st-native]")) {
      closeMenu();
      void openTrayOverflow();
      return;
    }
    const tile = target.closest<HTMLElement>("[data-st-i]");
    if (tile?.dataset.stI !== undefined) {
      if (trayPinEditMode && tile.dataset.stPinKey) {
        e.stopPropagation();
        togglePinnedTrayProc(tile.dataset.stPinKey);
        renderSystrayPopup();
        return;
      }
      const ic = trayIcons[Number(tile.dataset.stI)];
      if (ic) {
        closeMenu();
        void invokeSystrayIcon(ic.hwnd, ic.uid, ic.callbackMsg, ic.version, "left").then((err) => {
          if (err) {
            void pushNotification(
              {
                title: "🔒 Cần quyền Admin",
                body: "App này đang chạy quyền Admin — hãy bật 'Khởi động lại với quyền Admin' trong Cài đặt → Game & Hệ thống (hoặc bấm ↗ khay gốc).",
              },
              currentPos
            );
          }
        });
      }
      return;
    }
  }

  // Custom Start Menu interactions
  if (popupMode === "start") {
    const smInp = target.closest<HTMLInputElement>("#sm-q");
    if (smInp) {
      if (!document.hasFocus()) void focusWindowInput("contextmenu").then(() => smInp.focus());
      else if (document.activeElement !== smInp) smInp.focus();
      return;
    }
    const launchBtn = target.closest<HTMLElement>("[data-sm-launch]");
    if (launchBtn?.dataset.smLaunch) {
      void activateApp(null, launchBtn.dataset.smLaunch);
      closeMenu();
      return;
    }
    const actBtn = target.closest<HTMLElement>("[data-sm-act]");
    if (actBtn?.dataset.smAct) {
      const act = actBtn.dataset.smAct;
      if (act === "settings") {
        closeMenu();
        void toggleSettingsWindow(true);
      } else if (act === "lock") {
        closeMenu();
        void executeMacro("app", "rundll32.exe user32.dll,LockWorkStation");
      } else if (act === "sleep") {
        closeMenu();
        void executeMacro("app", "rundll32.exe powrprof.dll,SetSuspendState 0,1,0");
      } else if (act === "restart" || act === "shutdown") {
        if (powerConfirmKey !== act) {
          powerConfirmKey = act;
          window.clearTimeout(powerConfirmTimer);
          actBtn.classList.add("confirming");
          actBtn.textContent = act === "restart" ? "Xác nhận?" : "Tắt ngay?";
          powerConfirmTimer = window.setTimeout(() => {
            powerConfirmKey = null;
            if (popupMode === "start") renderStartMenuPopup();
          }, 3000);
          return;
        }
        closeMenu();
        void executeMacro("app", act === "restart" ? "shutdown /r /t 2" : "shutdown /s /t 2");
      }
      return;
    }
  }

  // Custom Quick Settings interactions
  if (popupMode === "quick") {
    const qsBtn = target.closest<HTMLElement>("[data-qs]");
    if (qsBtn?.dataset.qs) {
      const act = qsBtn.dataset.qs;
      if (act === "wifi") {
        closeMenu();
        void openWifiSettings();
      } else if (act === "win-settings") {
        closeMenu();
        void executeMacro("url", "ms-settings:");
      } else if (act === "lang") {
        void switchInputLanguage();
        quickState.layout = quickState.layout === "VIE" ? "ENG" : "VIE";
        renderQuickSettingsPopup();
      } else if (act === "eco") {
        quickState.ecoMode = !quickState.ecoMode;
        void safeEmit("settings:update", { ecoMode: quickState.ecoMode });
        renderQuickSettingsPopup();
      } else if (act === "island") {
        quickState.dynamicIsland = !quickState.dynamicIsland;
        void safeEmit("settings:update", { dynamicIsland: quickState.dynamicIsland });
        renderQuickSettingsPopup();
      } else if (act === "snip") {
        closeMenu();
        void executeMacro("url", "ms-screenclip:");
      } else if (act === "tm") {
        closeMenu();
        void openTaskManager();
      } else if (act === "lock") {
        closeMenu();
        void executeMacro("app", "rundll32.exe user32.dll,LockWorkStation");
      }
      return;
    }
  }

  if (target.closest("[data-qs-wifi-list]")) {
    qsSubView = "wifi";
    wifiLoading = true;
    wifiStatusMsg = "";
    wifiPromptSsid = null;
    renderQuickSettingsPopup();
    void listWifiNetworks().then((list) => {
      wifiLoading = false;
      wifiNetworks = list || [];
      if (popupMode === "quick" && qsSubView === "wifi") renderQuickSettingsPopup();
    });
    return;
  }

  if (target.closest("[data-qs-br-list]")) {
    qsSubView = "brightness";
    renderQuickSettingsPopup();
    void listBrightnessMonitors().then((list) => {
      if (list) brMonitors = list;
      if (popupMode === "quick" && qsSubView === "brightness") renderQuickSettingsPopup();
    });
    return;
  }

  if (target.closest("[data-qs-back]")) {
    qsSubView = "main";
    wifiPromptSsid = null;
    wifiStatusMsg = "";
    renderQuickSettingsPopup();
    return;
  }

  if (target.closest("[data-wifi-scan]")) {
    wifiLoading = true;
    wifiStatusMsg = "";
    renderQuickSettingsPopup();
    void listWifiNetworks().then((list) => {
      wifiLoading = false;
      wifiNetworks = list || [];
      if (popupMode === "quick" && qsSubView === "wifi") renderQuickSettingsPopup();
    });
    return;
  }

  if (target.closest("[data-wifi-win]")) {
    void openWifiSettings();
    closeMenu();
    return;
  }

  const wifiPwGo = target.closest<HTMLElement>("[data-wifi-pwgo]");
  if (wifiPwGo?.dataset.wifiPwgo) {
    const ssid = wifiPwGo.dataset.wifiPwgo;
    const pw = document.querySelector<HTMLInputElement>("#p2-wifi-pwinp")?.value || "";
    if (!pw.trim()) {
      wifiStatusMsg = "Vui lòng nhập mật khẩu Wi-Fi";
      renderQuickSettingsPopup();
      return;
    }
    wifiStatusMsg = `⏳ Đang kết nối ${ssid}…`;
    wifiPromptSsid = null;
    renderQuickSettingsPopup();
    void connectWifiNetwork(ssid, pw)
      .then(() => {
        wifiStatusMsg = `✅ Đã kết nối ${ssid}`;
        return listWifiNetworks();
      })
      .then((list) => {
        if (list) wifiNetworks = list;
        if (popupMode === "quick" && qsSubView === "wifi") renderQuickSettingsPopup();
      })
      .catch((err) => {
        wifiStatusMsg = `❌ ${String(err || "Kết nối thất bại")}`;
        if (popupMode === "quick" && qsSubView === "wifi") renderQuickSettingsPopup();
      });
    return;
  }

  const wifiRow = target.closest<HTMLElement>("[data-wifi-ssid]");
  if (wifiRow?.dataset.wifiSsid) {
    const ssid = wifiRow.dataset.wifiSsid;
    const isConn = wifiRow.dataset.wifiConn === "1";
    const isSaved = wifiRow.dataset.wifiSaved === "1";
    const isSec = wifiRow.dataset.wifiSec === "1";
    if (isConn) {
      wifiStatusMsg = `⏳ Đang ngắt kết nối ${ssid}…`;
      renderQuickSettingsPopup();
      void disconnectWifi()
        .then(() => listWifiNetworks())
        .then((list) => {
          wifiStatusMsg = "Đã ngắt kết nối Wi-Fi";
          if (list) wifiNetworks = list;
          if (popupMode === "quick" && qsSubView === "wifi") renderQuickSettingsPopup();
        });
      return;
    }
    if (!isSaved && isSec) {
      wifiPromptSsid = wifiPromptSsid === ssid ? null : ssid;
      wifiStatusMsg = "";
      renderQuickSettingsPopup();
      window.setTimeout(() => {
        const inp = document.querySelector<HTMLInputElement>("#p2-wifi-pwinp");
        if (inp) {
          if (document.hasFocus()) inp.focus();
          else void focusWindowInput("contextmenu").then(() => inp.focus());
        }
      }, 40);
      return;
    }
    wifiStatusMsg = `⏳ Đang kết nối ${ssid}…`;
    renderQuickSettingsPopup();
    void connectWifiNetwork(ssid)
      .then(() => {
        wifiStatusMsg = `✅ Đã kết nối ${ssid}`;
        return listWifiNetworks();
      })
      .then((list) => {
        if (list) wifiNetworks = list;
        if (popupMode === "quick" && qsSubView === "wifi") renderQuickSettingsPopup();
      })
      .catch((err) => {
        wifiStatusMsg = `❌ ${String(err || "Kết nối thất bại")}`;
        if (popupMode === "quick" && qsSubView === "wifi") renderQuickSettingsPopup();
      });
    return;
  }

  if (target.closest("[data-vol-mute]") && volMode) {
    void toggleMute().then((st) => {
      if (st) {
        volState.volume = st.volume;
        volState.muted = st.muted;
      } else {
        volState.muted = !volState.muted;
      }
      if (popupMode === "quick") renderQuickSettingsPopup();
      else renderVolumePopup();
    });
    return;
  }

  const inp = target.closest<HTMLInputElement>("#ctx-fld-inp");
  if (inp) {
    if (!document.hasFocus()) {
      void focusWindowInput("contextmenu").then(() => inp.focus());
    } else if (document.activeElement !== inp) {
      inp.focus();
    }
    return;
  }

  if (currentFolder) {
    const cBtn = target.closest<HTMLElement>("[data-fcolor]");
    if (cBtn?.dataset.fcolor) {
      currentFolder = { ...currentFolder, color: cBtn.dataset.fcolor };
      renderFolderMenu(currentFolder);
      void safeEmit("folder:mutate", {
        action: "color",
        folderId: currentFolder.id,
        color: cBtn.dataset.fcolor,
      });
      return;
    }

    const rmBtn = target.closest<HTMLElement>("[data-frm]");
    if (rmBtn?.dataset.frm !== undefined) {
      e.stopPropagation();
      const idx = Number(rmBtn.dataset.frm);
      currentFolder = {
        ...currentFolder,
        apps: currentFolder.apps.filter((_, i) => i !== idx),
      };
      renderFolderMenu(currentFolder);
      void safeEmit("folder:mutate", {
        action: "remove-app",
        folderId: currentFolder.id,
        index: idx,
      });
      return;
    }

    if (target.closest("[data-fdel]")) {
      void safeEmit("folder:mutate", {
        action: "delete",
        folderId: currentFolder.id,
      });
      closeMenu();
      return;
    }
  }

  const closeOne = target.closest<HTMLElement>("[data-close]");
  if (closeOne?.dataset.close) {
    void closeAppWindow(Number(closeOne.dataset.close));
    closeMenu();
    return;
  }

  const focusOne = target.closest<HTMLElement>("[data-focus]");
  if (focusOne?.dataset.focus) {
    void activateApp(Number(focusOne.dataset.focus), "", true);
    closeMenu();
    return;
  }

  // antiSky dock pro 2 — Output Device switcher, Quick Settings 6 tiles, Sound settings, Media controls
  if (target.closest("[data-st-edit]")) {
    e.stopPropagation();
    trayPinEditMode = !trayPinEditMode;
    renderSystrayPopup();
    return;
  }

  if (popupMode === "systray" && trayPinEditMode) {
    const stTile = target.closest<HTMLElement>("[data-st-pin-key]");
    if (stTile?.dataset.stPinKey) {
      e.stopPropagation();
      togglePinnedTrayProc(stTile.dataset.stPinKey);
      renderSystrayPopup();
      return;
    }
  }

  const slideBtn = target.closest<HTMLElement>("[data-mc-slide]");
  if (slideBtn?.dataset.mcSlide) {
    mediaVideoSlide = slideBtn.dataset.mcSlide === "video";
    const track = document.querySelector<HTMLElement>("#p2-mc-track");
    if (track) {
      track.classList.toggle("slide-video", mediaVideoSlide);
    } else {
      renderMediaPopup();
    }
    return;
  }

  if (target.closest("[data-mc-pickfile]")) {
    const fi = document.querySelector<HTMLInputElement>("#p2-mc-fileinp");
    if (fi) {
      filePickerOpen = true;
      fi.onchange = async () => {
        filePickerOpen = false;
        const f = fi.files?.[0];
        if (!f) return;
        // Play immediately via ObjectURL so it NEVER fails or lags, then persist in background
        savedYtId = null;
        savedVideoUrl = URL.createObjectURL(f);
        showYtInput = false;
        mediaVideoSlide = true;
        renderMediaPopup();
        try {
          const ext = (f.name.split(".").pop() || "mp4").toLowerCase();
          const buf = new Uint8Array(await f.arrayBuffer());
          const savedName = await saveMediaFile("video", ext, Array.from(buf));
          if (savedName) savedVideoUrl = mediaProtocolUrl(savedName);
        } catch {
          // ObjectURL already playing smoothly
        }
      };
      fi.click();
      // Safety unlock if user cancels file dialog
      window.setTimeout(() => {
        filePickerOpen = false;
      }, 15_000);
    }
    return;
  }

  if (target.closest("[data-mc-ytbar]")) {
    showYtInput = !showYtInput;
    renderMediaPopup();
    if (showYtInput) {
      window.setTimeout(() => document.querySelector<HTMLInputElement>("#p2-mc-ytinp")?.focus(), 40);
    }
    return;
  }

  if (target.closest("[data-mc-ytgo]")) {
    const val = document.querySelector<HTMLInputElement>("#p2-mc-ytinp")?.value.trim() || "";
    const id = extractYtId(val);
    if (id) {
      savedVideoUrl = null;
      savedYtId = id;
      showYtInput = false;
      mediaVideoSlide = true;
      renderMediaPopup();
    }
    return;
  }

  if (target.closest("[data-mc-ytmute]")) {
    ytMuted = !ytMuted;
    const ytFrame = document.querySelector<HTMLIFrameElement>("#p2-inline-yt");
    if (ytFrame) {
      ytFrame.contentWindow?.postMessage(
        JSON.stringify({ event: "command", func: ytMuted ? "mute" : "unMute", args: [] }),
        "*"
      );
    }
    const btn = target.closest<HTMLElement>("[data-mc-ytmute]");
    if (btn) {
      btn.textContent = ytMuted ? "🔇" : "🔊";
      btn.classList.toggle("on", !ytMuted);
    }
    return;
  }

  if (target.closest("[data-mc-tiktok]")) {
    closeMenu();
    void safeInvoke("toggle_tiktok_window", { open: null });
    return;
  }

  if (target.closest("[data-mc-pin]")) {
    const payload = {
      ytId: savedYtId || resolveActiveYoutubeId(mediaData),
      videoUrl: savedVideoUrl,
      position: mediaData?.position || 0,
      muted: ytMuted,
    };
    closeMenu();
    void safeInvoke("toggle_video_player", { open: true, payload });
    return;
  }

  const devRow = target.closest<HTMLElement>("[data-dev-id]");
  if (devRow?.dataset.devId) {
    const devId = devRow.dataset.devId;
    outputDevices = outputDevices.map((d) => ({ ...d, isDefault: d.id === devId }));
    renderVolumePopup();
    void setDefaultAudioOutput(devId).then((updated) => {
      if (updated) {
        outputDevices = updated;
        if (popupMode === "volume") renderVolumePopup();
      }
    });
    return;
  }

  if (target.closest("[data-sound-settings]")) {
    void openSoundSettings();
    closeMenu();
    return;
  }

  const p2Qs = target.closest<HTMLElement>("[data-p2-qs]");
  if (p2Qs?.dataset.p2Qs) {
    const key = p2Qs.dataset.p2Qs;
    if (key === "wifi" || key === "bluetooth") {
      // Optimistic in-place toggle + sync real WinRT Radio state (1-click without closing popup!)
      if (key === "wifi") {
        quickToggles.wifi = !quickToggles.wifi;
        quickState.online = quickToggles.wifi;
      } else {
        quickToggles.bluetooth = !quickToggles.bluetooth;
      }
      renderQuickSettingsPopup();
      void openQuickSettingUri(key).then(() =>
        window.setTimeout(() => {
          void getQuickToggles().then((fresh) => {
            if (fresh && popupMode === "quick") {
              quickToggles = fresh;
              quickState.online = fresh.wifi;
              renderQuickSettingsPopup();
            }
          });
        }, 450)
      );
      return;
    }
    void openQuickSettingUri(key);
    closeMenu();
    return;
  }

  const mcCmd = target.closest<HTMLElement>("[data-mc-cmd]");
  if (mcCmd?.dataset.mcCmd) {
    void mediaControl(mcCmd.dataset.mcCmd as "toggle" | "next" | "prev");
    return;
  }

  const mcSeek = target.closest<HTMLElement>("[data-mc-seek]");
  if (mcSeek && mediaData && mediaData.duration > 0) {
    const r = mcSeek.getBoundingClientRect();
    const sec = Math.max(
      0,
      Math.min(mediaData.duration, Math.round(((e.clientX - r.left) / r.width) * mediaData.duration))
    );
    mediaData = { ...mediaData, position: sec };
    renderMediaPopup();
    void mediaControl("seek", sec);
    return;
  }

  const newWin = target.closest<HTMLElement>("[data-new]");
  if (newWin?.dataset.new) {
    const runHwnd = newWin.dataset.hwnd ? Number(newWin.dataset.hwnd) : null;
    void activateApp(runHwnd && Number.isFinite(runHwnd) ? runHwnd : null, newWin.dataset.new, Boolean(runHwnd));
    closeMenu();
    return;
  }

  const pinBtn = target.closest<HTMLElement>("[data-pin]");
  if (pinBtn) {
    const isPinned = pinBtn.dataset.pinned === "1";
    const id = pinBtn.dataset.pin || "";
    const name = pinBtn.dataset.name || "";
    const path = pinBtn.dataset.path || "";
    if (isPinned) {
      void unpinApp(id);
      void pushNotification({ title: "📌 Đã bỏ ghim", body: name }, currentPos);
    } else {
      void pinApp(name, path);
      void pushNotification({ title: "📌 Đã ghim lên Dock", body: name }, currentPos);
    }
    closeMenu();
    return;
  }

  const closeAll = target.closest<HTMLElement>("[data-close-all]");
  if (closeAll?.dataset.closeAll) {
    closeAll.dataset.closeAll.split(",").forEach((h) => void closeAppWindow(Number(h)));
    closeMenu();
  }
});

ctx.addEventListener("contextmenu", (e) => {
  if (popupMode !== "systray") return;
  const tile = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-st-i]");
  if (!tile || tile.dataset.stI === undefined) return;
  e.preventDefault();
  const ic = trayIcons[Number(tile.dataset.stI)];
  if (ic) {
    closeMenu();
    void invokeSystrayIcon(ic.hwnd, ic.uid, ic.callbackMsg, ic.version, "right").then((err) => {
      if (err) {
        void pushNotification(
          {
            title: "🔒 Cần quyền Admin",
            body: "App này đang chạy quyền Admin — hãy bật 'Khởi động lại với quyền Admin' trong Cài đặt → Game & Hệ thống (hoặc bấm ↗ khay gốc).",
          },
          currentPos
        );
      }
    });
  }
});

ctx.addEventListener("mouseover", (e) => {
  if (popupMode !== "systray") return;
  const tile = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-st-i]");
  const tipEl = document.querySelector<HTMLElement>("#st-tip");
  if (tile?.dataset.stI !== undefined && tipEl) {
    const ic = trayIcons[Number(tile.dataset.stI)];
    if (ic) tipEl.textContent = ic.tooltip || ic.processName;
  }
});

ctx.addEventListener("keydown", (e) => {
  if (popupMode === "calendar" && handleCalendarKeydown(ctx, e)) {
    return;
  }
  if (popupMode === "start" && e.key === "Enter") {
    const first = ctx.querySelector<HTMLElement>("[data-sm-launch]");
    if (first?.dataset.smLaunch) {
      e.preventDefault();
      void activateApp(null, first.dataset.smLaunch);
      closeMenu();
      return;
    }
  }
  const inp = (e.target as HTMLElement | null)?.closest<HTMLInputElement>("#ctx-fld-inp");
  if (inp && e.key === "Enter" && currentFolder) {
    e.preventDefault();
    const nextName = inp.value.trim();
    if (nextName) {
      currentFolder = { ...currentFolder, name: nextName };
      void safeEmit("folder:mutate", {
        action: "rename",
        folderId: currentFolder.id,
        name: nextName,
      });
      inp.blur();
    }
  }
});

ctx.addEventListener("change", (e) => {
  const chk = (e.target as HTMLElement | null)?.closest<HTMLInputElement>("#p2-fld-names-chk");
  if (chk && currentFolder) {
    let map: Record<string, boolean> = {};
    try {
      map = JSON.parse(localStorage.getItem("antisky_fld_show_names") || "{}") || {};
    } catch {
      map = {};
    }
    map[currentFolder.id] = chk.checked;
    try {
      localStorage.setItem("antisky_fld_show_names", JSON.stringify(map));
    } catch {
      // ignore
    }
    currentFolder = { ...currentFolder, showNames: chk.checked };
    ctx.querySelector(".p2-fld-grid")?.classList.toggle("no-names", !chk.checked);
    void safeEmit("folder:mutate", {
      action: "toggle-names",
      folderId: currentFolder.id,
      showNames: chk.checked,
    });
    return;
  }
  const inp = (e.target as HTMLElement | null)?.closest<HTMLInputElement>("#ctx-fld-inp");
  if (inp && currentFolder) {
    const nextName = inp.value.trim();
    if (nextName) {
      currentFolder = { ...currentFolder, name: nextName };
      void safeEmit("folder:mutate", {
        action: "rename",
        folderId: currentFolder.id,
        name: nextName,
      });
    }
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeMenu();
});

window.addEventListener("focus", () => {
  window.clearTimeout(blurTimer);
});

window.addEventListener("blur", () => {
  window.clearTimeout(blurTimer);
  // Never auto-close while picking a video file, dragging a folder, or when Media/Video card is pinned!
  if (folderDrag?.active || filePickerOpen || (popupMode === "media" && mediaPinned) || Date.now() - openedAt < 520) {
    return;
  }
  blurTimer = window.setTimeout(() => {
    if (
      !document.hasFocus() &&
      !folderDrag?.active &&
      !filePickerOpen &&
      !(popupMode === "media" && mediaPinned) &&
      Date.now() - openedAt >= 520
    ) {
      closeMenu();
    }
  }, 180);
});

void safeListen<DockSettings>("settings:sync", (s) => {
  currentPos = s.pos;
  applyThemeTokens(s);
});

void safeListen<DockAppEntry>("ctxmenu:data", (entry) => {
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  renderMenu(entry);
});

void safeListen<AppFolder>("ctxmenu:folder", (folder) => {
  ctx.classList.remove("p2-cal-card");
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  renderFolderMenu(folder);
});

void safeListen<{
  volume: number;
  muted: boolean;
  brightness: number;
  devices?: AudioOutputDevice[];
}>("ctxmenu:volume", (v) => {
  ctx.classList.remove("p2-cal-card");
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  volState = {
    volume: typeof v.volume === "number" ? v.volume : volState.volume,
    muted: Boolean(v.muted),
    brightness: typeof v.brightness === "number" ? v.brightness : volState.brightness,
  };
  if (Array.isArray(v.devices)) {
    outputDevices = v.devices;
  }
  renderVolumePopup();
});

void safeListen<AudioState>("audio:sync", (a) => {
  volState.volume = a.volume;
  volState.muted = a.muted;
  if (volMode) {
    const r = document.querySelector<HTMLInputElement>("#ctx-vol-r");
    const b = document.querySelector<HTMLElement>("#ctx-vol-b");
    const btn = ctx.querySelector<HTMLElement>("[data-vol-mute]");
    if (r) r.value = String(a.volume);
    if (b) b.textContent = a.muted ? "Tắt" : `${a.volume}%`;
    if (btn) btn.textContent = a.muted || !a.volume ? "🔇" : a.volume < 35 ? "🔈" : "🔊";
  }
});

void safeListen<TrayIconEntry[]>("ctxmenu:systray", (icons) => {
  ctx.classList.remove("p2-cal-card");
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  trayIcons = Array.isArray(icons) ? icons : [];
  renderSystrayPopup();
});

void safeListen<TrayIconEntry[]>("ctxmenu:systray-update", (icons) => {
  trayIcons = Array.isArray(icons) ? icons : [];
  if (popupMode === "systray") renderSystrayPopup();
});

void safeListen("ctxmenu:start", () => {
  ctx.classList.remove("p2-cal-card");
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  startQuery = "";
  renderStartMenuPopup();
  void getDockApps().then((apps) => {
    if (apps) {
      startPinned = apps.filter((a) => a.pinned);
      if (popupMode === "start") renderStartMenuList();
    }
  });
  if (!startInstalled.length) {
    void listInstalledApps().then((list) => {
      if (list) {
        startInstalled = list;
        if (popupMode === "start") renderStartMenuList();
      }
    });
  }
});

void safeListen<{
  online: boolean;
  layout: string;
  volume: number;
  muted: boolean;
  brightness: number;
  ecoMode: boolean;
  dynamicIsland: boolean;
  toggles?: QuickTogglesState;
}>("ctxmenu:quick", (q) => {
  ctx.classList.remove("p2-cal-card");
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  quickState = {
    online: Boolean(q.online),
    layout: q.layout || "VIE",
    ecoMode: Boolean(q.ecoMode),
    dynamicIsland: Boolean(q.dynamicIsland),
  };
  volState = {
    volume: typeof q.volume === "number" ? q.volume : volState.volume,
    muted: Boolean(q.muted),
    brightness: typeof q.brightness === "number" ? q.brightness : volState.brightness,
  };
  if (q.toggles) {
    quickToggles = q.toggles;
  }
  qsSubView = "main";
  wifiPromptSsid = null;
  wifiStatusMsg = "";
  renderQuickSettingsPopup();
  void listBrightnessMonitors().then((list) => {
    if (list && list.length) {
      brMonitors = list;
      if (popupMode === "quick" && qsSubView === "main") renderQuickSettingsPopup();
    }
  });
});

void safeListen<WeatherForecastPayload>("ctxmenu:weather", (w) => {
  ctx.classList.remove("p2-cal-card");
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  weatherData = w;
  renderWeatherPopup();
});

void safeListen<MediaState & { openVideo?: boolean }>("ctxmenu:media", (m) => {
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  if (m && typeof m.openVideo === "boolean") {
    mediaVideoSlide = m.openVideo;
  } else {
    mediaVideoSlide = false;
  }
  if (m && m.title !== undefined) mediaData = m;
  renderMediaPopup();
});

void safeListen<MediaState>("media:sync", (m) => {
  const prevPlaying = mediaData?.playing;
  const prevTitle = mediaData?.title;
  mediaData = m;
  if (popupMode === "media") {
    // Update progress in-place so active <video> or YouTube <iframe> NEVER stutters or resets!
    const pg = document.querySelector<HTMLElement>("#p2-mc-pg");
    const posEl = document.querySelector<HTMLElement>("#p2-mc-pos");
    if (pg && posEl) {
      const dur = Math.max(1, m.duration || 0);
      const pct = m.duration > 0 ? Math.min(100, (m.position / dur) * 100) : 0;
      pg.style.width = `${pct.toFixed(1)}%`;
      posEl.textContent = fmtSec(m.position);
    }
    // Sync Play/Pause with embedded YouTube iframe via postMessage without reloading
    const ytFrame = document.querySelector<HTMLIFrameElement>("#p2-inline-yt");
    if (ytFrame && prevPlaying !== undefined && prevPlaying !== m.playing) {
      ytFrame.contentWindow?.postMessage(
        JSON.stringify({ event: "command", func: m.playing ? "playVideo" : "pauseVideo", args: [] }),
        "*"
      );
    }
    // If song title changed while auto-synced to YouTube extension, refresh to the new video
    if (mediaVideoSlide && !savedVideoUrl && !savedYtId && prevTitle && m.title && prevTitle !== m.title) {
      renderMediaPopup();
    } else if (!pg && !mediaVideoSlide) {
      renderMediaPopup();
    }
  }
});

let browserYtTabs: Array<{ id: string; title: string; active?: boolean }> = [];
let ytMuted = true;

function extractYtIdFromUrl(url: string): string | null {
  return (url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/) || [])[1] ?? null;
}

function updateYtTabsFromList(list: TabItem[]): void {
  browserYtTabs = list
    .map((t) => ({ id: extractYtIdFromUrl(t.url || "") || "", title: t.title || "", active: t.active }))
    .filter((x) => Boolean(x.id));
  if (popupMode === "media" && mediaVideoSlide && !savedVideoUrl && !savedYtId) {
    const existing = document.querySelector<HTMLIFrameElement>("#p2-inline-yt");
    const nextId = resolveActiveYoutubeId(mediaData);
    if (nextId && (!existing || !existing.src.includes(`/embed/${nextId}`))) {
      renderMediaPopup();
    }
  }
}

function resolveActiveYoutubeId(m: MediaState | null): string | null {
  if (!browserYtTabs.length) return null;
  const tl = (m?.title || "").toLowerCase().trim();
  if (tl) {
    const hit = browserYtTabs.find((x) => x.title.toLowerCase().includes(tl.slice(0, 18)));
    if (hit) return hit.id;
  }
  return (browserYtTabs.find((x) => x.active) || browserYtTabs[0])?.id || null;
}

void safeListen<TabItem[]>("tabs:sync", (list) => {
  if (Array.isArray(list)) updateYtTabsFromList(list);
});

void safeListen<{ tabs?: TabItem[] }>("browser:tabs", (p) => {
  if (Array.isArray(p?.tabs)) updateYtTabsFromList(p.tabs);
});

void safeListen("ctxmenu:calendar", () => {
  popupMode = "calendar";
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  renderCalendarInto(ctx);
  void safeEmit("calendar:request");
});

void safeListen<CalendarState>("calendar:state", (next) => {
  setCalendarState(next);
  if (popupMode === "calendar") {
    openedAt = Date.now();
    window.clearTimeout(blurTimer);
    renderCalendarInto(ctx);
  }
});

void safeListen("ctxmenu:close", () => {
  closeMenu();
});

void safeListen("ctxmenu:outside-click", () => {
  if (
    !folderDrag?.active &&
    !filePickerOpen &&
    !(popupMode === "media" && mediaPinned) &&
    Date.now() - openedAt >= 260
  ) {
    closeMenu();
  }
});

void safeListen("window:switched", () => {
  if (
    !folderDrag?.active &&
    !filePickerOpen &&
    !(popupMode === "media" && mediaPinned) &&
    Date.now() - openedAt >= 350
  ) {
    closeMenu();
  }
});

void safeEmit("settings:request");
