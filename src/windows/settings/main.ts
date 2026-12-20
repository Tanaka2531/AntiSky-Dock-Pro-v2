import "../../styles/tokens.css";
import "../../styles/popups.css";
import "../../styles/widgets-responsive.css";

import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  applyThemeTokens,
  DEFAULT_SETTINGS,
  esc,
  INITIAL_SCENES,
  type DockSettings,
  type InstalledAppEntry,
  type MacroType,
  type MonitorInfo,
  type SceneItem,
  type ShortcutItem,
} from "../../core/state";
import {
  areDesktopIconsVisible,
  checkGithubUpdate,
  executeMacro,
  exportBackup,
  focusWindowInput,
  getAutostart,
  importBackup,
  installGithubUpdate,
  isRunningAsAdmin,
  isTauri,
  listInstalledApps,
  listMonitors,
  openLogsFolder,
  pinApp,
  pushNotification,
  restartAsAdmin,
  restoreSystemTaskbar,
  safeEmit,
  safeListen,
  setAutostart,
  startColorPicker,
  startScreenshotSnip,
  toggleDesktopIcons,
  toggleLauncherWindow,
  toggleSettingsWindow,
  type UpdateCheckResult,
} from "../../core/tauri-bridge";

type SettingsTab = "pro2" | "widget" | "horiz" | "vert" | "system" | "widgets" | "shortcuts" | "apps";

const cd = document.querySelector<HTMLElement>("#cd")!;
let S: DockSettings = { ...DEFAULT_SETTINGS };
let SCN: SceneItem[] = INITIAL_SCENES.map((s) => ({ ...s }));
let SC_LIST: ShortcutItem[] = [];
let sci = -1;
let monitors: MonitorInfo[] = [];
let installedApps: InstalledAppEntry[] = [];
let appQuery = "";
let activeTab: SettingsTab = "pro2";
let autostartOn = false;
let runningAsAdmin = false;
let desktopIconsOn = true;
let showGeminiKey = false;
let geminiKeyDraft: string | null = null;
let geminiSysDraft: string | null = null;
let geminiModels: string[] = [];
let geminiLoadingModels = false;
let geminiTesting = false;
let geminiTestMsg = "";
let geminiTestOk: boolean | null = null;
let macroTypeSelected: MacroType = "app";

async function fetchGeminiModels(apiKey: string, silent = false): Promise<string[]> {
  const key = apiKey.trim();
  if (!key) return [];
  geminiLoadingModels = true;
  if (!silent) {
    geminiTestOk = null;
    geminiTestMsg = "⏳ Đang lấy danh sách model khả dụng từ Google Gemini…";
  }
  drawS();
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || `HTTP ${res.status}`);
    }
    const rawList: Array<{ name?: string; supportedGenerationMethods?: string[] }> = Array.isArray(data?.models)
      ? data.models
      : [];
    const usable = rawList
      .filter(
        (m) =>
          typeof m.name === "string" &&
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes("generateContent") &&
          m.name.toLowerCase().includes("gemini")
      )
      .map((m) => m.name!.replace(/^models\//, ""))
      .filter((id) => !id.includes("embedding") && !id.includes("aqa") && !id.includes("imagen"))
      .sort((a, b) => b.localeCompare(a));

    geminiModels = usable;
    geminiLoadingModels = false;
    if (usable.length) {
      if (!S.geminiModel || !usable.includes(S.geminiModel)) {
        const preferred =
          usable.find((id) => id.includes("flash-lite")) ||
          usable.find((id) => id.includes("flash")) ||
          usable[0];
        S.geminiModel = preferred;
      }
      S.geminiModelsList = usable;
      S.geminiApiKey = key;
      void safeEmit("settings:update", {
        geminiApiKey: key,
        geminiModel: S.geminiModel,
        geminiModelsList: usable,
      });
      if (!silent) {
        geminiTestOk = true;
        geminiTestMsg = `✅ Tìm thấy ${usable.length} model sử dụng được! Đã chọn: ${S.geminiModel}`;
      }
    } else if (!silent) {
      geminiTestOk = false;
      geminiTestMsg = "⚠️ API Key hợp lệ nhưng không tìm thấy model Gemini hỗ trợ chat.";
    }
    drawS();
    return usable;
  } catch (err) {
    geminiLoadingModels = false;
    if (!silent) {
      geminiTestOk = false;
      geminiTestMsg = `❌ Không lấy được danh sách model: ${err instanceof Error ? err.message : String(err)}`;
    }
    drawS();
    return [];
  }
}
let isInteractingInput = false;
let updateChecking = false;
let updateInstalling = false;
let updateProgressText = "⏳ Đang cài…";
let updateResult: UpdateCheckResult | null = null;
let updateError = "";
let activeFolderId = "";
let folderDraftName = "";

async function refreshAutostart(): Promise<void> {
  const [val, adm, deskVis] = await Promise.all([
    getAutostart(),
    isRunningAsAdmin(),
    areDesktopIconsVisible(),
  ]);
  if (typeof val === "boolean") autostartOn = val;
  runningAsAdmin = Boolean(adm);
  desktopIconsOn = deskVis !== false;
  if (activeTab === "system") drawS();
}

const NAV_TABS: Array<[SettingsTab, string, string]> = [
  [
    "pro2",
    '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 10 10c0-1.1-.9-2-2-2h-1.5a1.5 1.5 0 0 1 0-3H20a2 2 0 0 0 0-4"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16.5" cy="10.5" r="1"/></svg>',
    "Giao diện",
  ],
  [
    "widget",
    '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="14" rx="2.5"/><path d="M8 20h8M12 8v4l2.5 1.5"/></svg>',
    "Widget Desktop",
  ],
  [
    "horiz",
    '<svg viewBox="0 0 24 24"><rect x="2" y="14" width="20" height="6" rx="2"/><path d="M6 10h12M9 6h6"/></svg>',
    "Dock Ngang",
  ],
  [
    "vert",
    '<svg viewBox="0 0 24 24"><rect x="3" y="2" width="6" height="20" rx="2"/><path d="M13 6v12M17 9v6"/></svg>',
    "Dock Dọc",
  ],
  [
    "system",
    '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
    "Game & Hệ thống",
  ],
  [
    "widgets",
    '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
    "Thành phần",
  ],
  [
    "shortcuts",
    '<svg viewBox="0 0 24 24"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8"/></svg>',
    "Phím tắt",
  ],
  [
    "apps",
    '<svg viewBox="0 0 24 24"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>',
    "Ứng dụng",
  ],
];

const WF: Record<string, [string, number]> = {
  full: ["1fr 2fr 2fr", 5],
  row: ["1fr 2fr 3fr 2fr", 4],
  mini: ["1fr 2fr 2fr", 3],
};

const LY: Array<[DockSettings["layout"], string, string]> = [
  ["full", "Tùy chỉnh (Lưới)", "Hiện tất cả thành phần bạn bật"],
  ["mini", "Thu gọn (Mini)", "App, giờ, nhạc siêu gọn"],
];

const TH: Array<[DockSettings["th"], string, string]> = [
  ["night", "Đêm", "linear-gradient(135deg,#2b3758,#0a0c12)"],
  ["dark-glass", "Dark Glass", "linear-gradient(135deg,rgba(110,231,245,.45),rgba(10,12,18,.95) 55%,rgba(255,255,255,.18))"],
  ["catppuccin", "Catppuccin", "linear-gradient(135deg,#cba6f7,#1e1e2e 65%,#89b4fa)"],
  ["frost", "macOS Frost", "linear-gradient(135deg,#ffffff,#cfe2ff 60%,#007aff)"],
  ["light", "Kính sáng", "linear-gradient(135deg,#d9e4ff,#7589ba)"],
  ["graphite", "Than chì", "linear-gradient(135deg,#2b2f3a,#ffb454)"],
  ["aurora", "Cực quang", "linear-gradient(135deg,#6342c0,#0a1030)"],
];

const tg = (k: keyof DockSettings, l: string) =>
  `<div class="rw"><span class="rw-lbl">${l}</span><button type="button" class="tgl${S[k] ? " on" : ""}" data-t="${k}" role="switch" aria-checked="${Boolean(S[k])}" aria-label="${esc(l)}"><i></i></button></div>`;

function getFilteredApps(): InstalledAppEntry[] {
  const q = appQuery.trim().toLowerCase();
  return q
    ? installedApps
        .filter((a) => a.name.toLowerCase().includes(q))
        .sort((a, b) => {
          const as = a.name.toLowerCase().startsWith(q) ? 0 : 1;
          const bs = b.name.toLowerCase().startsWith(q) ? 0 : 1;
          return as - bs || a.name.localeCompare(b.name);
        })
    : installedApps.slice(0, 60);
}

async function refreshMonitors(): Promise<void> {
  const list = await listMonitors();
  if (list && list.length) {
    monitors = list;
    if (activeTab === "system") drawS();
  }
}

async function refreshInstalledApps(force = false): Promise<void> {
  const list = await listInstalledApps(force);
  if (list) {
    installedApps = list;
    renderAppPickerList();
  }
}

function renderAppPickerList(): void {
  const grid = document.querySelector<HTMLElement>("#ap-grid");
  if (!grid) return;
  const filtered = getFilteredApps();
  const cnt = document.querySelector<HTMLElement>("#ap-cnt");
  const clr = document.querySelector<HTMLElement>("#ap-clr");
  if (cnt) cnt.textContent = installedApps.length ? `${filtered.length}` : "";
  if (clr) clr.style.display = appQuery ? "grid" : "none";
  if (!installedApps.length) {
    grid.innerHTML = '<div class="em">Đang tải danh sách ứng dụng Start Menu…</div>';
    return;
  }
  grid.innerHTML =
    filtered
      .map(
        (a, idx) =>
          `<button class="ap-item" data-pin="${idx}" title="${esc(a.path)}">${
            a.iconDataUrl ? `<img src="${a.iconDataUrl}" alt="" />` : "📦"
          }<span>${esc(a.name)}</span></button>`
      )
      .join("") || '<div class="em">Không tìm thấy ứng dụng phù hợp</div>';
}

