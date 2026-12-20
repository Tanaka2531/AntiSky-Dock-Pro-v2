import { safeEmit, safeInvoke, safeListen, setClipboardText } from "../../core/tauri-bridge";

const bgImg = document.querySelector<HTMLImageElement>("#snip-bg")!;
const canvas = document.querySelector<HTMLCanvasElement>("#snip-canvas")!;
const ctx = canvas.getContext("2d")!;
const dimTip = document.querySelector<HTMLElement>("#snip-dim")!;
const sizeBadge = document.querySelector<HTMLElement>("#snip-size")!;
const bar = document.querySelector<HTMLElement>("#snip-bar")!;

type Tool = "select" | "pen" | "arrow" | "rect";
interface Shape {
  tool: "pen" | "arrow" | "rect";
  color: string;
  pts: Array<{ x: number; y: number }>;
}

let overlayMode: "snip" | "picker" = "snip";
let tool: Tool = "select";
let color = "#ef4444";
let sel: { x: number; y: number; w: number; h: number } | null = null;
let draggingSel = false;
let drawingShape: Shape | null = null;
let startX = 0;
let startY = 0;
let shapes: Shape[] = [];
let pickX = -1;
let pickY = -1;
let offCanvas: HTMLCanvasElement | null = null;
let offCtx: CanvasRenderingContext2D | null = null;

function prepareOffscreen(): void {
  if (!bgImg.naturalWidth || !bgImg.naturalHeight) return;
  if (!offCanvas) {
    offCanvas = document.createElement("canvas");
    offCtx = offCanvas.getContext("2d", { willReadFrequently: true });
  }
  offCanvas.width = bgImg.naturalWidth;
  offCanvas.height = bgImg.naturalHeight;
  offCtx?.drawImage(bgImg, 0, 0);
}

function samplePixel(cx: number, cy: number): { r: number; g: number; b: number; hex: string; rgb: string } {
  if (!offCtx || !offCanvas || !window.innerWidth || !window.innerHeight) {
    return { r: 0, g: 0, b: 0, hex: "#000000", rgb: "rgb(0, 0, 0)" };
  }
  const sx = Math.max(0, Math.min(offCanvas.width - 1, Math.round((cx / window.innerWidth) * offCanvas.width)));
  const sy = Math.max(0, Math.min(offCanvas.height - 1, Math.round((cy / window.innerHeight) * offCanvas.height)));
  const d = offCtx.getImageData(sx, sy, 1, 1).data;
  const r = d[0], g = d[1], b = d[2];
  const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  return { r, g, b, hex, rgb: `rgb(${r}, ${g}, ${b})` };
}

