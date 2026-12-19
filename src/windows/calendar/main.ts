import "../../styles/tokens.css";
import "../../styles/popups.css";

import {
  applyThemeTokens,
  esc,
  pad,
  ymd,
  type CalendarState,
  type DockSettings,
} from "../../core/state";
import { focusWindowInput, safeEmit, safeInvoke, safeListen } from "../../core/tauri-bridge";

const cal = document.querySelector<HTMLElement>("#cal")!;
let openedAt = 0;
let blurTimer = 0;

function closeCalendar(): void {
  window.clearTimeout(blurTimer);
  void safeInvoke("hide_window", { label: "calendar" });
}

cal.addEventListener("click", (e) => {
  const el = (e.target as HTMLElement | null)?.closest<HTMLElement>("input, textarea");
  if (el) {
    if (!document.hasFocus()) {
      void focusWindowInput("calendar").then(() => {
        if (el.isConnected) el.focus({ preventScroll: true });
      });
    } else if (document.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
  }
});
let state: CalendarState = { notes: {}, rem: [] };
let cm = new Date();
cm.setDate(1);
let sel = ymd(new Date());

const nt5 = () => {
  const d = new Date(Date.now() + 300_000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function drawCal(): void {
  const y = cm.getFullYear();
  const m = cm.getMonth();
  const first = (new Date(y, m, 1).getDay() + 6) % 7;
  const dim = new Date(y, m + 1, 0).getDate();
  const today = ymd(new Date());

  let g = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((x) => `<b>${x}</b>`).join("");
  for (let i = 0; i < first; i++) g += "<i></i>";
  for (let d = 1; d <= dim; d++) {
    const k = `${y}-${pad(m + 1)}-${pad(d)}`;
    const has = (state.notes[k] && state.notes[k].length > 0) || state.rem.some((r) => r.date === k);
    g += `<button class="cd2${k === today ? " td" : ""}${k === sel ? " sl" : ""}${has ? " hs" : ""}" data-d="${k}">${d}</button>`;
  }

  const p = sel.split("-");
  const dn = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  const items =
    (state.notes[sel] || [])
      .map((t, i) => `<div class="it"><span>📝 ${esc(t)}</span><u data-dn="${i}">×</u></div>`)
      .join("") +
    state.rem
      .filter((r) => r.date === sel)
      .sort((a, b) => (a.time < b.time ? -1 : 1))
      .map(
        (r) =>
          `<div class="it${r.fired ? " dn" : ""}"><span>⏰ <b>${r.time}</b> ${esc(r.text)}</span><u data-dr="${r.id}">×</u></div>`
      )
      .join("");

  cal.innerHTML =
    `<div class="ch2"><button data-n="-1">‹</button><b>Tháng ${m + 1}, ${y}</b><button data-n="1">›</button><button data-n="0">Hôm nay</button></div>` +
    `<div class="cg">${g}</div>` +
    `<div class="sd">${dn.toLocaleDateString("vi-VN", { weekday: "long", day: "numeric", month: "long" })}</div>` +
    `<div class="il">${items || '<div class="em">Chưa có ghi chú hay nhắc nhở</div>'}</div>` +
    `<div class="fm"><input id="ci" placeholder="Nội dung…"><input id="ct" type="time" value="${nt5()}"></div>` +
    `<div class="fb"><button data-a="note">+ Ghi chú</button><button data-a="rem">+ Nhắc nhở</button></div>`;
}

function pushState(): void {
  void safeEmit("calendar:update", state);
}

cal.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.target as HTMLElement).id === "ci") {
    cal.querySelector<HTMLButtonElement>("[data-a=note]")?.click();
  }
});

cal.addEventListener("click", (e) => {
  const t = (e.target as HTMLElement | null)?.closest<HTMLElement>("button,u");
  if (!t) return;
  const d = t.dataset;
  let mutated = false;

  if (d.n !== undefined) {
    if (d.n === "0") {
      cm = new Date();
      cm.setDate(1);
      sel = ymd(new Date());
    } else {
      cm.setMonth(cm.getMonth() + Number(d.n));
    }
  } else if (d.d) {
    sel = d.d;
  } else if (d.dn !== undefined) {
    state.notes[sel]?.splice(Number(d.dn), 1);
    mutated = true;
  } else if (d.dr) {
    const idx = state.rem.findIndex((r) => String(r.id) === d.dr);
    if (idx >= 0) {
      state.rem.splice(idx, 1);
      mutated = true;
    }
  } else if (d.a) {
    const ci = document.querySelector<HTMLInputElement>("#ci")!;
    const v = ci.value.trim();
    if (!v) {
      ci.focus();
      return;
    }
    if (d.a === "note") {
      (state.notes[sel] = state.notes[sel] || []).push(v);
      mutated = true;
    } else {
      const ct = document.querySelector<HTMLInputElement>("#ct")!;
      const tm = ct.value;
      if (!tm) {
        ct.focus();
        return;
      }
      const nextId = state.rem.reduce((m, r) => Math.max(m, r.id), 0) + 1;
      state.rem.push({ id: nextId, date: sel, time: tm, text: v, fired: false });
      mutated = true;
    }
  }

  drawCal();
  if (mutated) pushState();
  if (d.a) document.querySelector<HTMLInputElement>("#ci")?.focus();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeCalendar();
  }
});

window.addEventListener("focus", () => {
  window.clearTimeout(blurTimer);
});

window.addEventListener("blur", () => {
  window.clearTimeout(blurTimer);
  // Ignore transient activation race while opening from Dock
  if (Date.now() - openedAt < 520) return;
  blurTimer = window.setTimeout(() => {
    if (!document.hasFocus() && Date.now() - openedAt >= 520) {
      closeCalendar();
    }
  }, 180);
});

void safeListen("calendar:opened", () => {
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
});

void safeListen("window:switched", () => {
  if (Date.now() - openedAt >= 350) {
    closeCalendar();
  }
});

void safeListen<DockSettings>("settings:sync", (s) => applyThemeTokens(s));
void safeListen<CalendarState>("calendar:state", (next) => {
  openedAt = Date.now();
  window.clearTimeout(blurTimer);
  state = next;
  drawCal();
});

drawCal();
void safeEmit("calendar:request");