function renderTabBody(): string {
  if (activeTab === "pro2") {
    return (
      `<h3>Kiểu thanh Dock</h3><div class="set-card">` +
      `<div class="rw"><span class="rw-lbl">✨ Chế độ <b>antiSky dock pro 2</b> (3 Floating Pills Liquid Glass)</span><button type="button" class="tgl${S.pro2Bar !== false ? " on" : ""}" data-t="pro2Bar" role="switch" aria-checked="${S.pro2Bar !== false}"><i></i></button></div>` +
      (S.pro2Bar !== false
        ? tg("pro2UnifiedBar", "🧩 Gom 3 cụm ngoài Desktop thành 1 thanh liền mạch (cân đối 2 bên)")
        : "") +
      `</div>` +
      `<h3>Chủ đề (Theme)</h3><div class="set-card pad"><div class="g-th">` +
      TH.map(
        (t) =>
          `<div class="tc${S.th === t[0] ? " on" : ""}" data-th="${t[0]}"><s style="background:${t[2]}"></s><span>${t[1]}</span></div>`
      ).join("") +
      `</div></div>` +
      `<h3>Kính, Hiệu ứng & Liquid Glass</h3><div class="set-card">` +
      tg("lg", "Liquid glass (kính mờ viền sáng + ánh sáng theo chuột)") +
      tg("dynamicWallpaperAccent", "🎨 Màu nhấn động tự trích xuất từ hình nền Windows") +
      tg("adaptiveGlass", "💎 Adaptive Glass (trong khi ở Desktop, mờ đục khi mở cửa sổ phóng to)") +
      tg("audioVisualizer", "🎵 Sóng nhạc WASAPI thật theo âm thanh hệ thống") +
      tg("hideShortcutArrow", "🚫 Ẩn mũi tên shortcut (↗) trên icon ứng dụng / game") +
      `<div class="rw"><span class="rw-lbl">🎨 Màu nền thanh Dock</span><span class="rw-acts" style="gap:5px">` +
      `<input type="color" id="dock-bg-col" value="${esc(S.dockBgColor || "#181b21")}" style="width:28px;height:24px;border:1px solid var(--ov2);border-radius:6px;background:transparent;cursor:pointer;padding:0" />` +
      `<button class="sb${S.dockBgColor === "#161a21" ? " on" : ""}" data-dock-col="#161a21" style="padding:3px 7px">Đen khói</button>` +
      `<button class="sb${S.dockBgColor === "#0f172a" ? " on" : ""}" data-dock-col="#0f172a" style="padding:3px 7px">Xanh đêm</button>` +
      `<button class="sb${S.dockBgColor === "#1f1630" ? " on" : ""}" data-dock-col="#1f1630" style="padding:3px 7px">Tím sâu</button>` +
      `<button class="sb${!S.dockBgColor ? " on" : ""}" data-dock-col="" style="padding:3px 7px">Mặc định</button>` +
      `</span></div>` +
      `<div class="rw"><span class="rw-lbl">💧 Độ trong suốt nền Dock <b class="val-pill" id="l14">${S.dockOpacity ?? 56}%</b></span><input type="range" min="15" max="95" step="2" value="${S.dockOpacity ?? 56}" data-r="dockOpacity"></div>` +
      `<div class="rw"><span class="rw-lbl">🌫️ Độ mờ kính (Blur) <b class="val-pill" id="l3">${S.blur}px</b></span><input type="range" min="0" max="40" value="${S.blur}" data-r="blur"></div>` +
      tg("dynamicIsland", "✨ Dynamic Island (đảo động trên đỉnh màn hình)") +
      (S.dynamicIsland
        ? tg("dynamicIslandAutoHide", "👻 Tự ẩn Dynamic Island (chỉ hiện khi có nhạc/thông báo)") +
          tg("dynamicIslandReportsOnly", "⏰ Chỉ hiện khi có nhắc giờ báo cáo") +
          tg("nasaniReportAlerts", "📋 Nhận lịch & nhắc giờ báo cáo NASANI (cổng 21346)") +
          `<div class="rw"><span class="rw-lbl">Kiểm tra nhắc giờ báo cáo</span><button class="sb" data-isl-test="1">🔔 Báo thử</button></div>`
        : "") +
      `</div>` +
      `<h3>Custom CSS & Gói Theme (.json)</h3><div class="set-card pad">` +
      `<textarea id="custom-css-inp" rows="3" placeholder="/* Dán CSS tùy chỉnh cho Dock */" style="width:100%;resize:vertical;border-radius:8px;padding:7px 9px;background:var(--ov);color:var(--sf);border:1px solid var(--ov2);font:11.5px/1.4 ui-monospace,Consolas,monospace">${esc(S.customCss || "")}</textarea>` +
      `<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:6px;margin-top:8px">` +
      `<button class="sb on" data-css-save="1">💾 Áp dụng CSS</button>` +
      `<button class="sb" data-th-exp="1">📤 Xuất Theme</button>` +
      `<button class="sb" data-th-imp="1">📥 Nhập Theme</button>` +
      `</div>` +
      `</div>`
    );
  }

  if (activeTab === "widget") {
    return (
      `<h3>🖼️ Wallpaper Đồng hồ & Sóng nhạc (6 Bố cục)</h3><div class="set-card">` +
      tg("desktopWidget", "Bật lớp Đồng hồ & Sóng nhạc toàn màn hình (nằm dưới mọi cửa sổ)") +
      (S.desktopWidget
        ? `<div class="rw" style="flex-direction:column;align-items:stretch;gap:8px"><span class="rw-lbl">Chọn 6 bố cục (Aurora · Vòng sáng · Góc sáng · Xếp dọc · Dải lụa · Cạnh dọc)</span><span class="rw-acts" style="flex-wrap:wrap;justify-content:flex-start">` +
          `<button class="sb${(S.desktopWidgetTheme || "aurora") === "aurora" ? " on" : ""}" data-dw-th="aurora">🌌 Aurora</button>` +
          `<button class="sb${S.desktopWidgetTheme === "ring" ? " on" : ""}" data-dw-th="ring">⭕ Vòng sáng</button>` +
          `<button class="sb${S.desktopWidgetTheme === "corner" ? " on" : ""}" data-dw-th="corner">📐 Góc sáng</button>` +
          `<button class="sb${S.desktopWidgetTheme === "stack" ? " on" : ""}" data-dw-th="stack">📊 Xếp dọc</button>` +
          `<button class="sb${S.desktopWidgetTheme === "ribbon" ? " on" : ""}" data-dw-th="ribbon">🎀 Dải lụa</button>` +
          `<button class="sb${S.desktopWidgetTheme === "edge" ? " on" : ""}" data-dw-th="edge">┃ Cạnh dọc</button>` +
          `</span></div>` +
          `<div class="rw"><span class="rw-lbl">Màu chữ Đồng hồ & Tên bài</span><span class="rw-acts">` +
          `<button class="sb${(S.desktopWidgetClockColor || "auto") === "auto" ? " on" : ""}" data-dw-col="auto">✨ Tự động</button>` +
          `<button class="sb${S.desktopWidgetClockColor === "light" ? " on" : ""}" data-dw-col="light">☀️ Chữ sáng</button>` +
          `<button class="sb${S.desktopWidgetClockColor === "dark" ? " on" : ""}" data-dw-col="dark">🌙 Chữ tối</button>` +
          `</span></div>` +
          tg("desktopWidgetThemeBg", "🎨 Hiện nền màu gradient của theme (tắt để trong suốt xuyên hình nền Windows)") +
          `<div class="rw"><span class="rw-lbl">Độ rõ (Opacity) <b class="val-pill" id="l13">${S.desktopWidgetOpacity ?? 100}%</b></span><input type="range" min="40" max="100" step="5" value="${S.desktopWidgetOpacity ?? 100}" data-r="desktopWidgetOpacity"></div>` +
          tg("desktopWidgetShowMusic", "🎵 Hiện tên bài hát & thanh tiến độ nhạc đang phát") +
          tg("desktopWidgetShowSys", "📊 Hiện thông số CPU · RAM · GPU góc trên")
        : `<div class="rw"><span class="th">Bật công tắc phía trên để cấu hình 6 bố cục đồng hồ & sóng nhạc theo màu YouTube.</span></div>`) +
      `</div>`
    );
  }

  if (activeTab === "horiz") {
    const isPro2 = S.pro2Bar !== false;
    return (
      `<h3>Vị trí Dock Ngang (Trên / Dưới)</h3><div class="set-card">` +
      `<div class="rw"><span class="rw-lbl">Đặt Dock ngang ở cạnh</span><span class="rw-acts">` +
      `<button class="sb${S.pos === "bottom" ? " on" : ""}" data-pos="bottom">Dưới màn hình</button>` +
      `<button class="sb${S.pos === "top" ? " on" : ""}" data-pos="top">Trên màn hình</button>` +
      `</span></div>` +
      (!isPro2
        ? `<div class="rw"><span class="rw-lbl">Độ dài thanh Dock</span><span class="rw-acts"><button class="sb${S.widthMode === "compact" ? " on" : ""}" data-wm="compact">Chuẩn</button><button class="sb${S.widthMode === "wide" ? " on" : ""}" data-wm="wide">Rộng 88%</button><button class="sb${S.widthMode === "full" ? " on" : ""}" data-wm="full">Full</button></span></div>` +
          `<div class="rw"><span class="rw-lbl">Chiều cao mỗi hàng (Bento) <b class="val-pill" id="l8">${S.rowHeight || 92}px</b></span><input type="range" min="68" max="140" step="4" value="${S.rowHeight || 92}" data-r="rowHeight"></div>` +
          `<div class="rw"><span class="rw-lbl">Tùy chỉnh lưới trực tiếp</span><span class="rw-acts"><button class="sb on" data-ed-go="1">✎ Sửa bố cục</button><button class="sb" data-ed-rst="1">↺ Đặt lại</button></span></div>`
        : "") +
      `</div>` +
      `<h3>Biểu tượng & Hiệu ứng Hover</h3><div class="set-card">` +
      `<div class="rw"><span class="rw-lbl">Kích thước icon <b class="val-pill" id="l1">${S.size}px</b></span><input type="range" min="32" max="60" value="${S.size}" data-r="size"></div>` +
      `<div class="rw"><span class="rw-lbl">Khoảng trống viền Dock <b class="val-pill" id="l10">${S.dockPad ?? 10}px</b></span><input type="range" min="4" max="20" value="${S.dockPad ?? 10}" data-r="dockPad"></div>` +
      `<div class="rw"><span class="rw-lbl">Độ cao so với mép màn hình <b class="val-pill" id="l11">${S.dockOffset ?? 10}px</b></span><input type="range" min="0" max="36" value="${S.dockOffset ?? 10}" data-r="dockOffset"></div>` +
      `<div class="rw"><span class="rw-lbl">Độ bo góc khung icon <b class="val-pill" id="l9">${S.iconRadius ?? 22}%</b></span><input type="range" min="0" max="50" value="${S.iconRadius ?? 22}" data-r="iconRadius"></div>` +
      `<div class="rw"><span class="rw-lbl">Độ phóng to khi rê chuột <b class="val-pill" id="l2">${S.mag.toFixed(2)}x</b></span><input type="range" min="1" max="2" step="0.05" value="${S.mag}" data-r="mag"></div>` +
      (!isPro2 ? tg("centerApps", "Căn giữa danh sách ứng dụng") : "") +
      `</div>` +
      (!isPro2
        ? `<h3>Bố cục Bento & Tự động thu gọn</h3><div class="set-card pad"><div class="g2">` +
          LY.map(
            (l) =>
              `<div class="lc${S.layout === l[0] ? " on" : ""}" data-l="${l[0]}"><div class="wf" style="grid-template-columns:${WF[l[0]][0]}">${"<i></i>".repeat(WF[l[0]][1])}</div><b>${l[1]}</b><span>${l[2]}</span></div>`
          ).join("") +
          `</div></div>` +
          `<div class="set-card">` +
          `<div class="rw"><span class="rw-lbl">Tự động thu gọn</span><span class="rw-acts">` +
          `<button class="sb${S.autoHideMode === "off" ? " on" : ""}" data-ah="off">Tắt</button>` +
          `<button class="sb${S.autoHideMode === "mini" ? " on" : ""}" data-ah="mini">Mini</button>` +
          `<button class="sb${S.autoHideMode === "line" ? " on" : ""}" data-ah="line">Line</button>` +
          `<button class="sb${S.autoHideMode === "intellihide" ? " on" : ""}" data-ah="intellihide">Thông minh</button>` +
          `</span></div>` +
          (S.autoHideMode === "mini" || S.autoHideMode === "line"
            ? `<div class="rw"><span class="rw-lbl">Thời gian chờ <b class="val-pill" id="l4">${S.autoHideDelay}s</b></span><input type="range" min="2" max="20" value="${S.autoHideDelay}" data-r="autoHideDelay"></div>`
            : "") +
          `</div>`
        : "")
    );
  }

  if (activeTab === "vert") {
    return (
      `<h3>Vị trí Dock Dọc (Trái / Phải)</h3><div class="set-card">` +
      `<div class="rw"><span class="rw-lbl">Đặt Dock dọc ở cạnh</span><span class="rw-acts">` +
      `<button class="sb${S.pos === "left" ? " on" : ""}" data-pos="left">Cạnh Trái</button>` +
      `<button class="sb${S.pos === "right" ? " on" : ""}" data-pos="right">Cạnh Phải</button>` +
      `</span></div>` +
      `<div class="rw"><span class="rw-lbl">Chiều rộng thanh dọc <b class="val-pill" id="l7">${S.verticalWidth || 310}px</b></span><input type="range" min="220" max="560" step="10" value="${S.verticalWidth || 310}" data-r="verticalWidth"></div>` +
      `<div class="rw"><span class="rw-lbl">Độ dài theo chiều dọc</span><span class="rw-acts"><button class="sb${S.widthMode === "compact" ? " on" : ""}" data-wm="compact">78%</button><button class="sb${S.widthMode === "wide" ? " on" : ""}" data-wm="wide">88%</button><button class="sb${S.widthMode === "full" ? " on" : ""}" data-wm="full">Full</button></span></div>` +
      `</div>` +
      `<h3>Tùy chỉnh hiển thị thanh dọc</h3><div class="set-card">` +
      tg("compactControls", "Thu gọn 5 nút điều khiển thành 1 nút (⋯) ở chế độ Mini") +
      tg("centerApps", "Căn giữa danh sách ứng dụng") +
      `<div class="rw"><span class="rw-lbl">Kích thước icon <b class="val-pill" id="l1">${S.size}px</b></span><input type="range" min="32" max="60" value="${S.size}" data-r="size"></div>` +
      `<div class="rw"><span class="rw-lbl">Tùy chỉnh bố cục trực tiếp</span><span class="rw-acts"><button class="sb on" data-ed-go="1">✎ Sửa bố cục</button><button class="sb" data-ed-rst="1">↺ Đặt lại</button></span></div>` +
      `</div>`
    );
  }

  if (activeTab === "system") {
    return (
      `<h3>Thanh Taskbar Windows</h3><div class="set-card">` +
      tg("pinnedBar", "📌 Ghim cố định sát cạnh màn hình (app tự chừa chỗ cho Dock)") +
      tg("hideTaskbarOnly", "Tạm ẩn thanh Taskbar Windows gốc") +
      tg("replaceTaskbar", "Thay thế hoàn toàn (ẩn Taskbar + giữ chỗ AppBar)") +
      tg("autoHideFullscreen", "Tự động ẩn dock khi chơi game / xem phim toàn màn hình") +
      (S.autoHideMode !== "off"
        ? tg("autoHideOnSwitch", "Tự thu gọn / ẩn dock khi chuyển App, Tab hoặc Alt+Tab")
        : `<div class="rw"><span class="rw-lbl">Tự thu gọn khi chuyển App / Alt+Tab</span><span class="th">Cần bật Tự động thu gọn</span></div>`) +
      `<div class="rw"><span class="rw-lbl">Phím cứu hộ: <b>Ctrl+Alt+Shift+T</b></span><button class="sb" data-rtb="1">Khôi phục Taskbar</button></div>` +
      `</div>` +
      `<h3>⚡ Chế độ 1-Click & Tiện ích nhanh</h3><div class="set-card">` +
      `<div class="rw"><span class="rw-lbl">Chuyển nhanh Profile (<b>Alt+G</b> · Tự động khi vào game)</span><span class="rw-acts">` +
      `<button class="sb${(S.activeProfile || "work") === "work" ? " on" : ""}" data-prof="work">💼 Làm việc</button>` +
      `<button class="sb${S.activeProfile === "game" ? " on" : ""}" data-prof="game">🎮 Chơi game</button>` +
      `</span></div>` +
      `<div class="rw"><span class="rw-lbl">🖥️ Biểu tượng ngoài Desktop (<b>Alt+D</b>)</span><button class="sb${!desktopIconsOn ? " on" : ""}" data-desk-ico="1">${desktopIconsOn ? "🙈 Ẩn icon Desktop" : "👁️ Hiện lại icon Desktop"}</button></div>` +
      `<div class="rw"><span class="rw-lbl">📸 Chụp màn hình kiểu Lightshot (<b>Alt+S</b>)</span><button class="sb" data-snip="1">Chụp ngay</button></div>` +
      `<div class="rw"><span class="rw-lbl">🎨 Chấm mã màu màn hình (<b>Alt+P</b>)</span><button class="sb" data-pick="1">Chấm màu</button></div>` +
      `<div class="rw"><span class="rw-lbl">Tìm nhanh / Dịch / Chat AI (<b>Alt+Space</b>)</span><button class="sb" data-ln="1">Mở thử</button></div>` +
      `</div>` +
      `<h3>🤖 Gemini AI trong Alt+Space (Hỏi đáp & Dịch nhanh)</h3><div class="set-card pad">` +
      `<div class="rw" style="padding:0 0 8px"><span class="rw-lbl">Gemini API Key</span><span class="rw-acts" style="gap:6px">` +
      `<input id="gem-key" type="${showGeminiKey ? "text" : "password"}" placeholder="Dán API Key (AIzaSy…)" value="${esc(geminiKeyDraft ?? S.geminiApiKey ?? "")}" style="width:195px;padding:5px 8px;border-radius:7px;background:var(--ov);color:var(--sf);border:1px solid var(--ov2);font:12px monospace" />` +
      `<button class="sb" data-gem-eye="1" title="Hiện/Ẩn Key">${showGeminiKey ? "🙈" : "👁️"}</button>` +
      `<button class="sb" data-gem-fetch="1"${geminiLoadingModels ? " disabled" : ""} title="Lấy danh sách model khả dụng từ Google">${geminiLoadingModels ? "⏳" : "🔄 Tải model"}</button>` +
      `</span></div>` +
      `<div style="margin-bottom:8px">` +
      `<div style="display:flex;align-items:center;justify-content:space-between;font-size:11.5px;opacity:.82;margin-bottom:6px"><span>Model đang chọn: <b>${esc(S.geminiModel || "Chưa chọn")}</b></span><span class="th">${(geminiModels.length || S.geminiModelsList?.length || 0) > 0 ? `${geminiModels.length || S.geminiModelsList?.length} model khả dụng` : "Dán Key rồi bấm 🔄 Tải model"}</span></div>` +
      `<div style="display:flex;flex-wrap:wrap;gap:5px;max-height:94px;overflow:auto;padding:2px 0">` +
      ((geminiModels.length ? geminiModels : S.geminiModelsList || []).length > 0
        ? (geminiModels.length ? geminiModels : S.geminiModelsList || [])
            .map(
              (m) =>
                `<button type="button" class="sb${S.geminiModel === m ? " on" : ""}" data-gem-mdl="${esc(m)}" style="font-size:11px;padding:4px 9px">${esc(m)}</button>`
            )
            .join("")
        : `<span class="th" style="font-size:11px">Chưa tải danh sách model — dán API Key vào ô trên để tự động quét các model tài khoản bạn dùng được.</span>`) +
      `</div></div>` +
      `<div style="font-size:11.5px;opacity:.78;margin-bottom:5px">Ràng buộc hệ thống (ép trả lời tiếng Việt):</div>` +
      `<textarea id="gem-sys" rows="2" style="width:100%;resize:vertical;border-radius:8px;padding:6px 8px;background:var(--ov);color:var(--sf);border:1px solid var(--ov2);font:11.5px/1.4 inherit">${esc(geminiSysDraft ?? S.geminiSystemPrompt ?? "Bạn là trợ lý AI trong antiSky Dock. LUÔN trả lời bằng tiếng Việt tự nhiên, ngắn gọn, súc tích và đi thẳng vào trọng tâm.")}</textarea>` +
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:8px"><span class="th">Gõ <b>? câu hỏi</b> hoặc bấm nút <b>🤖 Chat AI</b> trong Alt+Space</span><span class="rw-acts"><button class="sb" data-gem-test="1"${geminiTesting ? " disabled" : ""}>${geminiTesting ? "⏳ Đang test…" : "🔌 Kiểm tra API"}</button><button class="sb on" data-gem-save="1">💾 Lưu Gemini</button></span></div>` +
      (geminiTestMsg
        ? `<div style="margin-top:8px;padding:7px 10px;border-radius:8px;font-size:11.5px;line-height:1.45;background:${geminiTestOk ? "rgba(34,197,94,0.14)" : "rgba(239,68,68,0.14)"};border:1px solid ${geminiTestOk ? "rgba(34,197,94,0.35)" : "rgba(239,68,68,0.35)"};color:${geminiTestOk ? "#86efac" : "#fca5a5"}">${esc(geminiTestMsg)}</div>`
        : "") +
      `</div>` +
      `<h3>Màn hình & Khởi động</h3><div class="set-card">` +
      (monitors.length > 0
        ? `<div class="rw"><span class="rw-lbl">Màn hình hiển thị</span><span class="rw-acts">${monitors
            .map(
              (m) =>
                `<button class="sb${S.monitorIndex === m.index ? " on" : ""}" data-mon="${m.index}">${m.isPrimary ? `Màn ${m.index + 1} (Chính)` : `Màn ${m.index + 1}`}</button>`
            )
            .join("")}</span></div>`
        : `<div class="rw"><span class="rw-lbl">Màn hình hiển thị</span><span class="th">Màn chính</span></div>`) +
      `<div class="rw"><span class="rw-lbl">Khởi động cùng Windows</span><button type="button" class="tgl${autostartOn ? " on" : ""}" data-as="1" role="switch" aria-checked="${autostartOn}"><i></i></button></div>` +
      `<div class="rw"><span class="rw-lbl">🛡️ Chạy với quyền Quản trị viên (Admin) ${runningAsAdmin ? '<b class="val-pill">Đang chạy Admin</b>' : '<b class="val-pill">Quyền thường</b>'}</span>` +
      (runningAsAdmin
        ? `<span class="th">Đã có quyền Admin</span>`
        : `<button class="sb on" data-admin="1">Khởi động lại quyền Admin</button>`) +
      `</div>` +
      tg("ecoMode", "🍃 Chế độ Hiệu năng / Tập trung (giảm tần suất quét nền)") +
      `<div class="rw"><span class="rw-lbl">⚡ Chế độ Tối ưu Máy Yếu (tắt sóng WASAPI, hạ FPS hiệu ứng, tiết kiệm RAM/GPU)</span><button type="button" class="tgl${S.lowEndMode ? " on" : ""}" data-lowend="1" role="switch" aria-checked="${Boolean(S.lowEndMode)}"><i></i></button></div>` +
      `</div>` +
      `<h3>Cập nhật phần mềm (GitHub Releases)</h3><div class="set-card">` +
      tg("autoCheckUpdate", "Tự động kiểm tra bản mới khi mở Dock") +
      `<div class="rw"><span class="rw-lbl">Phiên bản: <b>v${esc(updateResult?.currentVersion || "2.0.2")}</b> · <span class="th">${esc(S.githubRepo || "antisky-stack/AntiSky-Dock-Pro-v2")}</span></span>` +
      `<span class="rw-acts"><button class="sb${updateChecking ? "" : " on"}" data-upd-chk="1"${updateChecking ? " disabled" : ""}>${updateChecking ? "⏳ Đang kiểm tra…" : "🔍 Kiểm tra"}</button></span></div>` +
      (updateError
        ? `<div class="rw"><span style="color:#ff8f8f">${esc(updateError)}</span></div>`
        : "") +
      (updateResult
        ? `<div class="rw"><span class="rw-lbl">${updateResult.hasUpdate ? "🎉 " : "✅ "}<b>${esc(updateResult.message)}</b></span>` +
          `<span class="rw-acts">` +
          (updateResult.hasUpdate && updateResult.downloadUrl && updateResult.assetName
            ? `<button class="sb on" data-upd-go="1"${updateInstalling ? " disabled" : ""}>${updateInstalling ? esc(updateProgressText) : "⬇️ Cập nhật"}</button>`
            : "") +
          `<button class="sb" data-upd-open="1">🌐 Release</button></span></div>` +
          (updateResult.hasUpdate && updateResult.notes
            ? `<div class="rw" style="white-space:pre-wrap;font-size:11px;opacity:.82;line-height:1.45">${esc(updateResult.notes)}</div>`
            : "")
        : "") +
      `</div>` +
      `<h3>Sao lưu, Chẩn đoán & Thông báo</h3><div class="set-card">` +
      `<div class="rw"><span class="rw-lbl">Sao lưu & khôi phục cấu hình (JSON)</span><span class="rw-acts"><button class="sb" data-exp="1">Xuất file</button><button class="sb" data-imp="1">Nhập file</button></span></div>` +
      `<div class="rw"><span class="rw-lbl">Nhật ký lỗi & đặt lại an toàn</span><span class="rw-acts"><button class="sb" data-logs="1">📂 Log</button><button class="sb" data-sreset="1">🛡️ Reset</button></span></div>` +
      `<div class="rw"><span class="rw-lbl">Kiểm tra hệ thống thông báo</span><button class="sb" data-nt="1">Gửi thử</button></div>` +
      `</div>`
    );
  }

  if (activeTab === "widgets") {
    return (
      `<h3>Thành phần ở chế độ Thu gọn (Mini) — Bật/tắt & Sắp xếp thứ tự</h3><div class="set-card pad">` +
      (() => {
        const LABELS: Record<string, string> = {
          clk: "🕒 Đồng hồ",
          apps: "🚀 Ứng dụng",
          np: "🎵 Nhạc",
          wsys: "📊 Hệ thống",
          wvol: "🔊 Âm lượng",
          wwx: "⛅ Thời tiết",
          sc: "⚡ Phím tắt",
          wclip: "📋 Clipboard",
        };
        const ALL_MINI: DockSettings["miniWidgets"] = ["clk", "apps", "np", "wsys", "wvol", "wwx", "sc", "wclip"];
        const rawActive: DockSettings["miniWidgets"] =
          Array.isArray(S.miniWidgets) && S.miniWidgets.length ? [...S.miniWidgets] : ["clk", "apps", "np"];
        if (!rawActive.includes("apps")) rawActive.splice(1, 0, "apps");
        const active = rawActive.filter((id) => ALL_MINI.includes(id));
        const inactive = ALL_MINI.filter((id) => !active.includes(id));
        const activeHtml = active
          .map(
            (id, idx) =>
              `<div class="sc-row" style="padding:5px 8px;margin-bottom:4px">` +
              `<span style="font-size:12px;font-weight:600">${LABELS[id] || id}</span>` +
              `<div class="sc-acts">` +
              `<button class="sb" data-mini-mv="${id}:-1" title="Đẩy lên / sang trái"${idx === 0 ? " disabled style='opacity:.35'" : ""}>▲</button>` +
              `<button class="sb" data-mini-mv="${id}:1" title="Đẩy xuống / sang phải"${idx === active.length - 1 ? " disabled style='opacity:.35'" : ""}>▼</button>` +
              (id === "apps"
                ? `<button class="sb on" disabled style="opacity:.6">✓</button>`
                : `<button class="sb" data-mini-w="${id}" title="Ẩn khỏi chế độ Thu gọn">×</button>`) +
              `</div></div>`
          )
          .join("");
        const inactiveHtml = inactive.length
          ? `<div class="th" style="margin:6px 0 4px">Thêm thành phần vào chế độ Thu gọn:</div><div class="sn">` +
            inactive.map((id) => `<button class="sb" data-mini-w="${id}">${LABELS[id] || id} ＋</button>`).join("") +
            `</div>`
          : "";
        return activeHtml + inactiveHtml;
      })() +
      `</div>` +
      `<h3>Thành phần chính trên Dock (Chế độ Đầy đủ)</h3><div class="set-card">` +
      tg("showClock", "Đồng hồ & Lịch") +
      tg("showTabs", "Thanh Tab trình duyệt") +
      tg("mc", "Khung nhân vật / nền động / YouTube") +
      tg("np", "Khung nhạc đang phát") +
      tg("sc", "Khung phím tắt (bố cục Đầy đủ)") +
      `</div>` +
      `<h3>Tiện ích bổ sung</h3><div class="set-card">` +
      tg("wscn", "Chọn cảnh nhanh (Scenes)") +
      tg("wsys", "Thông số hệ thống (CPU / RAM / GPU)") +
      tg("wwx", "Thời tiết") +
      tg("wvol", "Âm lượng & Độ sáng (kèm Mixer từng app)") +
      tg("wclip", "Lịch sử Clipboard") +
      `</div>` +
      `<h3>Cảnh (Scenes)</h3><div class="set-card pad"><div class="sn">` +
      SCN.map((s, i) => `<button class="sb${sci === i ? " on" : ""}" data-sc="${i}">${s.i} ${esc(s.n)}</button>`).join("") +
      `<button class="sb" data-sv="1">+ Lưu cảnh hiện tại</button></div></div>`
    );
  }

  if (activeTab === "shortcuts") {
    return (
      `<h3>Thêm phím Macro mới</h3>` +
      `<div class="sc-form">` +
      `<input id="m-name" placeholder="Tên nút (vd: Máy tính, GitHub…)" />` +
      `<input id="m-key" placeholder="Phím tắt (vd: Alt+1, để trống nếu chỉ bấm)" />` +
      `<div class="mtype-group full">` +
      `<button type="button" class="sb${macroTypeSelected === "app" ? " on" : ""}" data-mtype="app">Mở App / Lệnh</button>` +
      `<button type="button" class="sb${macroTypeSelected === "url" ? " on" : ""}" data-mtype="url">Mở Web URL</button>` +
      `<button type="button" class="sb${macroTypeSelected === "keys" ? " on" : ""}" data-mtype="keys">Tổ hợp phím</button>` +
      `</div>` +
      `<input id="m-val" class="full" placeholder="Giá trị (vd: calc.exe / https://… / Win+D)" />` +
      `<button class="sb on full" data-add-macro="1">+ Thêm phím Macro lên Dock</button>` +
      `</div>` +
      `<h3>Danh sách phím tắt & Macro</h3>` +
      `<div class="sc-list">` +
      SC_LIST.map((s, i) => {
        const sub = s.macroType
          ? `Macro (${s.macroType}): ${s.macroValue || ""} · ${s.combo || "—"}`
          : `Phím tắt: ${s.combo || "—"}`;
        return (
          `<div class="sc-row">` +
          `<div class="sc-meta"><b>${esc(s.label)}</b><span>${esc(sub)}</span></div>` +
          `<div class="sc-acts">` +
          `<button class="sb${!s.hidden ? " on" : ""}" data-sc-vis="${i}">${!s.hidden ? "Hiện" : "Ẩn"}</button>` +
          `<button class="sb" data-sc-del="${i}" title="Xóa phím tắt">×</button>` +
          `</div></div>`
        );
      }).join("") +
      `</div>`
    );
  }

  const folders = S.appFolders || [];
  return (
    `<h3>📁 Thư mục ứng dụng (App Stacks) trên Dock</h3>` +
    `<div class="set-card pad">` +
    `<div class="fld-create-row">` +
    `<input type="text" class="fld-name-input" id="fld-name" placeholder="Tên thư mục mới (vd: Dev, Office, Game…)" value="${esc(folderDraftName)}" autocomplete="off" spellcheck="false" />` +
    `<label class="sb" style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap;flex:none;padding:5px 8px" title="Bật để hiện tên app trong nhóm (tắt cho nhóm Game chỉ hiện icon)"><input type="checkbox" id="fld-new-names" checked style="accent-color:var(--ac);margin:0" />Hiện tên</label>` +
    `<button type="button" class="sb on" id="btn-fld-add" data-fld-add="1" style="flex:none;white-space:nowrap">＋ Tạo thư mục</button>` +
    `</div>` +
    (folders.length > 0
      ? `<div class="sn" style="gap:6px;flex-wrap:wrap;display:flex">` +
        folders
          .map(
            (f) =>
              `<button class="sb${activeFolderId === f.id ? " on" : ""}" data-fld-sel="${esc(f.id)}">📁 ${esc(f.name)} (${f.apps.length})</button>` +
              `<button class="sb${f.showNames !== false ? " on" : ""}" data-fld-names="${esc(f.id)}" title="Bật/tắt hiển thị tên ứng dụng trong nhóm này">${f.showNames !== false ? "🏷️ Tên" : "🙈 Ẩn tên"}</button>` +
              `<button class="sb" data-fld-del="${esc(f.id)}" title="Xóa thư mục">×</button>`
          )
          .join("") +
        `</div>` +
        (activeFolderId
          ? `<div class="th" style="margin-top:6px">Đang chọn thư mục — bấm vào bất kỳ ứng dụng nào bên dưới để <b>thêm vào thư mục</b> (bấm lại tên thư mục để bỏ chọn).</div>`
          : "")
      : `<div class="th">Tạo thư mục để gom nhiều app vào 1 icon lưới 2×2 gọn gàng trên Dock.</div>`) +
    `</div>` +
    `<h3>${activeFolderId ? "Chọn ứng dụng / game / thư mục Desktop thêm vào nhóm" : "Ghim ứng dụng, Game & Thư mục Desktop"}</h3>` +
    `<div class="set-card pad">` +
    `<div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap">` +
    `<input id="custom-path-inp" placeholder="Dán đường dẫn .exe / game / thư mục bất kỳ (vd: D:\\Games\\Game.exe)…" style="flex:1;min-width:180px;padding:6px 9px;border-radius:8px;background:var(--ov);color:var(--sf);border:1px solid var(--ov2);font:12px inherit" />` +
    `<button type="button" class="sb on" data-add-custom-path="1">${activeFolderId ? "➕ Thêm vào nhóm" : "📌 Ghim lên Dock"}</button>` +
    `<button type="button" class="sb" data-apps-rescan="1" title="Quét lại Start Menu & Desktop">🔄 Quét lại</button>` +
    `</div>` +
    `<div class="ap-search-wrap">` +
    `<input class="ap-search" id="ap-q" placeholder="Tìm ứng dụng, game hoặc thư mục Desktop… (Ctrl+F)" value="${esc(appQuery)}" autocomplete="off" />` +
    `<span class="ap-count" id="ap-cnt"></span>` +
    `<button type="button" class="ap-clr" id="ap-clr" data-ap-clr="1" title="Xóa từ khóa" style="display:${appQuery ? "grid" : "none"}">×</button>` +
    `</div>` +
    `<div class="ap-grid" id="ap-grid" style="max-height: 330px"></div>` +
    `</div>`
  );
}

