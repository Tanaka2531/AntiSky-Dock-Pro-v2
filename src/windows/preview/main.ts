import "../../styles/tokens.css";
import "../../styles/popups.css";

import { applyThemeTokens, esc, type DockSettings } from "../../core/state";
import { activateApp, closeAppWindow, hideTabPreview, safeEmit, safeListen } from "../../core/tauri-bridge";

interface PreviewData {
  mode?: "tab" | "window" | "multi-window";
  tabId?: number | null;
  hwnd?: number | null;
  title: string;
  url: string;
  color: string;
  previewDataUrl?: string | null;
  windows?: Array<{ hwnd: number; title: string; active: boolean }> | null;
}

const pv = document.querySelector<HTMLElement>("#pv")!;
let currentTabId: number | null = null;
let lastData: PreviewData | null = null;

function renderPreview(data: PreviewData): void {
  if (data.mode === "multi-window" && data.windows && data.windows.length > 0) {
    pv.classList.add("pv-multi-host");
    pv.innerHTML =
      `<div class="pv-multi">` +
      data.windows
        .map(
          (w) =>
            `<div class="pv-multi-card${w.active ? " active" : ""}">` +
            `<div class="pu pv-win-hdr" data-pv-focus="${w.hwnd}">` +
            `<span title="${esc(w.title)}">${esc(w.title)}</span>` +
            `<button class="pv-close" data-pv-close="${w.hwnd}" title="Đóng cửa sổ">×</button>` +
            `</div>` +
            `<div class="pb pv-dwm-slot" data-pv-focus="${w.hwnd}"></div>` +
            `</div>`
        )
        .join("") +
      `</div>`;
    return;
  }
  pv.classList.remove("pv-multi-host");
  if (data.mode === "window" && data.hwnd) {
    pv.innerHTML =
      `<div class="pu pv-win-hdr" data-pv-focus="${data.hwnd}">` +
      `<span title="${esc(data.title)}">🖥️ ${esc(data.title)}</span>` +
      `<button class="pv-close" data-pv-close="${data.hwnd}" title="Đóng cửa sổ">×</button>` +
      `</div>` +
      `<div class="pb pv-dwm-slot" data-pv-focus="${data.hwnd}"></div>`;
    return;
  }
  const body = data.previewDataUrl
    ? `<div class="pb" style="--c:${esc(data.color)}"><img class="pb-img" src="${data.previewDataUrl}" alt="" /></div>`
    : `<div class="pb" style="--c:${esc(data.color)}"><i></i><i></i><i></i><i></i><i></i></div>`;
  pv.innerHTML = `<div class="pu"><span>🔒 ${esc(data.url || data.title)}</span></div>${body}`;
}

pv.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  const closeBtn = target.closest<HTMLElement>("[data-pv-close]");
  if (closeBtn?.dataset.pvClose) {
    e.stopPropagation();
    void closeAppWindow(Number(closeBtn.dataset.pvClose));
    void hideTabPreview();
    return;
  }
  const focusEl = target.closest<HTMLElement>("[data-pv-focus]");
  if (focusEl?.dataset.pvFocus) {
    void activateApp(Number(focusEl.dataset.pvFocus), "", true);
    void hideTabPreview();
  }
});

let lastWheelAt = 0;

pv.addEventListener(
  "wheel",
  (e) => {
    if (lastData?.mode !== "multi-window" || !lastData.windows || lastData.windows.length <= 1) return;
    e.preventDefault();
    const now = Date.now();
    if (now - lastWheelAt < 150) return;
    lastWheelAt = now;

    const wins = lastData.windows;
    let curIdx = wins.findIndex((w) => w.active);
    if (curIdx < 0) curIdx = 0;
    const step = e.deltaY > 0 ? 1 : -1;
    const nextIdx = (curIdx + step + wins.length) % wins.length;
    const targetWin = wins[nextIdx];
    lastData = {
      ...lastData,
      windows: wins.map((w, i) => ({ ...w, active: i === nextIdx })),
    };
    renderPreview(lastData);
    void activateApp(targetWin.hwnd, "", true);
  },
  { passive: false }
);

pv.addEventListener("mouseenter", () => {
  void safeEmit("preview:hovered", true);
});

pv.addEventListener("mouseleave", () => {
  void safeEmit("preview:hovered", false);
  if (lastData?.mode === "window" || lastData?.mode === "multi-window") {
    void hideTabPreview();
  }
});

void safeListen<DockSettings>("settings:sync", (s) => applyThemeTokens(s));

void safeListen<PreviewData>("preview:data", (data) => {
  lastData = data;
  currentTabId = data.tabId ?? null;
  renderPreview(data);
});

void safeListen<{ tabId?: number; dataUrl?: string }>("browser:preview", (payload) => {
  if (lastData && typeof payload.tabId === "number" && payload.tabId === currentTabId && payload.dataUrl) {
    lastData = { ...lastData, previewDataUrl: payload.dataUrl };
    renderPreview(lastData);
  }
});
