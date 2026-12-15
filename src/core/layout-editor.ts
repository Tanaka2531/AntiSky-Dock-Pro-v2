import type { DockSettings } from "./state";

export const DEFAULT_PANEL_ORDER = {
  r1: ["clk", "apps", "tabs"],
  r2: ["np", "sc", "r3"],
  r3: ["wscn", "wsys", "wwx", "wvol", "wclip"],
};

function reorderContainer(container: HTMLElement | null, order: string[]): void {
  if (!container || !order.length) return;
  const byId = new Map<string, HTMLElement>();
  [...container.children].forEach((child) => {
    const el = child as HTMLElement;
    const pid = el.dataset.pid;
    if (pid) byId.set(pid, el);
  });
  order.forEach((pid) => {
    const el = byId.get(pid);
    if (el) {
      container.appendChild(el);
      byId.delete(pid);
    }
  });
  // Append any remaining elements not yet listed in order
  byId.forEach((el) => container.appendChild(el));
}

export function applyCustomLayout(dock: HTMLElement, S: DockSettings): void {
  dock.classList.toggle("mc-right", S.mcSide === "right");

  const order = S.panelOrder || DEFAULT_PANEL_ORDER;
  reorderContainer(document.querySelector<HTMLElement>("#r1"), order.r1 || DEFAULT_PANEL_ORDER.r1);
  reorderContainer(document.querySelector<HTMLElement>("#r2"), order.r2 || DEFAULT_PANEL_ORDER.r2);
  reorderContainer(document.querySelector<HTMLElement>("#r3"), order.r3 || DEFAULT_PANEL_ORDER.r3);

  const sizes = S.panelSizes || {};
  dock.querySelectorAll<HTMLElement>("[data-pid]").forEach((el) => {
    const pid = el.dataset.pid!;
    if (pid === "r3") return;
    const customW = sizes[pid];
    if (typeof customW === "number" && customW >= 80) {
      if (pid === "mc") {
        el.style.width = `${customW}px`;
        el.style.flex = "";
      } else {
        el.style.flex = `0 0 ${customW}px`;
        el.style.width = "";
      }
    } else {
      el.style.flex = "";
      el.style.width = "";
    }
  });
}

export function refreshResizeHandles(dock: HTMLElement, editMode: boolean): void {
  dock.querySelectorAll<HTMLElement>("[data-pid]").forEach((el) => {
    const pid = el.dataset.pid!;
    if (pid === "r3") return;
    el.draggable = editMode && pid !== "mc";
    let handle = el.querySelector<HTMLElement>(":scope > .rz-handle");
    if (!handle) {
      handle = document.createElement("div");
      handle.className = "rz-handle";
      handle.dataset.rz = pid;
      handle.title = "Kéo để đổi chiều rộng · Double-click để đặt lại tự động";
      el.appendChild(handle);
    }
  });
}

export function initLayoutEditor(
  dock: HTMLElement,
  getSettings: () => DockSettings,
  isEditMode: () => boolean,
  onMutated: () => void
): void {
  // 1. Edge-drag resize via pointer capture
  let activePid: string | null = null;
  let activePanel: HTMLElement | null = null;
  let activeHandle: HTMLElement | null = null;
  let badge: HTMLElement | null = null;
  let startX = 0;
  let startW = 0;

  dock.addEventListener("pointerdown", (e) => {
    if (!isEditMode()) return;
    const handle = (e.target as HTMLElement | null)?.closest<HTMLElement>(".rz-handle");
    if (!handle?.dataset.rz) return;
    e.preventDefault();
    e.stopPropagation();

    const pid = handle.dataset.rz;
    const panel = handle.parentElement as HTMLElement;
    activePid = pid;
    activePanel = panel;
    activeHandle = handle;
    startX = e.clientX;
    startW = Math.round(panel.getBoundingClientRect().width);
    handle.classList.add("active");
    handle.setPointerCapture(e.pointerId);

    badge = document.createElement("div");
    badge.className = "rz-badge";
    badge.textContent = `${startW}px`;
    panel.appendChild(badge);
  });

  dock.addEventListener("pointermove", (e) => {
    if (!activePid || !activePanel) return;
    const S = getSettings();
    const dx = e.clientX - startX;
    const minW = activePid === "clk" ? 105 : 96;
    const maxW = Math.min(820, Math.round(window.innerWidth * 0.72));
    const nextW = Math.max(minW, Math.min(maxW, Math.round(startW + dx)));

    S.panelSizes = S.panelSizes || {};
    S.panelSizes[activePid] = nextW;
    if (activePid === "mc") {
      activePanel.style.width = `${nextW}px`;
      S.mcWidth = nextW;
    } else {
      activePanel.style.flex = `0 0 ${nextW}px`;
    }
    if (badge) badge.textContent = `${nextW}px`;
  });

  const endResize = () => {
    if (!activePid) return;
    activeHandle?.classList.remove("active");
    badge?.remove();
    badge = null;
    activePid = null;
    activePanel = null;
    activeHandle = null;
    onMutated();
  };

  dock.addEventListener("pointerup", endResize);
  dock.addEventListener("pointercancel", endResize);

  // Double-click handle to reset single panel to auto width
  dock.addEventListener("dblclick", (e) => {
    if (!isEditMode()) return;
    const handle = (e.target as HTMLElement | null)?.closest<HTMLElement>(".rz-handle");
    if (!handle?.dataset.rz) return;
    e.preventDefault();
    e.stopPropagation();
    const S = getSettings();
    if (S.panelSizes) {
      delete S.panelSizes[handle.dataset.rz];
    }
    applyCustomLayout(dock, S);
    onMutated();
  });

  // 2. Drag-and-drop panel reordering within #r1, #r2, #r3
  let dragEl: HTMLElement | null = null;
  let dragZone: HTMLElement | null = null;

  dock.addEventListener("dragstart", (e) => {
    if (!isEditMode()) return;
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-pid]");
    if (!target || target.dataset.pid === "mc" || target.dataset.pid === "r3") return;
    const parent = target.parentElement;
    if (!parent || !["r1", "r2", "r3"].includes(parent.id)) return;
    dragEl = target;
    dragZone = parent;
    target.classList.add("dg");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      try {
        e.dataTransfer.setData("text/plain", target.dataset.pid || "");
      } catch {
        // ignore
      }
    }
  });

  dock.addEventListener("dragover", (e) => {
    if (!isEditMode() || !dragEl || !dragZone) return;
    const over = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-pid]");
    if (!over || over === dragEl || over.parentElement !== dragZone) return;
    e.preventDefault();
    dragZone.querySelectorAll(".ed-over").forEach((x) => x.classList.remove("ed-over"));
    over.classList.add("ed-over");
    const r = over.getBoundingClientRect();
    dragZone.insertBefore(dragEl, e.clientX > r.left + r.width / 2 ? over.nextSibling : over);
  });

  dock.addEventListener("dragend", () => {
    if (!dragEl || !dragZone) return;
    dragEl.classList.remove("dg");
    dragZone.querySelectorAll(".ed-over").forEach((x) => x.classList.remove("ed-over"));
    const S = getSettings();
    S.panelOrder = S.panelOrder || { ...DEFAULT_PANEL_ORDER };
    const zoneId = dragZone.id as "r1" | "r2" | "r3";
    S.panelOrder[zoneId] = [...dragZone.children]
      .map((c) => (c as HTMLElement).dataset.pid)
      .filter((id): id is string => Boolean(id));
    dragEl = null;
    dragZone = null;
    onMutated();
  });
}
