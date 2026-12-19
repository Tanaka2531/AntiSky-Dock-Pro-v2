import { esc, type AudioState, type DockPos } from "../../core/state";
import {
  isTauri,
  listAudioSessions,
  setAppVolume,
  setBrightness,
  setMasterVolume,
  showVolumePopupWindow,
  toggleMute,
  type AppAudioSession,
} from "../../core/tauri-bridge";
import { createWidgetCard, type DockWidget } from "../base-widget";

export class VolumeWidget implements DockWidget {
  public readonly id = "wvol" as const;
  public readonly el: HTMLElement;

  public volume = 65;
  public muted = false;
  public brightness = 100;

  private muteBtn: HTMLElement;
  private volRange: HTMLInputElement;
  private volLabel: HTMLElement;
  private brRange: HTMLInputElement;
  private brLabel: HTMLElement;
  private mixerBtn: HTMLElement;
  private mixerEl: HTMLElement;
  private mixerOpen = false;
  private sessions: AppAudioSession[] = [];
  private volDebounce = 0;
  private brDebounce = 0;
  private miniBtn: HTMLElement;
  private miniIco: HTMLElement;
  private miniPct: HTMLElement;

  constructor(private readonly getPos: () => DockPos = () => "bottom") {
    this.el = createWidgetCard("wvol", "w-vol");
    this.el.innerHTML =
      `<div class="full-only">` +
      `<div class="vol-hdr"><div class="th">Âm lượng và độ sáng</div><button class="tb-f" data-v="mixer" title="Chỉnh âm lượng từng ứng dụng (Volume Mixer)">🎚️ App</button></div>` +
      `<div class="sl"><button data-v="mute" title="Tắt / bật tiếng">🔊</button><input type="range" data-r="vol" min="0" max="100" value="65"><b data-l="vol">65</b></div>` +
      `<div class="sl"><span>☀️</span><input type="range" data-r="br" min="20" max="100" value="100"><b data-l="br">100</b></div>` +
      `<div class="vol-mixer" hidden></div>` +
      `</div>` +
      `<button type="button" class="mini-only mini-vol" title="Bấm để mở thanh chỉnh âm lượng · Chuột phải tắt tiếng · Cuộn chuột để tăng/giảm">` +
      `<span class="mv-ico">🔊</span><b class="mv-pct">65%</b>` +
      `</button>`;

    this.muteBtn = this.el.querySelector('[data-v="mute"]')!;
    this.mixerBtn = this.el.querySelector('[data-v="mixer"]')!;
    this.mixerEl = this.el.querySelector(".vol-mixer")!;
    this.volRange = this.el.querySelector('[data-r="vol"]')!;
    this.volLabel = this.el.querySelector('[data-l="vol"]')!;
    this.brRange = this.el.querySelector('[data-r="br"]')!;
    this.brLabel = this.el.querySelector('[data-l="br"]')!;
    this.miniBtn = this.el.querySelector(".mini-vol")!;
    this.miniIco = this.el.querySelector(".mv-ico")!;
    this.miniPct = this.el.querySelector(".mv-pct")!;

    this.muteBtn.addEventListener("click", () => void this.toggleMuteAction());
    this.miniBtn.addEventListener("click", () => {
      if (isTauri()) {
        const r = this.miniBtn.getBoundingClientRect();
        void showVolumePopupWindow(
          this.volume,
          this.muted,
          this.brightness,
          Math.round(r.left + r.width / 2),
          Math.round(r.top + r.height / 2),
          this.getPos()
        );
      } else {
        void this.toggleMuteAction();
      }
    });
    this.miniBtn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      void this.toggleMuteAction();
    });
    this.miniBtn.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 5 : -5;
        this.volume = Math.max(0, Math.min(100, this.volume + delta));
        this.muted = this.volume === 0;
        this.renderVolume();
        if (isTauri()) {
          window.clearTimeout(this.volDebounce);
          this.volDebounce = window.setTimeout(() => void setMasterVolume(this.volume), 45);
        }
      },
      { passive: false }
    );

    this.mixerBtn.addEventListener("click", () => {
      this.mixerOpen = !this.mixerOpen;
      this.mixerBtn.classList.toggle("on", this.mixerOpen);
      this.mixerEl.hidden = !this.mixerOpen;
      if (this.mixerOpen) {
        void this.refreshSessions();
      }
    });

    this.mixerEl.addEventListener("input", (e) => {
      const inp = e.target as HTMLInputElement | null;
      const appName = inp?.dataset.appVol;
      if (!inp || !appName) return;
      const val = Number(inp.value);
      const lbl = inp.parentElement?.querySelector("b");
      if (lbl) lbl.textContent = String(val);
      void setAppVolume(appName, val, false);
    });

    this.volRange.addEventListener("input", () => {
      this.volume = Number(this.volRange.value);
      this.muted = false;
      this.renderVolume();
      if (isTauri()) {
        window.clearTimeout(this.volDebounce);
        this.volDebounce = window.setTimeout(() => void setMasterVolume(this.volume), 45);
      }
    });

    this.brRange.addEventListener("input", () => {
      this.brightness = Number(this.brRange.value);
      this.brLabel.textContent = String(this.brightness);
      if (isTauri()) {
        window.clearTimeout(this.brDebounce);
        this.brDebounce = window.setTimeout(() => void setBrightness(this.brightness), 80);
      }
    });

    this.renderVolume();
  }

  private async refreshSessions(): Promise<void> {
    if (!isTauri()) return;
    const list = await listAudioSessions();
    this.sessions = list || [];
    this.mixerEl.innerHTML =
      this.sessions
        .map(
          (s) =>
            `<div class="sl vm-row"><span class="vm-n" title="${esc(s.name)}">${esc(s.name)}</span>` +
            `<input type="range" data-app-vol="${esc(s.name)}" min="0" max="100" value="${s.volume}">` +
            `<b>${s.muted ? "tắt" : s.volume}</b></div>`
        )
        .join("") || '<span class="th">Không có ứng dụng nào đang phát âm thanh</span>';
  }

  public setAudio(a: AudioState): void {
    this.volume = a.volume;
    this.muted = a.muted;
    this.renderVolume();
  }

  public setBrightnessValue(b: number): void {
    this.brightness = b;
    this.brRange.value = String(b);
    this.brLabel.textContent = String(b);
  }

  public async toggleMuteAction(): Promise<AudioState> {
    if (isTauri()) {
      const st = await toggleMute();
      if (st) {
        this.setAudio(st);
        return st;
      }
    }
    this.muted = !this.muted;
    this.renderVolume();
    return { volume: this.volume, muted: this.muted };
  }

  private renderVolume(): void {
    const ico = this.muted || !this.volume ? "🔇" : this.volume < 35 ? "🔈" : "🔊";
    this.muteBtn.textContent = ico;
    this.volLabel.textContent = this.muted ? "tắt" : String(this.volume);
    this.volRange.value = String(this.volume);
    this.miniIco.textContent = ico;
    this.miniPct.textContent = this.muted ? "Tắt" : `${this.volume}%`;
    this.miniBtn.classList.toggle("muted", this.muted || this.volume === 0);
  }
}
