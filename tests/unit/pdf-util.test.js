import { describe, it, expect, vi } from "vitest";
import html2canvas from "html2canvas-pro";

// Mock html2canvas — Happy-DOM cannot run real DOM-to-canvas rendering.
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

  it("keeps stalled images and unrelated workspace UI out of the print clone", async () => {
    const workspace = document.createElement("main");
    workspace.innerHTML = `
      <aside><img src="/unrelated.png"></aside>
      <div class="report-card">
        <p>Student A</p>
        <img src="/pending.png">
        <button class="no-print">Save remarks</button>
      </div>
    `;
    document.body.append(workspace);
    try {
      const card = workspace.querySelector(".report-card");
      const pending = card.querySelector("img");
      Object.defineProperty(pending, "complete", { value: false });
      await renderElementToPdfBlob(card, { imageTimeout: 0 });
      const { ignoreElements, iframeContainer } = vi.mocked(html2canvas).mock.lastCall[1];

      expect(ignoreElements(document.head)).toBe(false);
      expect(ignoreElements(workspace)).toBe(false);
      expect(ignoreElements(card.querySelector("p"))).toBe(false);
      expect(ignoreElements(workspace.querySelector("aside"))).toBe(true);
      expect(ignoreElements(pending)).toBe(true);
      expect(ignoreElements(card.querySelector("button"))).toBe(true);
      expect(iframeContainer.isConnected).toBe(false);
    } finally {
      workspace.remove();
    }
  });
});
