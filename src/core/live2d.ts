// Lazy-loaded Live2D Cubism 4 renderer for MediaCharWidget.
// Includes procedural Cubism 4 choreography (6 dances/actions that work on ANY Live2D model),
// Eco Mode ticker pause/resume, and WebGL context-lost recovery.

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

export type Live2DActionId =
  | "pout-clingy"
  | "cute-wink"
  | "shy-peek"
  | "happy-smile"
  | "curious-tilt"
  | "sleepy-doze";

export const LIVE2D_ACTIONS: Array<{ id: Live2DActionId; label: string; durationMs: number }> = [
  { id: "pout-clingy", label: "🥺 Làm nũng phụng phịu", durationMs: 4200 },
  { id: "cute-wink", label: "😉 Nháy mắt tinh nghịch", durationMs: 3600 },
  { id: "shy-peek", label: "😳 Ngại ngùng liếc trộm", durationMs: 4200 },
  { id: "happy-smile", label: "🥰 Cười tít mắt", durationMs: 3800 },
  { id: "curious-tilt", label: "🤔 Nghiêng đầu tò mò", durationMs: 3800 },
  { id: "sleepy-doze", label: "😴 Ngái ngủ lim dim", durationMs: 4600 },
];

export interface Live2DInstance {
  lookAt: (clientX: number, clientY: number) => void;
  tap: (clientX: number, clientY: number) => void;
  setAutoAct: (enabled: boolean) => void;
  triggerRandomAction: () => string;
  triggerNextAction: () => string;
  setPaused: (paused: boolean) => void;
  refresh: () => void;
  destroy: () => void;
}

interface CubismCoreModelLike {
  setParameterValueById?: (id: string, value: number, weight?: number) => void;
}

