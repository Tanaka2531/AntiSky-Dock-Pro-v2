import type { DockSettings } from "./state";
import { syncDockGeometry } from "./tauri-bridge";

export interface GeometrySource {
  getSettings: () => DockSettings;
  getShellEl: () => HTMLElement;
}

/**
 * Pure horizontal Geometry Coordinator for antiSky Dock Pro 2.
 * Always keeps a clean, predictable full-width transparent window with hover-magnification headroom.
 */
export class GeometrySync {
  private timer = 0;
  private lastSig = "";

  constructor(private readonly src: GeometrySource) {}

  public attach(): void {
    // Pro 2 uses deterministic height computation — no ResizeObserver feedback loops needed
  }

  public invalidate(): void {
    this.lastSig = "";
  }

  public schedule(delayMs = 24): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.syncNow(), delayMs);
  }

  public measureThickness(): number {
    return 48;
  }

  public syncNow(force = false): void {
    const S = this.src.getSettings();
    if (S.off) return;

    const edge = S.pos === "top" ? "top" : "bottom";
    const iconPx = Math.max(32, Math.min(60, S.size || 42));
    const padPx = Math.max(4, Math.min(20, S.dockPad ?? 10));
    const offsetPx = Math.max(0, Math.min(36, S.dockOffset ?? 10));
    const magHeadroom = Math.ceil(iconPx * Math.max(0, (S.mag || 1.35) - 1) + 46);
    const height = Math.max(104, iconPx + padPx * 2 + offsetPx + magHeadroom);

    const sig = `${edge}|${height}|${S.monitorIndex}`;
    if (!force && sig === this.lastSig) return;
    this.lastSig = sig;

    void syncDockGeometry(height, edge, false, undefined, S.monitorIndex, "full", false);
  }
}
