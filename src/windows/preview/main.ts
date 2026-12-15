import "../../styles/tokens.css";
import "../../styles/popups.css";

import { applyThemeTokens, esc, type DockSettings } from "../../core/state";
import { safeListen } from "../../core/tauri-bridge";

interface PreviewData {
  tabId?: number | null;
  title: string;
  url: string;
  color: string;
  previewDataUrl?: string | null;
}

const pv = document.querySelector<HTMLElement>("#pv")!;
let currentTabId: number | null = null;
let lastData: PreviewData | null = null;

function renderPreview(data: PreviewData): void {
  const body = data.previewDataUrl
    ? `<div class="pb" style="--c:${esc(data.color)}"><img class="pb-img" src="${data.previewDataUrl}" alt="" /></div>`
    : `<div class="pb" style="--c:${esc(data.color)}"><i></i><i></i><i></i><i></i><i></i></div>`;
  pv.innerHTML = `<div class="pu"><span>🔒 ${esc(data.url || data.title)}</span></div>${body}`;
}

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
