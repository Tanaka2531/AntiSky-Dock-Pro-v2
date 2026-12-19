import {
  DEFAULT_VERTICAL_LAYOUT,
  DEFAULT_WIDGET_LAYOUT,
  isVerticalEdge,
  type DockSettings,
  type VerticalWidgetItem,
  type WidgetId,
  type WidgetLayoutItem,
} from "./state";
import type { AppStore } from "./store";

export interface WidgetMeta {
  id: WidgetId;
  icon: string;
  label: string;
  settingKey: keyof DockSettings | null;
  minColSpan: number;
  maxColSpan: number;
  minRowSpan: number;
  maxRowSpan: number;
  showInMini: boolean;
  showInRow: boolean;
}

export const WIDGET_LIST: WidgetId[] = [
  "mc",
  "clk",
  "apps",
  "tabs",
  "np",
  "sc",
  "wscn",
  "wsys",
  "wwx",
  "wvol",
  "wclip",
];

export const WIDGET_META: Record<WidgetId, WidgetMeta> = {
  mc: {
    id: "mc",
    icon: "🧍",
    label: "Nhân vật / Media",
    settingKey: "mc",
    minColSpan: 2,
    maxColSpan: 6,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: false,
    showInRow: true,
  },
  clk: {
    id: "clk",
    icon: "🕒",
    label: "Đồng hồ",
    settingKey: "showClock",
    minColSpan: 1,
    maxColSpan: 6,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: true,
    showInRow: true,
  },
  apps: {
    id: "apps",
    icon: "🚀",
    label: "Ứng dụng",
    settingKey: null,
    minColSpan: 2,
    maxColSpan: 12,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: true,
    showInRow: true,
  },
  tabs: {
    id: "tabs",
    icon: "🌐",
    label: "Tab Web",
    settingKey: "showTabs",
    minColSpan: 2,
    maxColSpan: 10,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: false,
    showInRow: true,
  },
  np: {
    id: "np",
    icon: "🎵",
    label: "Nhạc",
    settingKey: "np",
    minColSpan: 2,
    maxColSpan: 8,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: true,
    showInRow: true,
  },
  sc: {
    id: "sc",
    icon: "⚡",
    label: "Phím tắt",
    settingKey: "sc",
    minColSpan: 2,
    maxColSpan: 8,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: true,
    showInRow: false,
  },
  wscn: {
    id: "wscn",
    icon: "🎭",
    label: "Cảnh",
    settingKey: "wscn",
    minColSpan: 1,
    maxColSpan: 6,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: false,
    showInRow: false,
  },
  wsys: {
    id: "wsys",
    icon: "📊",
    label: "Hệ thống",
    settingKey: "wsys",
    minColSpan: 1,
    maxColSpan: 6,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: true,
    showInRow: false,
  },
  wwx: {
    id: "wwx",
    icon: "⛅",
    label: "Thời tiết",
    settingKey: "wwx",
    minColSpan: 1,
    maxColSpan: 6,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: true,
    showInRow: false,
  },
  wvol: {
    id: "wvol",
    icon: "🔊",
    label: "Âm lượng",
    settingKey: "wvol",
    minColSpan: 1,
    maxColSpan: 6,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: true,
    showInRow: false,
  },
  wclip: {
    id: "wclip",
    icon: "📋",
    label: "Clipboard",
    settingKey: "wclip",
    minColSpan: 1,
    maxColSpan: 6,
    minRowSpan: 1,
    maxRowSpan: 2,
    showInMini: true,
    showInRow: false,
  },
};

export const MINI_COMPATIBLE_WIDGETS: WidgetId[] = [
  "clk",
  "apps",
  "np",
  "wsys",
  "wvol",
  "wwx",
  "sc",
  "wclip",
];

