import {
  esc,
  INITIAL_APPS,
  isVerticalEdge,
  RESERVE_APPS,
  type AppItem,
  type DockAppEntry,
} from "../../core/state";
import { sortable } from "../../core/sortable";
import type { AppStore } from "../../core/store";
import {
  activateApp,
  broadcastSettings,
  closeAppWindow,
  getDockApps,
  hideTabPreview,
  isTauri,
  openFilesWithApp,
  pinApp,
  reorderPinnedApps,
  safeEmit,
  showAppContextPopup,
  showWindowPreview,
  toggleSettingsWindow,
  unpinApp,
} from "../../core/tauri-bridge";
import { createWidgetCard, type DockWidget } from "../base-widget";

export interface AppsWidgetHooks {
  onNotify: (title: string, body: string) => void;
  onAppActivated: () => void;
  onContextMenuToggle: (open: boolean, extraHeight: number) => void;
}

export class AppsWidget implements DockWidget {
  public readonly id = "apps" as const;
  public readonly el: HTMLElement;

  public realApps: DockAppEntry[] = [];
  public demoApps: AppItem[] = INITIAL_APPS.map((a) => ({ ...a }));
  private reserveApps: AppItem[] = RESERVE_APPS.map((a) => ({ ...a }));
  private readonly useReal = isTauri();

  private hdrEl: HTMLElement;
  private rowEl: HTMLElement;
  private isHovering = false;
  private pendingSync: DockAppEntry[] | null = null;
  private lastStructureSig = "";
  private magRaf = 0;
  private lastMagPos: number | null = null;
  private previewTimer = 0;
  private previewHideTimer = 0;
  private previewHwnd: number | null = null;

  constructor(
    private readonly store: AppStore,
    private readonly tipEl: HTMLElement,
    private readonly ctxEl: HTMLElement,
    private readonly hooks: AppsWidgetHooks
  ) {
    this.el = createWidgetCard("apps", "w-apps");
    this.el.innerHTML = `<div class="th">Ứng dụng</div><div class="ar"></div>`;
    this.hdrEl = this.el.querySelector(".th")!;
    this.rowEl = this.el.querySelector(".ar")!;

    this.bindEvents();
    if (this.useReal) {
      sortable(
        this.rowEl,
        ".ai.real-app",
        this.realApps,
        () => {
          this.lastStructureSig = "";
          this.render();
          const pinnedIds = this.realApps.filter((a) => a.pinned).map((a) => a.id);
          if (pinnedIds.length > 1) {
            void reorderPinnedApps(pinnedIds);
          }
        },
        undefined,
        () => this.scheduleMag(null)
      );
    } else {
      sortable(this.rowEl, ".ai", this.demoApps, () => this.render(), undefined, () =>
        this.scheduleMag(null)
      );
    }
    this.render();
    void this.loadRealApps();
  }

  public async loadRealApps(): Promise<void> {
    if (!this.useReal) return;
    const list = await getDockApps();
    if (list) {
      this.realApps = list;
      this.render();
    }
  }

  public onAppsSynced(nextApps: DockAppEntry[]): void {
    if (!this.useReal) return;
    if (this.isHovering && nextApps.length === this.realApps.length) {
      this.pendingSync = nextApps;
      return;
    }
    this.realApps = nextApps;
    this.pendingSync = null;
    this.render();
  }

  public hideTip(): void {
    this.tipEl.classList.remove("s");
    this.cancelWindowPreview(true);
  }

  private cancelWindowPreview(hideNow = false): void {
    window.clearTimeout(this.previewTimer);
    window.clearTimeout(this.previewHideTimer);
    this.previewTimer = 0;
    this.previewHideTimer = 0;
    if (hideNow && this.previewHwnd !== null) {
      this.previewHwnd = null;
      void hideTabPreview();
    }
  }

  private scheduleWindowPreview(el: HTMLElement, app: DockAppEntry): void {
    if (!this.useReal || !app.running || !app.hwnd || this.ctxEl.classList.contains("s")) return;
    window.clearTimeout(this.previewTimer);
    window.clearTimeout(this.previewHideTimer);
    this.previewTimer = window.setTimeout(() => {
      this.previewTimer = 0;
      if (!this.isHovering || !app.hwnd) return;
      const r = el.getBoundingClientRect();
      this.previewHwnd = app.hwnd;
      void showWindowPreview(
        app.hwnd,
        app.title || app.name,
        Math.round(r.left + r.width / 2),
        Math.round(r.top + r.height / 2),
        this.store.settings.pos
      );
    }, 300);
  }

