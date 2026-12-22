export type LayoutMode = "full" | "row" | "mini";
export type ThemeMode =
  | "night"
  | "light"
  | "graphite"
  | "aurora"
  | "dark-glass"
  | "catppuccin"
  | "frost";
export type DockPos = "top" | "bottom" | "left" | "right";
export type AutoHideMode = "off" | "mini" | "line" | "intellihide";
export type DockWidthMode = "compact" | "wide" | "full";
export type RightActionId = "notif" | "qs" | "taskmgr" | "settings";
export const DEFAULT_RIGHT_ACTIONS: RightActionId[] = ["notif", "qs", "taskmgr", "settings"];

export type WidgetId =
  | "mc"
  | "clk"
  | "apps"
  | "tabs"
  | "np"
  | "sc"
  | "wscn"
  | "wsys"
  | "wwx"
  | "wvol"
  | "wclip";

export interface WidgetLayoutItem {
  id: WidgetId;
  order: number;
  col: number; // 1..12 explicit grid column start (Horizontal profile)
  row: number; // 1..4 explicit grid row start (Horizontal profile)
  colSpan: number; // 1..12 in horizontal Bento Grid
  rowSpan: number; // 1..2 in horizontal Bento Grid
  minHeight?: number;
}

export interface VerticalWidgetItem {
  id: WidgetId;
  order: number;
  spanFull: boolean; // spans 2 cols when verticalWidth >= 410
  heightPx: number; // explicit height in vertical sidebar (64..340)
}

export interface AppFolderEntry {
  id: string;
  name: string;
  path: string;
  iconDataUrl?: string | null;
  hwnd?: number | null;
  running?: boolean;
  active?: boolean;
}

export interface AppFolder {
  id: string;
  name: string;
  color?: string;
  showNames?: boolean;
  apps: AppFolderEntry[];
}

export type LayoutPresetId = "minimal" | "pro" | "dashboard";

export interface DockSettings {
  schemaVersion: number;
  layout: LayoutMode;
  th: ThemeMode;
  pos: DockPos;
  widthMode: DockWidthMode;
  verticalWidth: number;
  rowHeight: number;
  mcWidth: number;
  npWidth: number;
  size: number;
  dockPad?: number;
  iconPad?: number;
  dockOffset?: number;
  iconRadius: number;
  mag: number;
  col: boolean;
  off: boolean;
  showClock: boolean;
  showTabs: boolean;
  sc: boolean;
  np: boolean;
  mc: boolean;
  auto: boolean; // deprecated v1 flag, always kept in sync with autoHideMode !== "off"
  autoHideMode: AutoHideMode;
  autoHideDelay: number;
  wsys: boolean;
  wwx: boolean;
  wvol: boolean;
  wclip: boolean;
  wscn: boolean;
  lg: boolean;
  blur: number;
  dynamicWallpaperAccent: boolean;
  wallpaperAccentHex?: string;
  adaptiveGlass: boolean;
  audioVisualizer: boolean;
  customCss: string;
  appFolders: AppFolder[];
  hideTaskbarOnly: boolean;
  replaceTaskbar: boolean;
  pinnedBar: boolean;
  autoHideFullscreen: boolean;
  autoHideOnSwitch: boolean;
  autoCheckUpdate: boolean;
  compactControls: boolean;
  pro2Bar?: boolean;
  pro2UnifiedBar?: boolean;
  rightActions?: RightActionId[];
  dockBgColor?: string;
  dockOpacity?: number;
  desktopWidget?: boolean;
  desktopWidgetTheme?: "aurora" | "ring" | "corner" | "stack" | "ribbon" | "edge";
  desktopWidgetThemeBg?: boolean;
  desktopWidgetClockColor?: "auto" | "light" | "dark";
  desktopWidgetPos?: "center" | "top-center" | "top-left" | "top-right";
  desktopWidgetScale?: number;
  desktopWidgetOpacity?: number;
  desktopWidgetShowMusic?: boolean;
  desktopWidgetShowLunar?: boolean;
  desktopWidgetShowSys?: boolean;
  activeProfile?: "work" | "game";
  preGameDesktopWidget?: boolean;
  preGameDynamicIsland?: boolean;
  preGameAudioVisualizer?: boolean;
  geminiApiKey?: string;
  geminiModel?: string;
  geminiModelsList?: string[];
  geminiSystemPrompt?: string;
  centerApps: boolean;
  miniWidgets: WidgetId[];
  dynamicIsland: boolean;
  dynamicIslandAutoHide: boolean;
  dynamicIslandReportsOnly: boolean;
  nasaniReportAlerts: boolean;
  ecoMode: boolean;
  lowEndMode?: boolean;
  hideShortcutArrow?: boolean;
  githubRepo: string;
  monitorIndex: number;
  mcSide: "left" | "right";
  widgetLayout: WidgetLayoutItem[];
  verticalLayout: VerticalWidgetItem[];
  // Kept for backward compatibility with v1 backups
  panelSizes?: Record<string, number>;
  panelOrder?: {
    r1: string[];
    r2: string[];
    r3: string[];
  };
}