export function isWidgetEnabled(id: WidgetId, S: DockSettings): boolean {
  const meta = WIDGET_META[id];
  const isMini = Boolean(S.col || S.layout === "mini");
  if (isMini) {
    if (!meta.showInMini) return false;
    if (id === "apps") return true;
    const allowed = Array.isArray(S.miniWidgets) ? S.miniWidgets : ["clk", "apps", "np"];
    return allowed.includes(id);
  }
  if (meta.settingKey && !S[meta.settingKey]) return false;
  return true;
}

function rectsOverlap(
  a: { col: number; row: number; colSpan: number; rowSpan: number },
  b: { col: number; row: number; colSpan: number; rowSpan: number }
): boolean {
  return (
    a.col < b.col + b.colSpan &&
    a.col + a.colSpan > b.col &&
    a.row < b.row + b.rowSpan &&
    a.row + a.rowSpan > b.row
  );
}

/**
 * Explicit 2D Grid Layout Engine (12 columns × N rows):
 * - Every widget has explicit (col, row, colSpan, rowSpan) coordinates in horizontal mode.
 * - Shows a dotted grid guide + glowing snap preview box during Edit Mode drag & resize.
 * - Uses setPointerCapture + rAF + GPU translate3d ghost for locked 60fps interaction.
 * - Cleanly swaps or pushes overlapping widgets without scrambling unrelated items.
 */
export class LayoutEngine {
  private editMode = false;
  private guidesEl: HTMLElement;
  private snapPreviewEl: HTMLElement;
  private moveRaf = 0;
  private latestPointer: { x: number; y: number } | null = null;

  private dragState: {
    id: WidgetId;
    card: HTMLElement;
    captureEl: HTMLElement;
    pointerId: number;
    ghost: HTMLElement;
    origCol: number;
    origRow: number;
    targetCol: number;
    targetRow: number;
    colSpan: number;
    rowSpan: number;
    gridRect: DOMRect;
    colW: number;
    rowH: number;
    gap: number;
    isVert: boolean;
    vertTargetId: WidgetId | null;
  } | null = null;

  private resizeState: {
    id: WidgetId;
    card: HTMLElement;
    captureEl: HTMLElement;
    pointerId: number;
    axis: "e" | "s" | "se";
    startX: number;
    startY: number;
    startColSpan: number;
    startRowSpan: number;
    startHeight: number;
    targetColSpan: number;
    targetRowSpan: number;
    targetHeight: number;
    colW: number;
    rowH: number;
    isVert: boolean;
    badge: HTMLElement;
  } | null = null;

  constructor(
    private readonly gridEl: HTMLElement,
    private readonly store: AppStore,
    private readonly onLayoutMutated: () => void,
    private readonly onQuickHideWidget: (id: WidgetId) => void
  ) {
    this.guidesEl = document.createElement("div");
    this.guidesEl.className = "grid-guides";
    this.gridEl.appendChild(this.guidesEl);

    this.snapPreviewEl = document.createElement("div");
    this.snapPreviewEl.className = "grid-snap-preview";
    this.gridEl.appendChild(this.snapPreviewEl);

    this.bindEvents();
  }

  public setEditMode(on: boolean): void {
    this.editMode = on;
    this.gridEl.classList.toggle("edit-mode", on);
    if (!on) {
      this.hideSnapPreview();
    }
    this.ensureEditChrome();
    this.rebuildGridGuides();
  }

  public isEditMode(): boolean {
    return this.editMode;
  }

  public ensureVisibleSlotFor(id: WidgetId): void {
    const S = this.store.settings;
    const item = this.findItem(id);
    if (!item) return;
    const others = S.widgetLayout.filter((w) => w.id !== id && isWidgetEnabled(w.id, S));
    const hasOverlap = others.some((o) => rectsOverlap(item, o));
    if (!hasOverlap) return;

    const free = this.findFirstFreeSlot(item.colSpan, item.rowSpan, others);
    item.col = free.col;
    item.row = free.row;
  }

