import { loadJsPDF } from "./pdf-engines.js";
import { waitForAsset } from "./connection-wait.js";
import { showSlowOperation } from "../components/slow-operation.js";

const MARGIN = 26;
const FOOTER = 22;
const BREAK_WEIGHT = 0.67;

async function readLogo(url) {
  if (!url) return null;
  try {
    return await waitForAsset(async signal => {
      const response = await fetch(url, { signal });
      return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
    });
  } catch {
    // The school name and contact details still render if the image is unavailable.
  }
  return null;
}

function paginateDays(groups, pageHeight) {
  const pages = [[]];
  let remaining = pageHeight;
  function nextPage() {
    pages.push([]);
    remaining = pageHeight;
  }
  for (const { day, rows } of groups) {
    const dayHeight = rows.reduce((sum, row) => sum + row.height, 0);
    if (dayHeight <= pageHeight && dayHeight > remaining) nextPage();
    let block;
    for (const row of rows) {
      if (row.height > remaining && pages.at(-1).length) {
        nextPage();
        block = undefined;
      }
      if (!block) {
        block = { day, rows: [], height: 0 };
        pages.at(-1).push(block);
      }
      block.rows.push(row);
      block.height += row.height;
      remaining -= row.height;
    }
  }
  return pages;
}

export function renderTimetablePdf(gridOrSections, letterhead, options) {
  return showSlowOperation(() => buildTimetablePdf(gridOrSections, letterhead, options));
}

async function buildTimetablePdf(gridOrSections, letterhead, { format = "a4" } = {}) {
  const [jsPDF, logoBytes] = await Promise.all([loadJsPDF(), readLogo(letterhead.logo)]);
  const pdf = new jsPDF({ orientation: "landscape", unit: "pt", format, compress: true, putOnlyUsedFonts: true });
  pdf.setProperties({ title: `${letterhead.school} - ${letterhead.title}` });
  let logo;
  if (logoBytes) {
    try {
      const { width, height, fileType } = pdf.getImageProperties(logoBytes);
      const scale = 32 / Math.max(width, height);
      logo = { bytes: logoBytes, fileType, width: width * scale, height: height * scale };
    } catch {
      // Continue with the text letterhead if the logo could not be decoded.
    }
  }
  const sections = Array.isArray(gridOrSections) ? gridOrSections : [{ grid: gridOrSections }];
  for (const [index, section] of sections.entries()) {
    if (index) pdf.addPage();
    renderSection(pdf, section, letterhead, logo);
  }

  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    pdf.setPage(page);
    pdf.setFont("times", "normal");
    pdf.setFontSize(8);
    pdf.setTextColor("#566166");
    pdf.text(`${page} / ${pages}`, pdf.internal.pageSize.getWidth() - MARGIN, pdf.internal.pageSize.getHeight() - MARGIN, { align: "right" });
  }
  return pdf.output("blob");
}