export async function mountLive2D(container: HTMLElement, modelUrl: string): Promise<Live2DInstance> {
  await ensureCubismCore();

  const PIXI = await import("pixi.js");
  (window as unknown as Record<string, unknown>).PIXI = PIXI;
  const { Live2DModel } = await import("pixi-live2d-display/cubism4");

  const initRect = container.getBoundingClientRect();
  const initW = Math.max(140, Math.round(initRect.width || 220));
  const initH = Math.max(120, Math.round(initRect.height || 180));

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

  const onContextLost = (ev: Event) => {
    ev.preventDefault();
    app.ticker.stop();
  };
  const onContextRestored = () => {
    app.ticker.start();
    fitAndRender();
  };
  app.view.addEventListener("webglcontextlost", onContextLost, false);
  app.view.addEventListener("webglcontextrestored", onContextRestored, false);

  const model = await Live2DModel.from(modelUrl, { autoInteract: false });
  container.querySelector(".l2-loading")?.remove();

  const baseW = Math.max(1, model.internalModel?.originalWidth || model.width || 1000);
  const baseH = Math.max(1, model.internalModel?.originalHeight || model.height || 1000);

  let userZoom = 1.0;
  let basePosX = initW / 2;
  let basePosY = initH * 0.44;
  let baseScale = 0.25;

  const fitAndRender = () => {
    const nr = container.getBoundingClientRect();
    if (nr.width < 24 || nr.height < 24) return;
    const nw = Math.round(nr.width);
    const nh = Math.round(nr.height);
    app.renderer.resize(nw, nh);

    const containScale = Math.min(nw / baseW, nh / baseH);
    baseScale = containScale * 1.18 * userZoom;
    basePosX = nw / 2;
    basePosY = nh * 0.44;
    model.scale.set(baseScale);
    model.anchor.set(0.5, 0.32);
    model.position.set(basePosX, basePosY);
    model.rotation = 0;
    app.render();
  };

  app.stage.addChild(model);
  fitAndRender();
  requestAnimationFrame(fitAndRender);
  window.setTimeout(fitAndRender, 180);

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 1.08 : 0.92;
    userZoom = Math.max(0.45, Math.min(3.0, userZoom * delta));
    fitAndRender();
  };
  container.addEventListener("wheel", onWheel, { passive: false });

  const ro = new ResizeObserver(fitAndRender);
  ro.observe(container);

  // ==================== PROCEDURAL CUBISM 4 DANCE & ACTION ENGINE ====================
  const coreModel = (model.internalModel?.coreModel ?? null) as CubismCoreModelLike | null;
  const setParam = (id: string, val: number) => {
    try {
      coreModel?.setParameterValueById?.(id, val);
    } catch {
      // parameter not present on this model
    }
  };

  let activeAction: { id: Live2DActionId; startMs: number; durationMs: number } | null = null;
  let nextActionIdx = 0;
  let autoActEnabled = true;
  let paused = false;
  let autoActTimer = 0;

  const startAction = (def: (typeof LIVE2D_ACTIONS)[number]): string => {
    activeAction = { id: def.id, startMs: performance.now(), durationMs: def.durationMs };
    // Also trigger native expression if the model has any
    try {
      void model.expression();
    } catch {
      // ignore
    }
    return def.label;
  };

  const triggerRandomAction = (): string => {
    const pick = LIVE2D_ACTIONS[Math.floor(Math.random() * LIVE2D_ACTIONS.length)];
    return startAction(pick);
  };

  const triggerNextAction = (): string => {
    const pick = LIVE2D_ACTIONS[nextActionIdx % LIVE2D_ACTIONS.length];
    nextActionIdx = (nextActionIdx + 1) % LIVE2D_ACTIONS.length;
    return startAction(pick);
  };

  // Smooth per-frame procedural choreography layered directly on Cubism 4 parameters + Pixi transform
  const onTick = () => {
    if (paused) return;
    const now = performance.now();

    if (!activeAction) {
      // Subtle natural alive breathing sway even when idle
      const idleT = now * 0.0018;
      model.position.set(basePosX, basePosY + Math.sin(idleT) * 1.6);
      model.rotation = Math.sin(idleT * 0.65) * 0.012;
      return;
    }

    const elapsed = now - activeAction.startMs;
    if (elapsed >= activeAction.durationMs) {
      activeAction = null;
      model.position.set(basePosX, basePosY);
      model.rotation = 0;
      model.scale.set(baseScale);
      setParam("ParamCheek", 0);
      setParam("ParamEyeLSmile", 0);
      setParam("ParamEyeRSmile", 0);
      setParam("ParamMouthOpenY", 0);
      return;
    }

    const progress = elapsed / activeAction.durationMs;
    // Smooth cubic ease-in (18%) & ease-out (22%) for natural, gentle poses (no jerky jumps)
    const easeIn = Math.min(1, progress / 0.18);
    const easeOut = Math.min(1, (1 - progress) / 0.22);
    const smooth = (x: number) => x * x * (3 - 2 * x);
    const env = smooth(easeIn) * smooth(easeOut);
    const t = elapsed * 0.001;

    // Gentle idle breathing underneath every pose
    const breatheY = Math.sin(t * 2.1) * 1.4;
    model.position.set(basePosX, basePosY + breatheY);
    model.rotation = 0;

    switch (activeAction.id) {
      case "pout-clingy": {
        // Adorable pouting / clingy sway: tilted head, puppy-eye look up, pouty mouth, rosy cheeks
        const sway = Math.sin(t * 2.4) * 0.6;
        setParam("ParamAngleZ", (16 + sway * 5) * env);
        setParam("ParamAngleX", sway * 8 * env);
        setParam("ParamAngleY", -10 * env);
        setParam("ParamBodyAngleZ", (5 + sway * 3) * env);
        setParam("ParamEyeBallY", 0.55 * env);
        setParam("ParamEyeLOpen", 0.92);
        setParam("ParamEyeROpen", 0.92);
        setParam("ParamMouthForm", -0.65 * env);
        setParam("ParamMouthOpenY", 0.08 * env);
        setParam("ParamCheek", 0.85 * env);
        break;
      }

      case "cute-wink": {
        // Playful one-eye wink with sweet tilted head & warm smile
        setParam("ParamAngleZ", 19 * env);
        setParam("ParamAngleX", -8 * env);
        setParam("ParamAngleY", 6 * env);
        setParam("ParamBodyAngleZ", 4 * env);
        setParam("ParamEyeLOpen", Math.max(0, 1 - env * 1.15));
        setParam("ParamEyeROpen", 1);
        setParam("ParamEyeLSmile", 1.0 * env);
        setParam("ParamEyeRSmile", 0.55 * env);
        setParam("ParamMouthForm", 1.0 * env);
        setParam("ParamMouthOpenY", 0.18 * env);
        setParam("ParamCheek", 0.75 * env);
        break;
      }

      case "shy-peek": {
        // Shy turn-away with full blush, occasionally peeking back toward the user
        const peek = Math.sin(t * 1.6);
        setParam("ParamAngleX", 22 * env);
        setParam("ParamAngleY", -11 * env);
        setParam("ParamAngleZ", -14 * env);
        setParam("ParamBodyAngleX", 6 * env);
        setParam("ParamEyeBallX", (-0.65 + peek * 0.25) * env);
        setParam("ParamEyeBallY", 0.2 * env);
        setParam("ParamMouthForm", -0.25 * env);
        setParam("ParamCheek", 1.0 * env);
        break;
      }

      case "happy-smile": {
        // Soft closed-eye beaming smile with gentle warm sway
        const sway = Math.sin(t * 2.0);
        setParam("ParamAngleZ", (10 + sway * 6) * env);
        setParam("ParamAngleY", 7 * env);
        setParam("ParamBodyAngleZ", sway * 4 * env);
        setParam("ParamEyeLOpen", Math.max(0.06, 1 - 0.94 * env));
        setParam("ParamEyeROpen", Math.max(0.06, 1 - 0.94 * env));
        setParam("ParamEyeLSmile", 1.0 * env);
        setParam("ParamEyeRSmile", 1.0 * env);
        setParam("ParamMouthForm", 1.0 * env);
        setParam("ParamMouthOpenY", 0.28 * env);
        setParam("ParamCheek", 0.8 * env);
        break;
      }

      case "curious-tilt": {
        // Deep curious head tilt + wide eyes + tiny "o" mouth wondering what you're doing
        setParam("ParamAngleZ", -24 * env);
        setParam("ParamAngleX", -6 * env);
        setParam("ParamAngleY", 5 * env);
        setParam("ParamBodyAngleZ", -5 * env);
        setParam("ParamEyeLOpen", 1.0 + 0.15 * env);
        setParam("ParamEyeROpen", 1.0 + 0.15 * env);
        setParam("ParamEyeBallX", 0.25 * env);
        setParam("ParamMouthOpenY", 0.22 * env);
        setParam("ParamMouthForm", 0.15 * env);
        break;
      }

      case "sleepy-doze": {
        // Drowsy half-closed eyes, slow head nod down, then cute little wake-up lift near the end
        const nodPhase = progress < 0.72 ? Math.sin((progress / 0.72) * Math.PI * 0.85) : 0;
        const wakeLift = progress >= 0.72 ? Math.sin(((progress - 0.72) / 0.28) * Math.PI) * 10 : 0;
        setParam("ParamAngleY", (-20 * nodPhase + wakeLift) * env);
        setParam("ParamAngleZ", 12 * nodPhase * env);
        setParam("ParamBodyAngleY", -5 * nodPhase * env);
        const eyeOpen = progress < 0.72 ? Math.max(0.22, 1 - 0.78 * env) : 1.0;
        setParam("ParamEyeLOpen", eyeOpen);
        setParam("ParamEyeROpen", eyeOpen);
        setParam("ParamMouthOpenY", (progress > 0.35 && progress < 0.6 ? 0.32 : 0.05) * env);
        setParam("ParamCheek", 0.4 * env);
        break;
      }
    }
  };

  app.ticker.add(onTick);

  const scheduleNextAutoAct = () => {
    window.clearTimeout(autoActTimer);
    if (!autoActEnabled || paused) return;
    const delayMs = 9000 + Math.round(Math.random() * 8000); // 9–17 seconds
    autoActTimer = window.setTimeout(() => {
      if (!paused && autoActEnabled && !activeAction) {
        triggerRandomAction();
      }
      scheduleNextAutoAct();
    }, delayMs);
  };
  // Play a cute greeting wink 2.5s after loading so the user immediately sees her come alive!
  window.setTimeout(() => {
    if (!paused && autoActEnabled && !activeAction) {
      startAction(LIVE2D_ACTIONS[1]); // cute-wink
    }
    scheduleNextAutoAct();
  }, 2500);

  return {
    lookAt(clientX: number, clientY: number) {
      if (activeAction) return; // Don't fight choreography while dancing
      const cr = container.getBoundingClientRect();
      if (cr.width < 24 || cr.height < 24) return;
      model.focus(clientX - cr.left, clientY - cr.top);
    },
    tap(clientX: number, clientY: number) {
      const cr = container.getBoundingClientRect();
      model.tap(clientX - cr.left, clientY - cr.top);
      triggerNextAction();
    },
    setAutoAct(enabled: boolean) {
      autoActEnabled = enabled;
      if (enabled) scheduleNextAutoAct();
      else window.clearTimeout(autoActTimer);
    },
    triggerRandomAction,
    triggerNextAction,
    setPaused(isPaused: boolean) {
      paused = isPaused;
      if (isPaused) {
        window.clearTimeout(autoActTimer);
        app.ticker.stop();
      } else {
        app.ticker.start();
        fitAndRender();
        scheduleNextAutoAct();
      }
    },
    refresh() {
      fitAndRender();
      requestAnimationFrame(fitAndRender);
    },
    destroy() {
      window.clearTimeout(autoActTimer);
      app.ticker.remove(onTick);
      app.view.removeEventListener("webglcontextlost", onContextLost);
      app.view.removeEventListener("webglcontextrestored", onContextRestored);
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