  /** Opens dropped files with the app icon located at logical coordinates (x, y), if any. */
  public handleFileDrop(paths: string[], x: number, y: number): boolean {
    if (!this.useReal || paths.length === 0) return false;
    const hit = document.elementFromPoint(x, y) as HTMLElement | null;
    const tile = hit?.closest<HTMLElement>(".ai.real-app");
    if (!tile || tile.dataset.i === undefined) return false;
    const app = this.realApps[Number(tile.dataset.i)];
    if (!app || !app.path) return false;
    this.bounce(tile);
    void openFilesWithApp(app.path, paths);
    this.hooks.onNotify(
      `📂 Đã mở bằng ${app.name}`,
      paths.length === 1 ? paths[0].split(/[\\/]/).pop() || paths[0] : `${paths.length} tệp`
    );
    return true;
  }

  public hideCtx(): void {
    if (!this.ctxEl.classList.contains("s")) return;
    this.ctxEl.classList.remove("s");
    this.hooks.onContextMenuToggle(false, 0);
  }

  public resetMagnification(): void {
    this.scheduleMag(null);
  }

  public render(): void {
    if (this.useReal) {
      const runningCount = this.realApps.filter((a) => a.running).length;
      this.hdrEl.textContent = `Ứng dụng · ${runningCount} đang chạy`;

      // Fast-path: if only the active window highlight changed, patch `.act` class in-place (zero innerHTML / PNG decode!)
      const folders = this.store.settings.appFolders || [];
      const folderSig = folders.map((f) => `${f.id}:${f.name}:${f.apps.length}`).join(",");
      const structSig =
        this.realApps
          .map(
            (a) =>
              `${a.id}|${a.running ? 1 : 0}|${a.windowCount}|${a.badgeCount || 0}|${Boolean(a.iconDataUrl) ? 1 : 0}`
          )
          .join(";") + `||${folderSig}`;
      if (structSig === this.lastStructureSig && this.rowEl.childElementCount > 0) {
        const nodes = this.rowEl.querySelectorAll<HTMLElement>(".ai.real-app");
        if (nodes.length === this.realApps.length) {
          this.realApps.forEach((a, i) => {
            nodes[i].classList.toggle("act", a.active);
          });
          return;
        }
      }
      this.lastStructureSig = structSig;

      let h = "";
      this.realApps.forEach((a, i) => {
        if (i && this.realApps[i - 1].pinned && !a.pinned) h += '<div class="sp"></div>';
        const cls = `ai real-app${a.running ? " run" : ""}${a.active ? " act" : ""}`;
        const label = a.windowCount > 1 ? `${a.name} · ${a.windowCount} cửa sổ` : a.name;
        const inner = a.iconDataUrl
          ? `<img class="app-ico" src="${a.iconDataUrl}" alt="" />`
          : `<span>${esc(a.name.slice(0, 2).toUpperCase())}</span>`;
        const badgeHtml =
          a.badgeCount && a.badgeCount > 0
            ? `<span class="app-badge">${a.badgeCount > 99 ? "99+" : a.badgeCount}</span>`
            : "";
        h += `<div class="${cls}" data-i="${i}" data-lbl="${esc(label)}" title="${esc(label)}" draggable="true">${inner}${badgeHtml}</div>`;
      });

      if (folders.length > 0) {
        h += '<div class="sp"></div>';
        folders.forEach((f) => {
          const minis = f.apps
            .slice(0, 4)
            .map((a) =>
              a.iconDataUrl
                ? `<span class="f-mini"><img src="${a.iconDataUrl}" alt="" /></span>`
                : `<span class="f-mini">${esc(a.name.slice(0, 1).toUpperCase())}</span>`
            )
            .join("");
          h += `<div class="ai app-folder" data-folder-id="${esc(f.id)}" data-lbl="📁 ${esc(f.name)} (${f.apps.length})" title="📁 ${esc(f.name)}">${minis || '<span class="f-mini">📁</span>'}</div>`;
        });
      }

      h += '<div class="ai" data-i="+" data-lbl="Ghim thêm ứng dụng" title="Ghim thêm ứng dụng" style="background:var(--ov2)">＋</div>';
      this.rowEl.innerHTML = h;
      this.updateOverflow();
      return;
    }

    this.hdrEl.textContent = `Ứng dụng · ${this.demoApps.filter((a) => a.running).length} đang chạy`;
    let h = "";
    this.demoApps.forEach((a, i) => {
      if (i && this.demoApps[i - 1].running && !a.running) h += '<div class="sp"></div>';
      h += `<div class="ai${a.running ? " run" : ""}" data-i="${i}" data-lbl="${esc(a.name)}" draggable="true" style="background:linear-gradient(145deg,${a.color},${a.color}99)">${a.icon}</div>`;
    });
    if (this.reserveApps.length) {
      h += '<div class="ai" data-i="+" data-lbl="Thêm app" style="background:var(--ov2)">＋</div>';
    }
    this.rowEl.innerHTML = h;
    this.updateOverflow();
  }

