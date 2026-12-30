import { flattenFilename, triggerBlobDownload } from "./file-download.js";
import { packZipWithWorker } from "./export-worker.client.js";
import { applyPrintStyles, preparePrintSource } from "./report-print-source.js";
import { newsletterPrintBands, paginateNewsletterCanvas } from "./newsletter-pagination.js";
import { loadJsPDF, loadPdfCanvas } from "./pdf-engines.js";
import { waitForAsset, waitForConnection } from "./connection-wait.js";
import { showSlowOperation } from "../components/slow-operation.js";

export function prewarmPdfLibs() {
  if (typeof window === "undefined") return;
  Promise.all([loadPdfCanvas(), loadJsPDF()]).catch(() => {});
}

function yieldToMain(ms = 30) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPdfImages(images) {
  const pending = images.filter(img => !img.complete && (img.currentSrc || img.getAttribute("src") || img.srcset));
  if (!pending.length || globalThis.navigator?.onLine === false) return;

  await waitForConnection(() => Promise.allSettled(pending.map(async img => {
    const lazy = img.loading === "lazy";
    if (lazy) img.loading = "eager";
    try { await img.decode(); } finally { if (lazy) img.loading = "lazy"; }
  })));
}

// Renders one DOM node to a PDF Blob. Uses the browser's native PNG encoder
// for lossless, pixel-perfect output — text, lines, and solid colours stay
// razor-sharp with no JPEG compression artifacts. The "FAST" flag in jsPDF
// embeds the browser-encoded PNG stream directly without re-compressing it
// in pure JavaScript (that re-compression was the original speed bottleneck).
//
// Scale 2 (~200 DPI) delivers print-quality sharpness.
//
// Report cards are generated in standard A4 portrait format so they print
// correctly on any printer without white gaps. Receipts keep a compact custom
// page size since they are short slips not printed on full A4 sheets.
export function renderElementToPdfBlob(node, options) {
  return showSlowOperation(() => renderPdf(node, options));
}