export interface MonitorInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  scale: number;
  isPrimary: boolean;
}

export interface AppItem {
  name: string;
  icon: string;
  color: string;
  running: boolean;
}

export interface AppWindowInfo {
  hwnd: number;
  title: string;
  active: boolean;
}

export interface DockAppEntry {
  id: string;
  name: string;
  path: string;
  iconDataUrl: string | null;
  running: boolean;
  active: boolean;
  pinned: boolean;
  hwnd: number | null;
  windowCount: number;
  title: string;
  badgeCount?: number;
  windows?: AppWindowInfo[];
}

export interface SystemStatus {
  online: boolean;
  layout: string;
}

export interface InstalledAppEntry {
  name: string;
  path: string;
  iconDataUrl: string | null;
}

export interface MediaState {
  hasSession: boolean;
  title: string;
  artist: string;
  sourceApp?: string;
  playing: boolean;
  position: number;
  duration: number;
  coverDataUrl: string | null;
}

export interface AudioOutputDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface QuickTogglesState {
  wifi: boolean;
  bluetooth: boolean;
  airplane: boolean;
  batterySaver: boolean;
  nightLight: boolean;
  hotspot: boolean;
}

export interface WeatherForecastPayload {
  city: string;
  temp: number;
  condition: string;
  icon: string;
  high: number;
  low: number;
  humidity: number;
  wind: number;
  hourly: Array<{ label: string; icon: string; temp: number }>;
}

export interface AudioState {
  volume: number;
  muted: boolean;
}

export interface SystemStats {
  cpu: number;
  ram: number;
  gpu: number | null;
  temp: number | null;
}

export interface PersistedMediaFrame {
  mode: "char" | "video" | "img" | "yt" | "live2d";
  videoFile: string | null;
  imgFile: string | null;
  yt: string | null;
  live2dUrl?: string | null;
  live2dFile?: string | null;
}

export interface PersistedAppState {
  settings: Partial<DockSettings>;
  calendar: CalendarState;
  mediaFrame: PersistedMediaFrame;
  shortcuts: ShortcutItem[];
  scenes: SceneItem[];
  activeScene: number;
  clips: ClipItem[];
}

export interface TabItem {
  id?: number;
  windowId?: number;
  clientId?: number;
  browser?: string;
  title: string;
  url: string;
  color: string;
  favIconUrl?: string | null;
  active?: boolean;
  previewDataUrl?: string | null;
}

export interface TrackItem {
  title: string;
  artist: string;
  duration: number;
  colors: [string, string];
}

export type MacroType = "app" | "url" | "keys";

export interface ShortcutItem {
  label: string;
  combo: string;
  action: string | null;
  hidden?: boolean;
  macroType?: MacroType;
  macroValue?: string;
}