  public getAppCount(): number {
    return (this.useReal ? this.realApps.length : this.demoApps.length) + 1;
  }

  private updateOverflow(): void {
    if (this.isVerticalStrip()) {
      this.rowEl.classList.toggle("ov", this.rowEl.scrollHeight > this.rowEl.clientHeight + 1);
    } else if (isVerticalEdge(this.store.settings.pos)) {
      this.rowEl.classList.remove("ov");
    } else {
      this.rowEl.classList.toggle("ov", this.rowEl.scrollWidth > this.rowEl.clientWidth + 1);
    }
  }

  private isVerticalStrip(): boolean {
    const S = this.store.settings;
    return isVerticalEdge(S.pos) && (S.col || S.layout === "mini");
  }

  private applyMag(pos: number | null): void {
    const list = [...this.rowEl.querySelectorAll<HTMLElement>(".ai")];
    const S = this.store.settings;
    const isVertFull = isVerticalEdge(S.pos) && !(S.col || S.layout === "mini");
    if (isVertFull) {
      // Wrapped grid in full vertical sidebar: keep crisp icons without shifting rows
      list.forEach((e) => {
        e.style.transform = "";
      });
      return;
    }

    const vertStrip = this.isVerticalStrip();
    const Z = S.size;
    const isMini = S.col || S.layout === "mini";
    // Keep magnification safely inside container padding so icon corners are NEVER clipped
    const M = vertStrip ? Math.min(S.mag, 1.14) : isMini ? Math.min(S.mag, 1.24) : Math.min(S.mag, 1.38);

    const sc = list.map((e) => {
      if (pos == null) return 1;
      const c = vertStrip ? e.offsetTop + e.offsetHeight / 2 : e.offsetLeft + e.offsetWidth / 2;
      let k = Math.max(0, 1 - Math.abs(pos - c) / (Z * 2.2));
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
      e.style.transform = vertStrip
        ? `translateY(${sh}px) scale(${sc[i]})`
        : `translateX(${sh}px) scale(${sc[i]})`;
    });
  }

  private scheduleMag(pos: number | null): void {
    this.lastMagPos = pos;
    if (this.magRaf) return;
    this.magRaf = requestAnimationFrame(() => {
      this.magRaf = 0;
      this.applyMag(this.lastMagPos);
    });
  }

  private showTip(el: HTMLElement, text: string): void {
    // In narrow vertical mini strip (76px), internal tooltip gets clipped; let native OS title tooltip float outside!
    if (this.isVerticalStrip()) {
      this.hideTip();
      return;
    }
    const r = el.getBoundingClientRect();
    this.tipEl.textContent = text;
    const cx = Math.max(60, Math.min(window.innerWidth - 60, r.left + r.width / 2));
    this.tipEl.style.left = `${cx}px`;
    this.tipEl.style.top = `${Math.max(4, r.top - 28)}px`;
    this.tipEl.classList.add("s");
  }

  private showCtx(el: HTMLElement, app: DockAppEntry): void {
    this.hideTip();
    // Open sleek Liquid Glass popup window anchored beside the clicked icon (never clipped!)
    if (this.useReal) {
      const r = el.getBoundingClientRect();
      void broadcastSettings(this.store.settings);
      void showAppContextPopup(
        app,
        Math.round(r.left + r.width / 2),
        Math.round(r.top + r.height / 2),
        this.store.settings.pos
      );
      return;
    }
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

    this.ctxEl.innerHTML = html;
    this.ctxEl.style.maxHeight = `${Math.max(120, window.innerHeight - 16)}px`;
    this.ctxEl.style.overflowY = "auto";
    this.ctxEl.classList.add("s");

    const cw = this.ctxEl.offsetWidth || 220;
    const ch = Math.min(this.ctxEl.offsetHeight || 160, window.innerHeight - 16);
    const S = this.store.settings;
    // Do NOT resize the native Dock window when opening context menu (prevents full-dock jump/jitter)
    this.hooks.onContextMenuToggle(true, 0);

    requestAnimationFrame(() => {
      const r = el.getBoundingClientRect();
      const left = Math.max(8, Math.min(window.innerWidth - cw - 8, r.left + r.width / 2 - cw / 2));
      const top =
        S.pos === "top"
          ? Math.min(window.innerHeight - ch - 8, r.bottom + 6)
          : Math.max(8, Math.min(window.innerHeight - ch - 8, r.top - ch - 6));
      this.ctxEl.style.left = `${left}px`;
      this.ctxEl.style.top = `${top}px`;
    });
  }

