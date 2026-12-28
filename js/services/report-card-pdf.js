import { jsPDF } from "jspdf";

const navy = "#19374f";
const blue = "#14538a";
const pale = "#e9f0f6";
const border = "#d3dde5";
const text = (node, selector) => node.querySelector(selector)?.textContent.trim() || "";

async function readImages(card) {
  const images = [...card.querySelectorAll("img")];
  let timer;
  try {
    // Use the images the preview has already loaded. New cards built for
    // ZIP export get a brief chance to finish decoding their own images.
    await Promise.race([
      Promise.allSettled(images.filter(img => !img.complete).map(img => img.decode())),
      new Promise(resolve => { timer = setTimeout(resolve, 1200); }),
    ]);
  } finally {
    clearTimeout(timer);
  }

  const ready = new Map();
  for (const img of images) {
    if (!img.complete || !img.naturalWidth) continue;
    try {
      const canvas = card.ownerDocument.createElement("canvas");
      const ratio = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      ready.set(img, { data: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height });
    } catch {
      // The browser can display cross-origin images that it cannot embed.
    }
  }
  return ready;
}

export async function renderReportPreviewPdf(card) {
  // Capture edited remarks before awaiting anything, so the download reflects
  // what was in the preview at the point the user clicked Download.
  const remarks = [...card.querySelectorAll(".report-card__remark-box")].map(box => ({
    title: text(box, "h4"),
    value: box.querySelector("textarea")?.value ?? text(box, "p"),
    signature: box.querySelector(".report-card__signature-img"),
    cursive: text(box, ".report-card__cursive-sig"),
    signLine: text(box, ".report-card__sign-line"),
    signer: text(box, ".report-card__signer"),
  }));
  const images = await readImages(card);
  const pdf = new jsPDF({ unit: "pt", format: "a4", compress: true, putOnlyUsedFonts: true });
  return drawReport(pdf, card, remarks, images);
}

