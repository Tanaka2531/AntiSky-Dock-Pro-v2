import { esc } from "../../core/state";
import type { AppStore } from "../../core/store";
import { isTauri, setClipboardText } from "../../core/tauri-bridge";
import { createWidgetCard, type DockWidget } from "../base-widget";

export class ClipboardWidget implements DockWidget {
  public readonly id = "wclip" as const;
  public readonly el: HTMLElement;

  private countEl: HTMLElement;
  private listEl: HTMLElement;

  constructor(
    private readonly store: AppStore,
    private readonly onNotify: (title: string, body: string) => void
  ) {
    this.el = createWidgetCard("wclip", "w-clip");
    this.el.innerHTML =
      `<div class="th">Clipboard · <span class="cn">0</span> mục</div>` +
      `<div class="cl"></div>`;

    this.countEl = this.el.querySelector(".cn")!;
    this.listEl = this.el.querySelector(".cl")!;

    this.listEl.addEventListener("click", (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("button,span,u");
      const d = target?.dataset;
      if (!d) return;
      if (d.pn !== undefined) {
        const idx = Number(d.pn);
        if (this.store.clips[idx]) {
          this.store.clips[idx].pin = !this.store.clips[idx].pin;
          this.update();
          this.store.schedulePersist();
        }
      } else if (d.cx !== undefined) {
        this.store.clips.splice(Number(d.cx), 1);
        this.update();
        this.store.schedulePersist();
      } else if (d.cc !== undefined) {
        const item = this.store.clips[Number(d.cc)];
        if (!item) return;
        if (isTauri()) {
          void setClipboardText(item.t);
        } else {
          navigator.clipboard?.writeText(item.t).catch(() => {});
        }
        this.onNotify("📋 Đã sao chép", item.t.length > 46 ? `${item.t.slice(0, 46)}…` : item.t);
      }
    });

    this.update();
  }

  public addEntry(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const i = this.store.clips.findIndex((c) => c.t === trimmed);
    if (i >= 0) this.store.clips.splice(i, 1);
    this.store.clips.unshift({ t: trimmed, pin: false });
    if (this.store.clips.length > 20) this.store.clips.length = 20;
    this.update();
    this.store.schedulePersist();
  }

  public update(): void {
    this.countEl.textContent = String(this.store.clips.length);
    const sorted = this.store.clips.slice().sort((a, b) => Number(b.pin) - Number(a.pin));
    this.listEl.innerHTML =
      sorted
        .map((c) => {
          const i = this.store.clips.indexOf(c);
          return `<div class="cp"><button data-pn="${i}" class="${c.pin ? "on" : ""}" title="Ghim">📌</button><span data-cc="${i}" title="Bấm để sao chép">${esc(c.t)}</span><u data-cx="${i}">×</u></div>`;
        })
        .join("") || '<div class="em">Chưa có mục nào. Bôi đen chữ rồi Ctrl+C.</div>';
  }
}
