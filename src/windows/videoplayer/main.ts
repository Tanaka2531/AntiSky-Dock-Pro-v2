import { getCurrentWindow } from "@tauri-apps/api/window";
import { esc, type MediaState, type TabItem } from "../../core/state";
import { isTauri, mediaProtocolUrl, safeInvoke, safeListen, saveMediaFile } from "../../core/tauri-bridge";

const dragEl = document.getElementById("vp-drag")!;
const titleEl = document.getElementById("vp-title")!;
const stageEl = document.getElementById("vp-stage")!;
const ytBar = document.getElementById("vp-ytbar")!;
const ytInp = document.getElementById("vp-ytinp") as HTMLInputElement;
const muteBtn = document.getElementById("vp-mute")!;
const fileInp = document.getElementById("vp-fileinp") as HTMLInputElement;

let savedVideoUrl: string | null = null;
let savedYtId: string | null = null;
let ytMuted = true;
let startSec = 0;
let mediaData: MediaState | null = null;
let ytTabs: Array<{ id: string; title: string; active?: boolean }> = [];

function extractYtId(url: string): string | null {
  return (url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/) || [])[1] ?? null;
}

function resolveAutoYtId(): string | null {
  if (!ytTabs.length) return null;
  const tl = (mediaData?.title || "").toLowerCase().trim();
  if (tl) {
    const hit = ytTabs.find((x) => x.title.toLowerCase().includes(tl.slice(0, 18)));
    if (hit) return hit.id;
  }
  return (ytTabs.find((x) => x.active) || ytTabs[0])?.id || null;
}

function renderStage(): void {
  const autoId = resolveAutoYtId();
  const effYt = savedYtId || autoId;
  muteBtn.textContent = ytMuted ? "🔇" : "🔊";
  muteBtn.classList.toggle("on", !ytMuted);

  if (savedVideoUrl) {
    titleEl.textContent = "📌 Video Local (Alt+V)";
    stageEl.innerHTML = `<video id="vp-vid" src="${esc(savedVideoUrl)}" autoplay loop playsinline controls></video>`;
  } else if (effYt) {
    titleEl.textContent = `📌 ${mediaData?.title || "YouTube Ghim"} (Alt+V)`;
    const pos = Math.max(0, Math.floor(startSec || mediaData?.position || 0));
    stageEl.innerHTML = `<iframe id="vp-yt" src="https://www.youtube.com/embed/${effYt}?autoplay=1&mute=${ytMuted ? 1 : 0}&enablejsapi=1&playsinline=1&rel=0&modestbranding=1&start=${pos}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`;
  } else {
    titleEl.textContent = "📌 Video Ghim (Alt+V)";
    stageEl.innerHTML = `<div class="vp-empty">Mở YouTube (Extension), dán link <b>YT</b>, chọn <b>File</b> hoặc bấm <b>TikTok</b></div>`;
  }
}

dragEl.addEventListener("mousedown", (e) => {
  if ((e.target as HTMLElement | null)?.closest("button")) return;
  if (isTauri()) void getCurrentWindow().startDragging();
});

document.getElementById("vp-close")?.addEventListener("click", () => {
  void safeInvoke("toggle_video_player", { open: false, payload: null });
});

document.getElementById("vp-tiktok")?.addEventListener("click", () => {
  void safeInvoke("toggle_tiktok_window", { open: null });
});

document.getElementById("vp-yt-tgl")?.addEventListener("click", () => {
  ytBar.classList.toggle("open");
  if (ytBar.classList.contains("open")) ytInp.focus();
});

const applyYtInput = () => {
  const id = extractYtId(ytInp.value.trim());
  if (id) {
    savedVideoUrl = null;
    savedYtId = id;
    startSec = 0;
    ytBar.classList.remove("open");
    renderStage();
  }
};
document.getElementById("vp-ytgo")?.addEventListener("click", applyYtInput);
ytInp.addEventListener("keydown", (e) => {
  if (e.key === "Enter") applyYtInput();
});

muteBtn.addEventListener("click", () => {
  ytMuted = !ytMuted;
  muteBtn.textContent = ytMuted ? "🔇" : "🔊";
  muteBtn.classList.toggle("on", !ytMuted);
  const frame = document.getElementById("vp-yt") as HTMLIFrameElement | null;
  if (frame) {
    frame.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func: ytMuted ? "mute" : "unMute", args: [] }),
      "*"
    );
  }
});

document.getElementById("vp-file")?.addEventListener("click", () => fileInp.click());
fileInp.addEventListener("change", async () => {
  const f = fileInp.files?.[0];
  if (!f) return;
  const buf = new Uint8Array(await f.arrayBuffer());
  const saved = await saveMediaFile("video", f.name, Array.from(buf));
  if (saved) {
    savedYtId = null;
    savedVideoUrl = mediaProtocolUrl(saved);
    renderStage();
  }
});

void safeListen<{ ytId?: string | null; videoUrl?: string | null; position?: number; muted?: boolean }>(
  "videoplayer:load",
  (p) => {
    if (p?.videoUrl) {
      savedVideoUrl = p.videoUrl;
      savedYtId = null;
    } else if (p?.ytId) {
      savedYtId = p.ytId;
      savedVideoUrl = null;
    }
    if (typeof p?.position === "number") startSec = p.position;
    if (typeof p?.muted === "boolean") ytMuted = p.muted;
    renderStage();
  }
);

void safeListen<MediaState>("media:sync", (m) => {
  const prevPlaying = mediaData?.playing;
  const prevTitle = mediaData?.title;
  mediaData = m;
  const frame = document.getElementById("vp-yt") as HTMLIFrameElement | null;
  if (frame && prevPlaying !== undefined && prevPlaying !== m.playing) {
    frame.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func: m.playing ? "playVideo" : "pauseVideo", args: [] }),
      "*"
    );
  }
  if (!savedVideoUrl && !savedYtId && prevTitle && m.title && prevTitle !== m.title) {
    startSec = m.position || 0;
    renderStage();
  }
});

function syncYtTabs(list: TabItem[]): void {
  ytTabs = list
    .map((t) => ({ id: extractYtId(t.url || "") || "", title: t.title || "", active: t.active }))
    .filter((x) => Boolean(x.id));
  if (!savedVideoUrl && !savedYtId) {
    const nextId = resolveAutoYtId();
    const frame = document.getElementById("vp-yt") as HTMLIFrameElement | null;
    if (nextId && (!frame || !frame.src.includes(`/embed/${nextId}`))) {
      renderStage();
    }
  }
}

void safeListen<TabItem[]>("tabs:sync", (list) => {
  if (Array.isArray(list)) syncYtTabs(list);
});
void safeListen<{ tabs?: TabItem[] }>("browser:tabs", (p) => {
  if (Array.isArray(p?.tabs)) syncYtTabs(p.tabs);
});

renderStage();
void safeInvoke<{ ytId?: string | null; videoUrl?: string | null; position?: number; muted?: boolean } | null>(
  "get_latest_video_payload"
).then((p) => {
  if (!p) return;
  if (p.videoUrl) {
    savedVideoUrl = p.videoUrl;
    savedYtId = null;
  } else if (p.ytId) {
    savedYtId = p.ytId;
    savedVideoUrl = null;
  }
  if (typeof p.position === "number") startSec = p.position;
  if (typeof p.muted === "boolean") ytMuted = p.muted;
  renderStage();
});
