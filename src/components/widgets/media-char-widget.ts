import { esc, type MediaState, type TabItem } from "../../core/state";
import type { AppStore } from "../../core/store";
import {
  executeMacro,
  isTauri,
  mediaControl,
  mediaProtocolUrl,
  saveMediaFile,
  sendBrowserCommand,
} from "../../core/tauri-bridge";
import { createWidgetCard, type DockWidget } from "../base-widget";

const CHAR_SVG = `<svg class="cr" viewBox="0 0 120 150"><g class="chb"><g class="bz"><path d="M26 150Q26 106 60 102Q94 106 94 150Z" fill="#46567d"/><path d="M48 103L60 120L72 103Z" fill="#e9edf7"/><g id="hd"><path d="M24 64Q24 16 60 16Q96 16 96 64L98 100Q84 88 60 88Q36 88 22 100Z" fill="#2d2a4a"/><ellipse cx="60" cy="64" rx="31" ry="29" fill="#ffe3d1"/><path d="M28 62Q32 22 62 24Q90 24 92 62Q80 42 60 46Q42 42 28 62Z" fill="#2d2a4a"/><path d="M25 64Q25 12 60 12Q95 12 95 64" fill="none" stroke="var(--acc)" stroke-width="5"/><rect x="18" y="54" width="13" height="24" rx="6" fill="var(--acc)"/><rect x="89" y="54" width="13" height="24" rx="6" fill="var(--acc)"/><g class="eye"><ellipse cx="47" cy="67" rx="6" ry="7" fill="#fff"/><g class="pp"><circle cx="47" cy="68" r="4" fill="#1f2a44"/><circle cx="48.5" cy="66" r="1.3" fill="#fff"/></g></g><g class="eye"><ellipse cx="73" cy="67" rx="6" ry="7" fill="#fff"/><g class="pp"><circle cx="73" cy="68" r="4" fill="#1f2a44"/><circle cx="74.5" cy="66" r="1.3" fill="#fff"/></g></g><ellipse cx="40" cy="78" rx="5" ry="3" fill="#ff9aa2" opacity=".55"/><ellipse cx="80" cy="78" rx="5" ry="3" fill="#ff9aa2" opacity=".55"/><path id="mth" d="M54 79Q60 84 66 79" fill="none" stroke="#c0545a" stroke-width="2" stroke-linecap="round"/></g></g></g></svg>`;

function extractYtId(url: string): string | null {
  return (url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/) || [])[1] ?? null;
}

export class MediaCharWidget implements DockWidget {
  public readonly id = "mc" as const;
  public readonly el: HTMLElement;

  private ytManualInput = false;
  private currentYtId: string | null = null;
  private ytEstPos = 0;
  private ytEstAt = 0;
  private ytLastPlaying: boolean | null = null;
  private ytLastSeekAt = 0;
  private sayTimer = 0;
  private moveRaf = 0;
  private lastMouse = { x: 0, y: 0 };

  constructor(
    private readonly store: AppStore,
    private readonly getTabs: () => TabItem[],
    private readonly getRealMedia: () => MediaState | null,
    private readonly isPlaying: () => boolean,
    private readonly onFileDialogLock: (locked: boolean) => void,
    private readonly onNotify: (title: string, body: string) => void
  ) {
    this.el = createWidgetCard("mc", "mc w-mc");
    this.bindEvents();
    this.render();
  }

  public setBeat(playing: boolean): void {
    this.el.classList.toggle("beat", playing);
  }

  public setEcoPaused(_paused: boolean): void {
    // PixiJS/Live2D removed for low RAM usage
  }

  public refreshLive2D(): void {
    // no-op
  }

  public pauseYouTubeIfIdle(): void {
    if (this.store.mediaFrame.mode === "yt" && this.currentYtId) {
      this.sendYtCommand("pauseVideo");
      this.ytLastPlaying = false;
    }
  }

  public onBrowserTabsChanged(): void {
    if (this.store.mediaFrame.mode === "yt" && !this.store.mediaFrame.yt && !this.ytManualInput) {
      const nextId = this.detectPlayingYouTubeId();
      if (nextId !== this.currentYtId) {
        this.render();
      }
    }
  }

  private sendYtCommand(func: string, args: unknown[] = []): void {
    const iframe = this.el.querySelector<HTMLIFrameElement>("iframe#yt-frame");
    if (!iframe?.contentWindow) return;
    try {
      iframe.contentWindow.postMessage(
        JSON.stringify({ event: "command", func, args }),
        "*"
      );
    } catch {
      // ignore cross-origin postMessage errors
    }
  }