function drawReport(pdf, card, remarks, images) {
  const margin = 26;
  const pageWidth = pdf.internal.pageSize.getWidth();
  const limit = pdf.internal.pageSize.getHeight() - margin;
  const width = pageWidth - margin * 2;
  let y = margin;

  function font(size = 9, weight = "normal", color = navy, family = "helvetica") {
    pdf.setFont(family, weight);
    pdf.setFontSize(size);
    pdf.setTextColor(color);
  }

  function page() {
    pdf.addPage();
    y = margin;
  }

  function reserve(height) {
    if (y + height > limit) page();
  }

  function section(title, space = 25) {
    reserve(space);
    font(10, "bold");
    pdf.text(title, margin, y + 10);
    y += 16;
  }

  function image(img, x, top, maxWidth, maxHeight) {
    const asset = images.get(img);
    if (!asset) return;
    const ratio = Math.min(maxWidth / asset.width, maxHeight / asset.height);
    const w = asset.width * ratio;
    const h = asset.height * ratio;
    pdf.addImage(asset.data, "PNG", x + (maxWidth - w) / 2, top + (maxHeight - h) / 2, w, h);
  }

  function table(selector, ratios, { x = margin, size = width } = {}) {
    const element = card.querySelector(selector);
    if (!element?.rows.length) return;
    const columns = ratios.map(ratio => size * ratio);
    const rows = [...element.rows].map(row => [...row.cells].map(cell => {
      const heading = cell.tagName === "TH";
      font(8, heading ? "bold" : "normal");
      return { heading, lines: pdf.splitTextToSize(cell.textContent.trim(), columns[cell.cellIndex] - 8) };
    }));
    const height = row => Math.max(18, ...row.map(cell => cell.lines.length * 10 + 6));
    const header = element.tHead ? rows[0] : null;

    function drawRow(row) {
      const h = height(row);
      let left = x;
      row.forEach(({ heading, lines }, index) => {
        pdf.setDrawColor(border);
        pdf.setFillColor(heading ? pale : "#ffffff");
        pdf.rect(left, y, columns[index], h, "FD");
        font(8, heading ? "bold" : "normal");
        if (lines.length) pdf.text(lines, left + 4, y + 11, { lineHeightFactor: 1.25 });
        left += columns[index];
      });
      y += h;
    }

    for (const [index, row] of rows.entries()) {
      if (y + height(row) > limit) {
        page();
        if (header && index > 0) drawRow(header);
      }
      drawRow(row);
    }
    y += 11;
  }

  const schoolLogo = card.querySelector(".report-card__logo");
  const logoWidth = images.has(schoolLogo) ? 45 : 0;
  if (logoWidth) image(schoolLogo, margin, y, 36, 40);
  font(15, "bold");
  const name = pdf.splitTextToSize(text(card, ".report-card__school-name"), width - logoWidth);
  if (name.length) pdf.text(name, margin + logoWidth, y + 15);
  const headingTop = y;
  y += name.length * 18 + 3;
  font(9);
  for (const selector of [".report-card__motto", ".report-card__address"]) {
    const lines = pdf.splitTextToSize(text(card, selector), width - logoWidth);
    if (lines.some(Boolean)) {
      pdf.text(lines, margin + logoWidth, y + 7);
      y += lines.length * 11;
    }
  }
  y = Math.max(headingTop + 46, y + 8);

  pdf.setFillColor(blue);
  pdf.rect(margin, y, width, 22, "F");
  font(10, "bold", "#ffffff");
  pdf.text(text(card, ".report-card__banner"), pageWidth / 2, y + 15, { align: "center" });
  y += 32;
  const photo = card.querySelector("img.report-card__photo");
  const photoWidth = images.has(photo) ? 60 : 0;
  if (photoWidth) image(photo, margin, y, 52, 54);
  table(".report-card__info-table", [0.17, 0.33, 0.19, 0.31], { x: margin + photoWidth, size: width - photoWidth });

  section("Performance Summary");
  table(".report-card__summary-table", [0.19, 0.19, 0.19, 0.16, 0.27]);
  const pathways = [...card.querySelectorAll(".report-card__pathway")].map(node => [
    text(node, ".report-card__pathway-name"),
    text(node, ".report-card__pathway-value"),
    text(node, ".text-muted"),
  ].filter(Boolean).join("  "));
  if (pathways.length) {
    section("Pathway Performance");
    font(9);
    for (const pathway of pathways) {
      const lines = pdf.splitTextToSize(pathway, width);
      reserve(lines.length * 11);
      pdf.text(lines, margin, y + 8);
      y += lines.length * 11;
    }
    y += 7;
  }

  section("Subject Performance", 48);
  const subjectColumns = card.querySelector(".report-card__subject-table tr")?.cells.length;
  table(".report-card__subject-table", subjectColumns === 9
    ? [0.21, 0.065, 0.065, 0.075, 0.07, 0.055, 0.08, 0.27, 0.11]
    : [0.25, 0.09, 0.09, 0.06, 0.1, 0.29, 0.12]);

  const chart = card.querySelector(".report-card__chart");
  const bars = [...(chart?.querySelectorAll(".report-card__chart-col") || [])];
  for (let start = 0; start < bars.length; start += 14) {
    section(chart.previousElementSibling.textContent.trim(), 111);
    const group = bars.slice(start, start + 14);
    const column = width / group.length;
    const baseline = y + 69;
    const maxBar = 47;
    const mean = Number(chart.dataset.mean);
    if (mean > 0) {
      const line = baseline - Math.min(100, mean) * maxBar / 100;
      pdf.setDrawColor(blue);
      pdf.setLineDashPattern([2, 2], 0);
      pdf.line(margin, line, margin + width, line);
      pdf.setLineDashPattern([], 0);
      font(7, "bold");
      pdf.text(`Mean: ${Math.round(mean)}`, margin + width, y + 8, { align: "right" });
    }
    group.forEach((bar, index) => {
      const height = parseFloat(bar.querySelector(".report-card__chart-bar").style.height) * maxBar / 100;
      const x = margin + column * (index + 0.5);
      const barWidth = Math.min(27, column * 0.58);
      pdf.setFillColor(blue);
      if (height > 0) pdf.rect(x - barWidth / 2, baseline - height, barWidth, height, "F");
      font(8);
      pdf.text(text(bar, ".report-card__chart-val"), x, baseline - height - 4, { align: "center" });
      font(7, "bold");
      pdf.text(text(bar, ".report-card__chart-lbl"), x, baseline + 10, { align: "center", maxWidth: column - 3 });
      const change = text(bar, ".report-card__chart-gain");
      if (change) {
        font(7, "normal", change.startsWith("+") ? "#287244" : change.startsWith("-") ? "#a53b36" : navy);
        pdf.text(change, x, baseline - height - 14, { align: "center" });
      }
    });
    y = baseline + 22;
  }

  function signature(remark, x, top, size) {
    if (images.has(remark.signature)) image(remark.signature, x + 19, top, 80, 20);
    else if (remark.cursive) {
      font(12, "italic", blue, "times");
      pdf.text(remark.cursive, x + 20, top + 15, { maxWidth: size - 20 });
    }
    font(8);
    pdf.text(remark.signLine.replaceAll("…", "..."), x, top + 26, { maxWidth: size });
    font(8, "bold");
    pdf.text(remark.signer, x, top + 37, { maxWidth: size });
  }

  const gap = 12;
  const half = (width - gap) / 2;
  font(9);
  const columns = remarks.map(remark => pdf.splitTextToSize(remark.value || " ", half - 12));
  if (remarks.length === 2 && columns.every(lines => lines.length <= 8)) {
    const boxHeight = Math.max(35, ...columns.map(lines => lines.length * 11 + 10));
    reserve(boxHeight + 68);
    remarks.forEach((remark, index) => {
      const x = margin + index * (half + gap);
      font(10, "bold");
      pdf.text(remark.title, x, y + 10);
      pdf.setDrawColor(border);
      pdf.rect(x, y + 16, half, boxHeight);
      font(9);
      pdf.text(columns[index], x + 6, y + 29, { lineHeightFactor: 11 / 9 });
      signature(remark, x, y + 19 + boxHeight, half);
    });
    y += boxHeight + 68;
  } else {
    for (const remark of remarks) {
      font(9);
      const lines = pdf.splitTextToSize(remark.value || " ", width - 12);
      let offset = 0;
      do {
        section(remark.title, 90);
        const count = Math.floor((limit - y - 61) / 11);
        const chunk = lines.slice(offset, offset + count);
        offset += chunk.length;
        const boxHeight = Math.max(23, chunk.length * 11 + 10);
        pdf.setDrawColor(border);
        pdf.rect(margin, y, width, boxHeight);
        font(9);
        if (chunk.length) pdf.text(chunk, margin + 6, y + 13, { lineHeightFactor: 11 / 9 });
        y += boxHeight + 3;
        if (offset < lines.length) page();
      } while (offset < lines.length);

      signature(remark, margin, y, width);
      y += 48;
    }
  }

  const dates = [...card.querySelectorAll(".report-card__dates span")].map(node => node.textContent.trim());
  if (dates.length) {
    reserve(20);
    font(8);
    pdf.text(dates.join("    |    "), margin, y + 9);
  }
  return pdf.output("blob");
}
