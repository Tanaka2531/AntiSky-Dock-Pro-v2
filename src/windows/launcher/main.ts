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
  focusWindowInput,
  listInstalledApps,
  openTaskManager,
  openTrayOverflow,
  openWifiSettings,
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
let openedAt = 0;
let blurTimer = 0;

function closeLauncher(): void {
  window.clearTimeout(blurTimer);
  void toggleLauncherWindow(false);
}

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
  {
    keywords: "sleep ngu standby nghi",
    title: "Đưa máy vào chế độ Ngủ (Sleep)",
    sub: "Tạm nghỉ tiết kiệm điện năng",
    icon: "🌙",
    run: () => {
      void executeMacro("app", "rundll32.exe powrprof.dll,SetSuspendState 0,1,0");
      void toggleLauncherWindow(false);
    },
  },
  {
    keywords: "restart khoi dong lai reboot",
    title: "Khởi động lại Windows (Restart)",
    sub: "Khởi động lại máy tính sau 3 giây",
    icon: "🔄",
    run: () => {
      void executeMacro("app", "shutdown /r /t 3");
      void toggleLauncherWindow(false);
    },
  },
  {
    keywords: "shutdown tat may power off",
    title: "Tắt máy tính (Shutdown)",
    sub: "Tắt nguồn Windows sau 3 giây",
    icon: "⏻",
    run: () => {
      void executeMacro("app", "shutdown /s /t 3");
      void toggleLauncherWindow(false);
    },
  },
  {
    keywords: "recycle trash don thung rac empty clean",
    title: "Dọn sạch Thùng rác (Empty Recycle Bin)",
    sub: "Xóa vĩnh viễn các tệp trong Recycle Bin",
    icon: "🗑️",
    run: () => {
      void executeMacro(
        "app",
        'powershell.exe -NoProfile -WindowStyle Hidden -Command "Clear-RecycleBin -Force -ErrorAction SilentlyContinue"'
      );
      void toggleLauncherWindow(false);
    },
  },
  {
    keywords: "wifi mang network internet",
    title: "Mở cài đặt Wi-Fi & Mạng",
    sub: "Mở Windows Network Settings",
    icon: "📶",
    run: () => {
      void openWifiSettings();
      void toggleLauncherWindow(false);
    },
  },
];

function tryCalc(raw: string): { rawVal: string; formatted: string } | null {
  const cleaned = raw.trim().replace(/,/g, "").replace(/(\d+(?:\.\d+)?)%/g, "($1/100)");
  if (!/^[\d\s+\-*/().]+$/.test(cleaned) || !/[+\-*/]/.test(cleaned)) return null;
  try {
    const val = Function(`"use strict"; return (${cleaned})`)();
    if (typeof val === "number" && Number.isFinite(val)) {
      const rounded = Math.round(val * 10000) / 10000;
      return {
        rawVal: String(rounded),
        formatted: rounded.toLocaleString("en-US", { maximumFractionDigits: 4 }),
      };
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

  // 1. Inline calculator (supports %, commas & instant clipboard copy)
  if (q) {
    const calc = tryCalc(q);
    if (calc !== null) {
      out.push({
        title: `= ${calc.formatted}`,
        sub: `Bấm Enter để sao chép kết quả (${q})`,
        iconHtml: "🧮",
        badge: "Tính nhanh ↵",
        run: () => {
          void setClipboardText(calc.rawVal);
          navigator.clipboard?.writeText(calc.rawVal).catch(() => {});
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
          `<span class="ln-bd">${esc(r.badge)}${i === selIdx ? " · ↵" : ""}</span>` +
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

inp.addEventListener("click", () => {
  if (!document.hasFocus()) {
    void focusWindowInput("launcher").then(() => inp.focus());
  } else if (document.activeElement !== inp) {
    inp.focus();
  }
});

document.addEventListener(
  "keydown",
  (e) => {
    // Prevent Alt release/press from triggering WebView2 hidden menu-bar focus hijack!
    if (e.key === "Alt") {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape") {
      closeLauncher();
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
    } else if (
      document.activeElement !== inp &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      (e.key.length === 1 || e.key === "Backspace")
    ) {
      inp.focus();
    }
  },
  true
);

document.addEventListener(
  "keyup",
  (e) => {
    if (e.key === "Alt") {
      e.preventDefault();
      if (document.activeElement !== inp) {
        inp.focus();
      }
    }
  },
  true
);

function focusSearchInput(): void {
  if (document.hasFocus()) {
    inp.focus();
    inp.select();
  } else {
    void focusWindowInput("launcher").then(() => {
      inp.focus();
      inp.select();
    });
  }
}

window.addEventListener("focus", () => {
  window.clearTimeout(blurTimer);
  if (document.activeElement !== inp) {
    inp.focus();
  }
});

window.addEventListener("blur", () => {
  window.clearTimeout(blurTimer);
  // Ignore transient activation race while opening via Alt+Space or button click
  if (Date.now() - openedAt < 520) return;
  blurTimer = window.setTimeout(() => {
    if (!document.hasFocus() && Date.now() - openedAt >= 520) {
      closeLauncher();
    }
  }, 180);
});

void safeListen("window:switched", () => {
  if (Date.now() - openedAt >= 350) {
    closeLauncher();
  }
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
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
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
  inp.focus();
  window.setTimeout(() => focusSearchInput(), 70);
  window.setTimeout(() => {
    if (document.activeElement !== inp) focusSearchInput();
  }, 190);
});

void safeEmit("settings:request");
buildResults();
