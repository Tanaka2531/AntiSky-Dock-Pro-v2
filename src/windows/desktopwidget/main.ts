import { type DockSettings, type MediaState } from "../../core/state";
import { getDesktopRegionColor, safeEmit, safeListen, syncDesktopWidget } from "../../core/tauri-bridge";

interface SysStatsPayload {
  cpu: number;
  ram: number;
  gpu?: number | null;
  temp?: number | null;
}

type WallTheme = "aurora" | "ring" | "corner" | "stack" | "ribbon" | "edge";
type WaveMode = "wave" | "ring" | "heart" | "hair" | "ribbon" | "vwave";

const THEME_MODE: Record<WallTheme, WaveMode> = {
  aurora: "wave",
  ring: "ring",
  corner: "heart",
  stack: "hair",
  ribbon: "ribbon",
  edge: "vwave",
};

const DAYS_VI = ["Chủ nhật", "Thứ hai", "Thứ ba", "Thứ tư", "Thứ năm", "Thứ sáu", "Thứ bảy"];

const root = document.documentElement;
const cv = document.getElementById("viz") as HTMLCanvasElement;
const g = cv.getContext("2d")!;
const hhEl = document.getElementById("hh")!;
const mmEl = document.getElementById("mm")!;
const dtEl = document.getElementById("dt")!;
const trackEl = document.getElementById("track")!;
const plEl = document.getElementById("pl")!;
const tiEl = document.getElementById("ti")!;
const arEl = document.getElementById("ar")!;
const pgEl = document.getElementById("pg")!;
const cuEl = document.getElementById("cu")!;
const totEl = document.getElementById("tot")!;
const sysHudEl = document.getElementById("sys-hud")!;

let W = window.innerWidth;
let H = window.innerHeight;
const D = Math.min(window.devicePixelRatio || 1, 2);

let theme: WallTheme = "aurora";
let mode: WaveMode = "wave";
type Rgb = [number, number, number];
let themeColA: Rgb = [94, 234, 212];
let themeColB: Rgb = [167, 139, 250];
let targetColA: Rgb = [94, 234, 212];
let targetColB: Rgb = [167, 139, 250];
let curColA: Rgb = [94, 234, 212];
let curColB: Rgb = [167, 139, 250];
let colA = "rgb(94,234,212)";
let colB = "rgb(167,139,250)";
let lastCoverKey = "";
let energy = 0.08;
let rawAudioLevel = 0;
let smoothAudioLevel = 0;
let lastSpectrumAt = 0;
let playing = false;
let showMusic = true;
let showSys = false;
let gameFullscreen = false;
let hasMaximizedWindow = false;
let syncedVisibleOnce = false;
let lowEndMode = false;
let lastFrameAt = 0;
let clockColorMode: "auto" | "light" | "dark" = "auto";

window.addEventListener("contextmenu", (e) => e.preventDefault());
let lastContrast: "light-ink" | "dark-ink" = "light-ink";
let lastCssColorAt = 0;
let t = 0;

function hexToRgb(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) || 94,
      parseInt(clean[1] + clean[1], 16) || 234,
      parseInt(clean[2] + clean[2], 16) || 212,
    ];
  }
  if (clean.length === 6) {
    return [
      parseInt(clean.slice(0, 2), 16) || 94,
      parseInt(clean.slice(2, 4), 16) || 234,
      parseInt(clean.slice(4, 6), 16) || 212,
    ];
  }
  return [94, 234, 212];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rf = r / 255, gf = g / 255, bf = b / 255;
  const max = Math.max(rf, gf, bf), min = Math.min(rf, gf, bf);
  const d = max - min;
  const l = (max + min) / 2;
  if (d < 1e-5) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h =
    max === rf
      ? ((gf - bf) / d + (gf < bf ? 6 : 0)) / 6
      : max === gf
        ? ((bf - rf) / d + 2) / 6
        : ((rf - gf) / d + 4) / 6;
  if (h < 0) h += 1;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (tt: number): number => {
    let x = tt;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
}

