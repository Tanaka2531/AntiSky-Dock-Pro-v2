import { esc, type ShortcutItem } from "../../core/state";
import type { AppStore } from "../../core/store";
import {
  broadcastSettings,
  executeMacro,
  isTauri,
  safeEmit,
  syncGlobalHotkeys,
  toggleSettingsWindow,
} from "../../core/tauri-bridge";
import { createWidgetCard, type DockWidget } from "../base-widget";

const dispKey = (k: string) => k.replace("ArrowRight", "→").replace("ArrowLeft", "←");

export function formatKeyCombo(e: KeyboardEvent): string {
  if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return "";
  const p: string[] = [];
  if (e.ctrlKey) p.push("Ctrl");
  if (e.altKey) p.push("Alt");
  if (e.shiftKey) p.push("Shift");
  if (e.metaKey) p.push("Cmd");
  p.push(
    e.code === "Space"
      ? "Space"
      : /^(Digit|Key)/.test(e.code)
        ? e.code.slice(-1)
        : e.key.length === 1
          ? e.key.toUpperCase()
          : e.key
  );
  return p.join("+");
}

export class ShortcutsWidget implements DockWidget {
  public readonly id = "sc" as const;
  public readonly el: HTMLElement;

  public recordingIndex = -1;
  private listEl: HTMLElement;
  private miniListEl: HTMLElement;

  constructor(
    private readonly store: AppStore,
    private readonly actions: Record<string, () => void>,
    private readonly onNotify: (title: string, body: string) => void
  ) {
    this.el = createWidgetCard("sc", "w-sc");
    this.el.innerHTML =
      `<div class="full-only">` +
      `<div class="sh"><span class="th">Phím tắt & Macro</span><button class="sb" data-add="1">+ Quản lý</button></div>` +
      `<div class="sg"></div>` +
      `</div>` +
      `<div class="mini-only mini-sc"></div>`;
    this.listEl = this.el.querySelector(".sg")!;
    this.miniListEl = this.el.querySelector(".mini-sc")!;

    this.el.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      const del = target?.closest<HTMLElement>("[data-del]");
      if (del) {
        const idx = Number(del.dataset.del);
        this.store.shortcuts.splice(idx, 1);
        if (this.recordingIndex === idx) this.recordingIndex = -1;
        this.update();
        this.pushHotkeysToOS();
        this.store.schedulePersist();
        return;
      }
      if (target?.closest("[data-add]")) {
        void broadcastSettings(this.store.settings);
        void safeEmit("shortcuts:sync", this.store.shortcuts);
        void toggleSettingsWindow(true).then(() => safeEmit("settings:focus-shortcuts"));
        return;
      }
      const rec = target?.closest<HTMLElement>("[data-rec]");
      if (rec) {
        this.recordingIndex = Number(rec.dataset.rec);
        this.update();
        return;
      }
      const miniBtn = target?.closest<HTMLElement>("[data-msc]");
      if (miniBtn?.dataset.msc !== undefined) {
        const item = this.store.shortcuts[Number(miniBtn.dataset.msc)];
        if (item) this.runItem(item);
        return;
      }
      const c = target?.closest<HTMLElement>(".ch");
      if (!c) return;
      const item = this.store.shortcuts[Number(c.dataset.i)];
      if (!item) return;
      if ((item.macroType && item.macroValue) || (item.action && this.actions[item.action])) {
        this.runItem(item);
      } else {
        this.recordingIndex = Number(c.dataset.i);
        this.update();
      }
    });

    this.update();
  }

  public runItem(item: ShortcutItem): void {
    if (item.macroType && item.macroValue) {
      void executeMacro(item.macroType, item.macroValue);
      this.onNotify("⚡ Đã chạy Macro", item.label);
      return;
    }
    if (item.action && this.actions[item.action]) {
      this.actions[item.action]();
    }
  }

  public handleKeyDown(e: KeyboardEvent): void {
    const combo = formatKeyCombo(e);
    if (!combo) return;
    if (this.recordingIndex >= 0) {
      e.preventDefault();
      if (combo !== "Escape" && this.store.shortcuts[this.recordingIndex]) {
        this.store.shortcuts[this.recordingIndex].combo = combo;
        this.pushHotkeysToOS();
        this.store.schedulePersist();
      }
      this.recordingIndex = -1;
      this.update();
      return;
    }
    const matched = this.store.shortcuts.find((s) => s.combo === combo && s.action);
    if (matched?.action && this.actions[matched.action]) {
      e.preventDefault();
      this.actions[matched.action]();
    }
  }

  public pushHotkeysToOS(): void {
    if (!isTauri()) return;
    const bindings = this.store.shortcuts
      .filter((s) => s.action && s.combo && s.combo !== "—")
      .map((s) => ({ combo: s.combo, action: s.action! }));
    void syncGlobalHotkeys(bindings);
  }

  public update(): void {
    const visible = this.store.shortcuts
      .map((s, idx) => ({ s, idx }))
      .filter(({ s }) => !s.hidden);
    this.listEl.innerHTML = visible
      .map(
        ({ s, idx }) =>
          `<div class="ch${this.recordingIndex === idx ? " rec" : ""}" data-i="${idx}">` +
          `<em>${s.macroType ? "⚡ " : ""}${esc(s.label)}</em>` +
          `<div class="ch-r"><span class="kb" data-rec="${idx}" title="Bấm để đổi phím tắt">${this.recordingIndex === idx ? "Nhấn phím…" : esc(dispKey(s.combo))}</span><u class="ch-del" data-del="${idx}" title="Xóa">×</u></div>` +
          `</div>`
      )
      .join("");
    this.miniListEl.innerHTML = visible
      .slice(0, 4)
      .map(({ s, idx }) => {
        const iconMap: Record<string, string> = {
          play: "⏯",
          next: "⏭",
          prev: "⏮",
          mute: "🔇",
          cal: "📅",
          launcher: "🔍",
          scene: "🎭",
          col: "⤢",
          tnext: "⇥",
          tprev: "⇤",
        };
        const glyph = s.macroType ? "⚡" : (s.action && iconMap[s.action]) || s.label.slice(0, 2).toUpperCase();
        return `<button type="button" class="msc-btn" data-msc="${idx}" title="${esc(s.label)}${s.combo && s.combo !== "—" ? ` (${s.combo})` : ""}">${esc(glyph)}</button>`;
      })
      .join("");
    void safeEmit("shortcuts:sync", this.store.shortcuts);
  }
}
