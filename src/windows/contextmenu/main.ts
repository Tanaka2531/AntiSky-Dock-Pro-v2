import "../../styles/tokens.css";
import "../../styles/popups.css";

import {
  applyThemeTokens,
  esc,
  type AppFolder,
  type AudioState,
  type DockAppEntry,
  type DockSettings,
  type InstalledAppEntry,
} from "../../core/state";
import {
  activateApp,
  closeAppWindow,
  executeMacro,
  focusWindowInput,
  getDockApps,
  invokeSystrayIcon,
  listInstalledApps,
  openTaskManager,
  openTrayOverflow,
  openWifiSettings,
  pinApp,
  pushNotification,
  refreshSystrayIcons,
  safeEmit,
  safeInvoke,
  safeListen,
  setBrightness,
  setMasterVolume,
  switchInputLanguage,
  toggleMute,
  toggleSettingsWindow,
  unpinApp,
  type TrayIconEntry,
} from "../../core/tauri-bridge";

type PopupMode = "menu" | "folder" | "volume" | "systray" | "start" | "quick";

const ctx = document.querySelector<HTMLElement>("#ctx")!;
let currentPos: DockSettings["pos"] = "bottom";
let popupMode: PopupMode = "menu";
let currentFolder: AppFolder | null = null;
let volMode = false;
let volState = { volume: 65, muted: false, brightness: 100 };
let quickState = {
  online: true,
  layout: "VIE",
  ecoMode: false,
  dynamicIsland: false,
};
let trayIcons: TrayIconEntry[] = [];
let startInstalled: InstalledAppEntry[] = [];
let startPinned: DockAppEntry[] = [];
let startQuery = "";
let powerConfirmKey: string | null = null;
let powerConfirmTimer = 0;
let volDebounce = 0;
let brDebounce = 0;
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

function renderFolderMenu(folder: AppFolder): void {
  popupMode = "folder";
  volMode = false;
  currentFolder = folder;
  ctx.classList.remove("extract-ready");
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
  const ico = volState.muted || !volState.volume ? "🔇" : volState.volume < 35 ? "🔈" : "🔊";
  ctx.innerHTML =
    `<div class="ctxw-hdr"><span>🔊 Âm lượng & Độ sáng</span></div>` +
    `<div class="ctxw-vol-row">` +
    `<button type="button" class="ctxw-vbtn" data-vol-mute="1" title="Tắt / bật tiếng">${ico}</button>` +
    `<input type="range" class="ctxw-range" id="ctx-vol-r" min="0" max="100" value="${volState.volume}" />` +
    `<b id="ctx-vol-b">${volState.muted ? "Tắt" : `${volState.volume}%`}</b>` +
    `</div>` +
    `<div class="ctxw-vol-row">` +
    `<span class="ctxw-vbtn">☀️</span>` +
    `<input type="range" class="ctxw-range" id="ctx-br-r" min="20" max="100" value="${volState.brightness}" />` +
    `<b id="ctx-br-b">${volState.brightness}%</b>` +
    `</div>`;
}

