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

  private tabsByClient = new Map<number, { browser: string; tabs: TabItem[] }>();
  private hdrEl: HTMLElement;
  private stripEl: HTMLElement;
  private previewTimer = 0;
  private lastCycleAt = 0;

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
            void sendBrowserCommand({
              cmd: "move",
              clientId: keep.clientId,
              tabId: keep.id,
              index: newIdx,
            });
          }
        }
        this.render();
      },
      () => this.tabs[this.activeIndex],
      () => void hideTabPreview()
    );

    this.render();
  }

  private rebuildMergedTabs(): void {
    const merged: TabItem[] = [];
    const browserNames: string[] = [];
    for (const [cid, entry] of this.tabsByClient.entries()) {
      if (entry.browser && !browserNames.includes(entry.browser)) {
        browserNames.push(entry.browser);
      }
      for (const t of entry.tabs) {
        merged.push({ ...t, clientId: cid, browser: t.browser || entry.browser });
      }
    }
    this.browserConnected = this.tabsByClient.size > 0;
    this.browserLabel = browserNames.length ? browserNames.join(" + ") : "Chrome";
    this.tabs.splice(0, this.tabs.length, ...merged);
    const activeIdx = this.tabs.findIndex((t) => t.active);
    this.activeIndex =
      activeIdx >= 0 ? activeIdx : Math.min(this.activeIndex, Math.max(0, this.tabs.length - 1));
    this.render();
    this.onTabsChanged();
  }

  public setBrowserTabs(
    browser: string | undefined,
    nextTabs: TabItem[],
    clientId?: number
  ): void {
    const cid = typeof clientId === "number" ? clientId : 0;
    this.tabsByClient.set(cid, {
      browser: browser || "Chrome",
      tabs: nextTabs,
    });
    this.rebuildMergedTabs();
  }

  public removeBrowserClient(clientId: number): void {
    if (this.tabsByClient.delete(clientId)) {
      this.rebuildMergedTabs();
    }
  }

  public setTabPreview(tabId: number, dataUrl: string, clientId?: number): void {
    const found = this.tabs.find(
      (t) => t.id === tabId && (clientId === undefined || t.clientId === clientId)
    );
    if (found) {
      found.previewDataUrl = dataUrl;
      if (found.clientId !== undefined) {
        const entry = this.tabsByClient.get(found.clientId);
        const orig = entry?.tabs.find((x) => x.id === tabId);
        if (orig) orig.previewDataUrl = dataUrl;
      }
      this.render();
    }
  }

  public cycleTab(delta: 1 | -1): void {
    if (!this.tabs.length) return;
    this.activeIndex = (this.activeIndex + delta + this.tabs.length) % this.tabs.length;
    const chosen = this.tabs[this.activeIndex];
    if (this.browserConnected && chosen?.id !== undefined) {
      void sendBrowserCommand({
        cmd: "activate",
        clientId: chosen.clientId,
        tabId: chosen.id,
        windowId: chosen.windowId,
      });
    }
    this.render();
  }

  public render(): void {
    const browsers = [...new Set(this.tabs.map((t) => t.browser).filter((b): b is string => Boolean(b)))];
    const multiBrowser = browsers.length > 1;
    const visibleEntries = this.tabs.map((t, i) => ({ t, i }));

    this.hdrEl.textContent = `${this.browserLabel} · ${visibleEntries.length} tab${this.browserConnected ? " · ●" : ""}`;
    this.stripEl.innerHTML =
      visibleEntries
        .map(({ t, i }) => {
          const mk = t.previewDataUrl
            ? `<div class="mk" style="--c:${t.color}"><img class="mk-img" src="${t.previewDataUrl}" alt="" /></div>`
            : `<div class="mk" style="--c:${t.color}"><i></i><i></i><i></i></div>`;
          const fav = t.favIconUrl
            ? `<img class="tb-fav" src="${esc(t.favIconUrl)}" alt="" onerror="this.style.display='none'" />`
            : "<s></s>";
          const brTag =
            multiBrowser && t.browser
              ? `<span class="tb-br" title="${esc(t.browser)}">${esc(
                  t.browser.startsWith("Cốc")
                    ? "CC"
                    : t.browser.slice(0, 2)
                )}</span>`
              : "";
          return `<div class="tb${i === this.activeIndex ? " on" : ""}" data-i="${i}" draggable="true">${mk}<div class="tt" style="--c:${t.color}">${fav}${brTag}<em>${esc(t.title)}</em><u data-x="${i}" title="Đóng tab">×</u></div></div>`;
        })
        .join("") || '<span class="th">Không tìm thấy tab phù hợp</span>';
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
      void sendBrowserCommand({
        cmd: "capture",
        clientId: t.clientId,
        tabId: t.id,
        windowId: t.windowId,
      });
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
      window.clearTimeout(this.previewTimer);
      if (t) {
        // 220ms dwell delay prevents preview window churn while smoothly scrolling the tab list
        this.previewTimer = window.setTimeout(() => this.triggerPreview(t), 220);
      }
    });

    this.stripEl.addEventListener("mouseleave", () => {
      window.clearTimeout(this.previewTimer);
      void hideTabPreview();
    });

    this.stripEl.addEventListener(
      "wheel",
      (e) => {
        window.clearTimeout(this.previewTimer);
        void hideTabPreview();
        // Shift+Wheel cycles browser tabs with 140ms throttle; normal wheel scrolls smoothly without stutter!
        if (e.shiftKey && this.tabs.length > 1) {
          e.preventDefault();
          const now = Date.now();
          if (now - this.lastCycleAt > 140) {
            this.lastCycleAt = now;
            this.cycleTab(e.deltaY > 0 ? 1 : -1);
          }
          return;
        }
        if (this.stripEl.scrollWidth > this.stripEl.clientWidth + 2) {
          e.preventDefault();
          this.stripEl.scrollLeft += e.deltaY + e.deltaX;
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
          void sendBrowserCommand({
            cmd: "close",
            clientId: removed.clientId,
            tabId: removed.id,
          });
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
        void sendBrowserCommand({
          cmd: "activate",
          clientId: chosen.clientId,
          tabId: chosen.id,
          windowId: chosen.windowId,
        });
        const bl = (chosen.browser || this.browserLabel).toLowerCase();
        const browserApp = this.getRealApps().find(
          (a) =>
            a.running &&
            (a.name.toLowerCase().includes(bl) ||
              (bl.includes("cốc") && a.path.toLowerCase().includes("browser.exe")) ||
              (bl.includes("edge") && a.path.toLowerCase().includes("msedge.exe")) ||
              (bl.includes("brave") && a.path.toLowerCase().includes("brave.exe")) ||
              (bl.includes("chrome") && a.path.toLowerCase().includes("chrome.exe")))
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