function drawS(resetScroll = false): void {
  const isPro2 = S.pro2Bar !== false;
  if (isPro2 && (activeTab === "vert" || activeTab === "widgets")) {
    activeTab = "pro2";
  }
  const visibleTabs = isPro2
    ? NAV_TABS.filter(([id]) => id !== "vert" && id !== "widgets")
    : NAV_TABS;
  const prevScroll = resetScroll ? 0 : (cd.querySelector<HTMLElement>(".set-body")?.scrollTop ?? 0);
  cd.innerHTML =
    `<div class="set-head" id="drag-head">` +
    `<div class="set-title"><i></i><span>Cài đặt antiSky Dock</span></div>` +
    `<button class="set-x" data-x="1" title="Đóng"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` +
    `</div>` +
    `<div class="set-main">` +
    `<aside class="set-nav">` +
    visibleTabs.map(
      ([id, ico, label]) =>
        `<button class="set-tab${activeTab === id ? " on" : ""}" data-tab="${id}">${ico}<span>${label}</span></button>`
    ).join("") +
    `<div class="set-ver">v${esc(updateResult?.currentVersion || "2.0.2")}</div>` +
    `</aside>` +
    `<div class="set-body">${renderTabBody()}</div>` +
    `</div>`;

  const nextBody = cd.querySelector<HTMLElement>(".set-body");
  if (nextBody && prevScroll > 0) {
    nextBody.scrollTop = prevScroll;
  }

  if (activeTab === "apps") {
    renderAppPickerList();
    const fldInp = document.querySelector<HTMLInputElement>("#fld-name");
    if (fldInp) {
      fldInp.value = folderDraftName;
    }
  }
}