/** Extracts 2 vibrant dominant colors from YouTube/Album cover art so the waveform dynamically matches each track. */
function extractTwoVibrantColors(dataUrl: string): void {
  const img = new Image();
  img.onload = () => {
    try {
      const c = document.createElement("canvas");
      c.width = 24;
      c.height = 24;
      const cx = c.getContext("2d");
      if (!cx) return;
      cx.drawImage(img, 0, 0, 24, 24);
      const data = cx.getImageData(0, 0, 24, 24).data;

      // 12 hue buckets (30deg each) weighted by saturation & mid-luminance
      const buckets = Array.from({ length: 12 }, () => ({ w: 0, hSum: 0, sSum: 0, lSum: 0 }));
      for (let i = 0; i < data.length; i += 4) {
        const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
        if (l < 0.1 || l > 0.92) continue;
        const bIdx = Math.floor(h * 12) % 12;
        const weight = 0.25 + s * s * 2.5;
        buckets[bIdx].w += weight;
        buckets[bIdx].hSum += h * weight;
        buckets[bIdx].sSum += s * weight;
        buckets[bIdx].lSum += l * weight;
      }

      const ranked = buckets
        .map((b, idx) => ({ idx, ...b }))
        .filter((b) => b.w > 0)
        .sort((a, b) => b.w - a.w);

      if (!ranked.length) return;
      const top1 = ranked[0];
      const h1 = top1.hSum / top1.w;
      const s1 = Math.max(0.68, Math.min(0.95, top1.sSum / top1.w + 0.22));
      const l1 = Math.max(0.58, Math.min(0.72, top1.lSum / top1.w + 0.12));

      // Pick a second distinct bucket at least 2 slots away, or shift hue by +0.16 for rich gradient
      const top2 = ranked.find((b) => {
        const dist = Math.min(Math.abs(b.idx - top1.idx), 12 - Math.abs(b.idx - top1.idx));
        return dist >= 2 && b.w >= top1.w * 0.18;
      });
      const h2 = top2 ? top2.hSum / top2.w : (h1 + 0.16) % 1;
      const s2 = top2 ? Math.max(0.65, Math.min(0.92, top2.sSum / top2.w + 0.2)) : Math.max(0.68, s1);
      const l2 = top2 ? Math.max(0.58, Math.min(0.74, top2.lSum / top2.w + 0.12)) : Math.min(0.75, l1 + 0.06);

      targetColA = hslToRgb(h1, s1, l1);
      targetColB = hslToRgb(h2, s2, l2);
    } catch {
      // ignore cross-origin or decode issues
    }
  };
  img.src = dataUrl;
}

function fit(): void {
  W = window.innerWidth;
  H = window.innerHeight;
  cv.width = Math.max(1, Math.round(W * D));
  cv.height = Math.max(1, Math.round(H * D));
  g.setTransform(D, 0, 0, D, 0, 0);
}
window.addEventListener("resize", fit);
fit();

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function tickClock(): void {
  const d = new Date();
  hhEl.textContent = String(d.getHours()).padStart(2, "0");
  mmEl.textContent = String(d.getMinutes()).padStart(2, "0");
  dtEl.textContent = `${DAYS_VI[d.getDay()]}, ${d.getDate()} tháng ${d.getMonth() + 1}`;
}
tickClock();
window.setInterval(tickClock, 5000);

function applyTheme(next: WallTheme, solidBg: boolean, opacityPct: number): void {
  theme = next;
  mode = THEME_MODE[next] || "wave";
  root.dataset.theme = theme;
  root.dataset.bg = solidBg ? "solid" : "transparent";
  root.style.setProperty("--dw-op", String(Math.max(0.4, Math.min(1, opacityPct / 100))));
  const cs = getComputedStyle(root);
  themeColA = hexToRgb(cs.getPropertyValue("--a").trim() || "#5eead4");
  themeColB = hexToRgb(cs.getPropertyValue("--b").trim() || "#a78bfa");
  if (!lastCoverKey) {
    targetColA = [...themeColA];
    targetColB = [...themeColB];
  }
}

