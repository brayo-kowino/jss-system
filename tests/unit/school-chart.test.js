import { afterEach, expect, it, vi } from "vitest";
import { createSchoolChart } from "../../js/components/school-chart.js";
import { applyThemeVariables } from "../../js/theme-engine.js";

vi.mock("chart.js", () => ({
  registerables: [],
  Chart: class {
    static instances = {};
    static register() {}
    static getChart(canvas) {
      return Object.values(this.instances).find(chart => chart.canvas === canvas);
    }
    constructor(canvas, { data, options }) {
      this.canvas = canvas;
      this.data = data;
      this.options = options;
      this.update = vi.fn();
      this.destroy = vi.fn(() => { delete this.constructor.instances.test; });
      this.constructor.instances.test = this;
    }
  },
}));

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute("style");
  localStorage.clear();
});

it("recolors mounted charts when the school palette changes", async () => {
  applyThemeVariables("#14538A", "#C9A227", "light");
  await Promise.resolve();
  const canvas = document.body.appendChild(document.createElement("canvas"));
  const chart = createSchoolChart(canvas, {
    data: { datasets: [{ data: [4, 9] }] },
    options: { scales: { x: { grid: { display: false } }, y: { ticks: { stepSize: 1 } } } },
  }, ({ primary, accent }) => ({ backgroundColor: [primary, accent] }));
  expect(chart.data.datasets[0].backgroundColor[0]).toBe("#14538A");
  expect(chart.options.scales.x.grid.display).toBe(false);

  applyThemeVariables("#1B5E4A", "#D9A441", "dark");
  window.dispatchEvent(new Event("themechange"));
  await Promise.resolve();

  const root = document.documentElement.style;
  expect(chart.data.datasets[0].backgroundColor).toEqual([
    root.getPropertyValue("--color-brand-ink"),
    root.getPropertyValue("--color-accent-ink"),
  ]);
  expect(chart.options.scales.y.ticks).toEqual({
    stepSize: 1, color: root.getPropertyValue("--color-ink-soft"),
  });
  expect(chart.update).toHaveBeenCalledExactlyOnceWith("none");
  canvas.remove();
  window.dispatchEvent(new Event("themechange"));
  await Promise.resolve();
  expect(chart.destroy).toHaveBeenCalledOnce();
});