cd.addEventListener("mousedown", (e) => {
  const target = e.target as HTMLElement | null;
  if (target?.closest("#drag-head") && !target.closest("[data-x]") && isTauri()) {
    void getCurrentWindow().startDragging();
  }
});

cd.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  const textInp = target?.closest<HTMLElement>("input, textarea");
  if (textInp && !(textInp instanceof HTMLInputElement && textInp.type === "range")) {
    // Run AFTER mouseup/ReleaseCapture so Windows never reverts focus to outer HWND on mouse release!
    if (!document.hasFocus()) {
      void focusWindowInput("settings").then(() => {
        if (textInp.isConnected) textInp.focus({ preventScroll: true });
      });
    } else if (document.activeElement !== textInp) {
      textInp.focus({ preventScroll: true });
    }
    return;
  }
  if (target?.closest("[data-x]")) {
    void toggleSettingsWindow(false);
    return;
  }

  if (target?.closest("[data-ap-clr]")) {
    appQuery = "";
    const inp = document.querySelector<HTMLInputElement>("#ap-q");
    if (inp) {
      inp.value = "";
      inp.focus();
    }
    renderAppPickerList();
    return;
  }

  const tabBtn = target?.closest<HTMLElement>("[data-tab]");
  if (tabBtn?.dataset.tab) {
    activeTab = tabBtn.dataset.tab as SettingsTab;
    drawS(true);
    if (activeTab === "apps" && !installedApps.length) {
      void refreshInstalledApps();
    }
    return;
  }

  const mtypeBtn = target?.closest<HTMLElement>("[data-mtype]");
  if (mtypeBtn?.dataset.mtype) {
    macroTypeSelected = mtypeBtn.dataset.mtype as MacroType;
    const prevName = document.querySelector<HTMLInputElement>("#m-name")?.value || "";
    const prevVal = document.querySelector<HTMLInputElement>("#m-val")?.value || "";
    const prevKey = document.querySelector<HTMLInputElement>("#m-key")?.value || "";
    drawS();
    const nEl = document.querySelector<HTMLInputElement>("#m-name");
    const vEl = document.querySelector<HTMLInputElement>("#m-val");
    const kEl = document.querySelector<HTMLInputElement>("#m-key");
    if (nEl) nEl.value = prevName;
    if (vEl) vEl.value = prevVal;
    if (kEl) kEl.value = prevKey;
    return;
  }

  const t = target?.closest<HTMLElement>(
    "[data-l],[data-th],[data-pos],[data-wm],[data-mon],[data-ah],[data-t],[data-nt],[data-sc],[data-sv],[data-rtb],[data-pin],[data-add-custom-path],[data-apps-rescan],[data-sc-vis],[data-sc-del],[data-add-macro],[data-as],[data-admin],[data-prof],[data-lowend],[data-desk-ico],[data-pick],[data-gem-eye],[data-gem-fetch],[data-gem-mdl],[data-gem-test],[data-gem-save],[data-dw-th],[data-dw-pos],[data-dw-col],[data-dock-col],[data-ln],[data-snip],[data-exp],[data-imp],[data-ed-go],[data-ed-rst],[data-logs],[data-sreset],[data-upd-chk],[data-upd-go],[data-upd-open],[data-css-save],[data-th-exp],[data-th-imp],[data-fld-add],[data-fld-sel],[data-fld-del],[data-mini-w],[data-mini-mv],[data-isl-test]"
  );
  if (!t) return;

  if (t.dataset.miniMv) {
    const [wid, dirStr] = t.dataset.miniMv.split(":");
    const dir = Number(dirStr);
    const cur: DockSettings["miniWidgets"] =
      Array.isArray(S.miniWidgets) && S.miniWidgets.length ? [...S.miniWidgets] : ["clk", "apps", "np"];
    if (!cur.includes("apps")) cur.splice(1, 0, "apps");
    const idx = cur.indexOf(wid as DockSettings["miniWidgets"][number]);
    const swapIdx = idx + dir;
    if (idx >= 0 && swapIdx >= 0 && swapIdx < cur.length) {
      [cur[idx], cur[swapIdx]] = [cur[swapIdx], cur[idx]];
      S.miniWidgets = cur;
      drawS();
      void safeEmit("settings:update", { miniWidgets: cur });
    }
    return;
  }

  if (t.dataset.islTest) {
    void safeEmit("island:alert", {
      id: `test_${Date.now()}`,
      title: "🔔 Còn 15 phút báo cáo HĐ 2082426",
      body: "Hạn dự kiến: 16:30 · Bấm để mở NASANI & tự điền form",
      urgency: "warn",
      actionLabel: "⚡ Mở NASANI",
      actionUrl: "https://projects.nasani.vn/ky-thuat/program/list/",
      durationSec: 12,
    });
    return;
  }

  if (t.dataset.miniW) {
    const wid = t.dataset.miniW as DockSettings["miniWidgets"][number];
    const cur: DockSettings["miniWidgets"] = Array.isArray(S.miniWidgets)
      ? [...S.miniWidgets]
      : ["clk", "apps", "np"];
    const next: DockSettings["miniWidgets"] = cur.includes(wid)
      ? cur.filter((id) => id !== wid)
      : [...cur, wid];
    S.miniWidgets = next;
    drawS();
    void safeEmit("settings:update", { miniWidgets: next });
    return;
  }

  if (t.dataset.cssSave) {
    const cssVal = document.querySelector<HTMLTextAreaElement>("#custom-css-inp")?.value || "";
    S.customCss = cssVal;
    applyThemeTokens(S);
    void safeEmit("settings:update", { customCss: cssVal });
    void pushNotification({ title: "🎨 Đã áp dụng Custom CSS", body: "Giao diện Dock đã cập nhật" }, S.pos);
    return;
  }

  if (t.dataset.thExp) {
    const themePack = {
      name: `antiSky-theme-${S.th}`,
      th: S.th,
      lg: S.lg,
      blur: S.blur,
      dynamicWallpaperAccent: S.dynamicWallpaperAccent,
      adaptiveGlass: S.adaptiveGlass,
      customCss: S.customCss || "",
    };
    const blob = new Blob([JSON.stringify(themePack, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${themePack.name}.theme.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    void pushNotification({ title: "📤 Đã xuất gói Theme", body: `${themePack.name}.theme.json` }, S.pos);
    return;
  }

  if (t.dataset.thImp) {
    const fi = document.createElement("input");
    fi.type = "file";
    fi.accept = ".json";
    fi.onchange = () => {
      const f = fi.files?.[0];
      if (!f) return;
      void f.text().then((txt) => {
        try {
          const parsed = JSON.parse(txt) as Partial<DockSettings>;
          const patch: Partial<DockSettings> = {};
          if (parsed.th) patch.th = parsed.th;
          if (typeof parsed.lg === "boolean") patch.lg = parsed.lg;
          if (typeof parsed.blur === "number") patch.blur = parsed.blur;
          if (typeof parsed.dynamicWallpaperAccent === "boolean")
            patch.dynamicWallpaperAccent = parsed.dynamicWallpaperAccent;
          if (typeof parsed.adaptiveGlass === "boolean") patch.adaptiveGlass = parsed.adaptiveGlass;
          if (typeof parsed.customCss === "string") patch.customCss = parsed.customCss;
          Object.assign(S, patch);
          applyThemeTokens(S);
          drawS();
          void safeEmit("settings:update", patch);
          void pushNotification({ title: "📥 Đã nhập gói Theme", body: f.name }, S.pos);
        } catch {
          void pushNotification({ title: "⚠️ Lỗi nhập Theme", body: "File JSON không hợp lệ" }, S.pos);
        }
      });
    };
    fi.click();
    return;
  }

  if (t.dataset.fldAdd) {
    const inp = document.querySelector<HTMLInputElement>("#fld-name");
    const name = (inp?.value || folderDraftName).trim();
    if (!name) {
      inp?.focus();
      void pushNotification({ title: "📁 Nhập tên thư mục", body: "Hãy gõ tên thư mục trước khi bấm Tạo" }, S.pos);
      return;
    }
    const nextFolders = [...(S.appFolders || [])];
    const id = `fld_${Date.now()}`;
    const showNames = document.querySelector<HTMLInputElement>("#fld-new-names")?.checked !== false;
    nextFolders.push({ id, name, showNames, apps: [] });
    S.appFolders = nextFolders;
    activeFolderId = id;
    folderDraftName = "";
    drawS();
    void safeEmit("settings:update", { appFolders: nextFolders });
    void pushNotification({ title: "📁 Đã tạo thư mục", body: `Bấm vào các ứng dụng bên dưới để thêm vào "${name}"` }, S.pos);
    return;
  }

  if (t.dataset.fldNames) {
    const fid = t.dataset.fldNames;
    const nextFolders = (S.appFolders || []).map((f) =>
      f.id === fid ? { ...f, showNames: f.showNames === false } : f
    );
    S.appFolders = nextFolders;
    drawS();
    void safeEmit("settings:update", { appFolders: nextFolders });
    return;
  }

  if (t.dataset.fldSel) {
    activeFolderId = activeFolderId === t.dataset.fldSel ? "" : t.dataset.fldSel;
    drawS();
    return;
  }

  if (t.dataset.fldDel) {
    const nextFolders = (S.appFolders || []).filter((f) => f.id !== t.dataset.fldDel);
    if (activeFolderId === t.dataset.fldDel) activeFolderId = "";
    S.appFolders = nextFolders;
    drawS();
    void safeEmit("settings:update", { appFolders: nextFolders });
    return;
  }

  if (t.dataset.updChk) {
    if (updateChecking) return;
    updateChecking = true;
    updateError = "";
    drawS();
    void checkGithubUpdate(S.githubRepo || "antisky-stack/AntiSky-Dock-Pro-v2")
      .then((res) => {
        updateChecking = false;
        if (res) {
          updateResult = res;
        } else {
          updateError = "Không thể kiểm tra cập nhật (hãy kiểm tra kết nối mạng hoặc repo GitHub).";
        }
        drawS();
      })
      .catch((err) => {
        updateChecking = false;
        updateError = String(err || "Lỗi kiểm tra cập nhật");
        drawS();
      });
    return;
  }

  if (t.dataset.updGo && updateResult?.downloadUrl && updateResult?.assetName) {
    if (updateInstalling) return;
    updateInstalling = true;
    updateError = "";
    drawS();
    void pushNotification(
      {
        title: "⬇️ Đang tải bản cập nhật",
        body: `Đang tải v${updateResult.latestVersion} từ GitHub, Dock sẽ tự khởi động lại…`,
      },
      S.pos
    );
    void installGithubUpdate(updateResult.downloadUrl, updateResult.assetName).catch((err) => {
      updateInstalling = false;
      updateError = String(err || "Cập nhật thất bại");
      drawS();
    });
    return;
  }

  if (t.dataset.updOpen) {
    const url = updateResult?.releaseUrl || `https://github.com/${S.githubRepo || "antisky-stack/AntiSky-Dock-Pro-v2"}/releases`;
    void executeMacro("url", url);
    return;
  }

  if (t.dataset.logs) {
    void openLogsFolder();
    return;
  }

  if (t.dataset.sreset) {
    void safeEmit("dock:safe-reset");
    return;
  }

  if (t.dataset.edGo) {
    void safeEmit("layout:edit");
    void toggleSettingsWindow(false);
    return;
  }

  if (t.dataset.edRst) {
    void safeEmit("layout:reset");
    return;
  }

  if (t.dataset.as) {
    const next = !autostartOn;
    void setAutostart(next).then((res) => {
      if (typeof res === "boolean") {
        autostartOn = res;
        drawS();
        void pushNotification(
          { title: "🚀 Khởi động cùng Windows", body: res ? "Đã bật tự khởi động" : "Đã tắt tự khởi động" },
          S.pos
        );
      }
    });
    return;
  }

  if (t.dataset.ln) {
    void toggleLauncherWindow(true);
    return;
  }

  if (t.dataset.snip) {
    void toggleSettingsWindow(false).then(() => {
      setTimeout(() => void startScreenshotSnip(), 120);
    });
    return;
  }

  if (t.dataset.pick) {
    void toggleSettingsWindow(false).then(() => {
      setTimeout(() => void startColorPicker(), 120);
    });
    return;
  }

  if (t.dataset.deskIco) {
    void toggleDesktopIcons().then((vis) => {
      desktopIconsOn = vis;
      drawS();
      void safeEmit("island:alert", {
        id: `desk_${Date.now()}`,
        title: vis ? "🖥️ Đã hiện lại icon Desktop" : "🖥️ Đã ẩn icon Desktop",
        body: "Phím tắt nhanh: Alt+D",
        urgency: "info",
      });
    });
    return;
  }

  if (t.dataset.lowend) {
    const next = !S.lowEndMode;
    const patch: Partial<DockSettings> = next
      ? { lowEndMode: true, ecoMode: true, audioVisualizer: false, lg: false }
      : { lowEndMode: false, ecoMode: false };
    Object.assign(S, patch);
    applyThemeTokens(S);
    drawS();
    void safeEmit("settings:update", patch);
    void safeEmit("island:alert", {
      id: `le_${Date.now()}`,
      title: next ? "⚡ Đã bật Tối ưu Máy Yếu" : "✨ Đã tắt Tối ưu Máy Yếu",
      body: next ? "Đã tắt WASAPI, hạ FPS & giảm tải GPU/RAM" : "Khôi phục hiệu ứng 60fps tiêu chuẩn",
      urgency: "info",
    });
    return;
  }

  if (t.dataset.prof) {
    const mode = t.dataset.prof as "work" | "game";
    const patch: Partial<DockSettings> =
      mode === "game"
        ? {
            activeProfile: "game",
            preGameDesktopWidget: S.activeProfile === "game" ? S.preGameDesktopWidget : Boolean(S.desktopWidget),
            preGameDynamicIsland: S.activeProfile === "game" ? S.preGameDynamicIsland : Boolean(S.dynamicIsland),
            preGameAudioVisualizer: S.activeProfile === "game" ? S.preGameAudioVisualizer : Boolean(S.audioVisualizer),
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
    Object.assign(S, patch);
    drawS();
    void safeEmit("settings:update", patch);
    void safeEmit("island:alert", {
      id: `prof_${Date.now()}`,
      title: mode === "game" ? "🎮 Đã bật chế độ Chơi game" : "💼 Đã bật chế độ Làm việc",
      body:
        mode === "game"
          ? "Đã tạm tắt Widget & hiệu ứng nền (Alt+G quay lại)"
          : "Đã khôi phục đầy đủ Widget Desktop & Dynamic Island",
      urgency: "info",
    });
    return;
  }

  if (t.dataset.gemEye) {
    const curInp = document.querySelector<HTMLInputElement>("#gem-key");
    if (curInp) geminiKeyDraft = curInp.value;
    const curSys = document.querySelector<HTMLTextAreaElement>("#gem-sys");
    if (curSys) geminiSysDraft = curSys.value;
    showGeminiKey = !showGeminiKey;
    drawS();
    return;
  }

  if (t.dataset.gemFetch) {
    const key = (document.querySelector<HTMLInputElement>("#gem-key")?.value ?? geminiKeyDraft ?? S.geminiApiKey ?? "").trim();
    geminiKeyDraft = key;
    if (!key) {
      geminiTestOk = false;
      geminiTestMsg = "❌ Vui lòng dán Gemini API Key trước khi tải danh sách model.";
      drawS();
      return;
    }
    void fetchGeminiModels(key, false);
    return;
  }

  if (t.dataset.gemMdl) {
    const chosen = t.dataset.gemMdl;
    S.geminiModel = chosen;
    drawS();
    void safeEmit("settings:update", { geminiModel: chosen });
    return;
  }

  if (t.dataset.gemTest) {
    const key = (document.querySelector<HTMLInputElement>("#gem-key")?.value ?? geminiKeyDraft ?? S.geminiApiKey ?? "").trim();
    geminiKeyDraft = key;
    const sysPrompt =
      (document.querySelector<HTMLTextAreaElement>("#gem-sys")?.value ?? geminiSysDraft ?? S.geminiSystemPrompt ?? "").trim() ||
      "Bạn là trợ lý AI trong antiSky Dock. LUÔN trả lời bằng tiếng Việt tự nhiên, ngắn gọn.";
    if (!key) {
      geminiTestOk = false;
      geminiTestMsg = "❌ Vui lòng dán Gemini API Key trước khi kiểm tra.";
      drawS();
      return;
    }
    void (async () => {
      let model = S.geminiModel || "";
      if (!model || !geminiModels.length) {
        const fetched = await fetchGeminiModels(key, true);
        if (fetched.length && (!model || !fetched.includes(model))) {
          model = S.geminiModel || fetched[0];
        }
      }
      if (!model) {
        geminiTestOk = false;
        geminiTestMsg = "❌ Không tìm thấy model khả dụng cho API Key này.";
        drawS();
        return;
      }
      geminiTesting = true;
      geminiTestOk = null;
      geminiTestMsg = `⏳ Đang kết nối thử model ${model}…`;
      drawS();
      const t0 = performance.now();
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              system_instruction: { parts: [{ text: sysPrompt }] },
              contents: [{ role: "user", parts: [{ text: "Chào bạn, hãy xác nhận kết nối thành công trong 1 câu ngắn." }] }],
              generationConfig: { maxOutputTokens: 80, temperature: 0.3 },
            }),
          }
        );
        const data = await res.json().catch(() => ({}));
        const ms = Math.round(performance.now() - t0);
        if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
        const reply =
          data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || "").join("")?.trim() ||
          "Kết nối thành công!";
        geminiTesting = false;
        geminiTestOk = true;
        geminiTestMsg = `✅ Thành công (${ms}ms · ${model}): "${reply}"`;
        Object.assign(S, { geminiApiKey: key, geminiModel: model, geminiSystemPrompt: sysPrompt });
        void safeEmit("settings:update", {
          geminiApiKey: key,
          geminiModel: model,
          geminiModelsList: geminiModels.length ? geminiModels : S.geminiModelsList,
          geminiSystemPrompt: sysPrompt,
        });
        drawS();
        void safeEmit("island:alert", {
          id: `gemok_${Date.now()}`,
          title: `✅ Gemini ${model} đã sẵn sàng (${ms}ms)`,
          body: reply.slice(0, 72),
          urgency: "info",
        });
      } catch (err) {
        geminiTesting = false;
        geminiTestOk = false;
        geminiTestMsg = `❌ Kết nối thất bại (${model}): ${err instanceof Error ? err.message : String(err)}`;
        drawS();
      }
    })();
    return;
  }

  if (t.dataset.gemSave) {
    const key = (document.querySelector<HTMLInputElement>("#gem-key")?.value ?? geminiKeyDraft ?? S.geminiApiKey ?? "").trim();
    geminiKeyDraft = key;
    const model = S.geminiModel || (geminiModels[0] || S.geminiModelsList?.[0] || "");
    const sysPrompt =
      (document.querySelector<HTMLTextAreaElement>("#gem-sys")?.value ?? geminiSysDraft ?? S.geminiSystemPrompt ?? "").trim() ||
      "Bạn là trợ lý AI trong antiSky Dock. LUÔN trả lời bằng tiếng Việt tự nhiên, ngắn gọn, súc tích và đi thẳng vào trọng tâm.";
    geminiSysDraft = sysPrompt;
    const patch: Partial<DockSettings> = {
      geminiApiKey: key,
      geminiModel: model,
      geminiModelsList: geminiModels.length ? geminiModels : S.geminiModelsList,
      geminiSystemPrompt: sysPrompt,
    };
    Object.assign(S, patch);
    void safeEmit("settings:update", patch);
    if (key && !geminiModels.length) {
      void fetchGeminiModels(key, false);
    }
    void safeEmit("island:alert", {
      id: `gem_${Date.now()}`,
      title: "🤖 Đã lưu cấu hình Gemini AI",
      body: model ? `Model: ${model} · Bấm Alt+Space để chat ngay` : "Đang tải danh sách model…",
      urgency: "info",
    });
    return;
  }

  if (t.dataset.admin) {
    void restartAsAdmin();
    return;
  }

  if (t.dataset.dwTh) {
    const next = t.dataset.dwTh as NonNullable<DockSettings["desktopWidgetTheme"]>;
    S.desktopWidgetTheme = next;
    drawS();
    void safeEmit("settings:update", { desktopWidgetTheme: next });
    return;
  }

  if (t.dataset.dwPos) {
    const next = t.dataset.dwPos as NonNullable<DockSettings["desktopWidgetPos"]>;
    S.desktopWidgetPos = next;
    drawS();
    void safeEmit("settings:update", { desktopWidgetPos: next });
    return;
  }

  if (t.dataset.dwCol) {
    const next = t.dataset.dwCol as NonNullable<DockSettings["desktopWidgetClockColor"]>;
    S.desktopWidgetClockColor = next;
    drawS();
    void safeEmit("settings:update", { desktopWidgetClockColor: next });
    return;
  }

  if (t.dataset.dockCol !== undefined) {
    const next = t.dataset.dockCol;
    S.dockBgColor = next;
    applyThemeTokens(S);
    drawS();
    void safeEmit("settings:update", { dockBgColor: next });
    return;
  }

  if (t.dataset.exp) {
    void exportBackup().then((json) => {
      if (!json) return;
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `antisky-dock-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      void pushNotification({ title: "💾 Đã xuất sao lưu", body: "Đã tải xuống file cấu hình JSON" }, S.pos);
    });
    return;
  }

  if (t.dataset.imp) {
    const fi = document.createElement("input");
    fi.type = "file";
    fi.accept = ".json,application/json";
    fi.onchange = async () => {
      const f = fi.files?.[0];
      if (!f) return;
      const text = await f.text();
      await importBackup(text);
    };
    fi.click();
    return;
  }

  if (t.dataset.addMacro) {
    const name = document.querySelector<HTMLInputElement>("#m-name")?.value.trim() || "";
    const mType = macroTypeSelected;
    const val = document.querySelector<HTMLInputElement>("#m-val")?.value.trim() || "";
    const key = document.querySelector<HTMLInputElement>("#m-key")?.value.trim() || "—";
    if (!name || !val) {
      void pushNotification({ title: "⚠️ Thiếu thông tin", body: "Nhập tên nút và giá trị Macro" }, S.pos);
      return;
    }
    SC_LIST.push({
      label: name,
      combo: key,
      action: `macro:${Date.now()}`,
      hidden: false,
      macroType: mType,
      macroValue: val,
    });
    drawS();
    void safeEmit("shortcuts:update", SC_LIST);
    void pushNotification({ title: "⚡ Đã thêm Macro", body: name }, S.pos);
    return;
  }

  if (t.dataset.scVis !== undefined) {
    const idx = Number(t.dataset.scVis);
    if (SC_LIST[idx]) {
      SC_LIST[idx].hidden = !SC_LIST[idx].hidden;
      drawS();
      void safeEmit("shortcuts:update", SC_LIST);
    }
    return;
  }

  if (t.dataset.scDel !== undefined) {
    const idx = Number(t.dataset.scDel);
    if (SC_LIST[idx]) {
      SC_LIST.splice(idx, 1);
      drawS();
      void safeEmit("shortcuts:update", SC_LIST);
    }
    return;
  }

  if (t.dataset.pin !== undefined) {
    const filtered = getFilteredApps();
    const chosen = filtered[Number(t.dataset.pin)];
    if (chosen) {
      if (activeFolderId) {
        const nextFolders = (S.appFolders || []).map((f) => {
          if (f.id !== activeFolderId) return f;
          if (f.apps.some((a) => a.path.toLowerCase() === chosen.path.toLowerCase())) return f;
          return {
            ...f,
            apps: [
              ...f.apps,
              {
                id: chosen.path.toLowerCase(),
                name: chosen.name,
                path: chosen.path,
                iconDataUrl: chosen.iconDataUrl,
              },
            ],
          };
        });
        S.appFolders = nextFolders;
        drawS();
        void safeEmit("settings:update", { appFolders: nextFolders });
        void pushNotification({ title: "📁 Đã thêm vào thư mục", body: chosen.name }, S.pos);
        return;
      }
      void pinApp(chosen.name, chosen.path);
      void pushNotification({ title: "📌 Đã ghim lên Dock", body: chosen.name }, S.pos);
    }
    return;
  }

  if (t.dataset.appsRescan) {
    installedApps = [];
    renderAppPickerList();
    void listInstalledApps(true).then((list) => {
      if (list) {
        installedApps = list;
        renderAppPickerList();
        if (S.appFolders?.length) {
          const byPath = new Map(list.map((i) => [i.path.toLowerCase(), i.iconDataUrl]));
          const nextFolders = S.appFolders.map((f) => ({
            ...f,
            apps: f.apps.map((a) => {
              const fresh = byPath.get(a.path.toLowerCase());
              return fresh ? { ...a, iconDataUrl: fresh } : a;
            }),
          }));
          S.appFolders = nextFolders;
          void safeEmit("settings:update", { appFolders: nextFolders });
        }
      }
    });
    return;
  }

  if (t.dataset.addCustomPath) {
    const raw = (document.querySelector<HTMLInputElement>("#custom-path-inp")?.value || "").trim().replace(/^"|"$/g, "");
    if (!raw) return;
    const parts = raw.split(/[\\/]/).filter(Boolean);
    const label = (parts[parts.length - 1] || raw).replace(/\.(exe|lnk|url)$/i, "");
    if (activeFolderId) {
      const nextFolders = (S.appFolders || []).map((f) => {
        if (f.id !== activeFolderId) return f;
        if (f.apps.some((a) => a.path.toLowerCase() === raw.toLowerCase())) return f;
        return {
          ...f,
          apps: [...f.apps, { id: raw.toLowerCase(), name: label, path: raw, iconDataUrl: null }],
        };
      });
      S.appFolders = nextFolders;
      drawS();
      void safeEmit("settings:update", { appFolders: nextFolders });
      void pushNotification({ title: "📁 Đã thêm vào nhóm", body: label }, S.pos);
    } else {
      void pinApp(label, raw);
      void pushNotification({ title: "📌 Đã ghim lên Dock", body: label }, S.pos);
    }
    return;
  }

  if (t.dataset.rtb) {
    void restoreSystemTaskbar();
    return;
  }
  if (t.dataset.sc !== undefined) {
    void safeEmit("scenes:apply", Number(t.dataset.sc));
    return;
  }
  if (t.dataset.sv) {
    void safeEmit("scenes:save");
    return;
  }
  if (t.dataset.nt) {
    void pushNotification({ title: "🔔 Thông báo thử", body: "Dock hoạt động bình thường" }, S.pos);
    return;
  }

  const patch: Partial<DockSettings> = {};
  if (t.dataset.l) {
    patch.layout = t.dataset.l as DockSettings["layout"];
    patch.col = false;
  }
  if (t.dataset.th) {
    patch.th = t.dataset.th as DockSettings["th"];
    // Auto-enable Liquid Glass sheen when choosing Dark Glass
    if (patch.th === "dark-glass") {
      patch.lg = true;
    }
  }
  if (t.dataset.pos) patch.pos = t.dataset.pos as DockSettings["pos"];
  if (t.dataset.wm) {
    patch.widthMode = t.dataset.wm as DockSettings["widthMode"];
    if (patch.widthMode !== "full" && S.pinnedBar) {
      patch.pinnedBar = false;
    }
  }
  if (t.dataset.mon !== undefined) patch.monitorIndex = Number(t.dataset.mon);
  if (t.dataset.ah) {
    patch.autoHideMode = t.dataset.ah as DockSettings["autoHideMode"];
    patch.auto = patch.autoHideMode !== "off";
  }
  if (t.dataset.t) {
    const key = t.dataset.t as keyof DockSettings;
    (patch as Record<string, unknown>)[key] = !S[key];
  }

  Object.assign(S, patch);
  applyThemeTokens(S);
  drawS();
  void safeEmit("settings:update", patch);
});

cd.addEventListener("input", (e) => {
  const inp = e.target as HTMLInputElement;
  if (inp.id === "dock-bg-col") {
    S.dockBgColor = inp.value;
    applyThemeTokens(S);
    void safeEmit("settings:update", { dockBgColor: inp.value });
    return;
  }
  if (inp.id === "gem-key") {
    geminiKeyDraft = inp.value;
    if (inp.value.trim().length >= 35 && !geminiLoadingModels && !geminiModels.length) {
      void fetchGeminiModels(inp.value.trim(), false);
    }
    return;
  }
  if (inp.id === "gem-sys") {
    geminiSysDraft = inp.value;
    return;
  }
  if (inp.id === "fld-name") {
    folderDraftName = inp.value;
    return;
  }
  if (inp.id === "ap-q") {
    appQuery = inp.value;
    renderAppPickerList();
    return;
  }
  const r = inp.dataset.r as
    | "size"
    | "dockPad"
    | "dockOffset"
    | "iconRadius"
    | "mag"
    | "blur"
    | "autoHideDelay"
    | "verticalWidth"
    | "rowHeight"
    | "dockOpacity"
    | "desktopWidgetScale"
    | "desktopWidgetOpacity"
    | undefined;
  if (!r) return;
  const val = Number(inp.value);
  S[r] = val;
  if (r === "size") {
    const l1 = document.querySelector("#l1");
    if (l1) l1.textContent = `${S.size}px`;
  } else if (r === "dockOpacity") {
    const l14 = document.querySelector("#l14");
    if (l14) l14.textContent = `${val}%`;
  } else if (r === "dockPad") {
    const l10 = document.querySelector("#l10");
    if (l10) l10.textContent = `${val}px`;
  } else if (r === "dockOffset") {
    const l11 = document.querySelector("#l11");
    if (l11) l11.textContent = `${val}px`;
  } else if (r === "iconRadius") {
    const l9 = document.querySelector("#l9");
    if (l9) l9.textContent = `${S.iconRadius}%`;
  } else if (r === "mag") {
    const l2 = document.querySelector("#l2");
    if (l2) l2.textContent = `${S.mag.toFixed(2)}x`;
  } else if (r === "blur") {
    const l3 = document.querySelector("#l3");
    if (l3) l3.textContent = `${S.blur}px`;
  } else if (r === "autoHideDelay") {
    const l4 = document.querySelector("#l4");
    if (l4) l4.textContent = `${S.autoHideDelay}s`;
  } else if (r === "verticalWidth") {
    const l7 = document.querySelector("#l7");
    if (l7) l7.textContent = `${S.verticalWidth}px`;
  } else if (r === "rowHeight") {
    const l8 = document.querySelector("#l8");
    if (l8) l8.textContent = `${S.rowHeight}px`;
  } else if (r === "desktopWidgetScale") {
    const l12 = document.querySelector("#l12");
    if (l12) l12.textContent = `${val}%`;
  } else if (r === "desktopWidgetOpacity") {
    const l13 = document.querySelector("#l13");
    if (l13) l13.textContent = `${val}%`;
  }
  applyThemeTokens(S);
  void safeEmit("settings:update", { [r]: val });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.target as HTMLElement | null)?.id === "fld-name") {
    e.preventDefault();
    cd.querySelector<HTMLElement>("[data-fld-add]")?.click();
    return;
  }
  if (e.key === "Escape") {
    void toggleSettingsWindow(false);
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && activeTab === "apps") {
    e.preventDefault();
    const inp = document.querySelector<HTMLInputElement>("#ap-q");
    inp?.focus();
    inp?.select();
  }
});

cd.addEventListener(
  "pointerdown",
  (e) => {
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>("input, textarea, select");
    if (el) {
      isInteractingInput = true;
    }
  },
  { capture: true }
);

window.addEventListener("pointerup", () => {
  if (isInteractingInput) {
    window.setTimeout(() => {
      isInteractingInput = false;
    }, 180);
  }
});

void safeListen<DockSettings>("settings:sync", (next) => {
  const prevFoldersSig = JSON.stringify(S.appFolders || []);
  const nextFoldersSig = JSON.stringify(next.appFolders || []);
  S = { ...next };
  applyThemeTokens(S);
  const activeTag = document.activeElement?.tagName;
  if (isInteractingInput || activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT") {
    return;
  }
  // Never tear down and rebuild the Apps tab DOM while user is on it unless appFolders actually changed
  if (activeTab === "apps" && prevFoldersSig === nextFoldersSig) {
    return;
  }
  drawS();
});

void safeListen<{ scenes: SceneItem[]; active: number }>("scenes:sync", (data) => {
  SCN = data.scenes;
  sci = data.active;
  if (activeTab === "widgets") drawS();
});

void safeListen<ShortcutItem[]>("shortcuts:sync", (list) => {
  SC_LIST = list;
  if (activeTab === "shortcuts") drawS();
});

void safeListen("settings:focus-shortcuts", () => {
  activeTab = "shortcuts";
  drawS();
  document.querySelector<HTMLInputElement>("#m-name")?.focus();
});

void safeListen("settings:focus-apps", () => {
  activeTab = "apps";
  drawS();
  if (!installedApps.length) void refreshInstalledApps();
});

void safeListen("settings:focus-widgets", () => {
  activeTab = "widgets";
  drawS(true);
});

void safeListen<string>("update:progress", (stage) => {
  if (stage) {
    updateProgressText = stage;
    if (activeTab === "system") drawS();
  }
});

drawS();
void refreshMonitors();
void refreshAutostart();
void safeEmit("settings:request");
