import { isVerticalEdge, type DockSettings } from "./state";
import { isWidgetEnabled } from "./layout-engine";
import { syncDockGeometry } from "./tauri-bridge";

export interface GeometrySource {
  getSettings: () => DockSettings;
  getDockEl: () => HTMLElement;
  getEditBarEl: () => HTMLElement;
  isEditMode: () => boolean;
  getExtraHeight: () => number;
  getAppCount: () => number;
  hasActiveMedia: () => boolean;
}

/**
 * Pure mathematical, loop-free Geometry Coordinator for all 4 screen edges.
 * - NEVER relies on mid-transition DOM scrollHeight/offsetWidth when switching orientations.
 * - Uses Atomic Orientation Switch (briefly hides dock opacity for 80ms) while Rust snaps
 *   the native window to the exact target dimensions -> zero 2D distortion or shrink-grow jitter!
 */
export class GeometrySync {
  private timer = 0;
  private revealTimer = 0;
  private ro: ResizeObserver | null = null;
  private lastSig = "";
  private suppressRoUntil = 0;
  private pendingReveal = false;

  constructor(private readonly src: GeometrySource) {}

  public attach(): void {
    if (this.ro) return;
    this.ro = new ResizeObserver(() => {
      if (Date.now() < this.suppressRoUntil) return;
      // Only let ResizeObserver adjust edit-bar height changes when staying in horizontal mode
      if (!isVerticalEdge(this.src.getSettings().pos) && this.src.isEditMode()) {
        this.schedule(80);
      }
    });
    this.ro.observe(this.src.getDockEl());
  }

  public isTransitioning(): boolean {
    return Date.now() < this.suppressRoUntil;
  }

  public invalidate(): void {
    this.lastSig = "";
    this.suppressRoUntil = Date.now() + 360;
  }

  /**
   * Triggers a crisp morph animation WITHOUT ever hiding/blanking the Dock (no opacity: 0 flash!).
   */
  public beginAtomicTransition(): void {
    this.pendingReveal = true;
    this.invalidate();
    window.clearTimeout(this.revealTimer);
    this.revealTimer = window.setTimeout(() => this.finishReveal(), 120);
  }

  private finishReveal(): void {
    if (!this.pendingReveal) return;
    this.pendingReveal = false;
    window.clearTimeout(this.revealTimer);
    const dock = this.src.getDockEl();
    requestAnimationFrame(() => {
      dock.classList.remove("dock-morph-in");
      void dock.offsetWidth;
      dock.classList.add("dock-morph-in");
      dock.addEventListener(
        "animationend",
        () => dock.classList.remove("dock-morph-in"),
        { once: true }
      );
    });
  }

  public schedule(delayMs = 24): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.syncNow(), delayMs);
  }

  private computeHorizontalHeight(S: DockSettings, isMini: boolean): number {
    const padShell = S.pinnedBar ? 2 : 22;
    const dockPad = isMini ? 16 : 18;
    const editH = this.src.isEditMode() ? 42 : 0;

    if (isMini) {
      const iconH = Math.max(58, (S.size || 46) + 22);
      return Math.max(82, iconH + dockPad + padShell);
    }

    let maxRow = 1;
    for (const item of S.widgetLayout) {
      if (isWidgetEnabled(item.id, S)) {
        maxRow = Math.max(maxRow, item.row + item.rowSpan - 1);
      }
    }
    const rowH = S.rowHeight || 92;
    const gridH = maxRow * rowH + Math.max(0, maxRow - 1) * 8;
    return Math.max(114, gridH + dockPad + padShell + editH + this.src.getExtraHeight());
  }

  private computeHorizontalMiniWidth(S: DockSettings): number {
    const appCount = Math.min(12, Math.max(3, this.src.getAppCount()));
    const iconStep = (S.size || 46) + 6;
    const clkW = S.showClock ? 186 : 0;
    const appsW = appCount * iconStep + 34;
    const npW = S.np && this.src.hasActiveMedia() ? 248 : 0;
    const ctlW = S.compactControls ? 44 : 136;
    const gaps = 58;
    const total = clkW + appsW + npW + ctlW + gaps;
    return Math.max(460, Math.ceil(total / 16) * 16);
  }

  private computeVerticalMiniHeight(S: DockSettings): number {
    const appCount = Math.min(10, Math.max(1, this.src.getAppCount()));
    const iconStep = 58; // 46px icon + active dot + vertical gap
    const clkH = S.showClock ? 202 : 0; // Time + 5 stacked system buttons (Tray, Start, WiFi, TaskMgr, Lang)
    const appsH = (appCount + 1) * iconStep + 22; // Running/pinned apps + '+' button + card padding
    const npH = S.np && this.src.hasActiveMedia() ? 62 : 0;
    const ctlH = S.compactControls ? 44 : 212; // 1 compact button or 5 control buttons + gaps
    const gaps = 64;
    const total = clkH + appsH + npH + ctlH + gaps;
    return Math.max(420, Math.ceil(total / 16) * 16);
  }

  public measureThickness(): number {
    const S = this.src.getSettings();
    const isVert = isVerticalEdge(S.pos);
    const isMini = Boolean(S.col || S.layout === "mini");

    if (isVert) {
      if (isMini) return 76;
      return Math.max(220, Math.min(560, S.verticalWidth || 310));
    }

    return this.computeHorizontalHeight(S, isMini);
  }

  public syncNow(force = false): void {
    const S = this.src.getSettings();
    if (S.off) return;

    const isVert = isVerticalEdge(S.pos);
    const isMini = Boolean(S.col || S.layout === "mini");
    const isPro2 = S.pro2Bar !== false && !isVert;

    let height: number;
    let width: number | undefined;
    let effWidthMode = S.widthMode;

    if (isPro2) {
      // Dynamic height so large icons (up to 60px) + bottom offset + hover magnification + tooltip NEVER clip!
      const iconSz = Math.max(32, Math.min(60, S.size || 40));
      const pad = Math.max(4, Math.min(20, S.dockPad ?? 10));
      const off = Math.max(0, Math.min(36, S.dockOffset ?? 10));
      const magExtra = Math.ceil(iconSz * Math.max(0.55, (S.mag || 1.55) - 1) + 46);
      height = Math.max(114, iconSz + pad * 2 + off + magExtra);
      effWidthMode = "full";
    } else if (isVert) {
      width = this.measureThickness();
      height = isMini ? this.computeVerticalMiniHeight(S) : 640;
    } else {
      height = this.computeHorizontalHeight(S, isMini);
      if (isMini) {
        width = this.computeHorizontalMiniWidth(S);
      }
    }

    const sig = `${Math.round(height)}|${Math.round(width ?? 0)}|${S.pos}|${isMini}|${isPro2}|${S.monitorIndex}|${effWidthMode}|${S.pinnedBar}|${S.compactControls}|${this.src.isEditMode()}`;
    if (!force && sig === this.lastSig) {
      if (this.pendingReveal) this.finishReveal();
      return;
    }
    this.lastSig = sig;
    this.suppressRoUntil = Date.now() + 340;

    void syncDockGeometry(
      height,
      S.pos,
      isPro2 ? false : isMini,
      width,
      S.monitorIndex,
      effWidthMode,
      S.pinnedBar
    ).finally(() => {
      if (this.pendingReveal) {
        this.finishReveal();
      }
    });
  }
}
