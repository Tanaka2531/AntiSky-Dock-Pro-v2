// Lazy-loaded Live2D Cubism 4 renderer for the #mc Character panel.
// Loads PixiJS + pixi-live2d-display ONLY when the user selects Live2D mode.

let cubismCorePromise: Promise<void> | null = null;

function ensureCubismCore(): Promise<void> {
  if ((window as unknown as Record<string, unknown>).Live2DCubismCore) {
    return Promise.resolve();
  }
  if (cubismCorePromise) return cubismCorePromise;
  cubismCorePromise = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Không tải được Live2D Cubism Core"));
    document.head.appendChild(s);
  });
  return cubismCorePromise;
}

export interface Live2DInstance {
  lookAt: (clientX: number, clientY: number) => void;
  tap: (clientX: number, clientY: number) => void;
  refresh: () => void;
  destroy: () => void;
}

export async function mountLive2D(container: HTMLElement, modelUrl: string): Promise<Live2DInstance> {
  await ensureCubismCore();

  const PIXI = await import("pixi.js");
  (window as unknown as Record<string, unknown>).PIXI = PIXI;
  const { Live2DModel } = await import("pixi-live2d-display/cubism4");

  const initRect = container.getBoundingClientRect();
  const initW = Math.max(180, Math.round(initRect.width || 220));
  const initH = Math.max(150, Math.round(initRect.height || 180));

  const app = new PIXI.Application({
    width: initW,
    height: initH,
    backgroundAlpha: 0,
    antialias: true,
    autoDensity: true,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
  });

  app.view.style.position = "absolute";
  app.view.style.inset = "0";
  app.view.style.width = "100%";
  app.view.style.height = "100%";
  app.view.style.pointerEvents = "none";
  container.prepend(app.view);

  const model = await Live2DModel.from(modelUrl, { autoInteract: false });
  container.querySelector(".l2-loading")?.remove();

  // Capture unscaled intrinsic dimensions once so repeated resizes never compound scale
  const baseW = Math.max(1, model.internalModel?.originalWidth || model.width || 1000);
  const baseH = Math.max(1, model.internalModel?.originalHeight || model.height || 1000);

  let userZoom = 1.0;

  const fitAndRender = () => {
    const nr = container.getBoundingClientRect();
    // Skip resizing when container is hidden (display: none in mini mode or dock off)
    if (nr.width < 24 || nr.height < 24) return;
    const nw = Math.round(nr.width);
    const nh = Math.round(nr.height);
    app.renderer.resize(nw, nh);

    const containScale = Math.min(nw / baseW, nh / baseH);
    const finalScale = containScale * 1.18 * userZoom;
    model.scale.set(finalScale);
    model.anchor.set(0.5, 0.32);
    model.position.set(nw / 2, nh * 0.44);
    app.render();
  };

  app.stage.addChild(model);
  fitAndRender();
  requestAnimationFrame(fitAndRender);
  window.setTimeout(fitAndRender, 180);

  // Mouse wheel zoom inside #mc to frame any Live2D model cleanly
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 1.08 : 0.92;
    userZoom = Math.max(0.45, Math.min(3.0, userZoom * delta));
    fitAndRender();
  };
  container.addEventListener("wheel", onWheel, { passive: false });

  const ro = new ResizeObserver(fitAndRender);
  ro.observe(container);

  return {
    lookAt(clientX: number, clientY: number) {
      const cr = container.getBoundingClientRect();
      if (cr.width < 24 || cr.height < 24) return;
      model.focus(clientX - cr.left, clientY - cr.top);
    },
    tap(clientX: number, clientY: number) {
      const cr = container.getBoundingClientRect();
      model.tap(clientX - cr.left, clientY - cr.top);
      try {
        void model.expression();
      } catch {
        // model may not have expressions
      }
    },
    refresh() {
      fitAndRender();
      requestAnimationFrame(fitAndRender);
    },
    destroy() {
      container.removeEventListener("wheel", onWheel);
      ro.disconnect();
      try {
        model.destroy();
      } catch {
        // ignore
      }
      try {
        app.destroy(true, { children: true });
      } catch {
        // ignore
      }
    },
  };
}
