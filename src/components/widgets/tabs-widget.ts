import { esc, INITIAL_TABS, type DockAppEntry, type TabItem } from "../../core/state";
import { sortable } from "../../core/sortable";
import type { AppStore } from "../../core/store";
import {
  activateApp,
  hideTabPreview,
  sendBrowserCommand,
  showTabPreview,
} from "../../core/tauri-bridge";
import { createWidgetCard, type DockWidget } from "../base-widget";

export class TabsWidget implements DockWidget {
  public readonly id = "tabs" as const;
  public readonly el: HTMLElement;

  public tabs: TabItem[] = INITIAL_TABS.map((t) => ({ ...t }));
  public activeIndex = 0;
  public browserConnected = false;
  public browserLabel = "Chrome";

  private hdrEl: HTMLElement;
  private stripEl: HTMLElement;

  constructor(
    private readonly store: AppStore,
    private readonly getRealApps: () => DockAppEntry[],
    private readonly onTabActivated: () => void,
    private readonly onTabsChanged: () => void
  ) {
    this.el = createWidgetCard("tabs", "w-tabs");
    this.el.innerHTML = `<div class="th">Chrome</div><div class="strip"></div>`;
    this.hdrEl = this.el.querySelector(".th")!;
    this.stripEl = this.el.querySelector(".strip")!;

    this.bindEvents();
    sortable(
      this.stripEl,
      ".tb",
      this.tabs,
      (keep) => {
        if (keep) {
          const newIdx = Math.max(0, this.tabs.indexOf(keep));
          this.activeIndex = newIdx;
          if (this.browserConnected && keep.id !== undefined) {
            void sendBrowserCommand({ cmd: "move", tabId: keep.id, index: newIdx });
          }
        }
        this.render();
      },
      () => this.tabs[this.activeIndex],
      () => void hideTabPreview()
    );

    this.render();
  }

  public setBrowserTabs(browser: string | undefined, nextTabs: TabItem[]): void {
    this.browserConnected = true;
    if (browser) this.browserLabel = browser;
    this.tabs.splice(0, this.tabs.length, ...nextTabs);
    const activeIdx = this.tabs.findIndex((t) => t.active);
    this.activeIndex =
      activeIdx >= 0 ? activeIdx : Math.min(this.activeIndex, Math.max(0, this.tabs.length - 1));
    this.render();
    this.onTabsChanged();
  }

  public setTabPreview(tabId: number, dataUrl: string): void {
    const found = this.tabs.find((t) => t.id === tabId);
    if (found) {
      found.previewDataUrl = dataUrl;
      this.render();
    }
  }

  public cycleTab(delta: 1 | -1): void {
    if (!this.tabs.length) return;
    this.activeIndex = (this.activeIndex + delta + this.tabs.length) % this.tabs.length;
    const chosen = this.tabs[this.activeIndex];
    if (this.browserConnected && chosen?.id !== undefined) {
      void sendBrowserCommand({ cmd: "activate", tabId: chosen.id, windowId: chosen.windowId });
    }
    this.render();
  }

  public render(): void {
    this.hdrEl.textContent = `${this.browserLabel} · ${this.tabs.length} tab đang mở${this.browserConnected ? " · ●" : ""}`;
    this.stripEl.innerHTML =
      this.tabs
        .map((t, i) => {
          const mk = t.previewDataUrl
            ? `<div class="mk" style="--c:${t.color}"><img class="mk-img" src="${t.previewDataUrl}" alt="" /></div>`
            : `<div class="mk" style="--c:${t.color}"><i></i><i></i><i></i></div>`;
          const fav = t.favIconUrl
            ? `<img class="tb-fav" src="${esc(t.favIconUrl)}" alt="" onerror="this.style.display='none'" />`
            : "<s></s>";
          return `<div class="tb${i === this.activeIndex ? " on" : ""}" data-i="${i}" draggable="true">${mk}<div class="tt" style="--c:${t.color}">${fav}<em>${esc(t.title)}</em><u data-x="${i}" title="Đóng tab">×</u></div></div>`;
        })
        .join("") || '<span class="th">Không có tab nào</span>';
  }

  private triggerPreview(el: HTMLElement): void {
    const t = this.tabs[Number(el.dataset.i)];
    if (!t) return;
    if (
      this.browserConnected &&
      t.active &&
      t.id !== undefined &&
      t.windowId !== undefined &&
      !t.previewDataUrl
    ) {
      void sendBrowserCommand({ cmd: "capture", tabId: t.id, windowId: t.windowId });
    }
    const r = el.getBoundingClientRect();
    void showTabPreview(
      {
        tabId: t.id ?? null,
        title: t.title,
        url: t.url,
        color: t.color,
        previewDataUrl: t.previewDataUrl ?? null,
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
      },
      this.store.settings.pos
    );
  }

  private bindEvents(): void {
    this.stripEl.addEventListener("mouseover", (e) => {
      const t = (e.target as HTMLElement | null)?.closest<HTMLElement>(".tb");
      if (t) this.triggerPreview(t);
    });

    this.stripEl.addEventListener("mouseleave", () => void hideTabPreview());

    this.stripEl.addEventListener(
      "wheel",
      (e) => {
        if (this.stripEl.scrollWidth > this.stripEl.clientWidth) {
          e.preventDefault();
          this.stripEl.scrollLeft += e.deltaY + e.deltaX;
          void hideTabPreview();
        }
      },
      { passive: false }
    );

    this.stripEl.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      const x = target?.closest<HTMLElement>("[data-x]");
      if (x) {
        const i = Number(x.dataset.x);
        const removed = this.tabs[i];
        if (this.browserConnected && removed?.id !== undefined) {
          void sendBrowserCommand({ cmd: "close", tabId: removed.id });
        }
        this.tabs.splice(i, 1);
        if (this.activeIndex >= this.tabs.length) {
          this.activeIndex = Math.max(0, this.tabs.length - 1);
        } else if (i < this.activeIndex) {
          this.activeIndex--;
        }
        void hideTabPreview();
        this.render();
        return;
      }

      const t = target?.closest<HTMLElement>(".tb");
      if (!t) return;
      this.activeIndex = Number(t.dataset.i);
      const chosen = this.tabs[this.activeIndex];
      if (this.browserConnected && chosen?.id !== undefined) {
        void sendBrowserCommand({ cmd: "activate", tabId: chosen.id, windowId: chosen.windowId });
        const bl = this.browserLabel.toLowerCase();
        const browserApp = this.getRealApps().find(
          (a) =>
            a.running &&
            (a.name.toLowerCase().includes(bl) ||
              a.path.toLowerCase().includes("chrome.exe") ||
              a.path.toLowerCase().includes("msedge.exe") ||
              a.path.toLowerCase().includes("brave.exe"))
        );
        if (browserApp?.hwnd) {
          void activateApp(browserApp.hwnd, browserApp.path, true);
        }
      }
      this.render();
      void hideTabPreview();
      this.onTabActivated();
    });
  }
}