  public applyLayout(widgetElements: Map<WidgetId, HTMLElement>): void {
    const S = this.store.settings;
    const isVert = isVerticalEdge(S.pos);
    const effLayout = S.col ? "mini" : S.layout;
    const vertTwoCol = isVert && effLayout !== "mini" && (S.verticalWidth || 310) >= 410;

    this.gridEl.dataset.layout = effLayout;
    this.gridEl.dataset.orient = isVert ? "vertical" : "horizontal";
    this.gridEl.classList.toggle("vert-2col", vertTwoCol);
    this.gridEl.style.setProperty("--row-h", `${S.rowHeight || 92}px`);

    const miniOrder: WidgetId[] = Array.isArray(S.miniWidgets) && S.miniWidgets.length
      ? (S.miniWidgets.includes("apps") ? S.miniWidgets : [...S.miniWidgets, "apps"])
      : ["clk", "apps", "np"];
    const miniRank = (id: WidgetId) => {
      const idx = miniOrder.indexOf(id);
      return idx >= 0 ? idx : 999;
    };

    if (isVert) {
      // Strictly use independent Vertical Profile (`verticalLayout`) — or `miniWidgets` order in Mini mode!
      const orderedVert =
        effLayout === "mini"
          ? [...S.verticalLayout].sort((a, b) => miniRank(a.id) - miniRank(b.id) || a.order - b.order)
          : [...S.verticalLayout].sort((a, b) => a.order - b.order);
      const targetOrder: HTMLElement[] = [];
      for (const vItem of orderedVert) {
        const el = widgetElements.get(vItem.id);
        if (!el) continue;

        const visible = isWidgetEnabled(vItem.id, S);
        el.hidden = !visible;
        el.classList.toggle("widget-hidden", !visible);

        if (visible) {
          if (effLayout === "mini") {
            el.style.gridColumn = "";
            el.style.gridRow = "";
            el.style.minHeight = "";
          } else {
            const span = vertTwoCol ? (vItem.spanFull ? 2 : 1) : 1;
            el.style.gridColumn = `span ${span}`;
            el.style.gridRow = "";
            el.style.minHeight = `${vItem.heightPx || 92}px`;
          }
        }
        targetOrder.push(el);
      }
      // CRITICAL: Only reorder/appendChild when DOM order actually changed — re-appending an already-mounted
      // widget reloads embedded iframes (like YouTube in MediaCharWidget)!
      const currentCards = [...this.gridEl.children].filter((c) =>
        c.classList.contains("widget-card")
      );
      const orderMatches =
        currentCards.length === targetOrder.length &&
        currentCards.every((c, idx) => c === targetOrder[idx]);
      if (!orderMatches) {
        for (const el of targetOrder) {
          this.gridEl.appendChild(el);
        }
      }
    } else {
      // Strictly use independent Horizontal 12-col Profile (`widgetLayout`) — or `miniWidgets` order in Mini mode!
      const orderedHoriz =
        effLayout === "mini"
          ? [...S.widgetLayout].sort((a, b) => miniRank(a.id) - miniRank(b.id) || a.order - b.order)
          : [...S.widgetLayout].sort((a, b) => a.order - b.order);
      const targetOrder: HTMLElement[] = [];
      for (const item of orderedHoriz) {
        const el = widgetElements.get(item.id);
        if (!el) continue;

        const visible = isWidgetEnabled(item.id, S);
        el.hidden = !visible;
        el.classList.toggle("widget-hidden", !visible);

        if (visible) {
          if (effLayout === "mini") {
            el.style.gridColumn = "";
            el.style.gridRow = "";
            el.style.minHeight = "";
          } else {
            el.style.gridColumn = `${item.col} / span ${item.colSpan}`;
            el.style.gridRow = `${item.row} / span ${item.rowSpan}`;
            el.style.minHeight = "";
          }
        }
        targetOrder.push(el);
      }
      const currentCards = [...this.gridEl.children].filter((c) =>
        c.classList.contains("widget-card")
      );
      const orderMatches =
        currentCards.length === targetOrder.length &&
        currentCards.every((c, idx) => c === targetOrder[idx]);
      if (!orderMatches) {
        for (const el of targetOrder) {
          this.gridEl.appendChild(el);
        }
      }
    }

    // Keep snapPreview on top inside grid
    this.gridEl.appendChild(this.snapPreviewEl);
    this.ensureEditChrome();
    this.rebuildGridGuides();
  }

