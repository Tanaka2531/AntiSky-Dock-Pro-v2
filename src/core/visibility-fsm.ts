import type { DockSettings } from "./state";
import { setDockEcoMode } from "./tauri-bridge";

export type VisibilityLock =
  | "settings"
  | "calendar"
  | "launcher"
  | "contextMenu"
  | "editMode"
  | "fileDialog"
  | "mouseInside";

export interface VisibilityCallbacks {
  getSettings: () => DockSettings;
  onSetCollapsed: (collapsed: boolean) => void;
  onHideToLine: () => void;
}

/**
 * Single authoritative Finite State Machine for Dock auto-hide & collapse.
 * Guarantees:
 *  1) When autoHideMode === "off", NEVER auto-collapses or auto-hides (no phantom timers).
 *  2) When ANY lock (settings, calendar, editMode, contextMenu, fileDialog, mouseInside) is active,
 *     all auto-hide timers and switch-collapses are strictly paused.
 *  3) Syncs Eco Mode to Rust backend when Dock is mini/off/fullscreen.
 */
export class VisibilityStateMachine {
  private locks = new Set<VisibilityLock>();
  private idleTimer = 0;
  private wasAutoCollapsed = false;
  private suppressUntil = 0;
  private fullscreenHidden = false;
  private lastEcoSent: boolean | null = null;

  constructor(private readonly cb: VisibilityCallbacks) {}

  public setLock(lock: VisibilityLock, active: boolean): void {
    if (active) {
      this.locks.add(lock);
      this.cancelIdleTimer();
      // If mouse enters dock and it was auto-collapsed to mini, expand back smoothly
      if (lock === "mouseInside") {
        const S = this.cb.getSettings();
        if (S.col && (this.wasAutoCollapsed || S.autoHideMode === "mini")) {
          this.wasAutoCollapsed = false;
          this.cb.onSetCollapsed(false);
        }
      }
    } else {
      this.locks.delete(lock);
      if (!this.hasAnyLock()) {
        this.armIdleTimer();
      }
    }
    this.syncEcoState();
  }

  public hasAnyLock(): boolean {
    return this.locks.size > 0;
  }

  public suppressFor(ms: number): void {
    this.suppressUntil = Math.max(this.suppressUntil, Date.now() + ms);
    this.cancelIdleTimer();
  }

  public setFullscreenHidden(hidden: boolean): void {
    this.fullscreenHidden = hidden;
    this.syncEcoState();
  }

  public cancelIdleTimer(): void {
    if (this.idleTimer) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = 0;
    }
  }

  public onSettingsChanged(): void {
    const S = this.cb.getSettings();
    // Critical fix: when user turns autoHideMode to "off", immediately cancel timers and clear auto-collapse state
    if (S.autoHideMode === "off" || S.pinnedBar) {
      this.cancelIdleTimer();
      if (this.wasAutoCollapsed && S.col) {
        this.wasAutoCollapsed = false;
        this.cb.onSetCollapsed(false);
      }
      this.syncEcoState();
      return;
    }
    if (S.autoHideMode === "intellihide") {
      this.cancelIdleTimer();
      this.syncEcoState();
      return;
    }
    this.armIdleTimer();
    this.syncEcoState();
  }

  /** Smart Intellihide: collapse ONLY when another normal window overlaps the Dock rect. */
  public onOverlapChanged(overlapped: boolean): void {
    const S = this.cb.getSettings();
    if (S.autoHideMode !== "intellihide" || S.off || S.pinnedBar) return;
    if (overlapped) {
      if (this.hasAnyLock()) return;
      if (!S.col && S.layout !== "mini") {
        this.wasAutoCollapsed = true;
        this.cb.onSetCollapsed(true);
      }
    } else if (this.wasAutoCollapsed && S.col) {
      this.wasAutoCollapsed = false;
      this.cb.onSetCollapsed(false);
    }
    this.syncEcoState();
  }

  public armIdleTimer(): void {
    this.cancelIdleTimer();
    const S = this.cb.getSettings();

    // Strict invariants
    if (S.off || S.pinnedBar || S.autoHideMode === "off") return;
    if (this.hasAnyLock()) return;

    const delayMs = Math.max(2000, (S.autoHideDelay || 6) * 1000);
    if (S.autoHideMode === "mini" && !S.col && S.layout !== "mini") {
      this.idleTimer = window.setTimeout(() => {
        this.idleTimer = 0;
        const cur = this.cb.getSettings();
        if (cur.autoHideMode !== "mini" || cur.off || cur.pinnedBar || this.hasAnyLock()) return;
        this.wasAutoCollapsed = true;
        this.cb.onSetCollapsed(true);
        this.syncEcoState();
      }, delayMs);
    } else if (S.autoHideMode === "line") {
      this.idleTimer = window.setTimeout(() => {
        this.idleTimer = 0;
        const cur = this.cb.getSettings();
        if (cur.autoHideMode !== "line" || cur.off || cur.pinnedBar || this.hasAnyLock()) return;
        this.cb.onHideToLine();
        this.syncEcoState();
      }, delayMs);
    }
  }

  public onExternalWindowSwitched(): void {
    const S = this.cb.getSettings();
    if (!S.autoHideOnSwitch || S.autoHideMode === "off" || S.off || S.pinnedBar) return;
    if (this.hasAnyLock()) return;
    if (Date.now() < this.suppressUntil) return;

    if (S.autoHideMode === "line") {
      this.cb.onHideToLine();
    } else if (S.autoHideMode === "mini" && !S.col && S.layout !== "mini") {
      this.wasAutoCollapsed = true;
      this.cb.onSetCollapsed(true);
    }
    this.syncEcoState();
  }

  public onRestored(): void {
    this.wasAutoCollapsed = false;
    this.suppressFor(1800);
    this.syncEcoState();
    window.setTimeout(() => this.armIdleTimer(), 1850);
  }

  public syncEcoState(): void {
    const S = this.cb.getSettings();
    const eco = Boolean(S.off || S.col || S.layout === "mini" || this.fullscreenHidden);
    if (eco !== this.lastEcoSent) {
      this.lastEcoSent = eco;
      void setDockEcoMode(eco);
    }
  }
}
