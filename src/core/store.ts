import {
  cloneDefaultVerticalLayout,
  cloneDefaultWidgetLayout,
  DEFAULT_SETTINGS,
  INITIAL_SCENES,
  INITIAL_SHORTCUTS,
  isVerticalEdge,
  LAYOUT_PRESETS,
  migrateSettings,
  normalizeWidgetLayout,
  pad,
  ymd,
  type CalendarState,
  type ClipItem,
  type DockSettings,
  type LayoutPresetId,
  type PersistedAppState,
  type PersistedMediaFrame,
  type SceneItem,
  type ShortcutItem,
  type VerticalWidgetItem,
  type WidgetLayoutItem,
} from "./state";
import { isTauri, loadAppState, mediaProtocolUrl, saveAppState } from "./tauri-bridge";

export interface MediaFrameRuntime extends PersistedMediaFrame {
  video: string | null;
  img: string | null;
}

export type StoreListener = (reason: string) => void;

export class AppStore {
  public settings: DockSettings = {
    ...DEFAULT_SETTINGS,
    widgetLayout: cloneDefaultWidgetLayout(),
    verticalLayout: cloneDefaultVerticalLayout(),
  };
  public calendar: CalendarState = { notes: {}, rem: [] };
  public mediaFrame: MediaFrameRuntime = {
    mode: "char",
    video: null,
    img: null,
    videoFile: null,
    imgFile: null,
    yt: null,
    live2dUrl: null,
    live2dFile: null,
  };
  public shortcuts: ShortcutItem[] = INITIAL_SHORTCUTS.map((s) => ({ ...s }));
  public scenes: SceneItem[] = INITIAL_SCENES.map((s) => ({
    ...s,
    cfg: { ...s.cfg },
    apps: [...s.apps],
  }));
  public activeScene = -1;
  public clips: ClipItem[] = [
    { t: "php artisan migrate:fresh --seed", pin: true },
    { t: "https://claude.ai/new", pin: false },
    { t: "npm run dev", pin: false },
  ];

  // Layout undo stack (saves both horizontal & vertical profiles independently)
  private layoutUndoStack: Array<{
    horizontal: WidgetLayoutItem[];
    vertical: VerticalWidgetItem[];
  }> = [];
  private listeners = new Set<StoreListener>();
  private isHydrating = false;
  private hasHydrated = false;
  private persistTimer = 0;

  constructor() {
    this.seedDefaultCalendar();
  }

  private seedDefaultCalendar(): void {
    const n = new Date();
    const d = new Date(n.getTime() + 90_000);
    this.calendar.notes[ymd(n)] = ["Hoàn thiện giao diện dock", "Chọn model Live2D"];
    this.calendar.rem = [
      {
        id: 1,
        date: ymd(d),
        time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
        text: "Nghỉ giải lao 5 phút",
        fired: false,
      },
    ];
  }