  public syncYouTubeMedia(media: MediaState): void {
    const MF = this.store.mediaFrame;
    if (MF.mode !== "yt" || MF.yt || this.ytManualInput) return;

    const detectedId = this.detectPlayingYouTubeId();
    if (detectedId && detectedId !== this.currentYtId) {
      this.render();
      return;
    }
    if (!this.currentYtId || !media.hasSession) return;

    const now = Date.now();
    // Sync Play / Pause state immediately
    if (this.ytLastPlaying !== media.playing) {
      this.ytLastPlaying = media.playing;
      this.sendYtCommand(media.playing ? "playVideo" : "pauseVideo");
      this.ytEstPos = media.position;
      this.ytEstAt = now;
      const ppBtn = this.el.querySelector<HTMLButtonElement>("[data-yt-pp]");
      if (ppBtn) {
        ppBtn.textContent = media.playing ? "⏸ Tạm dừng" : "▶ Phát";
      }
    }

    // Stutter-free sync: only hard-seek on genuine user seek (drift >= 3.2s, 5s cooldown)
    // so YouTube's MSE keyframe buffer never flushes during smooth playback!
    if (media.duration > 0) {
      const elapsed = this.ytLastPlaying ? (now - this.ytEstAt) / 1000 : 0;
      const estimated = this.ytEstPos + elapsed;
      const drift = Math.abs(media.position - estimated);
      if (drift >= 3.2 && now - this.ytLastSeekAt >= 5000) {
        const targetSec = Math.max(0, Math.min(media.duration, media.position + (media.playing ? 0.35 : 0)));
        this.sendYtCommand("seekTo", [targetSec, true]);
        this.ytEstPos = targetSec;
        this.ytEstAt = now;
        this.ytLastSeekAt = now;
      }
    }
  }

  private detectPlayingYouTubeId(): string | null {
    const ytTabs = this.getTabs()
      .map((t) => ({ tab: t, id: extractYtId(t.url) }))
      .filter((x) => x.id);
    if (!ytTabs.length) return null;
    const realMedia = this.getRealMedia();
    if (realMedia?.hasSession && realMedia.title) {
      const mediaTitle = realMedia.title.toLowerCase();
      const matched = ytTabs.find((x) => x.tab.title.toLowerCase().includes(mediaTitle.slice(0, 18)));
      if (matched) return matched.id;
    }
    const activeYt = ytTabs.find((x) => x.tab.active);
    return (activeYt || ytTabs[0]).id;
  }