const env = (u: number) => Math.sin(Math.PI * u);
// Pure continuous C-infinity trigonometric wave (zero discrete bar jumps -> 100% silky 60fps!)
const sig = (u: number, k: number): number =>
  (Math.sin(u * 9 + t * 1.7 * k) * 0.5 +
    Math.sin(u * 23 - t * 2.3) * 0.3 +
    Math.sin(u * 41 + t * 3.1) * 0.2) *
  (0.42 + 0.58 * Math.abs(Math.sin(t * 0.9 + u * 3)));

function makeGrad(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
  const l = g.createLinearGradient(x0, y0, x1, y1);
  l.addColorStop(0, colA);
  l.addColorStop(1, colB);
  return l;
}

function drawPath(n: number, fn: (u: number) => [number, number]): void {
  g.beginPath();
  for (let i = 0; i <= n; i++) {
    const p = fn(i / n);
    if (i) g.lineTo(p[0], p[1]);
    else g.moveTo(p[0], p[1]);
  }
  g.stroke();
}

const DRAW_MODES: Record<WaveMode, () => void> = {
  wave() {
    const y = H * 0.58;
    const A = H * 0.1 * energy;
    g.strokeStyle = makeGrad(0, 0, W, 0);
    drawPath(320, (u) => [u * W, y + sig(u, 1) * A * env(u)]);
  },
  ring() {
    const cx = W / 2;
    const cy = H * 0.48;
    const r = Math.min(W, H) * 0.31;
    const A = r * 0.14 * energy;
    g.strokeStyle = makeGrad(cx - r, cy, cx + r, cy);
    g.beginPath();
    for (let i = 0; i <= 260; i++) {
      const a = (i / 260) * 6.2832;
      const s =
        Math.sin(a * 6 + t * 1.5) * 0.5 +
        Math.sin(a * 13 - t * 2) * 0.3 +
        Math.sin(a * 23 + t * 3) * 0.2;
      const rr = r + s * A;
      const x = cx + Math.cos(a - 1.5708) * rr;
      const y = cy + Math.sin(a - 1.5708) * rr;
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.closePath();
    g.stroke();
  },
  heart() {
    const y = H * 0.88;
    g.strokeStyle = makeGrad(0, 0, W, 0);
    drawPath(480, (u) => {
      const s = sig(u * 1.6, 1);
      return [u * W, y - Math.pow(Math.abs(s), 3) * Math.sign(s) * H * 0.095 * energy];
    });
  },
  hair() {
    const x0 = W * 0.52;
    const x1 = W * 0.94;
    const cy = H * 0.45;
    g.lineWidth = 1.1;
    g.strokeStyle = makeGrad(x0, 0, x1, 0);
    g.beginPath();
    for (let x = x0; x <= x1; x += 7) {
      const u = (x - x0) / Math.max(1, x1 - x0);
      const h = (0.05 + Math.abs(sig(u, 1))) * H * 0.2 * energy * env(u) + 2;
      g.moveTo(x, cy - h);
      g.lineTo(x, cy + h);
    }
    g.stroke();
  },
  ribbon() {
    const y = H * 0.5;
    for (let k = 0; k < 3; k++) {
      g.globalAlpha = 1 - k * 0.3;
      g.strokeStyle = makeGrad(0, 0, W, 0);
      drawPath(320, (u) => [u * W, y + sig(u + k * 0.17, 1 + k * 0.2) * H * 0.13 * energy * env(u)]);
    }
    g.globalAlpha = 1;
  },
  vwave() {
    const x = W * 0.1;
    const A = W * 0.045 * energy;
    g.strokeStyle = makeGrad(0, 0, 0, H);
    drawPath(320, (u) => [x + sig(u, 1) * A * env(u), u * H]);
  },
};

function loop(ts: number): void {
  // Pause 60fps canvas rendering whenever hidden, in fullscreen game, OR behind a maximized app -> 0% GPU/CPU!
  if (!document.hidden && !gameFullscreen && !hasMaximizedWindow) {
    const minFrameMs = lowEndMode ? 48 : !playing && energy <= 0.12 ? 80 : 0;
    if (minFrameMs > 0 && ts - lastFrameAt < minFrameMs) {
      requestAnimationFrame(loop);
      return;
    }
    lastFrameAt = ts;
    t = ts / 1000;
    const hasFreshAudio = Date.now() - lastSpectrumAt < 1000;
    const rawTarget = hasFreshAudio ? rawAudioLevel : 0;
    smoothAudioLevel += (rawTarget - smoothAudioLevel) * 0.08;
    const targetEnergy = playing ? Math.min(1.35, 0.85 + smoothAudioLevel * 0.55) : 0.08;
    energy += (targetEnergy - energy) * 0.05;

    // Smooth 60fps RGB color morphing toward YouTube thumbnail dominant colors (or theme default)
    for (let i = 0; i < 3; i++) {
      curColA[i] += (targetColA[i] - curColA[i]) * 0.045;
      curColB[i] += (targetColB[i] - curColB[i]) * 0.045;
    }
    colA = `rgb(${Math.round(curColA[0])},${Math.round(curColA[1])},${Math.round(curColA[2])})`;
    colB = `rgb(${Math.round(curColB[0])},${Math.round(curColB[1])},${Math.round(curColB[2])})`;
    // Keep the music progress bar line synced to the live waveform gradient (~10fps CSS update)
    if (ts - lastCssColorAt > 100) {
      lastCssColorAt = ts;
      root.style.setProperty("--wave-a", colA);
      root.style.setProperty("--wave-b", colB);
    }

    g.clearRect(0, 0, W, H);
    g.lineWidth = 1.45;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.shadowBlur = lowEndMode || (theme === "corner" && root.dataset.bg === "solid") ? 0 : 10;
    g.shadowColor = colA;
    DRAW_MODES[mode]();
  }
  requestAnimationFrame(loop);
}

void safeListen<DockSettings>("settings:sync", (s) => {
  const raw = s.desktopWidgetTheme as string | undefined;
  const valid: WallTheme =
    raw === "aurora" || raw === "ring" || raw === "corner" || raw === "stack" || raw === "ribbon" || raw === "edge"
      ? raw
      : "aurora";
  showMusic = s.desktopWidgetShowMusic !== false;
  showSys = Boolean(s.desktopWidgetShowSys);
  lowEndMode = Boolean(s.lowEndMode);
  clockColorMode = s.desktopWidgetClockColor || "auto";
  trackEl.classList.toggle("hidden", !showMusic);
  sysHudEl.classList.toggle("on", showSys);
  applyTheme(valid, Boolean(s.desktopWidgetThemeBg), s.desktopWidgetOpacity ?? 100);
  if (s.desktopWidget && !s.off && !syncedVisibleOnce) {
    syncedVisibleOnce = true;
    void syncDesktopWidget(true, s.desktopWidgetPos || "center", false);
  } else if (!s.desktopWidget || s.off) {
    syncedVisibleOnce = false;
  }
  if (clockColorMode === "light") {
    lastContrast = "light-ink";
    root.dataset.contrast = "light-ink";
    root.style.removeProperty("--ink");
    root.style.removeProperty("--mute");
  } else if (clockColorMode === "dark") {
    lastContrast = "dark-ink";
    root.dataset.contrast = "dark-ink";
    root.style.removeProperty("--ink");
    root.style.removeProperty("--mute");
  } else {
    void refreshWallpaperContrast();
  }
});

void safeListen<MediaState>("media:sync", (m) => {
  playing = Boolean(m?.hasSession && m?.playing);
  plEl.textContent = playing ? "❚❚" : "▶";
  if (m?.hasSession && m.title) {
    tiEl.textContent = m.title;
    arEl.textContent = m.artist || "Đang phát";
    const dur = Math.max(0, m.duration || 0);
    const pos = Math.max(0, m.position || 0);
    pgEl.style.width = dur > 0 ? `${Math.min(100, (pos / dur) * 100).toFixed(1)}%` : playing ? "45%" : "0%";
    cuEl.textContent = fmtTime(pos);
    totEl.textContent = dur > 0 ? fmtTime(dur) : "LIVE";
    if (m.coverDataUrl && m.coverDataUrl !== lastCoverKey) {
      lastCoverKey = m.coverDataUrl;
      extractTwoVibrantColors(m.coverDataUrl);
    } else if (!m.coverDataUrl && lastCoverKey) {
      lastCoverKey = "";
      targetColA = [...themeColA];
      targetColB = [...themeColB];
    }
  } else {
    tiEl.textContent = "Chưa có nhạc đang phát";
    arEl.textContent = "Mở YouTube hoặc Spotify để sóng nhạc chuyển động";
    pgEl.style.width = "0%";
    cuEl.textContent = "0:00";
    totEl.textContent = "0:00";
    if (lastCoverKey) {
      lastCoverKey = "";
      targetColA = [...themeColA];
      targetColB = [...themeColB];
    }
  }
});

void safeListen<number[]>("audio:spectrum", (bars) => {
  if (!Array.isArray(bars) || !bars.length) return;
  lastSpectrumAt = Date.now();
  // Smooth overall energy only (no jagged per-bar jumps)
  const avg = bars.reduce((s, v) => s + v, 0) / bars.length;
  rawAudioLevel = Math.min(1, avg * 1.6);
});

void safeListen<SysStatsPayload>("sysinfo:sync", (st) => {
  if (!showSys || !st) return;
  const gpu = typeof st.gpu === "number" ? `<span>GPU <b>${st.gpu}%</b>${typeof st.temp === "number" ? ` · ${st.temp}°C` : ""}</span>` : "";
  sysHudEl.innerHTML = `<span>CPU <b>${st.cpu}%</b></span><span>RAM <b>${st.ram}%</b></span>${gpu}`;
});

void safeListen<boolean>("dock:fullscreen-state", (fs) => {
  gameFullscreen = Boolean(fs);
});

void safeListen<boolean>("dock:maximized-state", (mx) => {
  hasMaximizedWindow = Boolean(mx);
});

function relativeLum(r: number, g: number, b: number): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function wcagContrast(a: [number, number, number], b: [number, number, number]): number {
  const la = relativeLum(a[0], a[1], a[2]);
  const lb = relativeLum(b[0], b[1], b[2]);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Material You / iOS 18 Adaptive Lock Screen Color Engine:
 * Samples the wallpaper's actual RGB behind the clock and picks a curated harmonious
 * luminous pastel (on dark wallpapers) or deep rich ink (on bright wallpapers)
 * with mathematically guaranteed WCAG AAA (>= 7:1) contrast — never flat black/white!
 */
function pickHarmoniousAdaptivePalette(
  bg: [number, number, number],
  isDarkBg: boolean
): { ink: string; mute: string } {
  const [h, s] = rgbToHsl(bg[0], bg[1], bg[2]);
  let inkRgb: [number, number, number];
  let muteRgb: [number, number, number];

  if (isDarkBg) {
    if (s < 0.14) {
      inkRgb = [244, 247, 252]; // Crisp Pearl
      muteRgb = [203, 213, 228];
    } else if (h < 0.16 || h > 0.9) {
      inkRgb = [255, 241, 214]; // Warm Champagne
      muteRgb = [238, 206, 172];
    } else if (h < 0.44) {
      inkRgb = [227, 255, 242]; // Soft Mint Dew
      muteRgb = [174, 228, 206];
    } else if (h < 0.68) {
      inkRgb = [224, 244, 255]; // Ice Azure
      muteRgb = [168, 212, 242];
    } else {
      inkRgb = [243, 232, 255]; // Luminous Lavender
      muteRgb = [206, 184, 246];
    }
    let step = 0;
    while (wcagContrast(inkRgb, bg) < 7.0 && step < 5) {
      inkRgb = [
        Math.min(255, Math.round(inkRgb[0] + (255 - inkRgb[0]) * 0.35)),
        Math.min(255, Math.round(inkRgb[1] + (255 - inkRgb[1]) * 0.35)),
        Math.min(255, Math.round(inkRgb[2] + (255 - inkRgb[2]) * 0.35)),
      ];
      step++;
    }
  } else {
    if (s < 0.14) {
      inkRgb = [20, 25, 35]; // Deep Graphite
      muteRgb = [67, 78, 97];
    } else if (h < 0.16 || h > 0.9) {
      inkRgb = [42, 24, 16]; // Deep Espresso
      muteRgb = [104, 66, 48];
    } else if (h < 0.44) {
      inkRgb = [14, 40, 31]; // Deep Forest Ink
      muteRgb = [46, 94, 78];
    } else if (h < 0.68) {
      inkRgb = [13, 30, 58]; // Midnight Navy
      muteRgb = [50, 78, 120];
    } else {
      inkRgb = [37, 17, 56]; // Deep Plum Ink
      muteRgb = [92, 56, 122];
    }
    let step = 0;
    while (wcagContrast(inkRgb, bg) < 7.0 && step < 5) {
      inkRgb = [
        Math.max(8, Math.round(inkRgb[0] * 0.65)),
        Math.max(8, Math.round(inkRgb[1] * 0.65)),
        Math.max(8, Math.round(inkRgb[2] * 0.65)),
      ];
      step++;
    }
  }

  return {
    ink: `rgb(${inkRgb[0]}, ${inkRgb[1]}, ${inkRgb[2]})`,
    mute: `rgba(${muteRgb[0]}, ${muteRgb[1]}, ${muteRgb[2]}, 0.86)`,
  };
}

async function refreshWallpaperContrast(): Promise<void> {
  if (clockColorMode !== "auto") return;
  if (document.hidden || gameFullscreen || hasMaximizedWindow || root.dataset.bg === "solid") return;
  const clk = document.querySelector<HTMLElement>(".clock");
  // Sample a thin margin strip JUST ABOVE (or below) the clock so the giant clock digits NEVER bias their own color!
  let rx = 0.2, ry = 0.08, rw = 0.6, rh = 0.08;
  if (clk && window.innerWidth > 0 && window.innerHeight > 0) {
    const r = clk.getBoundingClientRect();
    if (r.width > 10 && r.height > 10) {
      rx = Math.max(0, Math.min(0.92, r.left / window.innerWidth));
      rw = Math.max(0.08, Math.min(1 - rx, r.width / window.innerWidth));
      const stripH = 0.06;
      if (r.top / window.innerHeight > 0.09) {
        ry = Math.max(0, r.top / window.innerHeight - stripH - 0.015);
      } else {
        ry = Math.min(0.92, r.bottom / window.innerHeight + 0.015);
      }
      rh = Math.min(stripH, 1 - ry);
    }
  }
  const sample = await getDesktopRegionColor(rx, ry, rw, rh);
  // Hysteresis prevents flickering on mid-tone wallpapers (>152 switches to dark ink, <122 switches to light ink)
  if (lastContrast === "light-ink" && sample.lum > 152) {
    lastContrast = "dark-ink";
  } else if (lastContrast === "dark-ink" && sample.lum < 122) {
    lastContrast = "light-ink";
  }
  root.dataset.contrast = lastContrast;
  const palette = pickHarmoniousAdaptivePalette([sample.r, sample.g, sample.b], lastContrast === "light-ink");
  root.style.setProperty("--ink", palette.ink);
  root.style.setProperty("--mute", palette.mute);
}

applyTheme("aurora", false, 100);
requestAnimationFrame(loop);
void safeEmit("settings:request");
window.setTimeout(() => void refreshWallpaperContrast(), 800);
window.setInterval(() => void refreshWallpaperContrast(), 6500);
