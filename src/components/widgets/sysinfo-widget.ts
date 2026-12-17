import type { SystemStats } from "../../core/state";
import { isTauri } from "../../core/tauri-bridge";
import { createWidgetCard, type DockWidget } from "../base-widget";

export class SysInfoWidget implements DockWidget {
  public readonly id = "wsys" as const;
  public readonly el: HTMLElement;

  private stats: SystemStats = { cpu: 23, ram: 58, gpu: null, temp: null };
  private hasReal = false;
  private nodes: Record<string, { txt: HTMLElement; bar: HTMLElement }> = {};

  constructor() {
    this.el = createWidgetCard("wsys", "w-sys");
    this.el.innerHTML =
      `<div class="th">Hệ thống</div><div class="sy">` +
      [
        ["cpu", "CPU"],
        ["ram", "RAM"],
        ["gpu", "GPU"],
        ["tmp", "Nhiệt độ"],
      ]
        .map(
          ([k, lbl]) =>
            `<div class="si"><span>${lbl}</span><b data-s="${k}">–</b><i><s data-b="${k}"></s></i></div>`
        )
        .join("") +
      `</div>`;

    for (const k of ["cpu", "ram", "gpu", "tmp"]) {
      this.nodes[k] = {
        txt: this.el.querySelector(`[data-s="${k}"]`)!,
        bar: this.el.querySelector(`[data-b="${k}"]`)!,
      };
    }
    this.render();
  }

  public setRealStats(stats: SystemStats): void {
    this.hasReal = true;
    this.stats = stats;
    this.render();
  }

  public tickDemo(): void {
    if (this.hasReal || isTauri()) return;
    const walk = (v: number, lo: number, hi: number, step: number) =>
      Math.max(lo, Math.min(hi, v + (Math.random() - 0.5) * step));
    this.stats.cpu = walk(this.stats.cpu, 4, 96, 14);
    this.stats.ram = walk(this.stats.ram, 40, 88, 3);
    this.stats.gpu = walk(this.stats.gpu ?? 12, 2, 90, 10);
    this.stats.temp = walk(this.stats.temp ?? 54, 40, 82, 2);
    this.render();
  }

  private render(): void {
    const rows: Array<[string, number | null, string]> = [
      ["cpu", this.stats.cpu, "%"],
      ["ram", this.stats.ram, "%"],
      ["gpu", this.stats.gpu, "%"],
      ["tmp", this.stats.temp, "°C"],
    ];
    for (const [k, val, unit] of rows) {
      const n = this.nodes[k];
      if (!n) continue;
      if (val === null) {
        n.txt.textContent = "–";
        n.bar.style.width = "0%";
      } else {
        const v = Math.round(val);
        n.txt.textContent = `${v}${unit}`;
        n.bar.style.width = `${Math.min(100, v)}%`;
      }
    }
  }
}
