import "../../styles/tokens.css";
import "../../styles/popups.css";

import { daysUntilLunarNewYear, solarToLunar } from "../../core/lunar";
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
let notesDrawerOpen = false;

const MONTHS_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS_EN = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];

function drawCal(): void {
  const y = cm.getFullYear();
  const m = cm.getMonth();
  const firstDow = (new Date(y, m, 1).getDay() + 6) % 7; // Mon=0..Sun=6
  const dim = new Date(y, m + 1, 0).getDate();
  const prevDim = new Date(y, m, 0).getDate();
  const todayKey = ymd(new Date());

  const [sy, sm, sd] = sel.split("-").map(Number);
  const selDate = new Date(sy, sm - 1, sd);
  const selLunar = solarToLunar(sd, sm, sy);
  const daysToTet = daysUntilLunarNewYear(selDate);

  // Build 42-cell (6 rows x 7 cols) grid with solar + lunar sub-numbers
  const headers = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    .map((h, idx) => `<b class="${idx === 6 ? "sun" : ""}">${h}</b>`)
    .join("");

  let cells = "";
  const totalCells = firstDow + dim <= 35 ? 35 : 42;
  for (let i = 0; i < totalCells; i++) {
    let cy = y;
    let cm0 = m;
    let cd = 0;
    let muted = false;

    if (i < firstDow) {
      cd = prevDim - firstDow + i + 1;
      cm0 = m - 1;
      if (cm0 < 0) {
        cm0 = 11;
        cy = y - 1;
      }
      muted = true;
    } else if (i >= firstDow + dim) {
      cd = i - (firstDow + dim) + 1;
      cm0 = m + 1;
      if (cm0 > 11) {
        cm0 = 0;
        cy = y + 1;
      }
      muted = true;
    } else {
      cd = i - firstDow + 1;
    }

    const k = `${cy}-${pad(cm0 + 1)}-${pad(cd)}`;
    const lunar = solarToLunar(cd, cm0 + 1, cy);
    const lunarLbl = lunar.day === 1 ? `${lunar.day}/${lunar.month}` : String(lunar.day);
    const isSun = i % 7 === 6;
    const isToday = k === todayKey;
    const isSel = k === sel;
    const has = (state.notes[k] && state.notes[k].length > 0) || state.rem.some((r) => r.date === k);

    cells +=
      `<button type="button" class="p2-cal-cell${muted ? " muted" : ""}${isSun ? " sun" : ""}${isToday ? " today" : ""}${isSel ? " sel" : ""}${has ? " has" : ""}" data-d="${k}">` +
      `<span class="p2-c-sol">${cd}</span>` +
      `<span class="p2-c-lun">${lunarLbl}</span>` +
      `</button>`;
  }

  const tetText =
    daysToTet === 0
      ? "Happy Lunar New Year!"
      : `${daysToTet} days until Lunar New Year`;

  const noteItems =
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

  const noteCount = (state.notes[sel]?.length || 0) + state.rem.filter((r) => r.date === sel).length;

  cal.className = "cal-card p2-cal-card";
  cal.innerHTML =
    `<div class="p2-cal-split">` +
    `<div class="p2-cal-left">` +
    `<div class="p2-cal-dow">${WEEKDAYS_EN[selDate.getDay()]}</div>` +
    `<div class="p2-cal-bigday">${sd}</div>` +
    `<div class="p2-cal-my">${MONTHS_EN[sm - 1]} ${sy}</div>` +
    `<div class="p2-cal-lunar">Lunar ${selLunar.day}/${selLunar.month}${selLunar.leap ? " (Leap)" : ""}</div>` +
    `<div class="p2-cal-zodiac">Year of the ${selLunar.zodiacEn}</div>` +
    `<div class="p2-cal-tet">${tetText}</div>` +
    `<button type="button" class="p2-cal-notes-btn" data-toggle-notes="1">` +
    `${notesDrawerOpen ? "Hide notes" : noteCount > 0 ? `Notes (${noteCount})` : "+ Quick note"}` +
    `</button>` +
    `</div>` +
    `<div class="p2-cal-right">` +
    `<div class="p2-cal-hdr">` +
    `<b>${MONTHS_EN[m]} ${y}</b>` +
    `<div class="p2-cal-nav">` +
    `<button type="button" data-n="-1" title="Previous month">‹</button>` +
    `<button type="button" data-n="0" title="Today">•</button>` +
    `<button type="button" data-n="1" title="Next month">›</button>` +
    `</div>` +
    `</div>` +
    `<div class="p2-cal-grid">${headers}${cells}</div>` +
    (notesDrawerOpen
      ? `<div class="p2-cal-drawer">` +
        `<div class="il">${noteItems || '<div class="em">No notes for this day</div>'}</div>` +
        `<div class="fm"><input id="ci" placeholder="Add a quick note…"><button type="button" data-a="note">+</button></div>` +
        `</div>`
      : "") +
    `</div>` +
    `</div>`;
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

  if (d.toggleNotes) {
    notesDrawerOpen = !notesDrawerOpen;
  } else if (d.n !== undefined) {
    if (d.n === "0") {
      cm = new Date();
      cm.setDate(1);
      sel = ymd(new Date());
    } else {
      cm.setMonth(cm.getMonth() + Number(d.n));
    }
  } else if (d.d) {
    sel = d.d;
    const [sy, sm] = sel.split("-").map(Number);
    cm = new Date(sy, sm - 1, 1);
  } else if (d.dn !== undefined) {
    state.notes[sel]?.splice(Number(d.dn), 1);
    mutated = true;
  } else if (d.dr) {
    const idx = state.rem.findIndex((r) => String(r.id) === d.dr);
    if (idx >= 0) {
      state.rem.splice(idx, 1);
      mutated = true;
    }
  } else if (d.a === "note") {
    const ci = document.querySelector<HTMLInputElement>("#ci");
    const v = ci?.value.trim() || "";
    if (!v) {
      ci?.focus();
      return;
    }
    (state.notes[sel] = state.notes[sel] || []).push(v);
    mutated = true;
  }

  drawCal();
  if (mutated) pushState();
  if (d.a === "note") document.querySelector<HTMLInputElement>("#ci")?.focus();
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

void safeListen("calendar:outside-click", () => {
  if (Date.now() - openedAt >= 260) {
    closeCalendar();
  }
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
