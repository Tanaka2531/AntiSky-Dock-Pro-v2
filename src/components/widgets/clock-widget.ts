import { ymd, type SystemStatus } from "../../core/state";
import type { AppStore } from "../../core/store";
import {
  broadcastSettings,
  openTaskManager,
  safeEmit,
  showQuickSettingsPopupWindow,
  showStartMenuPopupWindow,
  showSystrayPopupWindow,
  switchInputLanguage,
  toggleCalendarWindow,
} from "../../core/tauri-bridge";
import { createWidgetCard, type DockWidget } from "../base-widget";

export class ClockWidget implements DockWidget {
  public readonly id = "clk" as const;
  public readonly el: HTMLElement;

  private timeEl: HTMLElement;
  private secEl: HTMLElement;
  private dateEl: HTMLElement;
  private badgeEl: HTMLElement;
  private wifiBtn: HTMLElement;
  private langBtn: HTMLElement;
  private lastTimeStr = "";
  private lastSecStr = "";
  private lastDateKey = "";
  private lastBadgeStr = "";
  private lastStatus: SystemStatus = { online: true, layout: "VIE" };

  constructor(
    private readonly store: AppStore,
    private readonly getQuickAudio: () => { volume: number; muted: boolean; brightness: number } = () => ({
      volume: 65,
      muted: false,
      brightness: 100,
    })
  ) {
    this.el = createWidgetCard("clk", "w-clk", "Mở lịch, ghi chú và nhắc nhở");
    this.el.innerHTML =
      `<div class="clk-inner">` +
      `<div class="clk-main">` +
      `<div class="clk-row"><b class="clk-time"></b><em class="clk-sec"></em></div>` +
      `<span class="clk-date"></span>` +
      `<i class="clk-badge"></i>` +
      `</div>` +
      `<div class="sys-bar">` +
      `<button class="sys-btn" data-sys="tray" title="Khay ứng dụng chạy nền (System Tray)">` +
      `<svg viewBox="0 0 24 24" style="fill:none;stroke:currentColor;stroke-width:2.3;stroke-linecap:round;stroke-linejoin:round"><polyline points="6 15 12 9 18 15"/></svg>` +
      `</button>` +
      `<button class="sys-btn" data-sys="win" title="Mở Windows Start Menu">` +
      `<svg viewBox="0 0 24 24"><path d="M3 4.5l8-1.2v8.2H3V4.5zm9.5-1.4L21 2v9.5h-8.5V3.1zM3 12.8h8v8.1l-8-1.1v-7zm9.5 0H21V22l-8.5-1.1v-8.1z"/></svg>` +
      `</button>` +
      `<button class="sys-btn" data-sys="wifi" title="Mạng / Wi-Fi">` +
      `<svg viewBox="0 0 24 24"><path d="M5 12.55a11 11 0 0 1 14.08 0M1.42 9a16 16 0 0 1 21.16 0M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01"/></svg>` +
      `</button>` +
      `<button class="sys-btn" data-sys="tm" title="Mở Task Manager">` +
      `<svg viewBox="0 0 24 24" style="fill:none;stroke:currentColor;stroke-width:2.1;stroke-linecap:round;stroke-linejoin:round"><polyline points="22 12 18 12 15 20 9 4 6 12 2 12"/></svg>` +
      `</button>` +
      `<button class="sys-btn sys-lang" data-sys="lang" title="Đổi bộ gõ (Win+Space)">VIE</button>` +
      `</div>` +
      `</div>`;

    this.timeEl = this.el.querySelector(".clk-time")!;
    this.secEl = this.el.querySelector(".clk-sec")!;
    this.dateEl = this.el.querySelector(".clk-date")!;
    this.badgeEl = this.el.querySelector(".clk-badge")!;
    this.wifiBtn = this.el.querySelector('[data-sys="wifi"]')!;
    this.langBtn = this.el.querySelector('[data-sys="lang"]')!;

    this.el.addEventListener("click", (e) => {
      const sysBtn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-sys]");
      if (sysBtn) {
        e.stopPropagation();
        const k = sysBtn.dataset.sys;
        const br = sysBtn.getBoundingClientRect();
        const ax = Math.round(br.left + br.width / 2);
        const ay = Math.round(br.top + br.height / 2);
        if (k === "tray") {
          void broadcastSettings(this.store.settings);
          void showSystrayPopupWindow(ax, ay, this.store.settings.pos);
        } else if (k === "win") {
          void broadcastSettings(this.store.settings);
          void showStartMenuPopupWindow(ax, ay, this.store.settings.pos);
        } else if (k === "wifi") {
          const aud = this.getQuickAudio();
          void broadcastSettings(this.store.settings);
          void showQuickSettingsPopupWindow(
            {
              online: this.lastStatus.online,
              layout: this.lastStatus.layout || "VIE",
              volume: aud.volume,
              muted: aud.muted,
              brightness: aud.brightness,
              ecoMode: Boolean(this.store.settings.ecoMode),
              dynamicIsland: Boolean(this.store.settings.dynamicIsland),
            },
            ax,
            ay,
            this.store.settings.pos
          );
        } else if (k === "tm") void openTaskManager();
        else if (k === "lang") void switchInputLanguage();
        return;
      }
      this.openCalendar();
    });

    this.update();
  }

  public openCalendar(): void {
    const r = this.el.getBoundingClientRect();
    void safeEmit("calendar:state", this.store.calendar);
    void broadcastSettings(this.store.settings);
    void toggleCalendarWindow(Math.round(r.left), this.store.settings.pos, undefined, Math.round(r.top));
  }

  public setSystemStatus(st: SystemStatus): void {
    this.lastStatus = st;
    this.wifiBtn.classList.toggle("off", !st.online);
    this.wifiBtn.title = st.online
      ? "Đã kết nối mạng (bấm để mở Trung tâm điều khiển)"
      : "Mất kết nối mạng (bấm để mở Trung tâm điều khiển)";
    this.langBtn.textContent = st.layout || "VIE";
  }

  public update(): void {
    const n = new Date();
    const secStr = `:${String(n.getSeconds()).padStart(2, "0")}`;
    if (secStr !== this.lastSecStr) {
      this.lastSecStr = secStr;
      this.secEl.textContent = secStr;
    }

    const timeStr = `${String(n.getHours()).padStart(2, "0")}:${String(n.getMinutes()).padStart(2, "0")}`;
    if (timeStr !== this.lastTimeStr) {
      this.lastTimeStr = timeStr;
      this.timeEl.textContent = timeStr;
    }

    const k = ymd(n);
    if (k !== this.lastDateKey) {
      this.lastDateKey = k;
      this.dateEl.textContent = n.toLocaleDateString("vi-VN", {
        weekday: "long",
        day: "numeric",
        month: "long",
      });
    }

    const count = this.store.calendar.rem.filter((r) => !r.fired && r.date === k).length;
    const badgeStr = count ? `🔔 ${count} nhắc hôm nay` : "";
    if (badgeStr !== this.lastBadgeStr) {
      this.lastBadgeStr = badgeStr;
      this.badgeEl.textContent = badgeStr;
    }
  }
}