async function renderPdf(node, { scale = 3, orientation = "portrait", onStatus } = {}) {
  onStatus?.("loading_libs");
  await yieldToMain(20);
  const [html2canvas, jsPDF] = await Promise.all([loadPdfCanvas(), loadJsPDF()]);

  onStatus?.("rendering_canvas");
  await yieldToMain(30);

  const isReceipt = node.classList?.contains("receipt");
  const isNewsletter = node.classList?.contains("newsletter-doc");
  const newsletterPaper = node.classList?.contains("nl-paper--letter") ? "letter" : "a4";
  const isLandscape = orientation === "landscape" ||
    node.classList?.contains("timetable-sheet") ||
    node.classList?.contains("timetable-print-page--landscape") ||
    node.classList?.contains("timetable-pdf-page--landscape") ||
    node.classList?.contains("landscape");
  const targetWidth = isNewsletter ? (newsletterPaper === "letter" ? 725 : 703)
    : isReceipt ? 440 : (isLandscape ? 1120 : 840);

  const { ownerDocument } = node;
  const isReport = node.classList?.contains("report-card");
  const liveImgs = [...node.querySelectorAll("img")].filter((img) => !img.closest(".no-print"));
  // The receipt can use its default seal if the uploaded logo is still loading.
  if (!isReceipt) await waitForPdfImages(liveImgs);
  const printSource = isReport || isReceipt ? preparePrintSource(node, targetWidth) : null;
  const source = printSource?.node || node;

  // Inline available images for the canvas renderer.
  const inlinedMap = new Map();
  for (const img of printSource ? [] : liveImgs) {
    const src = img.currentSrc || img.src;
    if (src && !src.startsWith("data:") && img.complete && img.naturalWidth > 0) {
      try {
        const c = ownerDocument.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0);
        inlinedMap.set(src, c.toDataURL("image/png"));
      } catch {
        // The renderer will try to load cross-origin resources using CORS.
      }
    }
  }

  const iframeContainer = ownerDocument.createElement("div");
  ownerDocument.body.appendChild(iframeContainer);
  let newsletterBands = [];
  const canvasOptions = {
    scale,
    width: targetWidth,
    windowWidth: targetWidth,
    backgroundColor: "#ffffff",
    useCORS: true,
    allowTaint: false,
    imageTimeout: 0,
    logging: false,
    iframeContainer,
    // html2canvas waits for cloned images before onclone runs. Keep the
    // stylesheet and ancestor context, and skip unrelated UI and pending images.
    ignoreElements: (el) => {
      if (el.contains(source) || el === ownerDocument.head) return false;
      if (ownerDocument.head?.contains(el)) return Boolean(printSource);
      if (!source.contains(el) || el.classList?.contains("no-print")) return true;
      if (printSource) return false;
      return el.localName === "img" && !el.complete;
    },
    onclone: async (clonedDoc, clonedElement) => {
      // 1. Force a clean, unconstrained print width so tables never wrap or clip
      clonedElement.style.width = `${targetWidth}px`;
      clonedElement.style.maxWidth = `${targetWidth}px`;
      clonedElement.style.minWidth = `${targetWidth}px`;
      clonedElement.style.boxSizing = "border-box";
      clonedElement.style.overflow = "visible";
      clonedElement.style.boxShadow = "none";
      clonedElement.style.border = "none";
      clonedElement.style.borderRadius = "0";
      clonedElement.style.margin = "0";
      clonedElement.style.padding = isNewsletter ? "0" : isReceipt ? "16px" : (isLandscape ? "14px 18px" : "12px 16px 16px 16px");
      clonedElement.style.transform = "none";
      clonedElement.style.zoom = "1";

      // 2. Expand all table containers to be fully visible (no horizontal scrollbar clipping)
      const wraps = clonedElement.querySelectorAll(".table-wrap, .tt-scroll, .timetable-scroll-wrap, table, .tt-wall-chart, .timetable-print-wall-chart, .report-card__student, .report-card__header");
      wraps.forEach((el) => {
        el.style.overflow = "visible";
        el.style.maxWidth = "none";
        el.style.width = "100%";
      });

      // 3. Ensure all textareas display their full content as readable text
      const textareas = clonedElement.querySelectorAll("textarea");
      textareas.forEach((ta) => {
        const div = clonedDoc.createElement("div");
        div.className = ta.className;
        div.style.cssText = ta.style.cssText;
        div.style.minHeight = "48px";
        div.style.whiteSpace = "pre-wrap";
        div.style.wordBreak = "break-word";
        div.textContent = ta.value || "";
        ta.parentNode.replaceChild(div, ta);
      });

      // 4. Mark all images as crossOrigin or inline pre-converted data URIs
      clonedElement.querySelectorAll("img").forEach((img) => {
        const inlined = inlinedMap.get(img.src);
        if (inlined) {
          img.removeAttribute("srcset");
          img.src = inlined;
        }
      });
      if (printSource) applyPrintStyles(clonedDoc, printSource.css);
      if (isNewsletter) newsletterBands = newsletterPrintBands(clonedElement);
    },
  };

  let canvas;
  try {
    canvas = await waitForAsset(signal => html2canvas(source, { ...canvasOptions, signal }));
  } finally {
    iframeContainer.remove();
    printSource?.remove();
  }

  onStatus?.("building_pdf");
  // Micro-yield gives the browser a frame to update the UI status ("Building PDF...")
  // and keep CSS spinners animating smoothly before binary processing begins.
  await yieldToMain(60);

  if (isNewsletter) {
    const pdf = new jsPDF({ unit: "pt", format: newsletterPaper, orientation: "portrait", compress: true });
    return paginateNewsletterCanvas(canvas, pdf, newsletterBands, scale);
  }

  // Lossless PNG at scale 2: 100% razor-sharp, pixel-perfect text with zero JPEG ringing.
  // "FAST" tells jsPDF to embed the encoded stream directly without JS re-compression.
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob) throw new Error("Could not encode the document as a PDF image.");
  const imgData = new Uint8Array(await blob.arrayBuffer());
  await yieldToMain(30);

  // Standard PDF sizing in points (1px at 96 DPI = 0.75 pt at 72 DPI)
  const rawWidthPt = (canvas.width / scale) * 0.75;
  const rawHeightPt = (canvas.height / scale) * 0.75;

  // ── Receipts: compact custom page (short slip, not printed on A4) ─────────
  if (isReceipt) {
    const receiptOrientation = rawWidthPt > rawHeightPt ? "landscape" : "portrait";
    const pdf = new jsPDF({ unit: "pt", format: [rawWidthPt, rawHeightPt], orientation: receiptOrientation, compress: true });
    pdf.addImage(imgData, "JPEG", 0, 0, rawWidthPt, rawHeightPt, undefined, "FAST");
    return pdf.output("blob");
  }

  // ── Report cards & Timetables: single A4 page (Portrait or Landscape), content scaled to fit ──
  // A4 portrait is 595.28pt x 841.89pt; A4 landscape is 841.89pt x 595.28pt.
  const A4_W = isLandscape ? 841.89 : 595.28;  // pt
  const A4_H = isLandscape ? 595.28 : 841.89;  // pt
  const MARGIN_X = isLandscape ? 16 : 12;       // pt — left & right margins
  const MARGIN_Y = isLandscape ? 14 : 12;       // pt — top margin

  const contentW = A4_W - MARGIN_X * 2;
  const contentH = A4_H - MARGIN_Y * 2;

  // Fit ratio: ensures content fits width AND never overflows A4 page height
  const ratio = Math.min(contentW / rawWidthPt, contentH / rawHeightPt);
  const scaledW = rawWidthPt * ratio;
  const scaledH = rawHeightPt * ratio;

  // Horizontally centered across the page width
  const xOffset = MARGIN_X + (contentW - scaledW) / 2;
  // Top-aligned: official letterhead begins at top margin instead of floating in the middle
  const yOffset = MARGIN_Y;

  const pdf = new jsPDF({
    unit: "pt",
    format: "a4",
    orientation: isLandscape ? "landscape" : "portrait",
    compress: true,
  });
  pdf.addImage(imgData, "JPEG", xOffset, yOffset, scaledW, scaledH, undefined, "FAST");
  await yieldToMain(30);
  return pdf.output("blob");
}