  private showFolderPopup(el: HTMLElement, folder: { id: string; name: string; apps: Array<{ name: string; path: string; iconDataUrl?: string | null }> }): void {
    this.hideTip();
    let html = `<div class="ctx-hdr">📁 ${esc(folder.name)} (${folder.apps.length})</div>`;
    if (folder.apps.length === 0) {
      html += `<div class="ctx-row"><span>Thư mục trống — thêm app trong Cài đặt → Ứng dụng</span></div>`;
    } else {
      html += folder.apps
        .map(
          (app) =>
            `<button class="ctx-row" data-ctx-new="${esc(app.path)}">` +
            `<span>${esc(app.name)}</span>` +
            `</button>`
        )
        .join("");
    }
    this.ctxEl.innerHTML = html;
    this.ctxEl.style.maxHeight = `${Math.max(120, window.innerHeight - 16)}px`;
    this.ctxEl.style.overflowY = "auto";
    this.ctxEl.classList.add("s");

    const cw = this.ctxEl.offsetWidth || 220;
    const ch = Math.min(this.ctxEl.offsetHeight || 160, window.innerHeight - 16);
    const S = this.store.settings;
    this.hooks.onContextMenuToggle(true, 0);

    requestAnimationFrame(() => {
      const r = el.getBoundingClientRect();
      const left = Math.max(8, Math.min(window.innerWidth - cw - 8, r.left + r.width / 2 - cw / 2));
      const top =
        S.pos === "top"
          ? Math.min(window.innerHeight - ch - 8, r.bottom + 6)
          : Math.max(8, Math.min(window.innerHeight - ch - 8, r.top - ch - 6));
      this.ctxEl.style.left = `${left}px`;
      this.ctxEl.style.top = `${top}px`;
    });
  }

  private bounce(a: HTMLElement | null): void {
    if (!a) return;
    a.classList.add("bn");
    a.addEventListener("animationend", () => a.classList.remove("bn"), { once: true });
  }

