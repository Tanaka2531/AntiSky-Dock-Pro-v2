import { esc, INITIAL_TRACKS, type MediaState, type TabItem } from "../../core/state";
import { getAudioState, isTauri, mediaControl, setMasterVolume } from "../../core/tauri-bridge";
import { createWidgetCard, type DockWidget } from "../base-widget";

function extractYtId(url: string): string | null {
  return (url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/) || [])[1] ?? null;
}

const ICONS = {
  p: '<svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>',
  n: '<svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
};

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export class NowPlayingWidget implements DockWidget {
  public readonly id = "np" as const;
  public readonly el: HTMLElement;

  public realMedia: MediaState | null = null;
  private trackIdx = 0;
  private trackPos = 57;
  private demoPlaying = true;
  private lastRenderKey = "";
  private lastActiveMedia = false;
  private cachedVol = 65;
  private volPillTimer = 0;

  constructor(
    private readonly onPlayingStateChange: (playing: boolean) => void,
    private readonly onMediaVisibilityChange?: () => void,
    private readonly getTabs?: () => TabItem[]
  ) {
    this.el = createWidgetCard("np", "w-np");

    this.el.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      const m = target?.closest<HTMLElement>("[data-m]");
      const b = target?.closest<HTMLElement>(".bt");
      const cv = target?.closest<HTMLElement>(".cv");

      if (this.realMedia?.hasSession) {
        if (m) {
          const k = m.dataset.m;
          if (k === "t") void mediaControl("toggle");
          if (k === "n") void mediaControl("next");
          if (k === "p") void mediaControl("prev");
        } else if (cv) {
          void mediaControl("toggle");
        } else if (b && this.realMedia.duration > 0) {
          const r = b.getBoundingClientRect();
          const sec = Math.max(
            0,
            Math.min(
              this.realMedia.duration,
              Math.round(((e.clientX - r.left) / r.width) * this.realMedia.duration)
            )
          );
          this.realMedia.position = sec;
          this.updateProgress();
          void mediaControl("seek", sec);
        }
        return;
      }

      if (m) {
        const k = m.dataset.m;
        if (k === "t") this.demoPlaying = !this.demoPlaying;
        if (k === "n") {
          this.trackIdx = (this.trackIdx + 1) % INITIAL_TRACKS.length;
          this.trackPos = 0;
        }
        if (k === "p") {
          this.trackIdx = (this.trackIdx + INITIAL_TRACKS.length - 1) % INITIAL_TRACKS.length;
          this.trackPos = 0;
        }
        this.render();
      } else if (b) {
        const r = b.getBoundingClientRect();
        const dur = INITIAL_TRACKS[this.trackIdx].duration;
        this.trackPos = Math.max(0, Math.min(dur, Math.round(((e.clientX - r.left) / r.width) * dur)));
        this.updateProgress();
      }
    });

    // Scroll wheel on Music widget adjusts system master volume ±5% with transient pill
    this.el.addEventListener(
      "wheel",
      (e) => {
        if (!isTauri()) return;
        e.preventDefault();
        const delta = e.deltaY < 0 ? 5 : -5;
        void getAudioState().then((st) => {
          const cur = st ? st.volume : this.cachedVol;
          const next = Math.max(0, Math.min(100, cur + delta));
          this.cachedVol = next;
          void setMasterVolume(next);
          this.showVolumePill(next);
        });
      },
      { passive: false }
    );

    this.render();
  }

  private showVolumePill(vol: number): void {
    let pill = this.el.querySelector<HTMLElement>(".np-vol-pill");
    if (!pill) {
      pill = document.createElement("div");
      pill.className = "np-vol-pill";
      this.el.appendChild(pill);
    }
    pill.textContent = `${vol === 0 ? "🔇" : "🔊"} ${vol}%`;
    window.clearTimeout(this.volPillTimer);
    this.volPillTimer = window.setTimeout(() => {
      pill?.remove();
    }, 950);
  }

  public hasActiveMedia(): boolean {
    if (isTauri()) {
      return Boolean(this.realMedia?.hasSession);
    }
    return true;
  }

  public isPlaying(): boolean {
    if (isTauri()) {
      return Boolean(this.realMedia?.hasSession && this.realMedia.playing);
    }
    return this.realMedia?.hasSession ? this.realMedia.playing : this.demoPlaying;
  }

  /** Drives the equalizer bars directly from real-time WASAPI Loopback audio spectrum (10 bands, 0..100). */
  public setAudioSpectrum(bands: number[]): void {
    const eq = this.el.querySelector<HTMLElement>(".eq");
    if (!eq) return;
    const bars = eq.querySelectorAll<HTMLElement>("i");
    if (!bars.length) return;
    const peak = bands.reduce((m, v) => (v > m ? v : m), 0);
    if (peak <= 2) {
      eq.classList.remove("live-viz");
      bars.forEach((b) => (b.style.height = ""));
      return;
    }
    eq.classList.add("live-viz");
    bars.forEach((b, i) => {
      const idx = Math.min(bands.length - 1, Math.floor((i * bands.length) / bars.length));
      const pct = Math.max(14, Math.min(100, bands[idx] || 0));
      b.style.height = `${pct}%`;
    });
  }

  private resolveCoverUrl(m: MediaState): string | null {
    // Prefer real YouTube video thumbnail whenever playing media matches a YouTube tab
    // (fixes Cốc Cốc / Chrome GSMTC returning browser logo instead of video thumbnail)
    if (this.getTabs) {
      const ytTabs = this.getTabs()
        .map((t) => ({ tab: t, id: extractYtId(t.url) }))
        .filter((x): x is { tab: TabItem; id: string } => Boolean(x.id));
      if (ytTabs.length) {
        const titleLower = (m.title || "").toLowerCase().trim();
        const matched =
          (titleLower
            ? ytTabs.find((x) => x.tab.title.toLowerCase().includes(titleLower.slice(0, 18)))
            : undefined) || ytTabs.find((x) => x.tab.active);
        if (matched) {
          return `https://i.ytimg.com/vi/${matched.id}/hqdefault.jpg`;
        }
      }
    }
    return m.coverDataUrl || null;
  }

  public onBrowserTabsChanged(): void {
    if (this.realMedia?.hasSession) {
      this.lastRenderKey = "";
      this.render();
    }
  }

  public setMediaState(next: MediaState): void {
    this.realMedia = next;
    const cover = this.resolveCoverUrl(next) || "";
    const key = `${next.hasSession}|${next.title}|${next.artist}|${next.playing}|${cover.slice(0, 48)}`;
    if (key !== this.lastRenderKey) {
      this.lastRenderKey = key;
      this.render();
    } else {
      this.updateProgress();
    }
  }

  public command(cmd: "toggle" | "next" | "prev"): void {
    if (this.realMedia?.hasSession) {
      void mediaControl(cmd);
      return;
    }
    if (cmd === "toggle") this.demoPlaying = !this.demoPlaying;
    if (cmd === "next") {
      this.trackIdx = (this.trackIdx + 1) % INITIAL_TRACKS.length;
      this.trackPos = 0;
    }
    if (cmd === "prev") {
      this.trackIdx = (this.trackIdx + INITIAL_TRACKS.length - 1) % INITIAL_TRACKS.length;
      this.trackPos = 0;
    }
    this.render();
  }

  public tickSecond(): void {
    if (this.realMedia?.hasSession) {
      if (
        this.realMedia.playing &&
        (this.realMedia.duration === 0 || this.realMedia.position < this.realMedia.duration)
      ) {
        this.realMedia.position++;
        this.updateProgress();
      }
    } else if (this.demoPlaying) {
      this.trackPos++;
      if (this.trackPos >= INITIAL_TRACKS[this.trackIdx].duration) {
        this.trackIdx = (this.trackIdx + 1) % INITIAL_TRACKS.length;
        this.trackPos = 0;
        this.render();
      }
      this.updateProgress();
    }
  }

  public updateProgress(): void {
    const pg = this.el.querySelector<HTMLElement>(".np-pg");
    const tc = this.el.querySelector<HTMLElement>(".np-tc");
    if (!pg || !tc) return;
    if (this.realMedia?.hasSession) {
      const dur = Math.max(1, this.realMedia.duration);
      const pos = Math.min(dur, this.realMedia.position);
      pg.style.width = `${(pos / dur) * 100}%`;
      tc.textContent = fmt(pos);
      return;
    }
    const dur = INITIAL_TRACKS[this.trackIdx].duration;
    pg.style.width = `${(this.trackPos / dur) * 100}%`;
    tc.textContent = fmt(this.trackPos);
  }

  public render(): void {
    const activeNow = this.hasActiveMedia();
    this.el.classList.toggle("np-idle", !activeNow);
    if (activeNow !== this.lastActiveMedia) {
      this.lastActiveMedia = activeNow;
      this.onMediaVisibilityChange?.();
    }

    const playingNow = this.isPlaying();
    this.el.classList.toggle("pl", playingNow);
    this.onPlayingStateChange(playingNow);

    if (isTauri() && !this.realMedia?.hasSession) {
      this.el.innerHTML =
        `<div class="cv np-idle-cv" style="background:var(--ov)"></div>` +
        `<div class="inf"><div><b>Không có media đang phát</b><span>Tự ẩn khi không phát nhạc/video</span></div></div>`;
      return;
    }

    if (this.realMedia?.hasSession) {
      const m = this.realMedia;
      const coverSrc = this.resolveCoverUrl(m);
      const fallbackSrc = m.coverDataUrl && coverSrc !== m.coverDataUrl ? m.coverDataUrl : "";
      const coverHtml = coverSrc
        ? `<div class="cv" style="background:var(--ov)"><img class="cv-img" src="${esc(coverSrc)}"${fallbackSrc ? ` data-fb="${esc(fallbackSrc)}"` : ""} alt="" /><div class="eq"><i></i><i></i><i></i></div></div>`
        : `<div class="cv" style="background:linear-gradient(140deg,var(--acc),#1e293b)"><div class="eq"><i></i><i></i><i></i></div></div>`;
      const durText = m.duration > 0 ? fmt(m.duration) : "Live";
      this.el.innerHTML =
        coverHtml +
        `<div class="inf"><div><b>${esc(m.title || "Đang phát")}</b><span>${esc(m.artist || "Windows Media")}</span></div>` +
        `<div class="ct"><button data-m="p" title="Bài trước">${ICONS.p}</button>` +
        `<button class="pp" data-m="t" title="Phát/Dừng">${m.playing ? ICONS.pause : ICONS.play}</button>` +
        `<button data-m="n" title="Bài sau">${ICONS.n}</button></div>` +
        `<div class="bar"><span class="np-tc">${fmt(m.position)}</span><div class="bt"><i class="np-pg"></i></div><span>${durText}</span></div></div>`;
      const img = this.el.querySelector<HTMLImageElement>("img.cv-img");
      if (img && fallbackSrc) {
        img.onerror = () => {
          img.onerror = null;
          img.src = fallbackSrc;
        };
      }
      this.updateProgress();
      return;
    }

    const t = INITIAL_TRACKS[this.trackIdx];
    this.el.innerHTML =
      `<div class="cv" style="background:linear-gradient(140deg,${t.colors[0]},${t.colors[1]})"><div class="eq"><i></i><i></i><i></i></div></div>` +
      `<div class="inf"><div><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></div>` +
      `<div class="ct"><button data-m="p" title="Bài trước">${ICONS.p}</button>` +
      `<button class="pp" data-m="t" title="Phát/Dừng">${this.demoPlaying ? ICONS.pause : ICONS.play}</button>` +
      `<button data-m="n" title="Bài sau">${ICONS.n}</button></div>` +
      `<div class="bar"><span class="np-tc">${fmt(this.trackPos)}</span><div class="bt"><i class="np-pg"></i></div><span>${fmt(t.duration)}</span></div></div>`;
    this.updateProgress();
  }
}