function renderSystrayPopup(): void {
  popupMode = "systray";
  volMode = false;
  currentFolder = null;
  ctx.classList.remove("extract-ready");

  const gridHtml = trayIcons.length
    ? `<div class="st-grid">` +
      trayIcons
        .map(
          (ic, i) =>
            `<button type="button" class="st-tile" data-st-i="${i}" title="${esc(ic.tooltip || ic.processName)}" style="animation-delay:${Math.min(i, 12) * 22}ms">` +
            (ic.iconDataUrl
              ? `<img src="${ic.iconDataUrl}" alt="" />`
              : `<span>${esc((ic.processName || "A").slice(0, 2).toUpperCase())}</span>`) +
            `</button>`
        )
        .join("") +
      `</div>`
    : `<div class="st-empty">Chưa nhận được icon nào.<br/>Bấm <b>↻ Quét lại</b> hoặc mở <b>Khay gốc</b>.</div>`;

  ctx.innerHTML =
    `<div class="lg-hdr">` +
    `<span class="lg-title">🔼 Khay chạy nền <b class="lg-pill">${trayIcons.length}</b></span>` +
    `<div class="lg-hdr-acts">` +
    `<button type="button" class="lg-chip" data-st-ref="1" title="Quét lại các ứng dụng chạy nền">↻</button>` +
    `<button type="button" class="lg-chip" data-st-native="1" title="Mở khay hệ thống gốc Windows">↗ Gốc</button>` +
    `</div></div>` +
    gridHtml +
    `<div class="st-foot" id="st-tip">Chuột trái để mở · Chuột phải để hiện menu ứng dụng</div>`;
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
  const ico = volState.muted || !volState.volume ? "🔇" : volState.volume < 35 ? "🔈" : "🔊";

  ctx.innerHTML =
    `<div class="qs-wrap">` +
    `<div class="lg-hdr"><span class="lg-title">🎛️ Trung tâm điều khiển</span>` +
    `<button type="button" class="lg-chip" data-qs="win-settings" title="Mở Cài đặt Windows">⚙️ Win</button></div>` +
    `<div class="qs-grid">` +
    `<button type="button" class="qs-tile${quickState.online ? " on" : ""}" data-qs="wifi">` +
    `<i>📶</i><div><b>Wi-Fi / Mạng</b><span>${quickState.online ? "Đã kết nối" : "Ngoại tuyến"}</span></div></button>` +
    `<button type="button" class="qs-tile on" data-qs="lang">` +
    `<i>🌐</i><div><b>Bộ gõ</b><span>${esc(quickState.layout || "VIE")}</span></div></button>` +
    `<button type="button" class="qs-tile${quickState.ecoMode ? " on" : ""}" data-qs="eco">` +
    `<i>🍃</i><div><b>Chế độ Eco</b><span>${quickState.ecoMode ? "Đang bật" : "Đang tắt"}</span></div></button>` +
    `<button type="button" class="qs-tile${quickState.dynamicIsland ? " on" : ""}" data-qs="island">` +
    `<i>✨</i><div><b>Dynamic Island</b><span>${quickState.dynamicIsland ? "Đang bật" : "Đang tắt"}</span></div></button>` +
    `</div>` +
    `<div class="qs-pills">` +
    `<button type="button" class="qs-pill" data-qs="snip">📸 Chụp màn hình</button>` +
    `<button type="button" class="qs-pill" data-qs="tm">📈 Task Mgr</button>` +
    `<button type="button" class="qs-pill" data-qs="lock">🔒 Khóa máy</button>` +
    `</div>` +
    `<div class="qs-sliders">` +
    `<div class="ctxw-vol-row">` +
    `<button type="button" class="ctxw-vbtn" data-vol-mute="1" title="Tắt / bật tiếng">${ico}</button>` +
    `<input type="range" class="ctxw-range" id="ctx-vol-r" min="0" max="100" value="${volState.volume}" />` +
    `<b id="ctx-vol-b">${volState.muted ? "Tắt" : `${volState.volume}%`}</b>` +
    `</div>` +
    `<div class="ctxw-vol-row">` +
    `<span class="ctxw-vbtn">☀️</span>` +
    `<input type="range" class="ctxw-range" id="ctx-br-r" min="20" max="100" value="${volState.brightness}" />` +
    `<b id="ctx-br-b">${volState.brightness}%</b>` +
    `</div></div></div>`;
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
    const b = document.querySelector<HTMLElement>("#ctx-vol-b");
    const btn = ctx.querySelector<HTMLElement>("[data-vol-mute]");
    if (b) b.textContent = volState.muted ? "Tắt" : `${volState.volume}%`;
    if (btn) btn.textContent = volState.muted || !volState.volume ? "🔇" : volState.volume < 35 ? "🔈" : "🔊";
    window.clearTimeout(volDebounce);
    volDebounce = window.setTimeout(() => void setMasterVolume(volState.volume), 35);
  } else if (inp.id === "ctx-br-r") {
    volState.brightness = Number(inp.value);
    const b = document.querySelector<HTMLElement>("#ctx-br-b");
    if (b) b.textContent = `${volState.brightness}%`;
    window.clearTimeout(brDebounce);
    brDebounce = window.setTimeout(() => void setBrightness(volState.brightness), 60);
  }
});

ctx.addEventListener(
  "wheel",
  (e) => {
    if (!volMode) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 5 : -5;
    volState.volume = Math.max(0, Math.min(100, volState.volume + delta));
    volState.muted = volState.volume === 0;
    renderVolumePopup();
    window.clearTimeout(volDebounce);
    volDebounce = window.setTimeout(() => void setMasterVolume(volState.volume), 35);
  },
  { passive: false }
);

ctx.addEventListener("pointerdown", (e) => {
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
  if (suppressRowClick) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const target = e.target as HTMLElement | null;
  if (!target) return;

  // Custom System Tray interactions
  if (popupMode === "systray") {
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
      const ic = trayIcons[Number(tile.dataset.stI)];
      if (ic) {
        closeMenu();
        void invokeSystrayIcon(ic.hwnd, ic.uid, ic.callbackMsg, ic.version, "left");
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
    void invokeSystrayIcon(ic.hwnd, ic.uid, ic.callbackMsg, ic.version, "right");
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
  // Ignore transient activation race while opening from Dock or while pointer-dragging an app out
  if (folderDrag?.active || Date.now() - openedAt < 520) return;
  blurTimer = window.setTimeout(() => {
    if (!document.hasFocus() && !folderDrag?.active && Date.now() - openedAt >= 520) {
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
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  renderFolderMenu(folder);
});

void safeListen<{ volume: number; muted: boolean; brightness: number }>("ctxmenu:volume", (v) => {
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  volState = {
    volume: typeof v.volume === "number" ? v.volume : volState.volume,
    muted: Boolean(v.muted),
    brightness: typeof v.brightness === "number" ? v.brightness : volState.brightness,
  };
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
}>("ctxmenu:quick", (q) => {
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
  renderQuickSettingsPopup();
});

void safeListen("ctxmenu:close", () => {
  closeMenu();
});

void safeListen("window:switched", () => {
  if (!folderDrag?.active && Date.now() - openedAt >= 350) {
    closeMenu();
  }
});

void safeEmit("settings:request");
