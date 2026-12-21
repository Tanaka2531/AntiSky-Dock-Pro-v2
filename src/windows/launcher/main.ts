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
const modeBtn = document.querySelector<HTMLButtonElement>("#ln-mode-btn");

let launcherMode: "search" | "ai" = "search";
interface ChatMsg {
  role: "user" | "model";
  text: string;
}
let chatHistory: ChatMsg[] = [];
let chatSending = false;
let chatError = "";

function updateModeUi(): void {
  if (modeBtn) {
    modeBtn.textContent = launcherMode === "ai" ? "🤖 Chat AI" : "🔍 Tìm";
    modeBtn.style.background = launcherMode === "ai" ? "rgba(79,192,255,0.28)" : "rgba(255,255,255,0.08)";
    modeBtn.style.borderColor = launcherMode === "ai" ? "rgba(79,192,255,0.75)" : "rgba(255,255,255,0.2)";
  }
  inp.placeholder =
    launcherMode === "ai"
      ? `Hỏi Gemini (${geminiModel}) bằng tiếng Việt rồi bấm Enter…`
      : "Tìm app, tab, dịch văn bản, tính toán (25*4)… (Tab để Chat AI)";
  renderList();
}

modeBtn?.addEventListener("click", () => {
  launcherMode = launcherMode === "search" ? "ai" : "search";
  aiPanel = null;
  updateModeUi();
  inp.focus();
});

async function sendAiChatTurn(userText: string): Promise<void> {
  const prompt = userText.trim();
  if (!prompt || chatSending) return;
  if (!geminiApiKey) {
    chatError = "Chưa có Gemini API Key. Vào Cài đặt → Game & Hệ thống → Gemini AI để dán key.";
    renderList();
    return;
  }
  inp.value = "";
  chatError = "";
  chatHistory.push({ role: "user", text: prompt });
  chatSending = true;
  renderList();
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
    const contents = chatHistory.slice(-10).map((m) => ({
      role: m.role,
      parts: [{ text: m.text }],
    }));
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: geminiSystemPrompt }] },
        contents,
        generationConfig: { temperature: 0.5, maxOutputTokens: 1024 },
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
    const reply: string =
      data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || "").join("")?.trim() ||
      "(Không có phản hồi)";
    chatHistory.push({ role: "model", text: reply });
  } catch (err) {
    chatError = `Lỗi Gemini (${geminiModel}): ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    chatSending = false;
    renderList();
    listEl.scrollTop = listEl.scrollHeight;
  }
}

let installed: InstalledAppEntry[] = [];
let tabs: TabItem[] = [];
let clips: ClipItem[] = [];
let shortcuts: ShortcutItem[] = [];
let results: ResultItem[] = [];
let selIdx = 0;
let openedAt = 0;
let blurTimer = 0;
let geminiApiKey = "";
let geminiModel = "gemini-2.5-flash";
let geminiSystemPrompt =
  "Bạn là trợ lý AI trong antiSky Dock. LUÔN trả lời bằng tiếng Việt tự nhiên, ngắn gọn, súc tích và đi thẳng vào trọng tâm.";
let aiPanel: { title: string; badge: string; loading: boolean; text: string; error?: string } | null = null;

async function askGemini(prompt: string, customSystem?: string, title = "🤖 Gemini AI"): Promise<void> {
  if (!geminiApiKey) {
    aiPanel = {
      title,
      badge: "Chưa có API Key",
      loading: false,
      text: "",
      error: "Bạn chưa nhập Gemini API Key. Vào Cài đặt → Game & Hệ thống → Gemini AI để dán key miễn phí từ Google AI Studio.",
    };
    renderList();
    return;
  }
  aiPanel = { title, badge: geminiModel, loading: true, text: "Đang suy nghĩ…" };
  renderList();
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
    const body = {
      system_instruction: { parts: [{ text: customSystem || geminiSystemPrompt }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.5, maxOutputTokens: 1024 },
    };
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.message || `HTTP ${res.status}`);
    }
    const text: string =
      data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || "").join("")?.trim() ||
      "(Không có phản hồi)";
    aiPanel = { title, badge: geminiModel, loading: false, text };
  } catch (err) {
    aiPanel = {
      title,
      badge: "Lỗi",
      loading: false,
      text: "",
      error: `Không thể gọi Gemini: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  renderList();
}

