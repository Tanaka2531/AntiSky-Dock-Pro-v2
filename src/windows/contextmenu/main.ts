import "../../styles/tokens.css";
import "../../styles/popups.css";

import {
  applyThemeTokens,
  esc,
  type AppFolder,
  type DockAppEntry,
  type DockSettings,
} from "../../core/state";
import {
  activateApp,
  closeAppWindow,
  focusWindowInput,
  pinApp,
  pushNotification,
  safeEmit,
  safeInvoke,
  safeListen,
  unpinApp,
} from "../../core/tauri-bridge";

const ctx = document.querySelector<HTMLElement>("#ctx")!;
let currentPos: DockSettings["pos"] = "bottom";
let currentFolder: AppFolder | null = null;
let blurTimer = 0;

function closeMenu(): void {
  window.clearTimeout(blurTimer);
  void safeInvoke("hide_window", { label: "contextmenu" });
}

function renderMenu(app: DockAppEntry): void {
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
  currentFolder = folder;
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
    html += `<div class="ctxw-list">`;
    html += folder.apps
      .map(
        (app, idx) =>
          `<div class="ctxw-row" data-new="${esc(app.path)}">` +
          (app.iconDataUrl ? `<img class="ctxw-ico" src="${app.iconDataUrl}" alt="" />` : `<b>📦</b>`) +
          `<span title="${esc(app.name)}">${esc(app.name)}</span>` +
          `<button class="ctxw-x" data-frm="${idx}" title="Gỡ khỏi thư mục">×</button>` +
          `</div>`
      )
      .join("");
    html += `</div>`;
  }

  html += `<div class="ctxw-sep"></div>`;
  html += `<button class="ctxw-row danger" data-fdel="1"><b>🗑️</b><span>Xóa thư mục</span></button>`;
  ctx.innerHTML = html;
}

ctx.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;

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

ctx.addEventListener("keydown", (e) => {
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
  blurTimer = window.setTimeout(() => {
    if (!document.hasFocus()) closeMenu();
  }, 140);
});

void safeListen<DockSettings>("settings:sync", (s) => {
  currentPos = s.pos;
  applyThemeTokens(s);
});

void safeListen<DockAppEntry>("ctxmenu:data", (entry) => {
  renderMenu(entry);
});

void safeListen<AppFolder>("ctxmenu:folder", (folder) => {
  renderFolderMenu(folder);
});

void safeEmit("settings:request");