function drawPickerLoupe(): void {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (pickX < 0 || pickY < 0 || !offCanvas) return;

  const sample = samplePixel(pickX, pickY);
  const radius = 58;
  const zoom = 8;
  const cx = pickX + radius + 24 < canvas.width ? pickX + radius + 24 : pickX - radius - 24;
  const cy = pickY - radius - 24 > 10 ? pickY - radius - 24 : pickY + radius + 24;

  ctx.save();
  // Circular zoomed pixel preview
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();

  const sx = (pickX / window.innerWidth) * offCanvas.width;
  const sy = (pickY / window.innerHeight) * offCanvas.height;
  const srcSpan = (radius * 2) / zoom;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(
    offCanvas,
    sx - srcSpan / 2,
    sy - srcSpan / 2,
    srcSpan,
    srcSpan,
    cx - radius,
    cy - radius,
    radius * 2,
    radius * 2
  );

  // Center pixel reticle
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(cx - zoom / 2, cy - zoom / 2, zoom, zoom);
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 1;
  ctx.strokeRect(cx - zoom / 2 - 1, cy - zoom / 2 - 1, zoom + 2, zoom + 2);
  ctx.restore();

  // Outer ring colored with picked pixel
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.lineWidth = 4;
  ctx.strokeStyle = sample.hex;
  ctx.stroke();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = "rgba(255,255,255,0.85)";
  ctx.stroke();

  // Pill label below loupe
  const label = `${sample.hex}  ·  ${sample.rgb}`;
  ctx.font = '600 11.5px "Segoe UI", system-ui, sans-serif';
  const tw = ctx.measureText(label).width;
  const bw = tw + 28;
  const bh = 26;
  const bx = Math.max(8, Math.min(canvas.width - bw - 8, cx - bw / 2));
  const by = cy + radius + 8 + bh < canvas.height ? cy + radius + 8 : cy - radius - bh - 8;
  ctx.fillStyle = "rgba(16, 20, 28, 0.92)";
  ctx.beginPath();
  ctx.roundRect(bx, by, bw, bh, 8);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = sample.hex;
  ctx.beginPath();
  ctx.arc(bx + 12, by + bh / 2, 5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#f8fafc";
  ctx.textBaseline = "middle";
  ctx.fillText(label, bx + 22, by + bh / 2);
  ctx.restore();
}

function resizeCanvas(): void {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  redraw();
}

function drawArrow(c: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  const head = 13;
  const ang = Math.atan2(y2 - y1, x2 - x1);
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(x2, y2);
  c.stroke();
  c.beginPath();
  c.moveTo(x2, y2);
  c.lineTo(x2 - head * Math.cos(ang - Math.PI / 6), y2 - head * Math.sin(ang - Math.PI / 6));
  c.lineTo(x2 - head * Math.cos(ang + Math.PI / 6), y2 - head * Math.sin(ang + Math.PI / 6));
  c.closePath();
  c.fill();
}

function drawShapes(c: CanvasRenderingContext2D, offsetX = 0, offsetY = 0, scaleX = 1, scaleY = 1): void {
  const all = drawingShape ? [...shapes, drawingShape] : shapes;
  for (const s of all) {
    if (s.pts.length < 2) continue;
    c.save();
    c.strokeStyle = s.color;
    c.fillStyle = s.color;
    c.lineWidth = 3 * ((scaleX + scaleY) / 2);
    c.lineCap = "round";
    c.lineJoin = "round";
    if (s.tool === "pen") {
      c.beginPath();
      c.moveTo((s.pts[0].x - offsetX) * scaleX, (s.pts[0].y - offsetY) * scaleY);
      for (let i = 1; i < s.pts.length; i++) {
        c.lineTo((s.pts[i].x - offsetX) * scaleX, (s.pts[i].y - offsetY) * scaleY);
      }
      c.stroke();
    } else if (s.tool === "rect") {
      const a = s.pts[0];
      const b = s.pts[s.pts.length - 1];
      c.strokeRect(
        (Math.min(a.x, b.x) - offsetX) * scaleX,
        (Math.min(a.y, b.y) - offsetY) * scaleY,
        Math.abs(b.x - a.x) * scaleX,
        Math.abs(b.y - a.y) * scaleY
      );
    } else if (s.tool === "arrow") {
      const a = s.pts[0];
      const b = s.pts[s.pts.length - 1];
      drawArrow(
        c,
        (a.x - offsetX) * scaleX,
        (a.y - offsetY) * scaleY,
        (b.x - offsetX) * scaleX,
        (b.y - offsetY) * scaleY
      );
    }
    c.restore();
  }
}

function positionToolbar(): void {
  if (!sel || sel.w < 8 || sel.h < 8) {
    bar.style.display = "none";
    sizeBadge.style.display = "none";
    return;
  }
  sizeBadge.style.display = "block";
  sizeBadge.textContent = `${Math.round(sel.w)} × ${Math.round(sel.h)}`;
  sizeBadge.style.left = `${Math.max(6, sel.x)}px`;
  sizeBadge.style.top = `${Math.max(6, sel.y - 26)}px`;

  bar.style.display = "flex";
  const bw = bar.offsetWidth || 380;
  const bh = bar.offsetHeight || 40;
  const left = Math.max(8, Math.min(window.innerWidth - bw - 8, sel.x + sel.w - bw));
  const top =
    sel.y + sel.h + bh + 12 < window.innerHeight
      ? sel.y + sel.h + 8
      : Math.max(8, sel.y - bh - 8);
  bar.style.left = `${left}px`;
  bar.style.top = `${top}px`;
}

function redraw(): void {
  if (overlayMode === "picker") {
    drawPickerLoupe();
    return;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (sel && sel.w > 2 && sel.h > 2) {
    ctx.clearRect(sel.x, sel.y, sel.w, sel.h);
    ctx.strokeStyle = "#4fc0ff";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(sel.x + 0.5, sel.y + 0.5, sel.w - 1, sel.h - 1);
  }
  drawShapes(ctx);
}

function closeSnip(): void {
  sel = null;
  shapes = [];
  drawingShape = null;
  tool = "select";
  bar.style.display = "none";
  sizeBadge.style.display = "none";
  bgImg.removeAttribute("src");
  void safeInvoke("clear_latest_screenshot");
  void safeInvoke("hide_window", { label: "snip" });
}

function renderCroppedCanvas(): HTMLCanvasElement | null {
  if (!sel || sel.w < 4 || sel.h < 4 || !bgImg.naturalWidth) return null;
  const scaleX = bgImg.naturalWidth / window.innerWidth;
  const scaleY = bgImg.naturalHeight / window.innerHeight;
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(sel.w * scaleX));
  out.height = Math.max(1, Math.round(sel.h * scaleY));
  const oc = out.getContext("2d")!;
  oc.drawImage(
    bgImg,
    sel.x * scaleX,
    sel.y * scaleY,
    sel.w * scaleX,
    sel.h * scaleY,
    0,
    0,
    out.width,
    out.height
  );
  drawShapes(oc, sel.x, sel.y, scaleX, scaleY);
  return out;
}

async function copySelection(): Promise<void> {
  const out = renderCroppedCanvas();
  if (!out) return;
  const oc = out.getContext("2d")!;
  const imgData = oc.getImageData(0, 0, out.width, out.height);
  await safeInvoke("copy_screenshot_rgba", {
    width: out.width,
    height: out.height,
    rgba: Array.from(imgData.data),
  });
  closeSnip();
  void safeEmit("island:alert", {
    id: `snip_${Date.now()}`,
    title: "📸 Đã sao chép ảnh chụp",
    body: "Nhấn Ctrl+V để dán ngay vào Zalo / Discord",
    urgency: "info",
  });
}

async function saveSelection(): Promise<void> {
  const out = renderCroppedCanvas();
  if (!out) return;
  const blob = await new Promise<Blob | null>((res) => out.toBlob(res, "image/png"));
  if (!blob) return;
  const buf = new Uint8Array(await blob.arrayBuffer());
  const saved = await safeInvoke<string>("save_screenshot_png", { pngBytes: Array.from(buf) });
  closeSnip();
  void safeEmit("island:alert", {
    id: `snip_save_${Date.now()}`,
    title: "💾 Đã lưu ảnh chụp màn hình",
    body: saved || "Pictures\\Screenshots",
    urgency: "info",
  });
}

canvas.addEventListener("pointerdown", (e) => {
  if (overlayMode === "picker") {
    const sample = samplePixel(e.clientX, e.clientY);
    const val = e.button === 2 ? sample.rgb : sample.hex;
    void setClipboardText(val);
    closeSnip();
    void safeEmit("island:alert", {
      id: `pick_${Date.now()}`,
      title: `🎨 Đã sao chép mã màu ${val}`,
      body: e.button === 2 ? `HEX: ${sample.hex}` : `RGB: ${sample.rgb}`,
      urgency: "info",
    });
    return;
  }
  if (e.button !== 0) return;
  dimTip.style.display = "none";
  startX = e.clientX;
  startY = e.clientY;
  if (tool === "select" || !sel) {
    draggingSel = true;
    sel = { x: startX, y: startY, w: 0, h: 0 };
    bar.style.display = "none";
  } else {
    drawingShape = { tool, color, pts: [{ x: startX, y: startY }] };
  }
});

canvas.addEventListener("contextmenu", (e) => e.preventDefault());

canvas.addEventListener("pointermove", (e) => {
  if (overlayMode === "picker") {
    pickX = e.clientX;
    pickY = e.clientY;
    drawPickerLoupe();
    return;
  }
  if (draggingSel) {
    sel = {
      x: Math.min(startX, e.clientX),
      y: Math.min(startY, e.clientY),
      w: Math.abs(e.clientX - startX),
      h: Math.abs(e.clientY - startY),
    };
    redraw();
    sizeBadge.style.display = "block";
    sizeBadge.textContent = `${Math.round(sel.w)} × ${Math.round(sel.h)}`;
    sizeBadge.style.left = `${Math.max(6, sel.x)}px`;
    sizeBadge.style.top = `${Math.max(6, sel.y - 26)}px`;
  } else if (drawingShape) {
    drawingShape.pts.push({ x: e.clientX, y: e.clientY });
    redraw();
  }
});

window.addEventListener("pointerup", () => {
  if (draggingSel) {
    draggingSel = false;
    positionToolbar();
    redraw();
  } else if (drawingShape) {
    if (drawingShape.pts.length >= 2) shapes.push(drawingShape);
    drawingShape = null;
    redraw();
  }
});

bar.addEventListener("click", (e) => {
  const t = (e.target as HTMLElement | null)?.closest<HTMLElement>("button");
  if (!t) return;
  if (t.dataset.tool) {
    const next = t.dataset.tool as Tool;
    tool = tool === next ? "select" : next;
    bar.querySelectorAll<HTMLElement>("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === tool));
    return;
  }
  if (t.dataset.col) {
    color = t.dataset.col;
    bar.querySelectorAll<HTMLElement>("[data-col]").forEach((b) => b.classList.toggle("on", b.dataset.col === color));
    return;
  }
  if (t.id === "sn-undo") {
    shapes.pop();
    redraw();
  } else if (t.id === "sn-copy") {
    void copySelection();
  } else if (t.id === "sn-save") {
    void saveSelection();
  } else if (t.id === "sn-cancel") {
    closeSnip();
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeSnip();
  else if (e.ctrlKey && e.key.toLowerCase() === "c") void copySelection();
  else if (e.ctrlKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void saveSelection();
  } else if (e.ctrlKey && e.key.toLowerCase() === "z") {
    shapes.pop();
    redraw();
  }
});

window.addEventListener("resize", resizeCanvas);

async function loadLatestCapture(mode: "snip" | "picker" = "snip"): Promise<void> {
  overlayMode = mode;
  sel = null;
  shapes = [];
  drawingShape = null;
  pickX = -1;
  pickY = -1;
  tool = "select";
  bar.querySelectorAll<HTMLElement>("[data-tool]").forEach((b) => b.classList.remove("on"));
  bar.style.display = "none";
  sizeBadge.style.display = "none";
  dimTip.style.display = "block";
  dimTip.textContent =
    mode === "picker"
      ? "🎨 Chấm mã màu (Alt+P) · Chuột trái copy #HEX · Chuột phải copy RGB · Esc hủy"
      : "Kéo chuột để chọn vùng chụp (Lightshot) · Esc để hủy";
  const dataUrl = await safeInvoke<string>("get_latest_screenshot");
  if (dataUrl) {
    bgImg.onload = () => {
      prepareOffscreen();
      resizeCanvas();
    };
    bgImg.src = dataUrl;
  }
  resizeCanvas();
}

void safeListen<string>("snip:ready", (mode) => {
  void loadLatestCapture(mode === "picker" ? "picker" : "snip");
});

resizeCanvas();
void safeInvoke<string>("get_snip_mode").then((mode) => {
  void loadLatestCapture(mode === "picker" ? "picker" : "snip");
});
