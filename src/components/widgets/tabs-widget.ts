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
  private filterBrowser = "all";
  private searchQuery = "";
  private searchOpen = false;
  private hdrEl: HTMLElement;
  private filtersEl: HTMLElement;
  private searchInp: HTMLInputElement;
  private stripEl: HTMLElement;

  constructor(
    private readonly store: AppStore,
    private readonly getRealApps: () => DockAppEntry[],
    private readonly onTabActivated: () => void,
    private readonly onTabsChanged: () => void
  ) {
    this.el = createWidgetCard("tabs", "w-tabs");
    this.el.innerHTML =
      `<div class="tabs-top">` +
      `<div class="th">Chrome</div>` +
      `<div class="tabs-tools">` +
      `<div class="tb-filters"></div>` +
      `<input class="tb-q" type="text" placeholder="Tìm tab…" hidden />` +
      `<button class="tb-sbtn" type="button" title="Tìm nhanh tab">🔍</button>` +
      `</div>` +
      `</div>` +
      `<div class="strip"></div>`;
    this.hdrEl = this.el.querySelector(".th")!;
    this.filtersEl = this.el.querySelector(".tb-filters")!;
    this.searchInp = this.el.querySelector(".tb-q")!;
    this.stripEl = this.el.querySelector(".strip")!;

    this.el.querySelector(".tb-sbtn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.searchOpen = !this.searchOpen;
      this.searchInp.hidden = !this.searchOpen;
      if (this.searchOpen) {
        this.searchInp.focus();
      } else {
        this.searchQuery = "";
        this.searchInp.value = "";
        this.render();
      }
    });

    this.searchInp.addEventListener("input", () => {
      this.searchQuery = this.searchInp.value.trim().toLowerCase();
      this.render();
    });

    this.searchInp.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        this.searchOpen = false;
        this.searchQuery = "";
        this.searchInp.value = "";
        this.searchInp.hidden = true;
        this.render();
      }
    });

    this.filtersEl.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-bf]");
      if (!btn?.dataset.bf) return;
      this.filterBrowser = btn.dataset.bf;
      this.render();
    });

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
    if (this.filterBrowser !== "all" && !browsers.includes(this.filterBrowser)) {
      this.filterBrowser = "all";
    }

    const multiBrowser = browsers.length > 1;
    if (multiBrowser) {
      this.filtersEl.innerHTML =
        `<button class="tb-f${this.filterBrowser === "all" ? " on" : ""}" data-bf="all">Tất cả</button>` +
        browsers
          .map(
            (b) =>
              `<button class="tb-f${this.filterBrowser === b ? " on" : ""}" data-bf="${esc(b)}">${esc(b)}</button>`
          )
          .join("");
    } else {
      this.filtersEl.innerHTML = "";
    }

    const visibleEntries = this.tabs
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => {
        if (this.filterBrowser !== "all" && t.browser !== this.filterBrowser) return false;
        if (
          this.searchQuery &&
          !t.title.toLowerCase().includes(this.searchQuery) &&
          !t.url.toLowerCase().includes(this.searchQuery)
        ) {
          return false;
        }
        return true;
      });

    this.hdrEl.textContent = `${this.browserLabel} · ${visibleEntries.length}${visibleEntries.length !== this.tabs.length ? `/${this.tabs.length}` : ""} tab${this.browserConnected ? " · ●" : ""}`;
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
