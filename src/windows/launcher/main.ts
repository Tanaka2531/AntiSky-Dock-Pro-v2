import "../../styles/tokens.css";
import "../../styles/popups.css";

import {
  applyThemeTokens,
  esc,
  type ClipItem,
  type DockSettings,
  type InstalledAppEntry,
  type ShortcutItem,
  type TabItem,
} from "../../core/state";
import {
  activateApp,
  executeMacro,
  listInstalledApps,
  openTaskManager,
  openTrayOverflow,
  safeEmit,
  safeListen,
  sendBrowserCommand,
  setClipboardText,
  toggleLauncherWindow,
  toggleSettingsWindow,
} from "../../core/tauri-bridge";

interface ResultItem {
  title: string;
  sub: string;
  iconHtml: string;
  badge: string;
  run: () => void;
}

const inp = document.querySelector<HTMLInputElement>("#ln-q")!;
const listEl = document.querySelector<HTMLElement>("#ln-list")!;

let installed: InstalledAppEntry[] = [];
let tabs: TabItem[] = [];
let clips: ClipItem[] = [];
let shortcuts: ShortcutItem[] = [];
let results: ResultItem[] = [];
let selIdx = 0;

const QUICK_COMMANDS: Array<{ keywords: string; title: string; sub: string; icon: string; run: () => void }> = [
  {
    keywords: "settings cai dat cấu hình",
    title: "Mở Cài đặt antiSky Dock",
    sub: "Giao diện, vị trí, thành phần, cập nhật GitHub",
    icon: "⚙️",
    run: () => {
      void toggleLauncherWindow(false);
      void toggleSettingsWindow(true);
    },
  },
  {
    keywords: "taskmgr task manager quan ly tac vu cpu ram",
    title: "Mở Task Manager",
    sub: "Quản lý tiến trình & hiệu năng Windows",
    icon: "📈",
    run: () => {
      void openTaskManager();
      void toggleLauncherWindow(false);
    },
  },
  {
    keywords: "tray khay nen system tray overflow",
    title: "Mở Khay ứng dụng chạy nền (System Tray)",
    sub: "Hiện các icon chạy nền Windows",
    icon: "🔼",
    run: () => {
      void toggleLauncherWindow(false);
      void openTrayOverflow();
    },
  },
  {
    keywords: "edit sua bo cuc layout",
    title: "Bật / Tắt Sửa bố cục Dock",
    sub: "Kéo thả lưới 2D & thêm/bớt Component",
    icon: "✎",
    run: () => {
      void safeEmit("layout:edit");
      void toggleLauncherWindow(false);
    },
  },
  {
    keywords: "lock khoa man hinh win+l",
    title: "Khóa màn hình Windows",
    sub: "Chạy lệnh khóa phiên làm việc ngay",
    icon: "🔒",
    run: () => {
      void executeMacro("app", "rundll32.exe user32.dll,LockWorkStation");
      void toggleLauncherWindow(false);
    },
  },
];

function tryCalc(raw: string): string | null {
  const cleaned = raw.trim();
  if (!/^[\d\s+\-*/().%]+$/.test(cleaned) || !/[+\-*/%]/.test(cleaned)) return null;
  try {
    const val = Function(`"use strict"; return (${cleaned})`)();
    if (typeof val === "number" && Number.isFinite(val)) {
      return String(Math.round(val * 10000) / 10000);
    }
  } catch {
    return null;
  }
  return null;
}