function renderSection(pdf, { grid, label }, letterhead, logo) {
  const pageWidth = pdf.internal.pageSize.getWidth();
  const width = pageWidth - MARGIN * 2;
  const bottom = pdf.internal.pageSize.getHeight() - MARGIN - FOOTER;
  const master = grid.kind === "master";
  const dayWidth = master ? 47 : grid.columns.length ? 64 : width;
  const classWidth = master ? (grid.columns.length ? 74 : width - dayWidth) : 0;
  const weight = grid.columns.reduce((sum, p) => sum + (p.isBreak ? BREAK_WEIGHT : 1), 0);
  const unit = (width - dayWidth - classWidth) / Math.max(weight, 1);
  const periodColumns = [];
  let columnX = MARGIN + dayWidth + classWidth;
  for (const period of grid.columns) {
    const w = unit * (period.isBreak ? BREAK_WEIGHT : 1);
    periodColumns.push({ ...period, x: columnX, w });
    columnX += w;
  }

  const textLines = (text, maxWidth, size, style = "normal") => {
    pdf.setFont("times", style);
    pdf.setFontSize(size);
    return text ? pdf.splitTextToSize(String(text), Math.max(4, maxWidth)) : [];
  };
  const lineHeight = (size) => size * 1.12;
  const textHeight = (entries) => entries.reduce((sum, { lines, size }) => sum + lines.length * lineHeight(size), 0);
  const line = (text, maxWidth, size, style, color = "#1d2529") => ({
    lines: textLines(text, maxWidth, size, style), size, style, color,
  });
  function textBlock(entries, x, y, w, h) {
    let top = y + (h - textHeight(entries)) / 2;
    for (const { lines, size, style, color } of entries) {
      pdf.setFont("times", style || "normal");
      pdf.setFontSize(size);
      pdf.setTextColor(color);
      for (const value of lines) {
        pdf.text(value, x + w / 2, top + size * 0.84, { align: "center" });
        top += lineHeight(size);
      }
    }
  }

  function cell(x, y, w, h, entries, fill) {
    if (fill) pdf.setFillColor(fill);
    pdf.rect(x, y, w, h, fill ? "FD" : "S");
    textBlock(entries, x, y, w, h);
  }

  pdf.setFont("times", "bold");
  const headings = [
    { x: MARGIN, w: dayWidth, name: "DAY" },
    ...(master ? [{ x: MARGIN + dayWidth, w: classWidth, name: "CLASS / STREAM" }] : []),
    ...periodColumns,
  ].map((column) => ({ ...column, timeWidth: column.time ? pdf.getStringUnitWidth(column.time) : 0 }));
  const header = [
    line(letterhead.school.toUpperCase(), width, 14, "bold"),
    line(letterhead.contact, width, 8, "normal"),
    line(letterhead.motto, width, 8, "italic"),
    line(letterhead.title.toUpperCase(), width, 11, "bold"),
    line(label || letterhead.subtitle, width, 10, "bold"),
    line(letterhead.term, width, 8.5, "normal"),
  ];
  const letterheadHeight = textHeight(header) + 4;
  const letterheadY = MARGIN - 3 + (logo ? logo.height + 4 : 0);
  const tableY = letterheadY + letterheadHeight + 7;

  function measure(bodySize) {
    const detailSize = bodySize - 0.8;
    const headerLabels = headings.map((column) => {
      const timeSize = column.timeWidth ? Math.min(bodySize, Math.max(6, (column.w - 6) / column.timeWidth)) : bodySize;
      return {
        ...column,
        entries: [
          line(column.time, column.w - 5, timeSize, "bold"),
          line(column.name, column.w - 5, column.time ? detailSize : bodySize, column.time ? "normal" : "bold"),
        ],
      };
    });
    const headerHeight = Math.max(22, ...headerLabels.map(({ entries }) => textHeight(entries) + 7));
    const breakLabels = periodColumns.filter(({ isBreak }) => isBreak).map((period) => ({
      ...period, entries: [line(period.name, period.w - 5, detailSize, "bold")],
    }));
    const minRowHeight = Math.max(master ? 21 : 38, ...breakLabels.map(({ entries }) => textHeight(entries) + 7));
    const groups = grid.groups.map(({ day, rows }) => ({
      day,
      rows: rows.map((row) => {
        const classLabel = master ? [line(row.label, classWidth - 7, bodySize, "bold")] : [];
        const cells = row.cells.map((item) => {
          const column = periodColumns[item.index];
          const w = column.w + (item.colspan === 2 ? periodColumns[item.index + 1].w : 0);
          const entries = [
            line(item.title, w - 7, bodySize, "bold"),
            line(item.detail || (!item.slot ? item.empty : ""), w - 7, detailSize, "normal",
              item.isUnstaffed ? "#a02624" : "#3d484f"),
          ];
          return { ...item, x: column.x, w, entries };
        });
        const height = Math.max(minRowHeight, textHeight(classLabel) + 7,
          ...cells.map(({ entries }) => textHeight(entries) + 7));
        return { classLabel, cells, height };
      }),
    }));
    const pageHeight = bottom - tableY - headerHeight;
    const fits = pageHeight > 0 && groups.every(({ rows }) => rows.every(({ height }) => height <= pageHeight));
    return { bodySize, headerLabels, headerHeight, breakLabels, fits, pages: paginateDays(groups, pageHeight) };
  }

  const baseline = Math.min(master ? 8.5 : 10, Math.max(6, unit / 7.2));
  let layout = measure(baseline);
  for (let size = baseline - 0.5; !layout.fits && size >= 5; size -= 0.5) layout = measure(size);
  if (!layout.fits) throw new Error("Some timetable text is too long to fit on this paper size.");
  const largestSize = Math.min(12, Math.floor(unit / 6.4 * 2) / 2);
  for (let size = largestSize; size > layout.bodySize; size -= 0.5) {
    const candidate = measure(size);
    if (candidate.fits && candidate.pages.length <= layout.pages.length) {
      layout = candidate;
      break;
    }
  }

  for (const [index, blocks] of layout.pages.entries()) {
    if (index) pdf.addPage();
    if (logo) {
      try {
        pdf.addImage(logo.bytes, logo.fileType, (pageWidth - logo.width) / 2, MARGIN - 3, logo.width, logo.height, "school-logo", "FAST");
      } catch {
        logo = null;
      }
    }
    textBlock(header, MARGIN, letterheadY, width, letterheadHeight);
    pdf.setDrawColor("#454d51");
    pdf.setLineWidth(0.42);
    for (const column of layout.headerLabels) {
      cell(column.x, tableY, column.w, layout.headerHeight, column.entries, column.isBreak ? "#e9ecee" : "#f4f5f4");
    }
    let y = tableY + layout.headerHeight;
    for (const { day, rows, height } of blocks) {
      const dayText = master ? day.slice(0, 3).toUpperCase() : day;
      cell(MARGIN, y, dayWidth, height, [line(dayText, dayWidth - 6, layout.bodySize, "bold")], "#f4f5f4");
      for (const { x, w, entries } of layout.breakLabels) {
        cell(x, y, w, height, entries, "#e9ecee");
      }
      for (const row of rows) {
        if (master) cell(MARGIN + dayWidth, y, classWidth, row.height, row.classLabel);
        for (const item of row.cells) cell(item.x, y, item.w, row.height, item.entries, item.fill);
        y += row.height;
      }
      pdf.setLineWidth(0.8);
      pdf.line(MARGIN, y, MARGIN + width, y);
      pdf.setLineWidth(0.42);
    }
  }
}