export interface SceneItem {
  n: string;
  i: string;
  cfg: Partial<DockSettings>;
  apps: string[];
}

export interface ReminderItem {
  id: number;
  date: string;
  time: string;
  text: string;
  fired: boolean;
}

export interface ClipItem {
  t: string;
  pin: boolean;
}

export interface CalendarState {
  notes: Record<string, string[]>;
  rem: ReminderItem[];
}

export interface TabPreviewPayload {
  tabId?: number | null;
  title: string;
  url: string;
  color: string;
  previewDataUrl?: string | null;
  x: number;
  y: number;
}

export interface NotificationPayload {
  title: string;
  body: string;
}

export const DEFAULT_WIDGET_LAYOUT: WidgetLayoutItem[] = [
  // Row 1 (12/12): mc (1..2, 2 rows) + clk (3..4) + apps (5..8) + tabs (9..12)
  { id: "mc", order: 0, col: 1, row: 1, colSpan: 2, rowSpan: 2, minHeight: 168 },
  { id: "clk", order: 1, col: 3, row: 1, colSpan: 2, rowSpan: 1, minHeight: 88 },
  { id: "apps", order: 2, col: 5, row: 1, colSpan: 4, rowSpan: 1, minHeight: 92 },
  { id: "tabs", order: 3, col: 9, row: 1, colSpan: 4, rowSpan: 1, minHeight: 96 },
  // Row 2 (12/12): (mc occupies 1..2) + np (3..6) + sc (7..12)
  { id: "np", order: 4, col: 3, row: 2, colSpan: 4, rowSpan: 1, minHeight: 86 },
  { id: "sc", order: 5, col: 7, row: 2, colSpan: 6, rowSpan: 1, minHeight: 96 },
  // Row 3 (12/12): wscn (1..2) + wsys (3..4) + wwx (5..7) + wvol (8..9) + wclip (10..12)
  { id: "wscn", order: 6, col: 1, row: 3, colSpan: 2, rowSpan: 1, minHeight: 74 },
  { id: "wsys", order: 7, col: 3, row: 3, colSpan: 2, rowSpan: 1, minHeight: 82 },
  { id: "wwx", order: 8, col: 5, row: 3, colSpan: 3, rowSpan: 1, minHeight: 88 },
  { id: "wvol", order: 9, col: 8, row: 3, colSpan: 2, rowSpan: 1, minHeight: 76 },
  { id: "wclip", order: 10, col: 10, row: 3, colSpan: 3, rowSpan: 1, minHeight: 96 },
];

export const LAYOUT_PRESETS: Record<
  LayoutPresetId,
  {
    visibility: Partial<DockSettings>;
    items: WidgetLayoutItem[];
  }
> = {
  minimal: {
    visibility: {
      layout: "full",
      mc: false,
      showClock: true,
      showTabs: false,
      np: true,
      sc: false,
      wscn: false,
      wsys: false,
      wwx: false,
      wvol: true,
      wclip: false,
    },
    items: [
      { id: "clk", order: 0, col: 1, row: 1, colSpan: 2, rowSpan: 1, minHeight: 84 },
      { id: "apps", order: 1, col: 3, row: 1, colSpan: 5, rowSpan: 1, minHeight: 92 },
      { id: "np", order: 2, col: 8, row: 1, colSpan: 3, rowSpan: 1, minHeight: 84 },
      { id: "wvol", order: 3, col: 11, row: 1, colSpan: 2, rowSpan: 1, minHeight: 76 },
    ],
  },
  pro: {
    visibility: {
      layout: "full",
      mc: true,
      showClock: true,
      showTabs: true,
      np: true,
      sc: true,
      wscn: false,
      wsys: true,
      wwx: false,
      wvol: true,
      wclip: false,
    },
    items: [
      { id: "mc", order: 0, col: 1, row: 1, colSpan: 2, rowSpan: 2, minHeight: 168 },
      { id: "clk", order: 1, col: 3, row: 1, colSpan: 2, rowSpan: 1, minHeight: 88 },
      { id: "apps", order: 2, col: 5, row: 1, colSpan: 4, rowSpan: 1, minHeight: 92 },
      { id: "tabs", order: 3, col: 9, row: 1, colSpan: 4, rowSpan: 1, minHeight: 96 },
      { id: "np", order: 4, col: 3, row: 2, colSpan: 3, rowSpan: 1, minHeight: 86 },
      { id: "sc", order: 5, col: 6, row: 2, colSpan: 3, rowSpan: 1, minHeight: 96 },
      { id: "wsys", order: 6, col: 9, row: 2, colSpan: 2, rowSpan: 1, minHeight: 82 },
      { id: "wvol", order: 7, col: 11, row: 2, colSpan: 2, rowSpan: 1, minHeight: 76 },
    ],
  },
  dashboard: {
    visibility: {
      layout: "full",
      mc: true,
      showClock: true,
      showTabs: true,
      np: true,
      sc: true,
      wscn: true,
      wsys: true,
      wwx: true,
      wvol: true,
      wclip: true,
    },
    items: DEFAULT_WIDGET_LAYOUT.map((i) => ({ ...i })),
  },
};

