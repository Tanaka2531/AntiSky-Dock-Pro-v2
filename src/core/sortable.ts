export function sortable<T, K = unknown>(
  box: HTMLElement,
  sel: string,
  arr: T[],
  after: (keep?: K) => void,
  keepFn?: () => K,
  onStart?: () => void
): void {
  let el: HTMLElement | null = null;
  let keep: K | undefined;

  box.addEventListener("dragstart", (e) => {
    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>(sel);
    if (!t || !t.dataset.i || t.dataset.i === "+") return;
    el = t;
    keep = keepFn ? keepFn() : undefined;
    t.classList.add("dg");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      try {
        e.dataTransfer.setData("text/plain", "x");
      } catch {
        // ignore
      }
    }
    onStart?.();
  });

  box.addEventListener("dragover", (e) => {
    if (!el) return;
    e.preventDefault();
    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>(sel);
    if (!t || t === el || t.dataset.i === "+") return;
    const r = t.getBoundingClientRect();
    box.insertBefore(el, e.clientX > r.left + r.width / 2 ? t.nextSibling : t);
  });

  box.addEventListener("dragend", () => {
    if (!el) return;
    const order = [...box.querySelectorAll<HTMLElement>(sel)]
      .filter((x) => x.dataset.i && x.dataset.i !== "+")
      .map((x) => Number(x.dataset.i));
    const next = order.map((i) => arr[i]);
    arr.splice(0, arr.length, ...next);
    el = null;
    after(keep);
  });
}
