export function sortable<T, K = unknown>(
  box: HTMLElement,
  sel: string,
  arr: T[],
  after: (keep?: K) => void,
  keepFn?: () => K,
  onStart?: () => void,
  onMerge?: (dragIdx: number, targetEl: HTMLElement) => void
): void {
  let el: HTMLElement | null = null;
  let dragIdx = -1;
  let keep: K | undefined;
  let mergeTarget: HTMLElement | null = null;

  const clearMerge = () => {
    if (mergeTarget) {
      mergeTarget.classList.remove("merge-target");
      mergeTarget = null;
    }
  };

  box.addEventListener("dragstart", (e) => {
    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>(sel);
    if (!t || !t.dataset.i || t.dataset.i === "+") return;
    el = t;
    dragIdx = Number(t.dataset.i);
    keep = keepFn ? keepFn() : undefined;
    clearMerge();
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

    // Check smartphone-style merge onto an existing App Folder
    if (onMerge) {
      const folderEl = (e.target as HTMLElement | null)?.closest<HTMLElement>(".ai.app-folder");
      if (folderEl) {
        if (mergeTarget !== folderEl) {
          clearMerge();
          mergeTarget = folderEl;
          folderEl.classList.add("merge-target");
        }
        return;
      }
    }

    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>(sel);
    if (!t || t === el || t.dataset.i === "+") {
      clearMerge();
      return;
    }

    const r = t.getBoundingClientRect();
    // Center 52% zone of target icon triggers smartphone-style folder creation!
    if (onMerge) {
      const inCenterX = e.clientX >= r.left + r.width * 0.24 && e.clientX <= r.right - r.width * 0.24;
      const inCenterY = e.clientY >= r.top + r.height * 0.24 && e.clientY <= r.bottom - r.height * 0.24;
      if (inCenterX && inCenterY) {
        if (mergeTarget !== t) {
          clearMerge();
          mergeTarget = t;
          t.classList.add("merge-target");
        }
        return;
      }
    }

    clearMerge();
    box.insertBefore(el, e.clientX > r.left + r.width / 2 ? t.nextSibling : t);
  });

  box.addEventListener("dragend", () => {
    if (!el) return;
    el.classList.remove("dg");
    const targetForMerge = mergeTarget;
    const fromIdx = dragIdx;
    clearMerge();
    el = null;
    dragIdx = -1;

    if (onMerge && targetForMerge && fromIdx >= 0) {
      onMerge(fromIdx, targetForMerge);
      return;
    }

    const order = [...box.querySelectorAll<HTMLElement>(sel)]
      .filter((x) => x.dataset.i && x.dataset.i !== "+")
      .map((x) => Number(x.dataset.i));
    const next = order.map((i) => arr[i]);
    arr.splice(0, arr.length, ...next);
    after(keep);
  });
}