async function runQuickTranslate(sourceText: string): Promise<void> {
  if (geminiApiKey) {
    await askGemini(
      sourceText,
      "Bạn là bộ dịch chuyên nghiệp. Nếu đầu vào là tiếng Anh hoặc ngôn ngữ khác, hãy dịch sang tiếng Việt tự nhiên. Nếu đầu vào là tiếng Việt, hãy dịch sang tiếng Anh tự nhiên. Chỉ trả về bản dịch ngắn gọn, không giải thích dài dòng.",
      "🌐 Dịch nhanh (Gemini)"
    );
    return;
  }
  aiPanel = { title: "🌐 Dịch nhanh", badge: "Auto → VI/EN", loading: true, text: "Đang dịch…" };
  renderList();
  try {
    const hasVi = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(sourceText);
    const tl = hasVi ? "en" : "vi";
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${tl}&dt=t&q=${encodeURIComponent(sourceText)}`;
    const res = await fetch(url);
    const data = await res.json();
    const translated = Array.isArray(data?.[0])
      ? data[0].map((seg: unknown[]) => String(seg?.[0] || "")).join("")
      : "";
    aiPanel = {
      title: `🌐 Dịch nhanh (${tl === "vi" ? "→ Tiếng Việt" : "→ English"})`,
      badge: "Translate",
      loading: false,
      text: translated || "(Không dịch được)",
    };
  } catch (err) {
    aiPanel = {
      title: "🌐 Dịch nhanh",
      badge: "Lỗi",
      loading: false,
      text: "",
      error: `Lỗi dịch: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  renderList();
}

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
  aiPanel = null;
  const q = inp.value.trim();
  const ql = q.toLowerCase();
  const out: ResultItem[] = [];

  // 0a. Gemini AI direct chat (`? <prompt>` or `ai <prompt>`)
  const aiMatch = q.match(/^(?:\?|ai\s+)(.+)$/i);
  if (aiMatch && aiMatch[1].trim()) {
    const prompt = aiMatch[1].trim();
    out.push({
      title: `Hỏi Gemini AI: "${prompt}"`,
      sub: geminiApiKey
        ? `Model: ${geminiModel} · Trả lời tiếng Việt ngay tại đây (Enter)`
        : "Chưa có API Key — Bấm Enter để xem hướng dẫn cài đặt",
      iconHtml: "🤖",
      badge: "Gemini AI ↵",
      run: () => {
        void askGemini(prompt);
      },
    });
  }

  // 0b. Quick Translate (`dịch ...` / `dich ...` / `tr ...`)
  const trMatch = q.match(/^(?:dịch|dich|tr)\s+(.+)$/i);
  if (trMatch && trMatch[1].trim()) {
    const txt = trMatch[1].trim();
    out.push({
      title: `Dịch nhanh: "${txt}"`,
      sub: geminiApiKey
        ? `Dịch tự động Anh ↔ Việt bằng ${geminiModel} (Enter)`
        : "Dịch tự động Anh ↔ Việt ngay trong Spotlight (Enter)",
      iconHtml: "🌐",
      badge: "Dịch ↵",
      run: () => {
        void runQuickTranslate(txt);
      },
    });
  }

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

let buildRaf = 0;
function scheduleBuildResults(): void {
  if (buildRaf) return;
  buildRaf = window.requestAnimationFrame(() => {
    buildRaf = 0;
    if (launcherMode === "search" && !aiPanel) buildResults();
  });
}

function renderList(): void {
  if (launcherMode === "ai") {
    const msgsHtml = chatHistory
      .map(
        (m, idx) =>
          `<div style="display:flex;flex-direction:column;align-items:${m.role === "user" ? "flex-end" : "flex-start"};gap:4px">` +
          `<div style="max-width:90%;padding:8px 12px;border-radius:12px;font-size:12.5px;line-height:1.5;white-space:pre-wrap;${
            m.role === "user"
              ? "background:rgba(79,192,255,0.22);border:1px solid rgba(79,192,255,0.45);color:#fff"
              : "background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.12);color:var(--sf)"
          }">${esc(m.text)}</div>` +
          (m.role === "model"
            ? `<button type="button" class="ln-bd" data-chat-cp="${idx}" style="cursor:pointer;border:0;font-size:10.5px;padding:2px 8px">📋 Copy</button>`
            : "") +
          `</div>`
      )
      .join("");
    listEl.innerHTML =
      `<div style="padding:10px 12px;display:flex;flex-direction:column;gap:10px">` +
      `<div style="display:flex;align-items:center;justify-content:space-between;font-size:11px;opacity:.75">` +
      `<span>🤖 Chế độ Chat trực tiếp · Model: <b>${esc(geminiModel)}</b></span>` +
      `<span style="display:flex;gap:6px">` +
      (chatHistory.length ? `<button type="button" class="ln-bd" data-chat-clr="1" style="cursor:pointer;border:0">🗑️ Xóa chat</button>` : "") +
      `<button type="button" class="ln-bd" data-ai-set="1" style="cursor:pointer;border:0">⚙️ Cài đặt AI</button>` +
      `</span></div>` +
      (msgsHtml || `<div class="em" style="padding:26px 12px;text-align:center">Nhập câu hỏi bất kỳ và nhấn <b>Enter</b> để chat với Gemini AI (tiếng Việt)…</div>`) +
      (chatSending ? `<div style="font-size:12px;opacity:.75;padding:4px 6px">⏳ Gemini đang trả lời…</div>` : "") +
      (chatError
        ? `<div style="font-size:12px;color:#fca5a5;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.3);padding:8px 10px;border-radius:10px">${esc(chatError)}</div>`
        : "") +
      `</div>`;
    return;
  }

  if (aiPanel) {
    listEl.innerHTML =
      `<div style="padding:12px 14px;display:flex;flex-direction:column;gap:10px">` +
      `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">` +
      `<b style="font-size:13px;color:var(--sf)">${esc(aiPanel.title)}</b>` +
      `<span class="ln-bd">${esc(aiPanel.badge)}</span>` +
      `</div>` +
      (aiPanel.error
        ? `<div style="font-size:12.5px;line-height:1.5;color:#fca5a5;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.28);padding:10px 12px;border-radius:10px">${esc(aiPanel.error)}</div>`
        : `<div style="font-size:13px;line-height:1.55;color:var(--sf);white-space:pre-wrap;max-height:230px;overflow:auto;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12)">${esc(aiPanel.text)}</div>`) +
      `<div style="display:flex;justify-content:flex-end;gap:8px">` +
      (!geminiApiKey && aiPanel.error
        ? `<button type="button" class="ln-bd" data-ai-set="1" style="cursor:pointer;padding:6px 12px;background:#4fc0ff;color:#fff;border:0">⚙️ Mở Cài đặt Gemini</button>`
        : "") +
      (!aiPanel.loading && aiPanel.text
        ? `<button type="button" class="ln-bd" data-ai-copy="1" style="cursor:pointer;padding:6px 12px;background:#22c55e;color:#fff;border:0">📋 Sao chép</button>`
        : "") +
      `<button type="button" class="ln-bd" data-ai-back="1" style="cursor:pointer;padding:6px 12px;border:0">← Quay lại</button>` +
      `</div></div>`;
    return;
  }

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
      .join("") || '<div class="em" style="padding:14px">Gõ tên app, ? hỏi Gemini AI, dịch ..., hoặc phép tính 25*4…</div>';
}

inp.addEventListener("input", () => {
  if (launcherMode === "ai") return;
  selIdx = 0;
  buildResults();
});

listEl.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  const cpBtn = target?.closest<HTMLElement>("[data-chat-cp]");
  if (cpBtn) {
    const msg = chatHistory[Number(cpBtn.dataset.chatCp)];
    if (msg?.text) {
      void setClipboardText(msg.text);
      navigator.clipboard?.writeText(msg.text).catch(() => {});
      void safeEmit("island:alert", {
        id: `chcp_${Date.now()}`,
        title: "📋 Đã sao chép câu trả lời AI",
        body: msg.text.slice(0, 60),
        urgency: "info",
      });
    }
    return;
  }
  if (target?.closest("[data-chat-clr]")) {
    chatHistory = [];
    chatError = "";
    renderList();
    inp.focus();
    return;
  }
  if (target?.closest("[data-ai-copy]")) {
    if (aiPanel?.text) {
      void setClipboardText(aiPanel.text);
      navigator.clipboard?.writeText(aiPanel.text).catch(() => {});
      void safeEmit("island:alert", {
        id: `aicp_${Date.now()}`,
        title: "📋 Đã sao chép câu trả lời",
        body: aiPanel.text.slice(0, 60),
        urgency: "info",
      });
      closeLauncher();
    }
    return;
  }
  if (target?.closest("[data-ai-set]")) {
    closeLauncher();
    void toggleSettingsWindow(true);
    return;
  }
  if (target?.closest("[data-ai-back]")) {
    aiPanel = null;
    renderList();
    inp.focus();
    return;
  }
  const btn = target?.closest<HTMLElement>("[data-i]");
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
    if (e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      launcherMode = launcherMode === "search" ? "ai" : "search";
      aiPanel = null;
      updateModeUi();
      inp.focus();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeLauncher();
      return;
    }
    if (launcherMode === "ai") {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        void sendAiChatTurn(inp.value);
      }
      return;
    }
    if (e.key === "ArrowDown") {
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
  // Never auto-dismiss while chatting with AI or right after opening
  if (launcherMode === "ai" || aiPanel || chatSending || Date.now() - openedAt < 800) return;
  blurTimer = window.setTimeout(() => {
    if (!document.hasFocus() && launcherMode === "search" && !aiPanel && Date.now() - openedAt >= 800) {
      closeLauncher();
    }
  }, 240);
});

