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
  focusWindowInput,
  getDockApps,
  hideTabPreview,
  isTauri,
  openFilesWithApp,
  pinApp,
  reorderPinnedApps,
  safeEmit,
  showAppContextPopup,
  showFolderPopupWindow,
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
  private tipIntentTimer = 0;
  private lastPtrX = 0;
  private lastPtrY = 0;
  private ptrSpeed = 0;
  private springFolderId: string | null = null;
  private springFolderTimer = 0;
  private activeFolderPopupId: string | null = null;
  private openNativePopupKey: string | null = null;
  private ptrDrag: {
    pointerId: number;
    dragKind: "app" | "folder";
    dragIdx: number;
    dragFolderId: string | null;
    tile: HTMLElement;
    startX: number;
    startY: number;
    active: boolean;
    ghost: HTMLElement | null;
    dropTarget: HTMLElement | null;
    dropAction: "merge" | "before" | "after" | null;
  } | null = null;
  private suppressNextClick = false;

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
      this.bindPointerAppDrag();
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

  public clearOpenPopupKey(): void {
    this.openNativePopupKey = null;
  }

  public closeOpenNativePopup(): void {
    if (this.openNativePopupKey) {
      this.openNativePopupKey = null;
      void safeEmit("ctxmenu:close");
    }
  }

  /**
   * Reliable Pointer-Events Drag-to-Reorder & Drag-to-Group for Tauri v2 WebView2
   * (avoids HTML5 drag-drop interception by native OLE file drop!).
   * - Drag onto outer 30% edge of another tile -> Reorder position!
   * - Drag onto center 40% of another app/folder -> Merge into Folder Stack!
   */
  private bindPointerAppDrag(): void {
    const clearDropTarget = () => {
      if (this.ptrDrag?.dropTarget) {
        this.ptrDrag.dropTarget.classList.remove("merge-target", "drop-before", "drop-after");
        this.ptrDrag.dropTarget = null;
        this.ptrDrag.dropAction = null;
      }
    };

    this.rowEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || this.el.closest(".dock-grid.edit-mode")) return;
      const tile = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai.real-app, .ai.app-folder");
      if (!tile || tile.dataset.i === "+") return;

      if (tile.classList.contains("app-folder") && tile.dataset.folderId) {
        this.ptrDrag = {
          pointerId: e.pointerId,
          dragKind: "folder",
          dragIdx: -1,
          dragFolderId: tile.dataset.folderId,
          tile,
          startX: e.clientX,
          startY: e.clientY,
          active: false,
          ghost: null,
          dropTarget: null,
          dropAction: null,
        };
        return;
      }

      if (tile.dataset.i === undefined) return;
      const dragIdx = Number(tile.dataset.i);
      if (!this.realApps[dragIdx]) return;
      this.ptrDrag = {
        pointerId: e.pointerId,
        dragKind: "app",
        dragIdx,
        dragFolderId: null,
        tile,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        ghost: null,
        dropTarget: null,
        dropAction: null,
      };
    });

    window.addEventListener("pointermove", (e) => {
      const st = this.ptrDrag;
      if (!st || e.pointerId !== st.pointerId) return;
      if (!st.active) {
        if (Math.hypot(e.clientX - st.startX, e.clientY - st.startY) < 7) return;
        st.active = true;
        this.hideTip();
        this.closeOpenNativePopup();
        this.scheduleMag(null);
        st.tile.classList.add("dg");
        const labelName =
          st.dragKind === "folder"
            ? (this.store.settings.appFolders || []).find((f) => f.id === st.dragFolderId)?.name || "Nhóm"
            : this.realApps[st.dragIdx]?.name || "App";
        const ghost = document.createElement("div");
        ghost.className = "drag-ghost";
        ghost.textContent = st.dragKind === "folder" ? `📁 ${labelName}` : `📦 ${labelName}`;
        ghost.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0) translate(-50%, -50%)`;
        document.body.appendChild(ghost);
        st.ghost = ghost;
      }

      if (st.ghost) {
        st.ghost.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0) translate(-50%, -50%)`;
        st.ghost.style.display = "none";
      }
      const under = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      if (st.ghost) st.ghost.style.display = "";

      const targetTile = under?.closest<HTMLElement>(".ai.real-app, .ai.app-folder") ?? null;
      if (!targetTile || targetTile === st.tile || targetTile.dataset.i === "+") {
        clearDropTarget();
        return;
      }

      const rect = targetTile.getBoundingClientRect();
      const vertStrip = this.isVerticalStrip();
      const rel = vertStrip
        ? (e.clientY - rect.top) / Math.max(1, rect.height)
        : (e.clientX - rect.left) / Math.max(1, rect.width);

      let nextAction: "merge" | "before" | "after" | null = null;
      if (st.dragKind === "folder") {
        if (targetTile.classList.contains("app-folder")) {
          nextAction = rel < 0.5 ? "before" : "after";
        }
      } else {
        if (targetTile.classList.contains("app-folder")) {
          nextAction = "merge";
        } else if (targetTile.classList.contains("real-app")) {
          if (rel < 0.28) nextAction = "before";
          else if (rel > 0.72) nextAction = "after";
          else nextAction = "merge";
        }
      }

      if (!nextAction) {
        clearDropTarget();
        return;
      }

      if (st.dropTarget !== targetTile || st.dropAction !== nextAction) {
        clearDropTarget();
        st.dropTarget = targetTile;
        st.dropAction = nextAction;
        targetTile.classList.add(
          nextAction === "merge" ? "merge-target" : nextAction === "before" ? "drop-before" : "drop-after"
        );
        if (st.ghost) {
          const baseName =
            st.dragKind === "folder"
              ? (this.store.settings.appFolders || []).find((f) => f.id === st.dragFolderId)?.name || "Nhóm"
              : this.realApps[st.dragIdx]?.name || "App";
          st.ghost.textContent =
            nextAction === "merge" ? `📁 Gom nhóm: ${baseName}` : `⇄ Đổi vị trí: ${baseName}`;
        }
      }
    });

    const finishDrag = (e: PointerEvent) => {
      const st = this.ptrDrag;
      if (!st || e.pointerId !== st.pointerId) return;
      this.ptrDrag = null;
      const wasActive = st.active;
      const target = st.dropTarget;
      const action = st.dropAction;
      st.tile.classList.remove("dg");
      if (target) target.classList.remove("merge-target", "drop-before", "drop-after");
      st.ghost?.remove();

      if (!wasActive) return;
      this.suppressNextClick = true;
      window.setTimeout(() => {
        this.suppressNextClick = false;
      }, 120);

      if (!target || !action) return;

      if (action === "merge" && st.dragKind === "app") {
        this.handleAppMerge(st.dragIdx, target);
      } else if (action === "before" || action === "after") {
        if (st.dragKind === "app" && target.classList.contains("real-app") && target.dataset.i !== undefined) {
          this.handleAppReorder(st.dragIdx, Number(target.dataset.i), action);
        } else if (
          st.dragKind === "folder" &&
          st.dragFolderId &&
          target.classList.contains("app-folder") &&
          target.dataset.folderId
        ) {
          this.handleFolderReorder(st.dragFolderId, target.dataset.folderId, action);
        }
      }
    };

    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
  }

  private handleAppReorder(fromIdx: number, toIdx: number, place: "before" | "after"): void {
    if (fromIdx === toIdx || !this.realApps[fromIdx] || !this.realApps[toIdx]) return;
    const targetId = this.realApps[toIdx].id;
    const next = [...this.realApps];
    const [moved] = next.splice(fromIdx, 1);
    let insertAt = next.findIndex((a) => a.id === targetId);
    if (insertAt < 0) return;
    if (place === "after") insertAt += 1;

    // Keep pinned apps grouped cleanly if moving among pinned/unpinned sections:
    // If dragged onto a pinned app while unpinned, auto-pin it so user's custom position is permanent!
    const targetWasPinned = this.realApps[toIdx].pinned;
    if (targetWasPinned && !moved.pinned && moved.path) {
      moved.pinned = true;
      this.realApps = next;
      this.realApps.splice(insertAt, 0, moved);
      this.lastStructureSig = "";
      this.render();
      const orderedIds = this.realApps.map((a) => a.id);
      void pinApp(moved.name, moved.path).then(() => reorderPinnedApps(orderedIds));
      return;
    }

    next.splice(insertAt, 0, moved);
    this.realApps = next;
    this.lastStructureSig = "";
    this.render();
    void reorderPinnedApps(this.realApps.map((a) => a.id));
  }

  private handleFolderReorder(fromId: string, toId: string, place: "before" | "after"): void {
    if (fromId === toId) return;
    const list = [...(this.store.settings.appFolders || [])];
    const fromIdx = list.findIndex((f) => f.id === fromId);
    if (fromIdx < 0) return;
    const [moved] = list.splice(fromIdx, 1);
    let insertAt = list.findIndex((f) => f.id === toId);
    if (insertAt < 0) return;
    if (place === "after") insertAt += 1;
    list.splice(insertAt, 0, moved);
    this.store.patchSettings({ appFolders: list });
    void broadcastSettings(this.store.settings);
    this.render();
  }

  /** Smartphone-style drag-to-group: drop app A onto app B (creates folder) or onto existing folder (adds app). */
  private handleAppMerge(dragIdx: number, targetEl: HTMLElement): void {
    const dragged = this.realApps[dragIdx];
    if (!dragged || !dragged.path) return;
    const folders = [...(this.store.settings.appFolders || [])];

    const toEntry = (a: DockAppEntry) => ({
      id: a.path.toLowerCase(),
      name: a.name,
      path: a.path,
      iconDataUrl: a.iconDataUrl,
    });

    if (targetEl.classList.contains("app-folder") && targetEl.dataset.folderId) {
      const fid = targetEl.dataset.folderId;
      const idx = folders.findIndex((f) => f.id === fid);
      if (idx < 0) return;
      const folder = { ...folders[idx], apps: [...folders[idx].apps] };
      if (!folder.apps.some((a) => a.path.toLowerCase() === dragged.path.toLowerCase())) {
        folder.apps.push(toEntry(dragged));
        folders[idx] = folder;
        this.store.patchSettings({ appFolders: folders });
        void broadcastSettings(this.store.settings);
        this.render();
        this.hooks.onNotify(`📁 Đã thêm vào ${folder.name}`, dragged.name);
      }
      return;
    }

    if (targetEl.classList.contains("real-app") && targetEl.dataset.i !== undefined) {
      const targetApp = this.realApps[Number(targetEl.dataset.i)];
      if (!targetApp || !targetApp.path || targetApp.id === dragged.id) return;
      const id = `fld_${Date.now()}`;
      const name = `Nhóm ${folders.length + 1}`;
      const created = {
        id,
        name,
        color: "#3ddbb0",
        apps: [toEntry(targetApp), toEntry(dragged)],
      };
      folders.push(created);
      this.store.patchSettings({ appFolders: folders });
      void broadcastSettings(this.store.settings);
      this.render();
      this.hooks.onNotify(`📁 Đã tạo nhóm "${name}"`, `${targetApp.name} + ${dragged.name}`);
      const folderTile = this.rowEl.querySelector<HTMLElement>(`[data-folder-id="${id}"]`);
      if (folderTile) this.showFolderPopup(folderTile, created);
    }
  }

  /** Spring-loaded folder: dragging a file over a folder icon for 450ms auto-opens the folder stack! */
  public handleFileDragOver(x: number, y: number): void {
    const hit = document.elementFromPoint(x, y) as HTMLElement | null;
    const folderEl = hit?.closest<HTMLElement>(".ai.app-folder");
    const fid = folderEl?.dataset.folderId || null;
    if (fid === this.springFolderId) return;
    this.springFolderId = fid;
    window.clearTimeout(this.springFolderTimer);
    if (fid && folderEl) {
      this.springFolderTimer = window.setTimeout(() => {
        const folder = (this.store.settings.appFolders || []).find((f) => f.id === fid);
        if (folder && this.springFolderId === fid) {
          this.showFolderPopup(folderEl, folder);
        }
      }, 450);
    }
  }

  /** Opens dropped files with the app icon (or open folder app row) located at logical coordinates (x, y). */
  public handleFileDrop(paths: string[], x: number, y: number): boolean {
    window.clearTimeout(this.springFolderTimer);
    this.springFolderId = null;
    if (!this.useReal || paths.length === 0) return false;
    const hit = document.elementFromPoint(x, y) as HTMLElement | null;
    // Allow dropping onto an app inside an open spring-loaded folder popup!
    const ctxAppBtn = hit?.closest<HTMLElement>("#app-ctx [data-ctx-new]");
    if (ctxAppBtn?.dataset.ctxNew) {
      const appPath = ctxAppBtn.dataset.ctxNew;
      const appName = ctxAppBtn.querySelector("span")?.textContent || "Ứng dụng";
      void openFilesWithApp(appPath, paths);
      this.hideCtx();
      this.hooks.onNotify(
        `📂 Đã mở bằng ${appName}`,
        paths.length === 1 ? paths[0].split(/[\\/]/).pop() || paths[0] : `${paths.length} tệp`
      );
      return true;
    }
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

      const folders = this.store.settings.appFolders || [];
      const groupedPaths = new Set<string>();
      for (const f of folders) {
        for (const fa of f.apps) {
          if (fa.path) groupedPaths.add(fa.path.toLowerCase());
        }
      }

      // Fast-path: if only the active window highlight changed, patch `.act` class in-place (zero innerHTML / PNG decode!)
      const folderSig = folders
        .map((f) => `${f.id}:${f.name}:${f.color || ""}:${f.apps.map((a) => a.path.toLowerCase()).join("|")}`)
        .join(",");
      const structSig =
        this.realApps
          .map(
            (a) =>
              `${a.id}|${a.running ? 1 : 0}|${a.windowCount}|${a.badgeCount || 0}|${Boolean(a.iconDataUrl) ? 1 : 0}`
          )
          .join(";") + `||${folderSig}`;
      if (structSig === this.lastStructureSig && this.rowEl.childElementCount > 0) {
        const nodes = this.rowEl.querySelectorAll<HTMLElement>(".ai.real-app");
        nodes.forEach((node) => {
          const idx = Number(node.dataset.i);
          const app = this.realApps[idx];
          if (app) node.classList.toggle("act", app.active);
        });
        folders.forEach((f) => {
          const fNode = this.rowEl.querySelector<HTMLElement>(`.ai.app-folder[data-folder-id="${CSS.escape(f.id)}"]`);
          if (fNode) {
            const anyAct = f.apps.some((fa) =>
              this.realApps.some((ra) => ra.active && ra.path.toLowerCase() === fa.path.toLowerCase())
            );
            fNode.classList.toggle("act", anyAct);
          }
        });
        return;
      }
      this.lastStructureSig = structSig;

      const byPath = new Map<string, DockAppEntry>();
      this.realApps.forEach((a) => {
        if (a.path) byPath.set(a.path.toLowerCase(), a);
      });

      let h = "";
      let prevRenderedPinned: boolean | null = null;
      this.realApps.forEach((a, i) => {
        if (a.path && groupedPaths.has(a.path.toLowerCase())) return;
        if (prevRenderedPinned === true && !a.pinned) h += '<div class="sp"></div>';
        prevRenderedPinned = a.pinned;
        const cls = `ai real-app${a.running ? " run" : ""}${a.active ? " act" : ""}`;
        const label = a.windowCount > 1 ? `${a.name} · ${a.windowCount} cửa sổ` : a.name;
        const inner = a.iconDataUrl
          ? `<img class="app-ico" src="${a.iconDataUrl}" alt="" />`
          : `<span>${esc(a.name.slice(0, 2).toUpperCase())}</span>`;
        const badgeHtml =
          a.badgeCount && a.badgeCount > 0
            ? `<span class="app-badge">${a.badgeCount > 99 ? "99+" : a.badgeCount}</span>`
            : "";
        h += `<div class="${cls}" data-i="${i}" data-lbl="${esc(label)}" title="${esc(label)}">${inner}${badgeHtml}</div>`;
      });

      if (folders.length > 0) {
        if (prevRenderedPinned !== null) h += '<div class="sp"></div>';
        folders.forEach((f) => {
          let anyRun = false;
          let anyAct = false;
          let folderBadge = 0;
          f.apps.forEach((fa) => {
            const live = fa.path ? byPath.get(fa.path.toLowerCase()) : undefined;
            if (live) {
              if (live.running) anyRun = true;
              if (live.active) anyAct = true;
              folderBadge += live.badgeCount || 0;
            }
          });
          const minis = f.apps
            .slice(0, 4)
            .map((a) => {
              const live = a.path ? byPath.get(a.path.toLowerCase()) : undefined;
              const ico = live?.iconDataUrl || a.iconDataUrl;
              return ico
                ? `<span class="f-mini"><img src="${ico}" alt="" /></span>`
                : `<span class="f-mini">${esc(a.name.slice(0, 1).toUpperCase())}</span>`;
            })
            .join("");
          const fCls = `ai app-folder${anyRun ? " run" : ""}${anyAct ? " act" : ""}`;
          const fBadgeHtml =
            folderBadge > 0 ? `<span class="app-badge">${folderBadge > 99 ? "99+" : folderBadge}</span>` : "";
          const fStyle = f.color
            ? ` style="border-color:${esc(f.color)};box-shadow:inset 0 0 12px ${esc(f.color)}33"`
            : "";
          h += `<div class="${fCls}" data-folder-id="${esc(f.id)}" data-lbl="📁 ${esc(f.name)} (${f.apps.length})" title="📁 ${esc(f.name)}"${fStyle}>${minis || '<span class="f-mini">📁</span>'}${fBadgeHtml}</div>`;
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
      this.openNativePopupKey = `app:${app.id}`;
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

  private showFolderPopup(
    el: HTMLElement,
    folder: { id: string; name: string; color?: string; apps: Array<{ id?: string; name: string; path: string; iconDataUrl?: string | null }> }
  ): void {
    this.hideTip();
    // Open in dedicated floating native `contextmenu` window so it is NEVER clipped in 76px Mini / collapsed mode!
    if (this.useReal) {
      this.openNativePopupKey = `folder:${folder.id}`;
      const r = el.getBoundingClientRect();
      const byPath = new Map<string, DockAppEntry>();
      this.realApps.forEach((ra) => {
        if (ra.path) byPath.set(ra.path.toLowerCase(), ra);
      });
      void broadcastSettings(this.store.settings);
      void showFolderPopupWindow(
        {
          id: folder.id,
          name: folder.name,
          color: folder.color,
          apps: folder.apps.map((a) => {
            const live = a.path ? byPath.get(a.path.toLowerCase()) : undefined;
            return {
              id: a.id || a.path.toLowerCase(),
              name: a.name,
              path: a.path,
              iconDataUrl: live?.iconDataUrl || a.iconDataUrl || null,
              hwnd: live?.hwnd ?? null,
              running: Boolean(live?.running),
              active: Boolean(live?.active),
            };
          }),
        },
        Math.round(r.left + r.width / 2),
        Math.round(r.top + r.height / 2),
        this.store.settings.pos
      );
      return;
    }
    this.activeFolderPopupId = folder.id;
    const COLORS = ["#3ddbb0", "#60a5fa", "#a78bfa", "#f472b6", "#fbbf24", "#f87171"];
    let html =
      `<div class="fld-bar">` +
      `<input class="fld-name-inp" data-fld-rename="${esc(folder.id)}" value="${esc(folder.name)}" title="Đổi tên thư mục (Enter để lưu)" />` +
      `</div>` +
      `<div class="fld-colors">` +
      COLORS.map(
        (c) =>
          `<button class="fld-dot${folder.color === c ? " on" : ""}" data-fld-color="${c}" data-fld-id="${esc(folder.id)}" style="background:${c}" title="Đổi màu thư mục"></button>`
      ).join("") +
      `</div>` +
      `<div class="ctx-sep"></div>`;

    if (folder.apps.length === 0) {
      html += `<div class="ctx-row"><span>Kéo thả app lên thư mục này để thêm</span></div>`;
    } else {
      html += folder.apps
        .map(
          (app, idx) =>
            `<div class="ctx-row" data-ctx-new="${esc(app.path)}">` +
            `<span>${esc(app.name)}</span>` +
            `<u data-fld-rm-app="${idx}" data-fld-id="${esc(folder.id)}" title="Gỡ khỏi thư mục">×</u>` +
            `</div>`
        )
        .join("");
    }
    html += `<div class="ctx-sep"></div>`;
    html += `<button class="ctx-row danger" data-fld-delete="${esc(folder.id)}"><span>🗑️ Xóa thư mục</span></button>`;

    this.ctxEl.innerHTML = html;
    this.ctxEl.style.maxHeight = `${Math.max(160, window.innerHeight - 16)}px`;
    this.ctxEl.style.overflowY = "auto";
    this.ctxEl.classList.add("s");

    const cw = this.ctxEl.offsetWidth || 226;
    const ch = Math.min(this.ctxEl.offsetHeight || 200, window.innerHeight - 16);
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
      // Track pointer velocity for proximity/dwell-intent hover (prevents popup flash on fast sweeps!)
      this.ptrSpeed = Math.hypot(e.clientX - this.lastPtrX, e.clientY - this.lastPtrY);
      this.lastPtrX = e.clientX;
      this.lastPtrY = e.clientY;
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
        // Scroll-on-Icon: wheel directly over a multi-window running app cycles its windows!
        const tile = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai.real-app");
        if (this.useReal && tile && tile.dataset.i !== undefined) {
          const app = this.realApps[Number(tile.dataset.i)];
          if (app?.running && app.windows && app.windows.length > 1) {
            e.preventDefault();
            const curIdx = Math.max(0, app.windows.findIndex((w) => w.active));
            const nextIdx = (curIdx + (e.deltaY > 0 ? 1 : -1) + app.windows.length) % app.windows.length;
            const targetWin = app.windows[nextIdx];
            if (targetWin) {
              this.bounce(tile);
              void activateApp(targetWin.hwnd, app.path, true);
              this.hooks.onNotify(`🖥️ ${app.name}`, targetWin.title);
            }
            return;
          }
        }
        if (!isVerticalEdge(this.store.settings.pos) && this.rowEl.scrollWidth > this.rowEl.clientWidth) {
          e.preventDefault();
          this.rowEl.scrollLeft += e.deltaY + e.deltaX;
        }
      },
      { passive: false }
    );

    this.rowEl.addEventListener("mouseover", (e) => {
      const a = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai");
      window.clearTimeout(this.tipIntentTimer);
      if (a?.dataset.lbl && !this.ctxEl.classList.contains("s")) {
        // Proximity / Intent dwell: if cursor is moving fast, wait slightly longer before showing tooltip/preview
        const dwellMs = this.ptrSpeed > 18 ? 170 : 60;
        const lbl = a.dataset.lbl;
        this.tipIntentTimer = window.setTimeout(() => {
          if (!this.isHovering || this.ctxEl.classList.contains("s")) return;
          this.showTip(a, lbl);
        }, dwellMs);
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
        window.clearTimeout(this.tipIntentTimer);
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
      if (this.suppressNextClick) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const a = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai");
      if (!a) return;
      if (a.dataset.folderId) {
        if (this.useReal && this.openNativePopupKey === `folder:${a.dataset.folderId}`) {
          this.closeOpenNativePopup();
          return;
        }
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

      const colorBtn = target.closest<HTMLElement>("[data-fld-color]");
      if (colorBtn?.dataset.fldColor && colorBtn.dataset.fldId) {
        const fid = colorBtn.dataset.fldId;
        const nextFolders = (this.store.settings.appFolders || []).map((f) =>
          f.id === fid ? { ...f, color: colorBtn.dataset.fldColor } : f
        );
        this.store.patchSettings({ appFolders: nextFolders });
        void broadcastSettings(this.store.settings);
        this.render();
        const updated = nextFolders.find((f) => f.id === fid);
        const tile = this.rowEl.querySelector<HTMLElement>(`[data-folder-id="${fid}"]`);
        if (updated && tile) this.showFolderPopup(tile, updated);
        return;
      }

      const rmAppBtn = target.closest<HTMLElement>("[data-fld-rm-app]");
      if (rmAppBtn?.dataset.fldRmApp !== undefined && rmAppBtn.dataset.fldId) {
        e.stopPropagation();
        const fid = rmAppBtn.dataset.fldId;
        const rmIdx = Number(rmAppBtn.dataset.fldRmApp);
        const nextFolders = (this.store.settings.appFolders || []).map((f) =>
          f.id === fid ? { ...f, apps: f.apps.filter((_, i) => i !== rmIdx) } : f
        );
        this.store.patchSettings({ appFolders: nextFolders });
        void broadcastSettings(this.store.settings);
        this.render();
        const updated = nextFolders.find((f) => f.id === fid);
        const tile = this.rowEl.querySelector<HTMLElement>(`[data-folder-id="${fid}"]`);
        if (updated && tile) this.showFolderPopup(tile, updated);
        return;
      }

      const delFldBtn = target.closest<HTMLElement>("[data-fld-delete]");
      if (delFldBtn?.dataset.fldDelete) {
        const fid = delFldBtn.dataset.fldDelete;
        const nextFolders = (this.store.settings.appFolders || []).filter((f) => f.id !== fid);
        this.store.patchSettings({ appFolders: nextFolders });
        void broadcastSettings(this.store.settings);
        this.hideCtx();
        this.render();
        this.hooks.onNotify("🗑️ Đã xóa thư mục", "Các ứng dụng gốc vẫn giữ nguyên");
        return;
      }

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

    this.ctxEl.addEventListener("click", (e) => {
      const inp = (e.target as HTMLElement | null)?.closest<HTMLElement>("input");
      if (inp && this.useReal && !document.hasFocus()) {
        void focusWindowInput("dock").then(() => {
          if (inp.isConnected) inp.focus({ preventScroll: true });
        });
      }
    });

    this.ctxEl.addEventListener("keydown", (e) => {
      const inp = (e.target as HTMLElement | null)?.closest<HTMLInputElement>("[data-fld-rename]");
      if (!inp || e.key !== "Enter") return;
      e.preventDefault();
      const fid = inp.dataset.fldRename;
      const nextName = inp.value.trim();
      if (!fid || !nextName) return;
      const nextFolders = (this.store.settings.appFolders || []).map((f) =>
        f.id === fid ? { ...f, name: nextName } : f
      );
      this.store.patchSettings({ appFolders: nextFolders });
      void broadcastSettings(this.store.settings);
      this.render();
      this.hooks.onNotify("✎ Đã đổi tên thư mục", nextName);
      inp.blur();
    });

    this.ctxEl.addEventListener("change", (e) => {
      const inp = (e.target as HTMLElement | null)?.closest<HTMLInputElement>("[data-fld-rename]");
      if (!inp) return;
      const fid = inp.dataset.fldRename;
      const nextName = inp.value.trim();
      if (!fid || !nextName) return;
      const nextFolders = (this.store.settings.appFolders || []).map((f) =>
        f.id === fid ? { ...f, name: nextName } : f
      );
      this.store.patchSettings({ appFolders: nextFolders });
      void broadcastSettings(this.store.settings);
      this.render();
    });

    document.addEventListener("mousedown", (e) => {
      const target = e.target as HTMLElement | null;
      if (this.ctxEl.classList.contains("s") && !target?.closest("#app-ctx")) {
        this.hideCtx();
      }
      if (this.openNativePopupKey) {
        const clickedFolder = target?.closest<HTMLElement>(".ai.app-folder")?.dataset.folderId;
        const clickedKey = clickedFolder ? `folder:${clickedFolder}` : null;
        if (clickedKey !== this.openNativePopupKey) {
          this.closeOpenNativePopup();
        }
      }
    });
  }
}
