import "../../styles/tokens.css";
import "../../styles/popups.css";

import { applyThemeTokens, esc, type DockSettings, type NotificationPayload } from "../../core/state";
import { safeInvoke, safeListen } from "../../core/tauri-bridge";

const nt = document.querySelector<HTMLElement>("#nt")!;

function checkEmpty(): void {
  if (nt.children.length === 0) {
    void safeInvoke("hide_window", { label: "notifications" });
  }
}

void safeListen<DockSettings>("settings:sync", (s) => {
  applyThemeTokens(s);
  nt.classList.toggle("b", s.pos === "top");
});

void safeListen<NotificationPayload>("notifications:push", (payload) => {
  const c = document.createElement("div");
  c.className = "nc";
  c.innerHTML = `<div><b>${esc(payload.title)}</b><span>${esc(payload.body)}</span></div><u>×</u>`;
  const remove = () => {
    c.remove();
    checkEmpty();
  };
  c.querySelector("u")?.addEventListener("click", remove);
  nt.prepend(c);
  window.setTimeout(remove, 9000);
});
