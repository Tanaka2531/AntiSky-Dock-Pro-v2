import "../../styles/tokens.css";
import "../../styles/popups.css";

import { applyThemeTokens, type DockSettings } from "../../core/state";
import { safeInvoke, safeListen } from "../../core/tauri-bridge";

let hoverAutoReveal = false;
let hoverTimer = 0;

void safeListen<DockSettings>("settings:sync", (s) => {
  applyThemeTokens(s);
  hoverAutoReveal = s.autoHideMode === "line";
});

const rs = document.querySelector<HTMLElement>("#rs");

rs?.addEventListener("click", () => {
  clearTimeout(hoverTimer);
  void safeInvoke("restore_dock");
});

rs?.addEventListener("mouseenter", () => {
  if (!hoverAutoReveal) return;
  clearTimeout(hoverTimer);
  hoverTimer = window.setTimeout(() => {
    void safeInvoke("restore_dock");
  }, 160);
});

rs?.addEventListener("mouseleave", () => {
  clearTimeout(hoverTimer);
});
