// Capture the text lines and images that a page boundary should never cut.
export function newsletterPrintBands(node) {
  const offset = node.getBoundingClientRect().top;
  const bands = [];
  function record(rect, extra = 0) {
    if (rect.height > 0) bands.push([rect.top - offset, rect.bottom - offset + extra]);
  }
  for (const element of node.querySelectorAll(".nl-header, .nl-footer, img, .nl-story-title")) {
    record(element.getBoundingClientRect(), element.matches(".nl-story-title") ? 22 : 0);
  }
  const range = node.ownerDocument.createRange();
  for (const copy of node.querySelectorAll(".nl-copy, .nl-signoff")) {
    range.selectNodeContents(copy);
    for (const rect of range.getClientRects()) record(rect);
  }
  return bands.sort((a, b) => b[0] - a[0]);
}

export function newsletterPageBreaks(height, pageHeight, bands) {
  const ends = [];
  let start = 0;
  while (start < height) {
    const limit = Math.min(start + pageHeight, height);
    let end = limit;
    if (limit < height) {
      for (const [top, bottom] of bands) {
        if (top < end && bottom > end) end = top;
      }
      // A fixed block taller than the printable area must still make progress.
      if (end <= start + 1) end = limit;
    }
    ends.push(end);
    start = end;
  }
  return ends;
}

export function paginateNewsletterCanvas(canvas, pdf, bands, scale) {
  const width = pdf.internal.pageSize.getWidth();
  const height = pdf.internal.pageSize.getHeight();
  const margin = 34;
  const outputWidth = width - 2 * margin;
  const ratio = outputWidth / canvas.width;
  const pagePixels = Math.floor((height - 2 * margin) / ratio);
  const pixelBands = bands.map(([top, bottom]) => [Math.floor(top * scale), Math.ceil(bottom * scale)]);
  const ends = newsletterPageBreaks(canvas.height, pagePixels, pixelBands);
  const page = canvas.ownerDocument.createElement("canvas");
  page.width = canvas.width;
  let start = 0;
  ends.forEach((end, index) => {
    if (index) pdf.addPage();
    page.height = end - start;
    page.getContext("2d").drawImage(canvas, 0, start, page.width, page.height, 0, 0, page.width, page.height);
    pdf.addImage(page.toDataURL("image/jpeg", 0.92), "JPEG", margin, margin, outputWidth, page.height * ratio, undefined, "FAST");
    if (ends.length > 1) {
      pdf.setFontSize(9);
      pdf.setTextColor("#536172");
      pdf.text(`${index + 1} / ${ends.length}`, width - margin, height - 15, { align: "right" });
    }
    start = end;
  });
  return pdf.output("blob");
}
