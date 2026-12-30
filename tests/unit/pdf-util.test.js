import { describe, it, expect, vi } from "vitest";
import html2canvas from "html2canvas-pro";

// Mock html2canvas - Happy-DOM cannot run real DOM-to-canvas rendering.
// Returns a realistic canvas stub (840px-wide report card at scale 2).
vi.mock("html2canvas-pro", () => ({
  default: vi.fn(async (_node, _options) => ({
    width: 1680,
    height: 2400,
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob: (cb) => cb(new Blob(['mock'], { type: 'image/jpeg' })), toDataURL: (_type, _quality) =>
      "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAAAAAAAAAAAAAAAAAAA/9k=",
  })),
}));

import { renderElementToPdfBlob, prewarmPdfLibs } from "../../js/services/pdf.util.js";

describe("PDF Utility (pdf.util.js)", () => {
  it("exports renderElementToPdfBlob and prewarmPdfLibs functions", () => {
    expect(typeof renderElementToPdfBlob).toBe("function");
    expect(typeof prewarmPdfLibs).toBe("function");
  });

  it("fires status events in order: loading_libs -> rendering_canvas -> building_pdf", async () => {
    const statuses = [];
    const node = document.createElement("div");
    node.className = "report-card";
    node.innerHTML = "<h1>Report</h1><p>Student A</p>";

    const blob = await renderElementToPdfBlob(node, {
      scale: 2,
      onStatus: (s) => statuses.push(s),
    });

    expect(statuses).toEqual(["loading_libs", "rendering_canvas", "building_pdf"]);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.size).toBeGreaterThan(0);
    expect(blob.type).toBe("application/pdf");
  });

  it("generates a valid PDF blob with a %PDF- header for report cards", async () => {
    const node = document.createElement("div");
    node.className = "report-card";
    node.innerHTML = "<h1>Report</h1><p>Student B</p>";

    const blob = await renderElementToPdfBlob(node, { scale: 2 });
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.size).toBeGreaterThan(0);
    const arr = new Uint8Array(await blob.arrayBuffer());
    const header = String.fromCharCode(...arr.slice(0, 5));
    expect(header).toBe("%PDF-");
  });

  it("generates a compact custom-size PDF blob for receipt elements", async () => {
    const node = document.createElement("div");
    node.className = "receipt";
    node.innerHTML = "<p>KES 5,000</p>";

    const blob = await renderElementToPdfBlob(node, { scale: 1 });
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.size).toBeGreaterThan(0);
    expect(blob.type).toBe("application/pdf");
  });

  it("renders a fee receipt while external styles and its uploaded logo are pending", async () => {
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    document.head.append(stylesheet);
    const card = document.createElement("div");
    card.className = "receipt";
    card.innerHTML = '<img class="receipt__logo" src="/pending-crest.png"><h3 class="receipt__school-name">Example School</h3><p>KES 5,000</p>';
    document.body.append(card);
    const logo = card.querySelector("img");
    Object.defineProperty(logo, "complete", { value: false });
    logo.decode = vi.fn(() => new Promise(() => {}));
    vi.mocked(html2canvas).mockImplementationOnce(async () => ({
      width: 1320,
      height: 900,
      toBlob: cb => cb(new Blob(["mock"], { type: "image/jpeg" })),
    }));
    try {
      const blob = await renderElementToPdfBlob(card);
      const [source, { ignoreElements, width }] = vi.mocked(html2canvas).mock.lastCall;
      expect(width).toBe(440);
      expect(ignoreElements(stylesheet)).toBe(true);
      expect(source.querySelector(".receipt__logo").textContent).toBe("ES");
      expect(logo.decode).not.toHaveBeenCalled();
      expect(logo.getAttribute("src")).toBe("/pending-crest.png");
      expect(source.isConnected).toBe(false);
      const pdf = await blob.text();
      expect(pdf.startsWith("%PDF-")).toBe(true);
      expect(pdf).toMatch(/\/MediaBox \[0 0 330\.?0* 225\.?0*\]/);
    } finally {
      stylesheet.remove();
      card.remove();
    }
  });

  it("waits for report images, canvas rendering, and encoding past the old deadlines", async () => {
    vi.useFakeTimers();
    const card = document.createElement("div");
    card.className = "report-card";
    card.innerHTML = '<img src="/slow-logo.png">';
    const image = card.querySelector("img");
    Object.defineProperty(image, "complete", { value: false });
    let finishImage, finishCanvas, finishEncoding;
    image.decode = vi.fn(() => new Promise(resolve => { finishImage = resolve; }));
    vi.mocked(html2canvas).mockClear();
    vi.mocked(html2canvas).mockImplementationOnce(() => new Promise(resolve => { finishCanvas = resolve; }));
    try {
      const rendering = renderElementToPdfBlob(card);
      await vi.waitFor(() => expect(image.decode).toHaveBeenCalledOnce());
      await vi.advanceTimersByTimeAsync(10_000);
      expect(html2canvas).not.toHaveBeenCalled();
      expect(document.querySelector(".slow-operation-notice")).not.toBeNull();
      finishImage();
      await vi.waitFor(() => expect(html2canvas).toHaveBeenCalledOnce());
      await vi.advanceTimersByTimeAsync(60_000);
      finishCanvas({ width: 1680, height: 2400, toBlob: callback => { finishEncoding = callback; } });
      await vi.waitFor(() => expect(finishEncoding).toBeTypeOf("function"));
      await vi.advanceTimersByTimeAsync(30_000);
      finishEncoding(new Blob(["mock"], { type: "image/jpeg" }));
      await vi.advanceTimersByTimeAsync(1000);
      expect((await rendering).type).toBe("application/pdf");
      expect(document.querySelector(".slow-operation-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("prints the original report layout offline with available images and local styles", async () => {
    const style = document.createElement("style");
    style.textContent = ".report-card__banner { background: #e9f0f6; }";
    const link = document.createElement("link");
    link.rel = "stylesheet";
    document.head.append(style, link);
    const workspace = document.createElement("main");
    workspace.innerHTML = `
      <aside><img src="/unrelated.png"></aside>
      <div class="report-card">
        <p class="report-card__banner">Student A</p>
        <img src="/pending.png">
        <textarea>Saved remark</textarea>
        <button class="no-print">Save remarks</button>
      </div>
    `;
    document.body.append(workspace);
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      const card = workspace.querySelector(".report-card");
      const pending = card.querySelector("img");
      Object.defineProperty(pending, "complete", { value: false });
      card.querySelector("textarea").value = "Edited remark";
      await renderElementToPdfBlob(card);
      const [source, { ignoreElements, iframeContainer, onclone }] = vi.mocked(html2canvas).mock.lastCall;

      expect(ignoreElements(document.head)).toBe(false);
      expect(ignoreElements(link)).toBe(true);
      expect(ignoreElements(source.parentElement)).toBe(false);
      expect(ignoreElements(source.querySelector("p"))).toBe(false);
      expect(ignoreElements(workspace.querySelector("aside"))).toBe(true);
      expect(source.querySelector("img").hasAttribute("src")).toBe(false);
      expect(source.querySelector("img").style.visibility).toBe("hidden");
      expect(pending.getAttribute("src")).toBe("/pending.png");
      expect(ignoreElements(source.querySelector("button"))).toBe(true);
      expect(source.isConnected).toBe(false);
      expect(iframeContainer.isConnected).toBe(false);

      const clonedDoc = document.implementation.createHTMLDocument();
      const clonedCard = clonedDoc.importNode(source, true);
      clonedCard.querySelector("textarea").value = source.querySelector("textarea").value;
      clonedDoc.body.append(clonedCard);
      await onclone(clonedDoc, clonedCard);
      expect(clonedDoc.head.textContent).toContain(".report-card__banner");
      expect(clonedCard.style.width).toBe("840px");
      expect(clonedCard.textContent).toContain("Edited remark");
      expect(clonedCard.querySelector("textarea")).toBeNull();
    } finally {
      online.mockRestore();
      workspace.remove();
      style.remove();
      link.remove();
    }
  });
});