export function cloneDefaultWidgetLayout(): WidgetLayoutItem[] {
  return DEFAULT_WIDGET_LAYOUT.map((item) => ({ ...item }));
}

export const DEFAULT_VERTICAL_LAYOUT: VerticalWidgetItem[] = [
  { id: "mc", order: 0, spanFull: true, heightPx: 168 },
  { id: "clk", order: 1, spanFull: true, heightPx: 92 },
  { id: "apps", order: 2, spanFull: true, heightPx: 112 },
  { id: "tabs", order: 3, spanFull: true, heightPx: 96 },
  { id: "np", order: 4, spanFull: true, heightPx: 88 },
  { id: "wwx", order: 5, spanFull: false, heightPx: 92 },
  { id: "wscn", order: 6, spanFull: false, heightPx: 82 },
  { id: "wsys", order: 7, spanFull: false, heightPx: 86 },
  { id: "wvol", order: 8, spanFull: false, heightPx: 78 },
  { id: "sc", order: 9, spanFull: true, heightPx: 104 },
  { id: "wclip", order: 10, spanFull: true, heightPx: 100 },
];

export function cloneDefaultVerticalLayout(): VerticalWidgetItem[] {
  return DEFAULT_VERTICAL_LAYOUT.map((item) => ({ ...item }));
}

export function normalizeRightActions(raw?: unknown): RightActionId[] {
  if (!Array.isArray(raw)) return [...DEFAULT_RIGHT_ACTIONS];
  const valid = new Set<RightActionId>(DEFAULT_RIGHT_ACTIONS);
  const out: RightActionId[] = [];
  for (const item of raw) {
    if (typeof item === "string" && valid.has(item as RightActionId) && !out.includes(item as RightActionId)) {
      out.push(item as RightActionId);
    }
  }
  return out;
}

export function normalizeVerticalLayout(raw?: VerticalWidgetItem[]): VerticalWidgetItem[] {
  const byId = new Map<WidgetId, VerticalWidgetItem>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || !item.id) continue;
      const def = DEFAULT_VERTICAL_LAYOUT.find((d) => d.id === item.id);
      if (!def) continue;
      byId.set(item.id, {
        id: item.id,
        order: typeof item.order === "number" ? item.order : def.order,
        spanFull: typeof item.spanFull === "boolean" ? item.spanFull : def.spanFull,
        heightPx: Math.max(60, Math.min(340, Math.round(item.heightPx || def.heightPx))),
      });
    }
  }
  for (const def of DEFAULT_VERTICAL_LAYOUT) {
    if (!byId.has(def.id)) {
      byId.set(def.id, { ...def });
    }
  }
  return [...byId.values()]
    .sort((a, b) => a.order - b.order)
    .map((item, idx) => ({ ...item, order: idx }));
}