  private bindEvents(): void {
    new ResizeObserver(() => this.updateOverflow()).observe(this.rowEl);

    this.el.addEventListener("mouseenter", () => {
      this.isHovering = true;
    });

    this.el.addEventListener("mousemove", (e) => {
      const S = this.store.settings;
      // Skip magnification math completely when in vertical full grid mode (saves CPU on mouse move)
      if (isVerticalEdge(S.pos) && !(S.col || S.layout === "mini")) return;
      const r = this.rowEl.getBoundingClientRect();
      if (this.isVerticalStrip()) {
        this.scheduleMag(e.clientY - r.top - this.rowEl.clientTop + this.rowEl.scrollTop);
      } else {
        this.scheduleMag(e.clientX - r.left - this.rowEl.clientLeft + this.rowEl.scrollLeft);
      }
    });

    this.el.addEventListener("mouseleave", () => {
      this.isHovering = false;
      this.tipEl.classList.remove("s");
      window.clearTimeout(this.previewTimer);
      this.previewTimer = 0;
      if (this.previewHwnd !== null) {
        this.previewHideTimer = window.setTimeout(() => {
          this.previewHwnd = null;
          void hideTabPreview();
        }, 280);
      }
      this.scheduleMag(null);
      if (this.pendingSync) {
        this.realApps = this.pendingSync;
        this.pendingSync = null;
        this.render();
      }
    });

    this.rowEl.addEventListener(
      "wheel",
      (e) => {
        if (!isVerticalEdge(this.store.settings.pos) && this.rowEl.scrollWidth > this.rowEl.clientWidth) {
          e.preventDefault();
          this.rowEl.scrollLeft += e.deltaY + e.deltaX;
        }
      },
      { passive: false }
    );

    this.rowEl.addEventListener("mouseover", (e) => {
      const a = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai");
      if (a?.dataset.lbl && !this.ctxEl.classList.contains("s")) {
        this.showTip(a, a.dataset.lbl);
        if (this.useReal && a.classList.contains("real-app") && a.dataset.i !== undefined) {
          const app = this.realApps[Number(a.dataset.i)];
          if (app?.running && app.hwnd) {
            this.scheduleWindowPreview(a, app);
          } else {
            this.cancelWindowPreview(true);
          }
        }
      }
    });

    this.rowEl.addEventListener("mouseout", (e) => {
      const to = e.relatedTarget as HTMLElement | null;
      if (!to?.closest(".ai")) {
        this.tipEl.classList.remove("s");
        window.clearTimeout(this.previewTimer);
        this.previewTimer = 0;
      }
    });

    // Middle-click on an app icon launches a fresh new window instance (like Windows Taskbar / Seelen-UI)
    this.rowEl.addEventListener("auxclick", (e) => {
      if (e.button !== 1 || !this.useReal) return;
      const a = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai.real-app");
      if (!a || a.dataset.i === undefined) return;
      e.preventDefault();
      const app = this.realApps[Number(a.dataset.i)];
      if (!app || !app.path) return;
      this.hideTip();
      this.bounce(a);
      void activateApp(null, app.path);
      this.hooks.onNotify(`🚀 Mở cửa sổ mới`, app.name);
      this.hooks.onAppActivated();
    });

    this.rowEl.addEventListener("click", (e) => {
      const a = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai");
      if (!a) return;
      if (a.dataset.folderId) {
        const folder = (this.store.settings.appFolders || []).find((f) => f.id === a.dataset.folderId);
        if (folder) this.showFolderPopup(a, folder);
        return;
      }
      if (a.dataset.i === "+") {
        if (this.useReal) {
          void broadcastSettings(this.store.settings);
          void safeEmit("scenes:sync", { scenes: this.store.scenes, active: this.store.activeScene });
          void toggleSettingsWindow(true).then(() => safeEmit("settings:focus-apps"));
          return;
        }
        const next = this.reserveApps.shift();
        if (next) {
          this.demoApps.push(next);
          this.render();
          this.rowEl.scrollLeft = this.rowEl.scrollWidth;
        }
        return;
      }

      const i = Number(a.dataset.i);
      if (this.useReal) {
        const app = this.realApps[i];
        if (!app) return;
        this.hideTip();
        if (app.windowCount > 1 && app.windows && app.windows.length > 1) {
          this.showCtx(a, app);
          return;
        }
        this.bounce(a);
        void activateApp(app.hwnd, app.path);
        this.hooks.onAppActivated();
        return;
      }

      if (!this.demoApps[i].running) {
        this.demoApps[i].running = true;
        this.render();
      }
      this.bounce(this.rowEl.querySelector<HTMLElement>(`[data-i="${i}"]`));
    });

    this.rowEl.addEventListener("contextmenu", (e) => {
      if (!this.useReal) return;
      const a = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai");
      if (!a || !a.dataset.i || a.dataset.i === "+") return;
      e.preventDefault();
      const app = this.realApps[Number(a.dataset.i)];
      if (app) this.showCtx(a, app);
    });

    this.ctxEl.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const closeOne = target.closest<HTMLElement>("[data-ctx-close]");
      if (closeOne) {
        void closeAppWindow(Number(closeOne.dataset.ctxClose));
        this.hideCtx();
        return;
      }
      const focusOne = target.closest<HTMLElement>("[data-ctx-focus]");
      if (focusOne) {
        void activateApp(Number(focusOne.dataset.ctxFocus), "");
        this.hideCtx();
        this.hooks.onAppActivated();
        return;
      }
      const newWin = target.closest<HTMLElement>("[data-ctx-new]");
      if (newWin?.dataset.ctxNew) {
        void activateApp(null, newWin.dataset.ctxNew);
        this.hideCtx();
        this.hooks.onAppActivated();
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
          this.hooks.onNotify("📌 Đã bỏ ghim", name);
        } else {
          void pinApp(name, path);
          this.hooks.onNotify("📌 Đã ghim lên Dock", name);
        }
        this.hideCtx();
        return;
      }
      const closeAll = target.closest<HTMLElement>("[data-ctx-close-all]");
      if (closeAll?.dataset.ctxCloseAll) {
        closeAll.dataset.ctxCloseAll.split(",").forEach((h) => void closeAppWindow(Number(h)));
        this.hideCtx();
      }
    });

    document.addEventListener("mousedown", (e) => {
      if (this.ctxEl.classList.contains("s") && !(e.target as HTMLElement | null)?.closest("#app-ctx")) {
        this.hideCtx();
      }
    });
  }
}
