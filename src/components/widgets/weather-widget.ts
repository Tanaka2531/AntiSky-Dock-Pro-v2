import { createWidgetCard, type DockWidget } from "../base-widget";

function wmoToInfo(code: number): [string, string] {
  if (code === 0) return ["☀️", "Trời quang"];
  if (code <= 2) return ["🌤", "Ít mây"];
  if (code === 3) return ["☁️", "Nhiều mây"];
  if (code <= 48) return ["🌫️", "Sương mù"];
  if (code <= 67) return ["🌦", "Có mưa"];
  if (code <= 82) return ["🌧️", "Mưa rào"];
  return ["⛈️", "Dông bão"];
}

export class WeatherWidget implements DockWidget {
  public readonly id = "wwx" as const;
  public readonly el: HTMLElement;

  private icoEl: HTMLElement;
  private tempEl: HTMLElement;
  private descEl: HTMLElement;
  private metaEl: HTMLElement;
  private slotsEl: HTMLElement;
  private miniEl: HTMLElement;
  private miniIcoEl: HTMLElement;
  private miniTempEl: HTMLElement;

  constructor() {
    this.el = createWidgetCard("wwx", "w-wx");
    this.el.innerHTML =
      `<div class="full-only">` +
      `<div class="th">Thời tiết · TP. Hồ Chí Minh</div>` +
      `<div class="wr"><div class="wi">⛅</div><div class="wm"><b>31°</b><span class="wx-d">Ít mây · cảm giác 36°</span><span class="wx-m">Độ ẩm 74% · gió 12 km/h</span></div></div>` +
      `<div class="wh2"><span>15h 🌤 32°</span><span>18h 🌦 29°</span><span>21h 🌙 27°</span></div>` +
      `</div>` +
      `<div class="mini-only mini-wx" title="Thời tiết hiện tại">` +
      `<span class="mw-ico">⛅</span><b class="mw-tmp">31°</b>` +
      `</div>`;

    this.icoEl = this.el.querySelector(".wi")!;
    this.tempEl = this.el.querySelector(".wm b")!;
    this.descEl = this.el.querySelector(".wx-d")!;
    this.metaEl = this.el.querySelector(".wx-m")!;
    this.slotsEl = this.el.querySelector(".wh2")!;
    this.miniEl = this.el.querySelector(".mini-wx")!;
    this.miniIcoEl = this.el.querySelector(".mw-ico")!;
    this.miniTempEl = this.el.querySelector(".mw-tmp")!;

    void this.fetchLive();
  }

  public async fetchLive(): Promise<void> {
    const cacheKey = "antisky_wx_v2";
    try {
      const cachedRaw = localStorage.getItem(cacheKey);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as {
          ts: number;
          ico: string;
          temp: string;
          desc: string;
          meta: string;
          slots: string[];
        };
        if (Date.now() - cached.ts < 15 * 60_000) {
          this.applyData(cached);
          return;
        }
      }
      const url =
        "https://api.open-meteo.com/v1/forecast?latitude=10.8231&longitude=106.6297&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&hourly=temperature_2m,weather_code&timezone=Asia%2FHo_Chi_Minh&forecast_days=1";
      const res = await fetch(url);
      if (!res.ok) return;
      const data = await res.json();
      const cur = data.current;
      const [ico, desc] = wmoToInfo(cur.weather_code ?? 1);
      const nowH = new Date().getHours();
      const slots = [nowH + 3, nowH + 6, nowH + 9].map((h) => {
        const idx = Math.min(23, h);
        const t = Math.round(data.hourly.temperature_2m[idx] ?? cur.temperature_2m);
        const [si] = wmoToInfo(data.hourly.weather_code[idx] ?? 1);
        return `${idx}h ${si} ${t}°`;
      });
      const payload = {
        ts: Date.now(),
        ico,
        temp: `${Math.round(cur.temperature_2m)}°`,
        desc: `${desc} · cảm giác ${Math.round(cur.apparent_temperature)}°`,
        meta: `Độ ẩm ${Math.round(cur.relative_humidity_2m)}% · gió ${Math.round(cur.wind_speed_10m)} km/h`,
        slots,
      };
      localStorage.setItem(cacheKey, JSON.stringify(payload));
      this.applyData(payload);
    } catch {
      // Keep fallback quietly when offline
    }
  }

  private applyData(d: {
    ico: string;
    temp: string;
    desc: string;
    meta: string;
    slots: string[];
  }): void {
    this.icoEl.textContent = d.ico;
    this.tempEl.textContent = d.temp;
    this.descEl.textContent = d.desc;
    this.metaEl.textContent = d.meta;
    this.slotsEl.innerHTML = d.slots.map((s) => `<span>${s}</span>`).join("");
    this.miniIcoEl.textContent = d.ico;
    this.miniTempEl.textContent = d.temp;
    this.miniEl.title = `${d.temp} · ${d.desc} · ${d.meta}`;
  }
}