export const DEFAULT_SETTINGS: DockSettings = {
  schemaVersion: 2,
  layout: "full",
  th: "night",
  pos: "bottom",
  widthMode: "compact",
  verticalWidth: 310,
  rowHeight: 92,
  mcWidth: 220,
  npWidth: 280,
  size: 46,
  dockPad: 10,
  iconPad: 4,
  iconRadius: 22,
  mag: 1.55,
  col: false,
  off: false,
  showClock: true,
  showTabs: true,
  sc: true,
  np: true,
  mc: true,
  auto: false,
  autoHideMode: "off",
  autoHideDelay: 6,
  wsys: true,
  wwx: true,
  wvol: true,
  wclip: true,
  wscn: true,
  lg: false,
  blur: 20,
  dynamicWallpaperAccent: false,
  wallpaperAccentHex: "",
  adaptiveGlass: false,
  audioVisualizer: true,
  customCss: "",
  appFolders: [],
  hideTaskbarOnly: false,
  replaceTaskbar: false,
  pinnedBar: false,
  autoHideFullscreen: true,
  autoHideOnSwitch: false,
  autoCheckUpdate: true,
  compactControls: false,
  rightActions: [...DEFAULT_RIGHT_ACTIONS],
  centerApps: false,
  miniWidgets: ["clk", "apps", "np"],
  dynamicIsland: false,
  dynamicIslandAutoHide: false,
  dynamicIslandReportsOnly: false,
  nasaniReportAlerts: true,
  ecoMode: false,
  hideShortcutArrow: true,
  githubRepo: "antisky-stack/AntiSky-Dock-Pro-v2",
  monitorIndex: 0,
  mcSide: "left",
  widgetLayout: cloneDefaultWidgetLayout(),
  verticalLayout: cloneDefaultVerticalLayout(),
};

export function normalizeWidgetLayout(raw?: WidgetLayoutItem[]): WidgetLayoutItem[] {
  const byId = new Map<WidgetId, WidgetLayoutItem>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || !item.id) continue;
      const def = DEFAULT_WIDGET_LAYOUT.find((d) => d.id === item.id);
      if (!def) continue;
      const colSpan = Math.max(1, Math.min(12, Math.round(item.colSpan || def.colSpan)));
      const rowSpan = Math.max(1, Math.min(2, Math.round(item.rowSpan || def.rowSpan)));
      const rawCol = typeof item.col === "number" ? Math.round(item.col) : def.col;
      const rawRow = typeof item.row === "number" ? Math.round(item.row) : def.row;
      byId.set(item.id, {
        id: item.id,
        order: typeof item.order === "number" ? item.order : def.order,
        col: Math.max(1, Math.min(13 - colSpan, rawCol)),
        row: Math.max(1, Math.min(4, rawRow)),
        colSpan,
        rowSpan,
        minHeight:
          typeof item.minHeight === "number"
            ? Math.max(56, Math.min(360, Math.round(item.minHeight)))
            : def.minHeight,
      });
    }
  }
  for (const def of DEFAULT_WIDGET_LAYOUT) {
    if (!byId.has(def.id)) {
      byId.set(def.id, { ...def });
    }
  }
  return [...byId.values()]
    .sort((a, b) => a.order - b.order)
    .map((item, idx) => ({ ...item, order: idx }));
}

