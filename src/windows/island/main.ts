import "../../styles/tokens.css";
import "../../styles/island.css";

import {
  applyThemeTokens,
  DEFAULT_SETTINGS,
  esc,
  pad,
  type DockSettings,
  type MediaState,
  type TabItem,
} from "../../core/state";
import {
  executeMacro,
  getMediaState,
  mediaControl,
  safeEmit,
  safeListen,
  setDynamicIsland,
} from "../../core/tauri-bridge";

interface IslandAlert {
  id: string;
  title: string;
  body: string;
  urgency?: "info" | "warn" | "urgent";
  actionLabel?: string | null;
  actionUrl?: string | null;
  durationSec?: number;
}

const ICONS = {
  p: '<svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>',
  n: '<svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
};

// 8 lively animated cute SVG expressions that continuously cycle
const FACES: Array<{ name: string; svg: string }> = [
  {
    name: "Vui vẻ",
    svg: `<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="var(--acc)" opacity=".2"/><circle cx="18" cy="18" r="14" fill="none" stroke="var(--acc)" stroke-width="2"/><path d="M11 16q2-3 4 0M21 16q2-3 4 0" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/><circle cx="10.5" cy="20" r="2" fill="#ff9aa2" opacity=".75"/><circle cx="25.5" cy="20" r="2" fill="#ff9aa2" opacity=".75"/><path d="M14 21.5q4 4 8 0" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>`,
  },
  {
    name: "Nháy mắt",
    svg: `<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="#ffb454" opacity=".2"/><circle cx="18" cy="18" r="14" fill="none" stroke="#ffb454" stroke-width="2"/><circle cx="13" cy="15.5" r="2.1" fill="#fff"/><path d="M20.5 15.5q2.5-2.6 4.5 0" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/><path d="M14 22q4 3.5 8 0" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>`,
  },
  {
    name: "Mèo dễ thương",
    svg: `<svg viewBox="0 0 36 36"><path d="M8 15L10 6l6 5M28 15L26 6l-6 5" fill="none" stroke="#cba6f7" stroke-width="2" stroke-linejoin="round"/><circle cx="18" cy="19" r="12.5" fill="#cba6f7" opacity=".2"/><circle cx="18" cy="19" r="12" fill="none" stroke="#cba6f7" stroke-width="2"/><circle cx="13.5" cy="17.5" r="1.8" fill="#fff"/><circle cx="22.5" cy="17.5" r="1.8" fill="#fff"/><path d="M14.5 22q1.8 2 3.5 0q1.7 2 3.5 0" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/></svg>`,
  },
  {
    name: "Mắt sao lấp lánh",
    svg: `<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="#6ee7f5" opacity=".2"/><circle cx="18" cy="18" r="14" fill="none" stroke="#6ee7f5" stroke-width="2"/><path d="M13 12.5l1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1zM23 12.5l1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1z" fill="#fff"/><path d="M14 23q4 3 8 0" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round"/></svg>`,
  },
  {
    name: "Chill nhạc",
    svg: `<svg viewBox="0 0 36 36"><path d="M7 19a11 11 0 0 1 22 0" fill="none" stroke="var(--acc)" stroke-width="2.4" stroke-linecap="round"/><rect x="5" y="16" width="4.5" height="9" rx="2.2" fill="var(--acc)"/><rect x="26.5" y="16" width="4.5" height="9" rx="2.2" fill="var(--acc)"/><circle cx="14" cy="19" r="1.8" fill="#fff"/><circle cx="22" cy="19" r="1.8" fill="#fff"/><path d="M15 24q3 2.5 6 0" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>`,
  },
  {
    name: "Tim bay",
    svg: `<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="#ff7eb6" opacity=".22"/><circle cx="18" cy="18" r="14" fill="none" stroke="#ff7eb6" stroke-width="2"/><path d="M13 17.5c-2.2-1.8-2.2-4.2 0-4.2 1 0 1.6.7 1.6.7s.6-.7 1.6-.7c2.2 0 2.2 2.4 0 4.2l-1.6 1.5z" fill="#ff9aa2" transform="translate(-1.6 0)"/><path d="M23 17.5c-2.2-1.8-2.2-4.2 0-4.2 1 0 1.6.7 1.6.7s.6-.7 1.6-.7c2.2 0 2.2 2.4 0 4.2l-1.6 1.5z" fill="#ff9aa2" transform="translate(-1.6 0)"/><path d="M14.5 22.5q3.5 3.2 7 0" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round"/></svg>`,
  },
  {
    name: "Hớn hở",
    svg: `<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="#5ce1e6" opacity=".2"/><circle cx="18" cy="18" r="14" fill="none" stroke="#5ce1e6" stroke-width="2"/><circle cx="13" cy="15" r="2" fill="#fff"/><circle cx="23" cy="15" r="2" fill="#fff"/><path d="M13 20.5q5 6.5 10 0Z" fill="#fff"/></svg>`,
  },
  {
    name: "Thư giãn",
    svg: `<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="#a78bfa" opacity=".2"/><circle cx="18" cy="18" r="14" fill="none" stroke="#a78bfa" stroke-width="2"/><path d="M10.5 17h5M20.5 17h5" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/><path d="M15 22.5q3 2.2 6 0" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/><text x="24" y="12" fill="#a78bfa" font-size="8" font-weight="700">z</text></svg>`,
  },
];

