import type { AudioState } from "../../core/state";
import { isTauri, setBrightness, setMasterVolume, toggleMute } from "../../core/tauri-bridge";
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
  private volDebounce = 0;
  private brDebounce = 0;

  constructor() {
    this.el = createWidgetCard("wvol", "w-vol");
    this.el.innerHTML =
      `<div class="th">Âm lượng và độ sáng</div>` +
      `<div class="sl"><button data-v="mute" title="Tắt / bật tiếng">🔊</button><input type="range" data-r="vol" min="0" max="100" value="65"><b data-l="vol">65</b></div>` +
      `<div class="sl"><span>☀️</span><input type="range" data-r="br" min="20" max="100" value="100"><b data-l="br">100</b></div>`;

    this.muteBtn = this.el.querySelector('[data-v="mute"]')!;
    this.volRange = this.el.querySelector('[data-r="vol"]')!;
    this.volLabel = this.el.querySelector('[data-l="vol"]')!;
    this.brRange = this.el.querySelector('[data-r="br"]')!;
    this.brLabel = this.el.querySelector('[data-l="br"]')!;

    this.muteBtn.addEventListener("click", () => void this.toggleMuteAction());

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