export function migrateSettings(raw?: Partial<DockSettings> | null): DockSettings {
  const merged: DockSettings = {
    ...DEFAULT_SETTINGS,
    ...(raw || {}),
    schemaVersion: 2,
    off: false,
    col: false,
  };

  // Validate edge
  if (!["top", "bottom", "left", "right"].includes(merged.pos)) {
    merged.pos = "bottom";
  }

  // Strictly normalize autoHideMode so legacy `auto` flag NEVER causes phantom auto-collapse
  if (!["off", "mini", "line"].includes(merged.autoHideMode)) {
    merged.autoHideMode = raw?.auto ? "mini" : "off";
  }
  merged.auto = merged.autoHideMode !== "off";
  if (merged.autoHideMode === "off") {
    merged.autoHideOnSwitch = false;
  }

  merged.verticalWidth = Math.max(220, Math.min(560, Number(merged.verticalWidth) || 310));
  merged.rowHeight = Math.max(68, Math.min(150, Number(merged.rowHeight) || 92));
  if (!Array.isArray(merged.appFolders)) merged.appFolders = [];
  if (typeof merged.customCss !== "string") merged.customCss = "";
  if (!merged.githubRepo || merged.githubRepo.trim().toLowerCase() === "antisky-stack/antisky-dock") {
    merged.githubRepo = "antisky-stack/AntiSky-Dock-Pro-v2";
  }
  merged.widgetLayout = normalizeWidgetLayout(raw?.widgetLayout);
  merged.verticalLayout = normalizeVerticalLayout(raw?.verticalLayout);
  return merged;
}

export function isVerticalEdge(pos: DockPos): boolean {
  return pos === "left" || pos === "right";
}

export const INITIAL_APPS: AppItem[] = [
  { name: "Chrome", icon: "🌐", color: "#3b82f6", running: true },
  { name: "VS Code", icon: "💻", color: "#2563eb", running: true },
  { name: "Terminal", icon: "⌨️", color: "#334155", running: true },
  { name: "Zalo", icon: "💬", color: "#0ea5e9", running: true },
  { name: "Spotify", icon: "🎧", color: "#10b981", running: false },
  { name: "Figma", icon: "🎨", color: "#a855f7", running: false },
  { name: "Notion", icon: "📒", color: "#475569", running: false },
  { name: "Postman", icon: "🚀", color: "#f97316", running: false },
];

export const RESERVE_APPS: AppItem[] = [
  { name: "Telegram", icon: "✈️", color: "#0284c7", running: false },
  { name: "Photoshop", icon: "🖼️", color: "#1d4ed8", running: false },
  { name: "Docker", icon: "🐳", color: "#0ea5e9", running: true },
  { name: "Slack", icon: "💼", color: "#7c3aed", running: false },
  { name: "Excel", icon: "📊", color: "#16a34a", running: false },
  { name: "Discord", icon: "🎮", color: "#5865f2", running: true },
];

export const INITIAL_TABS: TabItem[] = [
  { title: "YouTube", url: "youtube.com/watch?v=lofi", color: "#ef4444" },
  { title: "GitHub", url: "github.com/chinh/dock-app", color: "#64748b" },
  { title: "Laravel Docs", url: "laravel.com/docs/blade", color: "#fb7185" },
  { title: "Google Maps", url: "maps.google.com", color: "#22c55e" },
  { title: "Zing MP3", url: "zingmp3.vn/album", color: "#06b6d4" },
];

export const INITIAL_TRACKS: TrackItem[] = [
  { title: "Đêm không tên", artist: "Dòng Sao Băng", duration: 203, colors: ["#f59e0b", "#ef4444"] },
  { title: "Mưa trên phố", artist: "Hà Nội Lofi", duration: 187, colors: ["#38bdf8", "#6366f1"] },
  { title: "Hải đăng", artist: "Bình Minh Trio", duration: 241, colors: ["#34d399", "#0ea5e9"] },
];