function buildResults(): void {
  const q = inp.value.trim();
  const ql = q.toLowerCase();
  const out: ResultItem[] = [];

  // 1. Inline calculator
  if (q) {
    const calc = tryCalc(q);
    if (calc !== null) {
      out.push({
        title: `= ${calc}`,
        sub: `Bấm Enter để sao chép kết quả (${q})`,
        iconHtml: "🧮",
        badge: "Tính nhanh",
        run: () => {
          navigator.clipboard?.writeText(calc).catch(() => {});
          void toggleLauncherWindow(false);
        },
      });
    }
  }

  // 2. Direct URL
  if (/^(https?:\/\/|localhost[:/]|[\w-]+\.(com|vn|net|org|io|dev|ai)\b)/i.test(q)) {
    const url = /^https?:\/\//i.test(q) ? q : `https://${q}`;
    out.push({
      title: `Mở ${url}`,
      sub: "Mở trực tiếp bằng trình duyệt mặc định",
      iconHtml: "🌐",
      badge: "URL",
      run: () => {
        void executeMacro("url", url);
        void toggleLauncherWindow(false);
      },
    });
  }

  // 3. Open browser tabs (all windows & all browsers!)
  tabs
    .filter(
      (t) =>
        !ql ||
        t.title.toLowerCase().includes(ql) ||
        t.url.toLowerCase().includes(ql) ||
        (t.browser || "").toLowerCase().includes(ql)
    )
    .slice(0, ql ? 8 : 3)
    .forEach((t) => {
      out.push({
        title: t.title,
        sub: t.url,
        iconHtml: t.favIconUrl ? `<img src="${esc(t.favIconUrl)}" alt="" />` : "🌐",
        badge: t.browser || "Tab",
        run: () => {
          if (t.id !== undefined) {
            void sendBrowserCommand({
              cmd: "activate",
              clientId: t.clientId,
              tabId: t.id,
              windowId: t.windowId,
            });
          }
          void toggleLauncherWindow(false);
        },
      });
    });

  // 3b. Quick system commands
  if (ql) {
    QUICK_COMMANDS.filter(
      (c) => c.keywords.includes(ql) || c.title.toLowerCase().includes(ql)
    ).forEach((c) => {
      out.push({
        title: c.title,
        sub: c.sub,
        iconHtml: c.icon,
        badge: "Lệnh",
        run: c.run,
      });
    });
  }

  // 3c. Clipboard history
  if (ql) {
    clips
      .filter((c) => c.t.toLowerCase().includes(ql))
      .slice(0, 4)
      .forEach((c) => {
        out.push({
          title: c.t.slice(0, 72),
          sub: "Bấm Enter để chép lại vào Clipboard",
          iconHtml: c.pin ? "📌" : "📋",
          badge: "Clipboard",
          run: () => {
            void setClipboardText(c.t);
            navigator.clipboard?.writeText(c.t).catch(() => {});
            void toggleLauncherWindow(false);
          },
        });
      });
  }

  // 4. User Macros
  shortcuts
    .filter((s) => s.macroType && s.macroValue && (!ql || s.label.toLowerCase().includes(ql)))
    .slice(0, 5)
    .forEach((s) => {
      out.push({
        title: s.label,
        sub: `${s.macroType}: ${s.macroValue}`,
        iconHtml: "⚡",
        badge: "Macro",
        run: () => {
          void executeMacro(s.macroType!, s.macroValue!);
          void toggleLauncherWindow(false);
        },
      });
    });

  // 5. Installed Start Menu apps
  installed
    .filter((a) => !ql || a.name.toLowerCase().includes(ql))
    .slice(0, ql ? 10 : 6)
    .forEach((a) => {
      out.push({
        title: a.name,
        sub: a.path,
        iconHtml: a.iconDataUrl ? `<img src="${a.iconDataUrl}" alt="" />` : "📦",
        badge: "App",
        run: () => {
          void activateApp(null, a.path);
          void toggleLauncherWindow(false);
        },
      });
    });

  // 6. Web search fallback
  if (q) {
    out.push({
      title: `Tìm Google: "${q}"`,
      sub: "Mở tìm kiếm trên trình duyệt",
      iconHtml: "🔍",
      badge: "Web",
      run: () => {
        void executeMacro("url", `https://www.google.com/search?q=${encodeURIComponent(q)}`);
        void toggleLauncherWindow(false);
      },
    });
  }

  results = out;
  selIdx = Math.min(selIdx, Math.max(0, results.length - 1));
  renderList();
}

function renderList(): void {
  listEl.innerHTML =
    results
      .map(
        (r, i) =>
          `<button class="ln-item${i === selIdx ? " on" : ""}" data-i="${i}">` +
          `<div class="ln-ico">${r.iconHtml}</div>` +
          `<div class="ln-txt"><b>${esc(r.title)}</b><span>${esc(r.sub)}</span></div>` +
          `<span class="ln-bd">${esc(r.badge)}</span>` +
          `</button>`
      )
      .join("") || '<div class="em" style="padding:14px">Nhập từ khóa để tìm ứng dụng, tab hoặc macro…</div>';
}

inp.addEventListener("input", () => {
  selIdx = 0;
  buildResults();
});

listEl.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-i]");
  if (!btn) return;
  results[Number(btn.dataset.i)]?.run();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    void toggleLauncherWindow(false);
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    if (results.length) {
      selIdx = (selIdx + 1) % results.length;
      renderList();
      listEl.querySelector(".ln-item.on")?.scrollIntoView({ block: "nearest" });
    }
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    if (results.length) {
      selIdx = (selIdx - 1 + results.length) % results.length;
      renderList();
      listEl.querySelector(".ln-item.on")?.scrollIntoView({ block: "nearest" });
    }
  } else if (e.key === "Enter") {
    e.preventDefault();
    results[selIdx]?.run();
  }
});

window.addEventListener("blur", () => {
  void toggleLauncherWindow(false);
});

void safeListen<DockSettings>("settings:sync", (s) => applyThemeTokens(s));
void safeListen<TabItem[]>("tabs:sync", (list) => {
  if (Array.isArray(list)) {
    tabs = list;
    buildResults();
  }
});
void safeListen<ClipItem[]>("clips:sync", (list) => {
  if (Array.isArray(list)) {
    clips = list;
    buildResults();
  }
});
void safeListen<{ tabs?: TabItem[] }>("browser:tabs", (p) => {
  if (Array.isArray(p.tabs) && !tabs.length) {
    tabs = p.tabs;
    buildResults();
  }
});
void safeListen<ShortcutItem[]>("shortcuts:sync", (list) => {
  shortcuts = list;
  buildResults();
});

void safeListen("launcher:opened", () => {
  inp.value = "";
  selIdx = 0;
  if (!installed.length) {
    void listInstalledApps().then((list) => {
      if (list) {
        installed = list;
        buildResults();
      }
    });
  }
  buildResults();
  setTimeout(() => inp.focus(), 20);
});

void safeEmit("settings:request");
buildResults();