function extractYtId(url: string): string | null {
  return (url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/) || [])[1] ?? null;
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

const wrap = document.querySelector<HTMLElement>("#isl-wrap")!;
const pill = document.querySelector<HTMLElement>("#isl-pill")!;

let settings: DockSettings = { ...DEFAULT_SETTINGS };
let media: MediaState | null = null;
let tabs: TabItem[] = [];
let expanded = false;
let isHovered = false;
let faceIdx = 0;
let faceJustChanged = false;
let leaveTimer = 0;
let autoHideTimer = 0;
let alertDismissTimer = 0;
let activeAlert: IslandAlert | null = null;

function isIslandHiddenWhenIdle(): boolean {
  return Boolean(settings.dynamicIslandAutoHide || settings.dynamicIslandReportsOnly);
}

function scheduleAutoHide(ms: number): void {
  window.clearTimeout(autoHideTimer);
  if (!settings.dynamicIsland || !isIslandHiddenWhenIdle()) return;
  autoHideTimer = window.setTimeout(() => {
    if (isHovered) {
      scheduleAutoHide(2500);
      return;
    }
    expanded = false;
    activeAlert = null;
    void setDynamicIsland(true, false, false);
    render();
  }, ms);
}

let alertExpandTimer = 0;
let alertCloseTimer = 0;

function showTransientAlert(alert: IslandAlert): void {
  activeAlert = alert;
  window.clearTimeout(leaveTimer);
  window.clearTimeout(alertDismissTimer);
  window.clearTimeout(alertExpandTimer);
  window.clearTimeout(alertCloseTimer);
  pill.classList.remove("closing");

  // Stage 1 (iPhone-style): slide down as compact pill first
  expanded = false;
  pill.classList.add("isl-out");
  void setDynamicIsland(true, false, true);
  render();
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      pill.classList.remove("isl-out");
    });
  });

  // Stage 2: after compact pill is clearly visible (500ms), smoothly morph/expand into full alert card
  alertExpandTimer = window.setTimeout(() => {
    if (!activeAlert || activeAlert.id !== alert.id) return;
    expanded = true;
    render();
  }, 500);

  // Stage 3: smoothly morph/shrink back into compact pill
  const durMs = Math.max(3, Math.min(45, alert.durationSec || 4)) * 1000;
  alertDismissTimer = window.setTimeout(() => {
    if (isHovered) return;
    expanded = false;
    render();

    // Stage 4: hold compact pill for 420ms, then slide up & close cleanly
    alertCloseTimer = window.setTimeout(() => {
      if (!settings.dynamicIsland || isIslandHiddenWhenIdle()) {
        pill.classList.add("isl-out");
        alertExpandTimer = window.setTimeout(() => {
          activeAlert = null;
          pill.classList.remove("isl-out");
          void setDynamicIsland(Boolean(settings.dynamicIsland), false, false);
          render();
        }, 260);
      } else {
        activeAlert = null;
        render();
      }
    }, 420);
  }, durMs + 500);
}

function resolveCover(m: MediaState): { src: string | null; fallback: string } {
  const ytTabs = tabs
    .map((t) => ({ tab: t, id: extractYtId(t.url) }))
    .filter((x): x is { tab: TabItem; id: string } => Boolean(x.id));
  if (ytTabs.length) {
    const titleLower = (m.title || "").toLowerCase().trim();
    const matched =
      (titleLower
        ? ytTabs.find((x) => x.tab.title.toLowerCase().includes(titleLower.slice(0, 18)))
        : undefined) || ytTabs.find((x) => x.tab.active);
    if (matched) {
      return {
        src: `https://i.ytimg.com/vi/${matched.id}/hqdefault.jpg`,
        fallback: m.coverDataUrl || "",
      };
    }
  }
  return { src: m.coverDataUrl || null, fallback: "" };
}

