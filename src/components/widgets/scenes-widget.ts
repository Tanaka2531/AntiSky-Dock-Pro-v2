import { esc } from "../../core/state";
import type { AppStore } from "../../core/store";
import { safeEmit } from "../../core/tauri-bridge";
import { createWidgetCard, type DockWidget } from "../base-widget";

export class ScenesWidget implements DockWidget {
  public readonly id = "wscn" as const;
  public readonly el: HTMLElement;

  private listEl: HTMLElement;

  constructor(
    private readonly store: AppStore,
    private readonly onApplyScene: (idx: number) => void,
    private readonly onSaveScene: () => void
  ) {
    this.el = createWidgetCard("wscn", "w-scn");
    this.el.innerHTML = `<div class="th">Cảnh</div><div class="sn"></div>`;
    this.listEl = this.el.querySelector(".sn")!;

    this.listEl.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("button");
      if (!btn) return;
      if (btn.dataset.sn !== undefined) {
        this.onApplyScene(Number(btn.dataset.sn));
      } else if (btn.dataset.sv) {
        this.onSaveScene();
      }
    });

    this.update();
  }

  public update(): void {
    this.listEl.innerHTML =
      this.store.scenes
        .map(
          (s, i) =>
            `<button class="sch${this.store.activeScene === i ? " on" : ""}" data-sn="${i}">${s.i} ${esc(s.n)}</button>`
        )
        .join("") + '<button class="sch" data-sv="1">+ Lưu</button>';
    void safeEmit("scenes:sync", { scenes: this.store.scenes, active: this.store.activeScene });
  }
}