export { triggerBlobDownload } from "./file-download.js";

export async function downloadElementAsPdf(node, filename, opts) {
  const blob = await renderElementToPdfBlob(node, opts);
  triggerBlobDownload(blob, filename);
}

// Turns many DOM nodes into PDFs and bundles them into a single .zip -
// used for "Download all report cards" / "Download all receipts". Built
// to stay light on RAM and CPU even for a large class:
//  - Only ONE item is built/rendered/rasterized at a time (never all 40+
//    report cards in memory or in the DOM at once) - `items[i].build()`
//    is called just-in-time, right before that item is rendered, and
//    whatever DOM node it returns is discarded immediately after.
//  - A 0ms `setTimeout` yield between items hands control back to the
//    browser after each (fairly heavy) render, so the tab's UI thread
//    doesn't lock up solid for the whole batch and progress text can
//    actually repaint between students.
//  - Each PDF is already JPEG-compressed (see renderElementToPdfBlob)
//    before it goes into the zip, so the zip itself stays a reasonable
//    size instead of bundling dozens of multi-MB PNGs.
// `items`: array of { filename, build } where build() returns (or
// resolves to) the DOM node to render for that entry.
// `onProgress(done, total, currentFilename)` fires after each item.
export async function downloadPdfsAsZip(items, zipFilename, { onProgress, scale = 3, orientation = "portrait" } = {}) {
  const files = [];
  const usedNames = new Set();
  const BATCH_SIZE = 20;
  
  for (let i = 0; i < items.length; i++) {
    const { filename, build, buildBlob } = items[i];
    const node = buildBlob ? null : await showSlowOperation(build);
    try {
      const blob = buildBlob ? await showSlowOperation(buildBlob) : await renderElementToPdfBlob(node, { scale, orientation });
      let flatName = flattenFilename(filename);
      if (usedNames.has(flatName)) {
        const dot = flatName.lastIndexOf(".");
        const base = dot === -1 ? flatName : flatName.slice(0, dot);
        const ext = dot === -1 ? "" : flatName.slice(dot);
        flatName = `${base}_${i + 1}${ext}`;
      }
      usedNames.add(flatName);
      files.push({ name: flatName, data: blob });
    } finally {
      node?.remove?.();
    }
    onProgress?.(i + 1, items.length, filename);
    
    if ((i + 1) % BATCH_SIZE === 0) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    } else {
      await new Promise((resolve) => setTimeout(resolve, 35));
    }
  }

  const zipBlob = await packZipWithWorker(files, (meta) => {
    if (meta.percent) {
      onProgress?.(items.length, items.length, `Compressing ZIP (${Math.round(meta.percent)}%)…`);
    }
  });
  triggerBlobDownload(zipBlob, zipFilename);
}

export async function renderReportVectorPdfBlob(reportData, settings, opts = {}) {
  return showSlowOperation(async () => {
    const { renderReportCardVectorPdf } = await waitForAsset(() => import("./pdf-vector.util.js"));
    return renderReportCardVectorPdf(reportData, settings, opts);
  });
}

export async function downloadPdfsAsZipVector(items, zipFilename, { onProgress, scale = 3 } = {}) {
  const files = [];
  const usedNames = new Set();
  const BATCH_SIZE = 20;

  for (let i = 0; i < items.length; i++) {
    const { filename, build } = items[i];
    const blob = await showSlowOperation(build);
    let flatName = flattenFilename(filename);
    if (usedNames.has(flatName)) {
      const dot = flatName.lastIndexOf(".");
      const base = dot === -1 ? flatName : flatName.slice(0, dot);
      const ext = dot === -1 ? "" : flatName.slice(dot);
      flatName = `${base}_${i + 1}${ext}`;
    }
    usedNames.add(flatName);
    files.push({ name: flatName, data: blob });
    
    onProgress?.(i + 1, items.length, filename);
    
    if ((i + 1) % BATCH_SIZE === 0) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    } else {
      await new Promise((resolve) => setTimeout(resolve, 35));
    }
  }

  const zipBlob = await packZipWithWorker(files, (meta) => {
    if (meta.percent) {
      onProgress?.(items.length, items.length, `Compressing ZIP (${Math.round(meta.percent)}%)…`);
    }
  });
  triggerBlobDownload(zipBlob, zipFilename);
}