function updateProgressDom(): void {
  if (!media?.hasSession) return;
  const fill = pill.querySelector<HTMLElement>("#isl-fill");
  const curEl = pill.querySelector<HTMLElement>("#isl-cur");
  if (!fill || !curEl) return;
  const dur = Math.max(1, media.duration);
  const pos = Math.min(dur, media.position);
  fill.style.width = `${(pos / dur) * 100}%`;
  curEl.textContent = fmt(pos);
}

function render(): void {
  const hasMedia = Boolean(media?.hasSession);
  const isPlaying = Boolean(media?.hasSession && media.playing);
  const face = FACES[faceIdx % FACES.length];
  const popCls = faceJustChanged ? " pop" : "";
  faceJustChanged = false;

  pill.classList.toggle("expanded", expanded);
  pill.classList.toggle("playing", isPlaying && !activeAlert);
  pill.classList.toggle("alert-warn", activeAlert?.urgency === "warn");
  pill.classList.toggle("alert-urgent", activeAlert?.urgency === "urgent");

  pill.classList.toggle("alert-mode", Boolean(activeAlert));
  if (activeAlert) {
    const icon =
      activeAlert.urgency === "urgent" ? "🚨" : activeAlert.urgency === "warn" ? "⏰" : "✨";
    if (!expanded) {
      // Stage 1 & Stage 3: sleek single-line compact pill (zero text overlap!)
      pill.innerHTML =
        `<div class="isl-compact">` +
        `<span style="font-size:14px;flex:none">${icon}</span>` +
        `<div class="isl-mid"><span class="isl-title-sm">${esc(activeAlert.title)}</span></div>` +
        `</div>`;
      return;
    }
    pill.innerHTML =
      `<div class="isl-alert">` +
      `<div class="isl-alert-ico">${icon}</div>` +
      `<div class="isl-alert-meta">` +
      `<b title="${esc(activeAlert.title)}">${esc(activeAlert.title)}</b>` +
      `<span title="${esc(activeAlert.body)}">${esc(activeAlert.body)}</span>` +
      `</div>` +
      `<div class="isl-alert-right">` +
      (activeAlert.actionUrl
        ? `<button type="button" class="isl-act-btn" data-alert-go="1">${esc(activeAlert.actionLabel || "Mở")}</button>`
        : "") +
      `<button type="button" class="isl-act-x" data-alert-x="1" title="Đóng">✕</button>` +
      `</div>` +
      `</div>`;
    return;
  }

  const now = new Date();
  const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const timeFull = `${timeStr}:${pad(now.getSeconds())}`;
  const dateStr = now.toLocaleDateString("vi-VN", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  if (!expanded) {
    if (hasMedia && media) {
      const { src, fallback } = resolveCover(media);
      const cvHtml = src
        ? `<div class="isl-mini-cv"><img id="isl-img" src="${esc(src)}" alt="" /></div>`
        : `<div class="isl-face${popCls}" data-face="1" title="${esc(face.name)}">${face.svg}</div>`;
      pill.innerHTML =
        `<div class="isl-compact">` +
        cvHtml +
        `<div class="isl-mid"><span class="isl-title-sm">${esc(media.title || "Đang phát")}</span></div>` +
        `<div class="isl-wave${isPlaying ? "" : " paused"}"><i></i><i></i><i></i><i></i><i></i></div>` +
        `</div>`;
      const img = pill.querySelector<HTMLImageElement>("#isl-img");
      if (img && fallback) {
        img.onerror = () => {
          img.onerror = null;
          img.src = fallback;
        };
      }
    } else {
      pill.innerHTML =
        `<div class="isl-compact">` +
        `<div class="isl-face${popCls}" data-face="1" title="${esc(face.name)}">${face.svg}</div>` +
        `<div class="isl-mid"><span class="isl-time-sm">${timeStr}</span></div>` +
        `<div class="isl-wave paused"><i></i><i></i><i></i></div>` +
        `</div>`;
    }
    return;
  }

  // Expanded view
  if (hasMedia && media) {
    const { src, fallback } = resolveCover(media);
    const durText = media.duration > 0 ? fmt(media.duration) : "Live";
    pill.innerHTML =
      `<div class="isl-exp">` +
      `<div class="isl-cv-lg">${src ? `<img id="isl-img" src="${esc(src)}" alt="" />` : ""}</div>` +
      `<div class="isl-info">` +
      `<div class="isl-top">` +
      `<div class="isl-meta"><b>${esc(media.title || "Đang phát")}</b><span>${esc(media.artist || "Windows Media")}</span></div>` +
      `<div class="isl-face${popCls}" data-face="1" title="${esc(face.name)} (bấm để đổi)">${face.svg}</div>` +
      `</div>` +
      `<div class="isl-top row2">` +
      `<div class="isl-ctrls">` +
      `<button type="button" class="isl-btn" data-m="prev" title="Bài trước">${ICONS.p}</button>` +
      `<button type="button" class="isl-btn pp" data-m="toggle" title="Phát / Tạm dừng">${isPlaying ? ICONS.pause : ICONS.play}</button>` +
      `<button type="button" class="isl-btn" data-m="next" title="Bài sau">${ICONS.n}</button>` +
      `</div>` +
      `<div class="isl-wave${isPlaying ? "" : " paused"}"><i></i><i></i><i></i><i></i><i></i></div>` +
      `</div>` +
      `<div class="isl-bar">` +
      `<span id="isl-cur">${fmt(media.position)}</span>` +
      `<div class="isl-track" data-seek="1"><i class="isl-fill" id="isl-fill"></i></div>` +
      `<span>${durText}</span>` +
      `</div>` +
      `</div></div>`;
    const img = pill.querySelector<HTMLImageElement>("#isl-img");
    if (img && fallback) {
      img.onerror = () => {
        img.onerror = null;
        img.src = fallback;
      };
    }
    updateProgressDom();
  } else {
    pill.innerHTML =
      `<div class="isl-exp">` +
      `<div class="isl-face lg${popCls}" data-face="1" title="Bấm để đổi biểu cảm">${face.svg}</div>` +
      `<div class="isl-idle-meta">` +
      `<div class="isl-idle-time">${timeFull}</div>` +
      `<div class="isl-idle-date">${esc(dateStr)}</div>` +
      `<div class="isl-idle-hint">✨ ${esc(face.name)} · Bấm icon để đổi biểu cảm</div>` +
      `</div></div>`;
  }
}

wrap.addEventListener("mouseenter", () => {
  isHovered = true;
  window.clearTimeout(leaveTimer);
  window.clearTimeout(autoHideTimer);
  pill.classList.remove("closing");
  if (!expanded) {
    expanded = true;
    void setDynamicIsland(true, true, true);
    render();
  }
});

wrap.addEventListener("mouseleave", () => {
  isHovered = false;
  window.clearTimeout(leaveTimer);
  if (activeAlert) {
    window.clearTimeout(alertDismissTimer);
    alertDismissTimer = window.setTimeout(() => {
      if (isHovered) return;
      activeAlert = null;
      expanded = false;
      void setDynamicIsland(true, false, !isIslandHiddenWhenIdle());
      render();
    }, 3500);
    return;
  }
  leaveTimer = window.setTimeout(() => {
    if (expanded) {
      pill.classList.add("closing");
      window.setTimeout(() => {
        if (!pill.classList.contains("closing")) return;
        pill.classList.remove("closing");
        expanded = false;
        void setDynamicIsland(true, false, !isIslandHiddenWhenIdle());
        render();
      }, 140);
    } else if (isIslandHiddenWhenIdle()) {
      void setDynamicIsland(true, false, false);
    }
  }, isIslandHiddenWhenIdle() ? 700 : 220);
});

pill.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;

  if (target.closest("[data-alert-go]") && activeAlert?.actionUrl) {
    const url = activeAlert.actionUrl;
    activeAlert = null;
    expanded = false;
    window.clearTimeout(alertDismissTimer);
    void executeMacro("url", url);
    void setDynamicIsland(true, false, !isIslandHiddenWhenIdle());
    render();
    return;
  }

  if (target.closest("[data-alert-x]")) {
    activeAlert = null;
    expanded = false;
    window.clearTimeout(alertDismissTimer);
    void setDynamicIsland(true, false, !isIslandHiddenWhenIdle());
    render();
    return;
  }

  if (target.closest("[data-face]")) {
    faceIdx = (faceIdx + 1) % FACES.length;
    faceJustChanged = true;
    render();
    return;
  }

  const mBtn = target.closest<HTMLElement>("[data-m]");
  if (mBtn?.dataset.m) {
    const cmd = mBtn.dataset.m as "toggle" | "next" | "prev";
    void mediaControl(cmd);
    return;
  }

  const seekEl = target.closest<HTMLElement>("[data-seek]");
  if (seekEl && media?.hasSession && media.duration > 0) {
    const r = seekEl.getBoundingClientRect();
    const sec = Math.max(
      0,
      Math.min(media.duration, Math.round(((e.clientX - r.left) / r.width) * media.duration))
    );
    media.position = sec;
    updateProgressDom();
    void mediaControl("seek", sec);
  }
});