  public render(): void {
    // In antiSky Dock Pro 2 mode, Bento MediaCharWidget is hidden — never mount YouTube iframes or <video> in dock!
    if (this.store.settings.pro2Bar !== false) {
      this.currentYtId = null;
      this.el.innerHTML = "";
      return;
    }
    const MF = this.store.mediaFrame;
    const mm = MF.mode === "live2d" ? "char" : MF.mode;
    const modes: Array<["char" | "video" | "img", string, string]> = [
      ["char", "🧍", "Nhân vật"],
      ["video", "🎞️", "Video nền"],
      ["img", "🖼️", "Ảnh nền"],
    ];
    const autoYtId = mm === "yt" && !this.ytManualInput ? MF.yt || this.detectPlayingYouTubeId() : MF.yt;
    const canChange =
      (mm === "video" && Boolean(MF.video)) ||
      (mm === "img" && Boolean(MF.img)) ||
      (mm === "yt" && Boolean(autoYtId) && !this.ytManualInput);

    const md =
      '<div class="md">' +
      (canChange
        ? `<button data-mchg="1" title="${mm === "yt" ? "Nhập link YouTube khác" : "Đổi file khác"}">${mm === "yt" ? "＋" : "🔄"}</button>`
        : "") +
      modes
        .map((b) => `<button class="${mm === b[0] ? "on" : ""}" data-mm="${b[0]}" title="${b[2]}">${b[1]}</button>`)
        .join("") +
      `<button class="${mm === "yt" ? "on" : ""}" data-mm="yt" title="YouTube">▶</button></div>`;

    let c: string;
    if (mm === "char") {
      c = `<div class="bg"></div>${CHAR_SVG}<div class="bub" id="bub"></div>`;
    } else if (mm === "yt") {
      if (autoYtId && !this.ytManualInput) {
        this.currentYtId = autoYtId;
        const rm = this.getRealMedia();
        const startSec =
          !MF.yt && rm?.hasSession && rm.position > 0 ? Math.max(0, Math.floor(rm.position + 2)) : 0;
        this.ytEstPos = startSec;
        this.ytEstAt = Date.now();
        this.ytLastPlaying = rm?.hasSession ? rm.playing : true;
        this.ytLastSeekAt = Date.now();
        const autoPlayParam = !MF.yt && rm?.hasSession && !rm.playing ? 0 : 1;
        const ppLabel = this.ytLastPlaying ? "⏸ Tạm dừng" : "▶ Phát";
        c =
          `<iframe id="yt-frame" src="https://www.youtube-nocookie.com/embed/${autoYtId}?autoplay=${autoPlayParam}&mute=1&loop=1&playlist=${autoYtId}&controls=0&modestbranding=1&enablejsapi=1&start=${startSec}" allow="autoplay; encrypted-media" referrerpolicy="strict-origin-when-cross-origin"></iframe>` +
          `<div class="yt-ctl">` +
          `<button type="button" data-yt-pp="1" title="Phát / Tạm dừng">${ppLabel}</button>` +
          `<button type="button" data-yt-open="1" title="Mở tab YouTube">↗ Mở tab</button>` +
          `</div>`;
        if (!MF.yt) {
          window.setTimeout(() => {
            const cur = this.getRealMedia();
            if (cur?.hasSession && this.currentYtId === autoYtId) {
              const target = cur.position + (cur.playing ? 0.4 : 0);
              this.sendYtCommand("seekTo", [target, true]);
              if (!cur.playing) this.sendYtCommand("pauseVideo");
              this.ytEstPos = target;
              this.ytEstAt = Date.now();
            }
          }, 2200);
        }
      } else {
        this.currentYtId = null;
        c = '<div class="ph yt"><div class="yb"><input id="yu" placeholder="Dán link YouTube"><button id="yg">Phát</button></div></div>';
      }
    } else if (MF[mm]) {
      c =
        mm === "video"
          ? `<video src="${MF.video}" autoplay loop muted playsinline></video>`
          : `<img class="mi" src="${MF.img}" alt="" />`;
    } else {
      c = `<div class="ph"><span>${mm === "video" ? "Bấm để chọn video (mp4, webm)" : "Bấm để chọn ảnh nền"}</span></div>`;
    }

    // Preserve edit-chrome if already attached by LayoutEngine
    const editChrome = this.el.querySelector(":scope > .edit-chrome");
    this.el.innerHTML = c + md;
    if (editChrome) this.el.appendChild(editChrome);

    this.el.classList.toggle("wide", mm !== "char");
    this.el.classList.toggle("beat", this.isPlaying());
  }

  private say(text: string, mood: "happy" | "wow"): void {
    const s = this.el.querySelector<SVGSVGElement>("svg.cr");
    const b = this.el.querySelector<HTMLElement>("#bub");
    const mo = this.el.querySelector<SVGPathElement>("#mth");
    if (!s || !b || !mo) return;
    b.textContent = text;
    b.classList.add("s");
    const chb = s.querySelector<SVGGElement>(".chb");
    if (chb) {
      chb.classList.remove("hop");
      void chb.getBoundingClientRect();
      chb.classList.add("hop");
    }
    if (mood === "happy") {
      s.classList.add("happy");
      mo.setAttribute("d", "M51 77Q60 91 69 77Z");
      mo.setAttribute("fill", "#c0545a");
    } else {
      mo.setAttribute("d", "M57 79a3 3.5 0 1 0 6 0a3 3.5 0 1 0 -6 0");
      mo.setAttribute("fill", "#c0545a");
    }
    window.clearTimeout(this.sayTimer);
    this.sayTimer = window.setTimeout(() => {
      b.classList.remove("s");
      s.classList.remove("happy");
      mo.setAttribute("d", "M54 79Q60 84 66 79");
      mo.setAttribute("fill", "none");
    }, 1600);
  }

