import "../../styles/tokens.css";
import "../../styles/popups.css";

import { applyThemeTokens, esc, type DockAppEntry, type DockSettings } from "../../core/state";
import {
  activateApp,
  closeAppWindow,
  pinApp,
  pushNotification,
  safeEmit,
  safeInvoke,
  safeListen,
  unpinApp,
} from "../../core/tauri-bridge";

const ctx = document.querySelector<HTMLElement>("#ctx")!;
let currentPos: DockSettings["pos"] = "bottom";

function closeMenu(): void {
  void safeInvoke("hide_window", { label: "contextmenu" });
}

function renderMenu(app: DockAppEntry): void {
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

ctx.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;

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
    void activateApp(null, newWin.dataset.new);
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

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeMenu();
});

window.addEventListener("blur", () => {
  closeMenu();
});

void safeListen<DockSettings>("settings:sync", (s) => {
  currentPos = s.pos;
  applyThemeTokens(s);
});

void safeListen<DockAppEntry>("ctxmenu:data", (entry) => {
  renderMenu(entry);
});

void safeEmit("settings:request");