void safeListen("launcher:focus", () => {
  if (document.activeElement !== inp) {
    inp.focus();
  }
});

void safeListen("window:switched", () => {
  if (launcherMode === "ai" || aiPanel || chatSending) return;
  if (Date.now() - openedAt >= 800) {
    closeLauncher();
  }
});

void safeListen<DockSettings>("settings:sync", (s) => {
  applyThemeTokens(s);
  geminiApiKey = (s.geminiApiKey || "").trim();
  geminiModel = s.geminiModel || "gemini-2.5-flash";
  if (s.geminiSystemPrompt?.trim()) {
    geminiSystemPrompt = s.geminiSystemPrompt.trim();
  }
  if (launcherMode === "ai") updateModeUi();
});
void safeListen<TabItem[]>("tabs:sync", (list) => {
  if (Array.isArray(list)) {
    tabs = list;
    if (launcherMode === "search" && !aiPanel) scheduleBuildResults();
  }
});
void safeListen<ClipItem[]>("clips:sync", (list) => {
  if (Array.isArray(list)) {
    clips = list;
    if (launcherMode === "search" && !aiPanel) scheduleBuildResults();
  }
});
void safeListen<{ tabs?: TabItem[] }>("browser:tabs", (p) => {
  if (Array.isArray(p.tabs) && !tabs.length) {
    tabs = p.tabs;
    if (launcherMode === "search" && !aiPanel) scheduleBuildResults();
  }
});
void safeListen<ShortcutItem[]>("shortcuts:sync", (list) => {
  shortcuts = list;
  if (launcherMode === "search" && !aiPanel) scheduleBuildResults();
});

void safeListen("launcher:opened", () => {
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  if (launcherMode === "search") {
    inp.value = "";
    selIdx = 0;
    if (!installed.length) {
      void listInstalledApps().then((list) => {
        if (list) {
          installed = list;
          if (launcherMode === "search" && !aiPanel) scheduleBuildResults();
        }
      });
    }
    scheduleBuildResults();
  } else {
    updateModeUi();
  }
  inp.focus();
});

void safeEmit("settings:request");
buildResults();