  private getActiveRowCount(): number {
    const S = this.store.settings;
    let maxRow = 1;
    for (const item of S.widgetLayout) {
      if (isWidgetEnabled(item.id, S)) {
        maxRow = Math.max(maxRow, item.row + item.rowSpan - 1);
      }
    }
    return this.editMode ? Math.min(4, Math.max(2, maxRow)) : maxRow;
  }

  private rebuildGridGuides(): void {
    const S = this.store.settings;
    const isVert = isVerticalEdge(S.pos);
    const effLayout = S.col && !S.pinnedBar ? "mini" : S.layout;
    if (!this.editMode || isVert || effLayout !== "full") {
      this.guidesEl.innerHTML = "";
      this.guidesEl.style.display = "none";
      return;
    }

    const rows = this.getActiveRowCount();
    const totalCells = rows * 12;
    this.guidesEl.style.display = "grid";
    this.guidesEl.style.gridTemplateRows = `repeat(${rows}, minmax(var(--row-h, 92px), 1fr))`;
    if (this.guidesEl.childElementCount !== totalCells) {
      let html = "";
      for (let i = 0; i < totalCells; i++) {
        html += '<div class="grid-guide-cell"></div>';
      }
      this.guidesEl.innerHTML = html;
    }
  }

  private ensureEditChrome(): void {
    this.gridEl.querySelectorAll<HTMLElement>(".widget-card").forEach((card) => {
      const wid = card.dataset.wid as WidgetId | undefined;
      if (!wid) return;
      if (!card.querySelector(":scope > .edit-chrome")) {
        const meta = WIDGET_META[wid];
        const chrome = document.createElement("div");
        chrome.className = "edit-chrome";
        chrome.innerHTML =
          `<div class="ec-bar"><span class="ec-drag" title="Kéo để di chuyển vào ô lưới">${meta.icon} ${meta.label}</span>` +
          (meta.settingKey
            ? `<button class="ec-hide" data-ec-hide="${wid}" title="Ẩn thành phần này">×</button>`
            : "") +
          `</div>` +
          `<div class="rz-handle rz-e" data-rz-axis="e" data-rz-wid="${wid}" title="Kéo đổi chiều rộng · Double-click đặt lại"></div>` +
          `<div class="rz-handle rz-s" data-rz-axis="s" data-rz-wid="${wid}" title="Kéo đổi chiều cao · Double-click đặt lại"></div>` +
          `<div class="rz-handle rz-se" data-rz-axis="se" data-rz-wid="${wid}" title="Kéo đổi cả rộng & cao · Double-click đặt lại"></div>`;
        card.appendChild(chrome);
      }
    });
  }

  private findItem(id: WidgetId): WidgetLayoutItem | undefined {
    return this.store.settings.widgetLayout.find((w) => w.id === id);
  }

  private findVertItem(id: WidgetId): VerticalWidgetItem | undefined {
    return this.store.settings.verticalLayout.find((w) => w.id === id);
  }

  private showSnapPreview(col: number, row: number, colSpan: number, rowSpan: number): void {
    this.snapPreviewEl.style.display = "block";
    this.snapPreviewEl.style.gridColumn = `${col} / span ${colSpan}`;
    this.snapPreviewEl.style.gridRow = `${row} / span ${rowSpan}`;
  }

  private hideSnapPreview(): void {
    this.snapPreviewEl.style.display = "none";
  }

