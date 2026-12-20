import { Chart, registerables } from "chart.js";

Chart.register(...registerables);

const applyAppearance = new WeakMap();

export function createSchoolChart(canvas, config, datasetColors) {
  Chart.getChart(canvas)?.destroy();
  function apply(data, options) {
    const styles = getComputedStyle(canvas.ownerDocument.documentElement);
    const value = (token, fallback) => styles.getPropertyValue(token).trim() || fallback;
    const theme = {
      primary: value("--color-brand-ink", "#14538A"),
      accent: value("--color-accent-ink", "#795E13"),
      surface: value("--color-surface", "#FFFFFF"),
      ink: value("--color-ink", "#21262B"),
      danger: value("--color-red", "#B3261E"),
    };
    Object.assign(data.datasets[0], datasetColors(theme));
    options.color = value("--color-ink-soft", "#5C6A73");
    for (const axis of Object.values(options.scales || {})) {
      axis.ticks ??= {};
      axis.ticks.color = options.color;
      axis.grid ??= {};
      axis.grid.color = value("--color-line", "#DCE3E8");
    }
  }

  apply(config.data, config.options);
  const chart = new Chart(canvas, config);
  applyAppearance.set(chart, apply);
  return chart;
}

let refreshPending = false;

function scheduleRefresh() {
  if (refreshPending) return;
  refreshPending = true;
  queueMicrotask(() => {
    refreshPending = false;
    refreshCharts();
  });
}

function refreshCharts() {
  for (const chart of Object.values(Chart.instances)) {
    const apply = applyAppearance.get(chart);
    if (!apply) continue;
    if (!chart.canvas?.isConnected) {
      chart.destroy();
      continue;
    }
    apply(chart.data, chart.options);
    chart.update("none");
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("brandpalettechange", scheduleRefresh);
  window.addEventListener("themechange", scheduleRefresh);
}