export const INITIAL_SCENES: SceneItem[] = [
  {
    n: "Code",
    i: "💻",
    cfg: {
      layout: "full",
      th: "night",
      lg: false,
      mc: false,
      np: true,
      sc: true,
      wsys: true,
      wwx: false,
      wvol: false,
      wclip: true,
      wscn: true,
    },
    apps: ["Chrome", "VS Code", "Terminal", "Postman"],
  },
  {
    n: "Học",
    i: "📚",
    cfg: {
      layout: "row",
      th: "graphite",
      lg: false,
      mc: false,
      np: true,
      sc: false,
      wsys: false,
      wwx: false,
      wvol: true,
      wclip: false,
      wscn: true,
    },
    apps: ["Chrome", "Notion"],
  },
  {
    n: "Giải trí",
    i: "🎮",
    cfg: {
      layout: "full",
      th: "aurora",
      lg: true,
      mc: true,
      np: true,
      sc: false,
      wsys: false,
      wwx: true,
      wvol: true,
      wclip: false,
      wscn: true,
    },
    apps: ["Chrome", "Spotify", "Zalo"],
  },
  {
    n: "Họp",
    i: "🎥",
    cfg: {
      layout: "row",
      th: "light",
      lg: false,
      mc: false,
      np: false,
      sc: false,
      wsys: false,
      wwx: false,
      wvol: true,
      wclip: false,
      wscn: true,
    },
    apps: ["Zalo", "Chrome"],
  },
];

export const INITIAL_SHORTCUTS: ShortcutItem[] = [
  { label: "Bài sau", combo: "Alt+ArrowRight", action: "next" },
  { label: "Bài trước", combo: "Alt+ArrowLeft", action: "prev" },
  { label: "Tắt / bật tiếng", combo: "Alt+M", action: "mute" },
  { label: "Mở lịch", combo: "Alt+L", action: "cal" },
  { label: "Tìm nhanh (Spotlight)", combo: "Alt+Space", action: "launcher" },
];

export function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] ?? c));
}

let contextMenuGuardBound = false;

export function applyThemeTokens(s: DockSettings): void {
  if (!contextMenuGuardBound && typeof window !== "undefined") {
    contextMenuGuardBound = true;
    window.addEventListener("contextmenu", (e) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest("input, textarea")) {
        e.preventDefault();
      }
    });
  }
  const root = document.documentElement;
  root.dataset.th = s.th;
  root.dataset.pos = s.pos;
  root.dataset.orient = isVerticalEdge(s.pos) ? "vertical" : "horizontal";
  root.classList.toggle("lg", s.lg);
  root.classList.toggle("adaptive-glass", Boolean(s.adaptiveGlass));
  root.classList.toggle("low-end", Boolean(s.lowEndMode));
  root.style.setProperty("--lb", `${s.blur}px`);
  root.style.setProperty("--p2-blur", `${Math.max(0, Math.min(40, s.blur ?? 28))}px`);
  const alpha = Math.max(0.15, Math.min(0.96, (s.dockOpacity ?? 56) / 100));
  root.style.setProperty("--p2-alpha", String(alpha));
  root.style.setProperty("--p2-alpha-top", String(Math.max(0.1, alpha - 0.1)));
  if (s.dockBgColor && /^#[0-9a-f]{6}$/i.test(s.dockBgColor)) {
    const r = parseInt(s.dockBgColor.slice(1, 3), 16);
    const g = parseInt(s.dockBgColor.slice(3, 5), 16);
    const b = parseInt(s.dockBgColor.slice(5, 7), 16);
    root.style.setProperty("--p2-bg-rgb", `${r}, ${g}, ${b}`);
  } else {
    root.style.removeProperty("--p2-bg-rgb");
  }

  // Dynamic Wallpaper Accent override
  if (s.dynamicWallpaperAccent && s.wallpaperAccentHex && /^#[0-9a-f]{6}$/i.test(s.wallpaperAccentHex)) {
    root.style.setProperty("--acc", s.wallpaperAccentHex);
  } else {
    root.style.removeProperty("--acc");
  }

  // Live Custom CSS injection
  let styleEl = document.getElementById("antisky-custom-css") as HTMLStyleElement | null;
  const css = (s.customCss || "").trim();
  if (css) {
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = "antisky-custom-css";
      document.head.appendChild(styleEl);
    }
    if (styleEl.textContent !== css) {
      styleEl.textContent = css;
    }
  } else if (styleEl) {
    styleEl.remove();
  }
}
