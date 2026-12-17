import type { WidgetId } from "../core/state";

export interface DockWidget {
  readonly id: WidgetId;
  readonly el: HTMLElement;
  update?(): void;
  destroy?(): void;
}

export function createWidgetCard(id: WidgetId, extraClass: string, title?: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `widget-card ${extraClass}`;
  el.dataset.wid = id;
  if (title) el.title = title;
  return el;
}