// Continuously cycle animated face icon every 5.5 seconds
window.setInterval(() => {
  faceIdx = (faceIdx + 1) % FACES.length;
  faceJustChanged = true;
  render();
}, 5500);

// Live 1-second tick for clock & media progress
window.setInterval(() => {
  if (media?.hasSession) {
    if (media.playing && (media.duration === 0 || media.position < media.duration)) {
      media.position++;
      updateProgressDom();
    }
  } else {
    render();
  }
}, 1000);

void safeListen<DockSettings>("settings:sync", (next) => {
  settings = { ...next };
  applyThemeTokens(settings);
  if (!settings.dynamicIsland && expanded) {
    expanded = false;
    activeAlert = null;
  }
});

void safeListen<IslandAlert>("island:alert", (alert) => {
  if (alert.actionUrl?.includes("nasani.vn") && settings.nasaniReportAlerts === false) return;
  showTransientAlert(alert);
});

void safeListen<{ title: string; body: string }>("notifications:push", (payload) => {
  if (!settings.dynamicIsland || !settings.dynamicIslandAutoHide || settings.dynamicIslandReportsOnly) return;
  if (!payload?.title) return;
  showTransientAlert({
    id: `notif_${Date.now()}`,
    title: payload.title,
    body: payload.body || "",
    urgency: "info",
    durationSec: 5,
  });
});

