import { renderTimetableChart } from "../components/timetable-grid.js";
import { escapeHtml } from "../utils.js";
import { sharedTimetableDisplay } from "./timetable-layout.js";
import timetableGridCss from "../../css/timetable-grid.css?raw";

export async function getSharedTimetable(shareId, pin) {
  const response = await fetch("/api/shared-timetable", {
    method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ shareId, pin }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Timetable unavailable.");
  return data;
}

/**
 * Builds a 100% self-contained standalone HTML document that can be saved
 * locally to any phone, tablet, or PC and opened offline forever in any browser.
 */
export function generateStandaloneHtml(data) {
  const { grid, letterhead } = sharedTimetableDisplay(data);
  // A remote crest may require a connection. The saved grid and letterhead are fully embedded.
  const content = renderTimetableChart(grid, letterhead).outerHTML;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(letterhead.title)}</title>
<style>
${timetableGridCss}
body { margin: clamp(12px, 3vw, 32px); font-family: system-ui, sans-serif; }
.print-actions { margin: 0 0 18px; text-align: right; }
.print-actions button { padding: 8px 14px; cursor: pointer; }
@page { size: ${grid.kind === "master" ? "A3" : "A4"} landscape; margin: 9mm; }
@media print {
  * { print-color-adjust: exact; }
  body { margin: 0; }
  .print-actions { display: none; }
  .tt-chart .tt-chart-scroll { overflow: visible; max-height: none; }
  .tt-chart-table :is(thead, .tt-chart-day, .tt-chart-class) { position: static; }
  .tt-chart-lesson, .tt-chart-table .tt-chart-break, .tt-chart-table .tt-chart-class { min-width: 0; }
  .tt-chart-day-col, .tt-chart-break-col, .tt-chart-class-col { width: auto; }
  .tt-chart-table { min-width: 0; font: 9pt/1.15 Georgia, serif; }
  .tt-chart-table .tt-chart-cell { min-height: 0; }
  .tt-chart-table tr { break-inside: avoid; }
}
</style>
</head>
<body>
<div class="print-actions"><button type="button" onclick="window.print()">Print timetable</button></div>
${content}
</body>
</html>`;
}

export function downloadStandaloneTimetableHtml(data) {
  const html = generateStandaloneHtml(data);
  const schoolSlug = ((data.schoolInfo && data.schoolInfo.name) || "School").replace(/[^a-zA-Z0-9_-]/g, "_");
  const titleSlug = (data.title || "Timetable").replace(/[^a-zA-Z0-9_-]/g, "_");
  const filename = `${schoolSlug}_${titleSlug}_Offline.html`;

  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 150);
}
