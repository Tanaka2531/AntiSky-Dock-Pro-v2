export type LayoutMode = "full" | "row" | "mini";
export type ThemeMode = "night" | "light" | "graphite" | "aurora" | "dark-glass";
export type DockPos = "top" | "bottom";
export type AutoHideMode = "off" | "mini" | "line";
export type DockWidthMode = "compact" | "wide" | "full";

export interface DockSettings {
  layout: LayoutMode;
  th: ThemeMode;
  pos: DockPos;
  widthMode: DockWidthMode;
  mcWidth: number;
  npWidth: number;
  size: number;
  mag: number;
  col: boolean;
  off: boolean;
  showClock: boolean;
  showTabs: boolean;
  sc: boolean;
  np: boolean;
  mc: boolean;
  auto: boolean;
  autoHideMode: AutoHideMode;
  autoHideDelay: number;
  wsys: boolean;
  wwx: boolean;
  wvol: boolean;
  wclip: boolean;
  wscn: boolean;
  lg: boolean;
  blur: number;
  hideTaskbarOnly: boolean;
  replaceTaskbar: boolean;
  pinnedBar: boolean;
  autoHideFullscreen: boolean;
  autoHideOnSwitch: boolean;
  monitorIndex: number;
  mcSide: "left" | "right";
  panelSizes: Record<string, number>;
  panelOrder: {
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
  playing: boolean;
  position: number;
  duration: number;
  coverDataUrl: string | null;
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

export const DEFAULT_SETTINGS: DockSettings = {
  layout: "full",
  th: "night",
  pos: "bottom",
  widthMode: "compact",
  mcWidth: 220,
  npWidth: 280,
  size: 46,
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
  hideTaskbarOnly: false,
  replaceTaskbar: false,
  pinnedBar: false,
  autoHideFullscreen: true,
  autoHideOnSwitch: false,
  monitorIndex: 0,
  mcSide: "left",
  panelSizes: {},
  panelOrder: {
    r1: ["clk", "apps", "tabs"],
    r2: ["np", "sc", "r3"],
    r3: ["wscn", "wsys", "wwx", "wvol", "wclip"],
  },
};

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

export function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] ?? c));
}

export function applyThemeTokens(s: DockSettings): void {
  const root = document.documentElement;
  root.dataset.th = s.th;
  root.dataset.pos = s.pos;
  root.classList.toggle("lg", s.lg);
  root.style.setProperty("--lb", `${s.blur}px`);
}