  public subscribe(fn: StoreListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public notify(reason: string): void {
    this.listeners.forEach((fn) => fn(reason));
  }

  public pushLayoutUndoSnapshot(): void {
    this.layoutUndoStack.push({
      horizontal: this.settings.widgetLayout.map((w) => ({ ...w })),
      vertical: this.settings.verticalLayout.map((w) => ({ ...w })),
    });
    if (this.layoutUndoStack.length > 15) {
      this.layoutUndoStack.shift();
    }
  }

  public canUndoLayout(): boolean {
    return this.layoutUndoStack.length > 0;
  }

  public undoLayout(): boolean {
    const prev = this.layoutUndoStack.pop();
    if (!prev) return false;
    this.settings.widgetLayout = prev.horizontal;
    this.settings.verticalLayout = prev.vertical;
    this.notify("layout");
    this.schedulePersist();
    return true;
  }

  public patchSettings(patch: Partial<DockSettings>, reason = "settings"): void {
    const nextPatch = { ...patch };
    if ("autoHideMode" in nextPatch && nextPatch.autoHideMode !== undefined) {
      nextPatch.auto = nextPatch.autoHideMode !== "off";
      if (nextPatch.autoHideMode === "off") {
        nextPatch.autoHideOnSwitch = false;
      }
    }
    Object.assign(this.settings, nextPatch);
    this.notify(reason);
    this.schedulePersist();
  }

  public applyPreset(presetId: LayoutPresetId): void {
    const preset = LAYOUT_PRESETS[presetId];
    if (!preset) return;
    this.pushLayoutUndoSnapshot();
    Object.assign(this.settings, preset.visibility, { col: false });
    this.settings.widgetLayout = normalizeWidgetLayout(preset.items);
    this.notify("layout");
    this.schedulePersist();
  }

  public resetLayout(): void {
    this.pushLayoutUndoSnapshot();
    if (isVerticalEdge(this.settings.pos)) {
      this.settings.verticalWidth = 310;
      this.settings.verticalLayout = cloneDefaultVerticalLayout();
    } else {
      this.settings.mcSide = "left";
      this.settings.rowHeight = 92;
      this.settings.widgetLayout = cloneDefaultWidgetLayout();
    }
    this.notify("layout");
    this.schedulePersist();
  }

  public safeResetAllPositionAndLayout(): void {
    this.settings.pos = "bottom";
    this.settings.layout = "full";
    this.settings.col = false;
    this.settings.off = false;
    this.settings.pinnedBar = false;
    this.settings.widthMode = "compact";
    this.settings.autoHideMode = "off";
    this.settings.auto = false;
    this.settings.autoHideOnSwitch = false;
    this.settings.verticalWidth = 310;
    this.settings.rowHeight = 92;
    this.settings.widgetLayout = cloneDefaultWidgetLayout();
    this.settings.verticalLayout = cloneDefaultVerticalLayout();
    this.notify("safe-reset");
    this.schedulePersist();
  }

  public schedulePersist(): void {
    if (!isTauri() || this.isHydrating || !this.hasHydrated) return;
    window.clearTimeout(this.persistTimer);
    this.persistTimer = window.setTimeout(() => this.persistNow(), 180);
  }

  public persistNow(): void {
    if (!isTauri() || this.isHydrating || !this.hasHydrated) return;
    window.clearTimeout(this.persistTimer);
    const payload: PersistedAppState = {
      settings: {
        ...this.settings,
        off: false,
        col: false,
      },
      calendar: this.calendar,
      mediaFrame: {
        mode: this.mediaFrame.mode,
        videoFile: this.mediaFrame.videoFile,
        imgFile: this.mediaFrame.imgFile,
        yt: this.mediaFrame.yt,
        live2dUrl: this.mediaFrame.live2dUrl,
        live2dFile: this.mediaFrame.live2dFile,
      },
      shortcuts: this.shortcuts,
      scenes: this.scenes,
      activeScene: this.activeScene,
      clips: this.clips.slice(0, 20),
    };
    void saveAppState(payload);
  }

  public async hydrate(): Promise<void> {
    if (!isTauri()) {
      this.hasHydrated = true;
      return;
    }
    this.isHydrating = true;
    try {
      const saved = await loadAppState();
      if (!saved) return;

      this.settings = migrateSettings(saved.settings);
      // Legacy toggles removed from Settings UI; force off so saved state never gets stuck active
      this.settings.pinnedBar = false;
      this.settings.hideTaskbarOnly = false;
      // Restore strip window was removed; prevent "line" auto-hide from making the dock invisible
      if (this.settings.autoHideMode === "line") {
        this.settings.autoHideMode = "off";
      }

      if (saved.calendar) {
        this.calendar.notes = saved.calendar.notes || {};
        this.calendar.rem = saved.calendar.rem || [];
      }
      if (saved.mediaFrame) {
        this.mediaFrame.mode = saved.mediaFrame.mode || "char";
        this.mediaFrame.videoFile = saved.mediaFrame.videoFile || null;
        this.mediaFrame.imgFile = saved.mediaFrame.imgFile || null;
        this.mediaFrame.video = this.mediaFrame.videoFile
          ? mediaProtocolUrl(this.mediaFrame.videoFile)
          : null;
        this.mediaFrame.img = this.mediaFrame.imgFile
          ? mediaProtocolUrl(this.mediaFrame.imgFile)
          : null;
        this.mediaFrame.yt = saved.mediaFrame.yt || null;
        this.mediaFrame.live2dUrl = saved.mediaFrame.live2dUrl || null;
        this.mediaFrame.live2dFile = saved.mediaFrame.live2dFile || null;
      }
      if (Array.isArray(saved.shortcuts) && saved.shortcuts.length) {
        const cleaned = saved.shortcuts.filter(
          (s) =>
            s &&
            s.action !== "scene" &&
            s.action !== "tnext" &&
            s.action !== "tprev" &&
            s.action !== "col" &&
            (s.combo || "").trim().toLowerCase() !== "alt+s"
        );
        this.shortcuts.splice(0, this.shortcuts.length, ...(cleaned.length ? cleaned : INITIAL_SHORTCUTS));
      }
      if (Array.isArray(saved.scenes) && saved.scenes.length) {
        this.scenes.splice(0, this.scenes.length, ...saved.scenes);
        this.activeScene = typeof saved.activeScene === "number" ? saved.activeScene : -1;
      }
      if (Array.isArray(saved.clips) && saved.clips.length) {
        this.clips.splice(0, this.clips.length, ...saved.clips);
      }

      this.notify("hydrated");
    } finally {
      this.isHydrating = false;
      this.hasHydrated = true;
    }
  }
}
