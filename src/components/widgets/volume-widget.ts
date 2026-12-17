import { esc, type AudioState } from "../../core/state";
import {
  isTauri,
  listAudioSessions,
  setAppVolume,
  setBrightness,
  setMasterVolume,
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

  constructor() {
    this.el = createWidgetCard("wvol", "w-vol");
    this.el.innerHTML =
      `<div class="vol-hdr"><div class="th">Âm lượng và độ sáng</div><button class="tb-f" data-v="mixer" title="Chỉnh âm lượng từng ứng dụng (Volume Mixer)">🎚️ App</button></div>` +
      `<div class="sl"><button data-v="mute" title="Tắt / bật tiếng">🔊</button><input type="range" data-r="vol" min="0" max="100" value="65"><b data-l="vol">65</b></div>` +
      `<div class="sl"><span>☀️</span><input type="range" data-r="br" min="20" max="100" value="100"><b data-l="br">100</b></div>` +
      `<div class="vol-mixer" hidden></div>`;

    this.muteBtn = this.el.querySelector('[data-v="mute"]')!;
    this.mixerBtn = this.el.querySelector('[data-v="mixer"]')!;
    this.mixerEl = this.el.querySelector(".vol-mixer")!;
    this.volRange = this.el.querySelector('[data-r="vol"]')!;
    this.volLabel = this.el.querySelector('[data-l="vol"]')!;
    this.brRange = this.el.querySelector('[data-r="br"]')!;
    this.brLabel = this.el.querySelector('[data-l="br"]')!;

    this.muteBtn.addEventListener("click", () => void this.toggleMuteAction());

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
    this.muteBtn.textContent = this.muted || !this.volume ? "🔇" : this.volume < 35 ? "🔈" : "🔊";
    this.volLabel.textContent = this.muted ? "tắt" : String(this.volume);
    this.volRange.value = String(this.volume);
  }
}