void safeListen<MediaState>("media:sync", (next) => {
  const prevTrack = media ? `${media.hasSession}|${media.title}|${media.artist}` : "";
  const nextTrack = `${next.hasSession}|${next.title}|${next.artist}`;
  const prevKey = media ? `${prevTrack}|${media.playing}|${Boolean(media.coverDataUrl)}` : "";
  const nextKey = `${nextTrack}|${next.playing}|${Boolean(next.coverDataUrl)}`;
  media = next;
  if (prevKey !== nextKey) {
    render();
    if (prevTrack && prevTrack !== nextTrack && next.hasSession) {
      if (settings.dynamicIsland && settings.dynamicIslandAutoHide && !settings.dynamicIslandReportsOnly && !activeAlert) {
        void setDynamicIsland(true, expanded, true);
        scheduleAutoHide(5500);
      }
      pill.classList.remove("track-in");
      void pill.offsetWidth;
      pill.classList.add("track-in");
      window.setTimeout(() => pill.classList.remove("track-in"), 360);
    }
  } else {
    updateProgressDom();
  }
});

void safeListen<TabItem[]>("tabs:sync", (next) => {
  tabs = next;
  if (media?.hasSession) render();
});

void safeListen<number[]>("audio:spectrum", (bands) => {
  if (!Array.isArray(bands) || !bands.length) return;
  const eq = pill.querySelector<HTMLElement>(".isl-eq");
  if (!eq) return;
  const bars = eq.querySelectorAll<HTMLElement>("i");
  if (!bars.length) return;
  const peak = bands.reduce((m, v) => (v > m ? v : m), 0);
  if (peak <= 2) {
    eq.classList.remove("live-viz");
    bars.forEach((b) => (b.style.height = ""));
    return;
  }
  eq.classList.add("live-viz");
  bars.forEach((b, i) => {
    const idx = Math.min(bands.length - 1, Math.floor((i * bands.length) / bars.length));
    const px = Math.max(3, Math.round(((bands[idx] || 0) / 100) * 16));
    b.style.height = `${px}px`;
  });
});

void getMediaState().then((m) => {
  if (m) {
    media = m;
    render();
  }
});

void safeEmit("settings:request");
render();