  private bindEvents(): void {
    this.gridEl.addEventListener("pointerdown", (e) => {
      if (!this.editMode || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const hideBtn = target.closest<HTMLElement>("[data-ec-hide]");
      if (hideBtn?.dataset.ecHide) {
        e.preventDefault();
        e.stopPropagation();
        this.onQuickHideWidget(hideBtn.dataset.ecHide as WidgetId);
        return;
      }

      const handle = target.closest<HTMLElement>(".rz-handle");
      if (handle?.dataset.rzWid && handle.dataset.rzAxis) {
        e.preventDefault();
        e.stopPropagation();
        this.startResize(
          e,
          handle.dataset.rzWid as WidgetId,
          handle.dataset.rzAxis as "e" | "s" | "se",
          handle
        );
        return;
      }

      const card = target.closest<HTMLElement>(".widget-card");
      if (card?.dataset.wid) {
        e.preventDefault();
        this.startDrag(e, card.dataset.wid as WidgetId, card);
      }
    });

    this.gridEl.addEventListener("pointermove", (e) => {
      if (!this.dragState && !this.resizeState) return;
      this.latestPointer = { x: e.clientX, y: e.clientY };
      if (this.moveRaf) return;
      this.moveRaf = requestAnimationFrame(() => {
        this.moveRaf = 0;
        if (!this.latestPointer) return;
        const { x, y } = this.latestPointer;
        if (this.resizeState) this.onResizeMove(x, y);
        else if (this.dragState) this.onDragMove(x, y);
      });
    });

    const finish = () => {
      if (this.resizeState) this.endResize();
      if (this.dragState) this.endDrag();
    };
    this.gridEl.addEventListener("pointerup", finish);
    this.gridEl.addEventListener("pointercancel", finish);
    window.addEventListener("pointerup", finish);

    this.gridEl.addEventListener("dblclick", (e) => {
      if (!this.editMode) return;
      const handle = (e.target as HTMLElement | null)?.closest<HTMLElement>(".rz-handle");
      if (!handle?.dataset.rzWid) return;
      e.preventDefault();
      e.stopPropagation();
      const wid = handle.dataset.rzWid as WidgetId;
      if (isVerticalEdge(this.store.settings.pos)) {
        const vDef = DEFAULT_VERTICAL_LAYOUT.find((d) => d.id === wid);
        const vCur = this.findVertItem(wid);
        if (vDef && vCur) {
          this.store.pushLayoutUndoSnapshot();
          vCur.spanFull = vDef.spanFull;
          vCur.heightPx = vDef.heightPx;
          this.onLayoutMutated();
        }
        return;
      }
      const def = DEFAULT_WIDGET_LAYOUT.find((d) => d.id === wid);
      const cur = this.findItem(wid);
      if (def && cur) {
        this.store.pushLayoutUndoSnapshot();
        cur.colSpan = def.colSpan;
        cur.rowSpan = def.rowSpan;
        cur.col = Math.min(cur.col, 13 - cur.colSpan);
        this.resolveCollisionsFor(cur);
        this.onLayoutMutated();
      }
    });
  }

  // ==================== DRAG WITH EXPLICIT GRID SNAP ====================
  private startDrag(e: PointerEvent, id: WidgetId, card: HTMLElement): void {
    const item = this.findItem(id);
    if (!item) return;

    const S = this.store.settings;
    const isVert = isVerticalEdge(S.pos);
    const gridRect = this.gridEl.getBoundingClientRect();
    const gap = 8;
    const colW = Math.max(24, (gridRect.width - gap * 11) / 12);
    const rowH = S.rowHeight || 92;

    const ghost = document.createElement("div");
    ghost.className = "drag-ghost";
    ghost.textContent = `${WIDGET_META[id].icon} ${WIDGET_META[id].label}`;
    ghost.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0) translate(-50%, -50%)`;
    document.body.appendChild(ghost);

    card.classList.add("is-dragging");
    this.gridEl.classList.add("is-interacting");
    try {
      card.setPointerCapture(e.pointerId);
    } catch {
      // ignore if synthetic event
    }

    this.dragState = {
      id,
      card,
      captureEl: card,
      pointerId: e.pointerId,
      ghost,
      origCol: item.col,
      origRow: item.row,
      targetCol: item.col,
      targetRow: item.row,
      colSpan: item.colSpan,
      rowSpan: item.rowSpan,
      gridRect,
      colW,
      rowH,
      gap,
      isVert,
      vertTargetId: null,
    };

    if (!isVert) {
      this.showSnapPreview(item.col, item.row, item.colSpan, item.rowSpan);
    }
  }

  private onDragMove(clientX: number, clientY: number): void {
    const st = this.dragState;
    if (!st) return;

    st.ghost.style.transform = `translate3d(${clientX}px, ${clientY}px, 0) translate(-50%, -50%)`;

    if (st.isVert) {
      st.ghost.style.display = "none";
      const under = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      st.ghost.style.display = "";
      const targetCard = under?.closest<HTMLElement>(".widget-card");
      this.gridEl.querySelectorAll(".ed-over").forEach((el) => el.classList.remove("ed-over"));
      if (targetCard && targetCard !== st.card && targetCard.dataset.wid) {
        targetCard.classList.add("ed-over");
        st.vertTargetId = targetCard.dataset.wid as WidgetId;
      } else {
        st.vertTargetId = null;
      }
      return;
    }

    const relX = clientX - st.gridRect.left;
    const relY = clientY - st.gridRect.top;
    const stepX = st.colW + st.gap;
    const stepY = st.rowH + st.gap;

    // Center the dragged span around pointer horizontally
    const rawCol = Math.round(relX / stepX - st.colSpan / 2) + 1;
    const rawRow = Math.floor(relY / stepY) + 1;

    const maxCol = 13 - st.colSpan;
    const maxRow = Math.min(4, this.getActiveRowCount() + 1);

    st.targetCol = Math.max(1, Math.min(maxCol, rawCol));
    st.targetRow = Math.max(1, Math.min(maxRow, rawRow));
    this.showSnapPreview(st.targetCol, st.targetRow, st.colSpan, st.rowSpan);
  }

  private endDrag(): void {
    const st = this.dragState;
    if (!st) return;
    this.dragState = null;

    try {
      st.captureEl.releasePointerCapture(st.pointerId);
    } catch {
      // ignore
    }
    st.card.classList.remove("is-dragging");
    this.gridEl.classList.remove("is-interacting");
    st.ghost.remove();
    this.hideSnapPreview();
    this.gridEl.querySelectorAll(".ed-over").forEach((el) => el.classList.remove("ed-over"));

    if (st.isVert) {
      if (st.vertTargetId && st.vertTargetId !== st.id) {
        this.store.pushLayoutUndoSnapshot();
        const vLayout = this.store.settings.verticalLayout;
        const fromIdx = vLayout.findIndex((w) => w.id === st.id);
        const toIdx = vLayout.findIndex((w) => w.id === st.vertTargetId);
        if (fromIdx >= 0 && toIdx >= 0) {
          const [moved] = vLayout.splice(fromIdx, 1);
          vLayout.splice(toIdx, 0, moved);
          vLayout.forEach((w, idx) => (w.order = idx));
          this.onLayoutMutated();
          this.store.schedulePersist();
        }
      }
      return;
    }

    if (st.targetCol === st.origCol && st.targetRow === st.origRow) return;

    const item = this.findItem(st.id);
    if (!item) return;

    this.store.pushLayoutUndoSnapshot();
    const oldRect = { col: item.col, row: item.row, colSpan: item.colSpan, rowSpan: item.rowSpan };
    item.col = st.targetCol;
    item.row = st.targetRow;

    // Smart swap if exactly 1 visible widget overlaps the destination
    const S = this.store.settings;
    const overlapping = S.widgetLayout.filter(
      (w) => w.id !== item.id && isWidgetEnabled(w.id, S) && rectsOverlap(item, w)
    );
    if (overlapping.length === 1) {
      const other = overlapping[0];
      const candidateCol = Math.max(1, Math.min(13 - other.colSpan, oldRect.col));
      const candidate = {
        col: candidateCol,
        row: oldRect.row,
        colSpan: other.colSpan,
        rowSpan: other.rowSpan,
      };
      const othersExceptBoth = S.widgetLayout.filter(
        (w) => w.id !== item.id && w.id !== other.id && isWidgetEnabled(w.id, S)
      );
      if (!rectsOverlap(item, candidate) && !othersExceptBoth.some((o) => rectsOverlap(candidate, o))) {
        other.col = candidate.col;
        other.row = candidate.row;
      } else {
        this.resolveCollisionsFor(item);
      }
    } else if (overlapping.length > 1) {
      this.resolveCollisionsFor(item);
    }

    this.compactEmptyRows();
    this.syncOrderFromGrid();
    this.onLayoutMutated();
    this.store.schedulePersist();
  }

  // ==================== 2D SNAP RESIZE ====================
  private startResize(
    e: PointerEvent,
    id: WidgetId,
    axis: "e" | "s" | "se",
    handle: HTMLElement
  ): void {
    const card = handle.closest<HTMLElement>(".widget-card");
    const item = this.findItem(id);
    if (!card || !item) return;

    const S = this.store.settings;
    const isVert = isVerticalEdge(S.pos);
    const gridRect = this.gridEl.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const colW = Math.max(30, gridRect.width / 12);
    const rowH = S.rowHeight || 92;

    const badge = document.createElement("div");
    badge.className = "rz-badge";
    card.appendChild(badge);
    handle.classList.add("active");
    this.gridEl.classList.add("is-interacting");

    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    this.resizeState = {
      id,
      card,
      captureEl: handle,
      pointerId: e.pointerId,
      axis,
      startX: e.clientX,
      startY: e.clientY,
      startColSpan: item.colSpan,
      startRowSpan: item.rowSpan,
      startHeight: Math.round(cardRect.height),
      targetColSpan: item.colSpan,
      targetRowSpan: item.rowSpan,
      targetHeight: Math.round(cardRect.height),
      colW,
      rowH,
      isVert,
      badge,
    };

    if (!isVert) {
      this.showSnapPreview(item.col, item.row, item.colSpan, item.rowSpan);
    }
    this.updateResizeBadge();
  }

  private onResizeMove(clientX: number, clientY: number): void {
    const st = this.resizeState;
    if (!st) return;
    const item = this.findItem(st.id);
    if (!item) return;
    const meta = WIDGET_META[st.id];
    const dx = clientX - st.startX;
    const dy = clientY - st.startY;

    if (st.axis === "e" || st.axis === "se") {
      if (st.isVert) {
        st.targetColSpan = dx > 35 ? 4 : dx < -35 ? 2 : st.startColSpan;
      } else {
        const deltaCols = Math.round(dx / st.colW);
        const maxAllowed = Math.min(meta.maxColSpan, 13 - item.col);
        st.targetColSpan = Math.max(meta.minColSpan, Math.min(maxAllowed, st.startColSpan + deltaCols));
      }
    }

    if (st.axis === "s" || st.axis === "se") {
      if (st.isVert) {
        st.targetHeight = Math.max(60, Math.min(340, Math.round((st.startHeight + dy) / 12) * 12));
        st.card.style.minHeight = `${st.targetHeight}px`;
      } else {
        const nextRows =
          dy > st.rowH * 0.4
            ? Math.min(meta.maxRowSpan, st.startRowSpan + 1)
            : dy < -st.rowH * 0.4
              ? Math.max(meta.minRowSpan, st.startRowSpan - 1)
              : st.startRowSpan;
        st.targetRowSpan = nextRows;
      }
    }

    if (!st.isVert) {
      this.showSnapPreview(item.col, item.row, st.targetColSpan, st.targetRowSpan);
    }
    this.updateResizeBadge();
  }

  private updateResizeBadge(): void {
    const st = this.resizeState;
    if (!st) return;
    st.badge.textContent = st.isVert
      ? `Cao ${st.targetHeight}px`
      : `${st.targetColSpan} cột × ${st.targetRowSpan} hàng`;
  }

  private endResize(): void {
    const st = this.resizeState;
    if (!st) return;
    this.resizeState = null;

    try {
      st.captureEl.releasePointerCapture(st.pointerId);
    } catch {
      // ignore
    }
    st.badge.remove();
    st.card.querySelectorAll(".rz-handle.active").forEach((h) => h.classList.remove("active"));
    this.gridEl.classList.remove("is-interacting");
    this.hideSnapPreview();

    const item = this.findItem(st.id);
    if (!item) return;

    const changed =
      st.targetColSpan !== st.startColSpan ||
      st.targetRowSpan !== st.startRowSpan ||
      (st.isVert && st.targetHeight !== st.startHeight);

    if (!changed) return;

    this.store.pushLayoutUndoSnapshot();
    if (st.isVert) {
      const vItem = this.findVertItem(st.id);
      if (vItem) {
        vItem.heightPx = st.targetHeight;
        vItem.spanFull = st.targetColSpan >= 4;
      }
    } else {
      item.colSpan = st.targetColSpan;
      item.rowSpan = st.targetRowSpan;
      this.resolveCollisionsFor(item);
      this.compactEmptyRows();
      this.syncOrderFromGrid();
    }
    this.onLayoutMutated();
    this.store.schedulePersist();
  }

  // ==================== COLLISION RESOLUTION HELPERS ====================
  private findFirstFreeSlot(
    colSpan: number,
    rowSpan: number,
    occupied: WidgetLayoutItem[]
  ): { col: number; row: number } {
    for (let row = 1; row <= 6; row++) {
      for (let col = 1; col <= 13 - colSpan; col++) {
        const box = { col, row, colSpan, rowSpan };
        if (!occupied.some((o) => rectsOverlap(box, o))) {
          return { col, row };
        }
      }
    }
    return { col: 1, row: 4 };
  }

  private resolveCollisionsFor(anchor: WidgetLayoutItem): void {
    const S = this.store.settings;
    const placed: WidgetLayoutItem[] = [anchor];
    const others = S.widgetLayout
      .filter((w) => w.id !== anchor.id && isWidgetEnabled(w.id, S))
      .sort((a, b) => a.row - b.row || a.col - b.col);

    for (const w of others) {
      if (placed.some((p) => rectsOverlap(p, w))) {
        const slot = this.findFirstFreeSlot(w.colSpan, w.rowSpan, placed);
        w.col = slot.col;
        w.row = slot.row;
      }
      placed.push(w);
    }
  }

  private compactEmptyRows(): void {
    const S = this.store.settings;
    const visible = S.widgetLayout.filter((w) => isWidgetEnabled(w.id, S));
    for (let r = 1; r <= 4; r++) {
      const hasAnyOnRow = visible.some((w) => w.row <= r && w.row + w.rowSpan - 1 >= r);
      const hasBelow = visible.some((w) => w.row > r);
      if (!hasAnyOnRow && hasBelow) {
        visible.forEach((w) => {
          if (w.row > r) w.row--;
        });
      }
    }
  }

  private syncOrderFromGrid(): void {
    const sorted = [...this.store.settings.widgetLayout].sort(
      (a, b) => a.row - b.row || a.col - b.col
    );
    sorted.forEach((w, idx) => {
      w.order = idx;
    });
  }
}