  private pickLocalMedia(): void {
    const MF = this.store.mediaFrame;
    const kind = MF.mode === "video" ? "video" : "img";
    const i = document.createElement("input");
    i.type = "file";
    i.accept = kind === "video" ? "video/*" : "image/*";
    this.onFileDialogLock(true);
    i.onchange = async () => {
      try {
        const f = i.files?.[0];
        if (!f) return;
        if (isTauri()) {
          try {
            const buf = await f.arrayBuffer();
            const ext = (f.name.split(".").pop() || (kind === "video" ? "mp4" : "png")).toLowerCase();
            const savedName = await saveMediaFile(kind, ext, Array.from(new Uint8Array(buf)));
            if (savedName) {
              const url = mediaProtocolUrl(savedName);
              if (kind === "video") {
                MF.videoFile = savedName;
                MF.video = url;
              } else {
                MF.imgFile = savedName;
                MF.img = url;
              }
              this.render();
              this.store.schedulePersist();
              this.onNotify("💾 Đã lưu nền", `Đã lưu ${f.name} cho lần mở sau`);
              return;
            }
          } catch (err) {
            console.warn("saveMediaFile failed, falling back to objectURL", err);
          }
        }
        MF[kind] = URL.createObjectURL(f);
        this.render();
      } finally {
        this.onFileDialogLock(false);
      }
    };
    i.oncancel = () => this.onFileDialogLock(false);
    i.click();
  }

  private bindEvents(): void {
    document.addEventListener("mousemove", (e) => {
      const S = this.store.settings;
      if (S.off || S.col || S.layout === "mini") return;
      const mode = this.store.mediaFrame.mode;
      if (mode !== "char") return;
      if (this.el.hidden) return;
      this.lastMouse = { x: e.clientX, y: e.clientY };
      if (this.moveRaf) return;
      this.moveRaf = requestAnimationFrame(() => {
        this.moveRaf = 0;
        const hd = this.el.querySelector<SVGGElement>("#hd");
        if (hd) {
          const r = this.el.getBoundingClientRect();
          const dx = Math.max(-1, Math.min(1, (this.lastMouse.x - r.left - r.width / 2) / 400));
          const dy = Math.max(-1, Math.min(1, (this.lastMouse.y - r.top - r.height * 0.4) / 250));
          this.el.querySelectorAll<SVGGElement>(".pp").forEach((p) => {
            p.style.transform = `translate(${dx * 2.6}px,${dy * 2.2}px)`;
          });
          hd.style.transform = `translate(${dx * 2.5}px,${dy * 1.5}px) rotate(${dx * 3}deg)`;
        }
      });
    });

    this.el.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      if (!target || target.id === "yu") return;
      const MF = this.store.mediaFrame;

      const ppBtn = target.closest<HTMLButtonElement>("[data-yt-pp]");
      if (ppBtn) {
        const nextPlaying = !(this.ytLastPlaying ?? true);
        ppBtn.textContent = nextPlaying ? "⏸ Tạm dừng" : "▶ Phát";
        void mediaControl("toggle");
        return;
      }

      if (target.closest("[data-yt-open]")) {
        const ytId = this.currentYtId;
        if (ytId) {
          const match = this.getTabs().find((t) => extractYtId(t.url) === ytId);
          if (match && match.id !== undefined) {
            void sendBrowserCommand({
              cmd: "activate",
              clientId: match.clientId,
              tabId: match.id,
              windowId: match.windowId,
            });
          } else {
            void executeMacro("url", `https://www.youtube.com/watch?v=${ytId}`);
          }
        }
        return;
      }

      if (target.closest("[data-mchg]")) {
        if (MF.mode === "yt") {
          this.ytManualInput = true;
          MF.yt = null;
          this.render();
          this.store.schedulePersist();
        } else if (MF.mode === "video" || MF.mode === "img") {
          this.pickLocalMedia();
        }
        return;
      }

      if (target.id === "yg") {
        const inp = this.el.querySelector<HTMLInputElement>("#yu");
        const m = extractYtId(inp?.value || "");
        if (m) {
          this.ytManualInput = false;
          MF.yt = m;
          this.render();
          this.store.schedulePersist();
        } else {
          this.onNotify("YouTube", "Link chưa đúng");
        }
        return;
      }

      const b = target.closest<HTMLElement>("[data-mm]");
      if (b?.dataset.mm) {
        MF.mode = b.dataset.mm as typeof MF.mode;
        if (MF.mode === "yt") this.ytManualInput = false;
        this.render();
        this.store.schedulePersist();
        return;
      }

      if (MF.mode !== "char") {
        if ((MF.mode === "video" || MF.mode === "img") && !MF[MF.mode]) {
          this.pickLocalMedia();
        }
        return;
      }

      if (target.closest("#hd")) this.say("Hihi, xoa đầu mình à?", "happy");
      else this.say("Á! Nhột quá!", "wow");
    });
  }

  public destroy(): void {
    // cleaned up
  }
}
