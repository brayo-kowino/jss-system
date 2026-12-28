import { inflateSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import JSZip from "jszip";
import { renderReportPreviewPdf } from "../../js/services/report-card-pdf.js";
import { renderAlumniCertificatePdf } from "../../js/services/alumni-pdf.js";
import { downloadPdfsAsZip } from "../../js/services/pdf.util.js";

vi.mock("../../js/services/alumni.service.js", () => ({
  CERTIFICATE_TYPES: { leaving: "School Leaving Certificate", graduation: "Graduation Certificate" },
}));
vi.mock("../../js/services/grading.service.js", () => ({}));
vi.mock("html2canvas-pro", () => { throw new Error("Report exports must not load the DOM canvas renderer"); });

async function readPdf(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  const raw = bytes.toString("latin1");
  const streams = [...raw.matchAll(/\/Filter \/FlateDecode\s*>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)];
  const content = streams.map(([, data]) => inflateSync(Buffer.from(data, "latin1")).toString("latin1")).join("\n");
  return { raw, content };
}

it("exports the visible report and edited remarks with a stalled logo", async () => {
  const card = document.createElement("article");
  card.innerHTML = `
    <h2 class="report-card__school-name">Example Academy</h2>
    <img class="report-card__logo" src="/stalled.png">
    <div class="report-card__banner">Term 2 2027: MIDTERM</div>
    <table class="report-card__info-table"><tbody>
      <tr><th>Name</th><td>Sample Learner</td><th>Adm No</th><td>012</td></tr>
    </tbody></table>
    <table class="report-card__summary-table">
      <thead><tr><th>Total Marks</th><th>Mean Marks</th><th>Mean Grade</th><th>Total Pts</th><th>Stream Position</th></tr></thead>
      <tbody><tr><td>74/100</td><td>74.00%</td><td>ME1</td><td>6</td><td>2/18</td></tr></tbody>
    </table>
    <div class="report-card__pathway"><b class="report-card__pathway-name">STEM</b><span class="report-card__pathway-value">74.0%</span></div>
    <table class="report-card__subject-table">
      <thead><tr><th>Subject</th><th>Score</th><th>Grade</th><th>Pts</th><th>Rank</th><th>Remarks</th><th>Teacher</th></tr></thead>
      <tbody><tr><td>Mathematics</td><td>74.0</td><td>ME1</td><td>6</td><td>2/18</td><td>Good progress</td><td>AK</td></tr></tbody>
    </table>
    <h4>Performance Trend</h4>
    <div class="report-card__chart">
      <div class="report-card__chart-col"><span class="report-card__chart-val">74%</span>
        <div class="report-card__chart-bar" style="height:74%"></div><span class="report-card__chart-lbl">Current</span>
      </div>
    </div>
    <div class="report-card__remark-box"><h4>Class Teacher Remarks</h4><textarea>Old remark</textarea></div>
    <div class="report-card__dates"><span>Next term opens 7 September</span></div>
  `;
  const logo = card.querySelector("img");
  Object.defineProperty(logo, "complete", { value: false });
  logo.decode = vi.fn(() => new Promise(() => {}));
  card.querySelector("textarea").value = "Edited remark from the preview";

  vi.useFakeTimers();
  let blob;
  try {
    const pending = renderReportPreviewPdf(card);
    await vi.advanceTimersByTimeAsync(1200);
    blob = await pending;
  } finally {
    vi.useRealTimers();
  }

  const { raw, content } = await readPdf(blob);
  expect(raw).toMatch(/^%PDF-/);
  expect(raw).toMatch(/\/Count 1\b/);
  for (const value of ["Sample Learner", "Stream Position", "2/18", "Mathematics", "STEM", "Performance Trend",
    "Edited remark from the preview", "Next term opens 7 September"]) expect(content).toContain(value);
  expect(content).not.toContain("Old remark");
});

it("produces a landscape alumni certificate without mounting a preview", async () => {
  const blob = await renderAlumniCertificatePdf({
    schoolName: "Example Academy", fullName: "Sample Graduate", type: "leaving", number: "LC-EXAMPLE",
    grade: "Grade 9", stream: "Blue", admissionNumber: "012", graduationYear: "2026", issuedAt: new Date("2026-11-30"),
  });
  const { raw, content } = await readPdf(blob);
  const [, width, height] = raw.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
  expect(Number(width)).toBeCloseTo(841.89);
  expect(Number(height)).toBeCloseTo(595.28);
  for (const value of ["School Leaving Certificate", "Sample Graduate", "Grade 9", "Authorized signature", "School stamp",
    "Certificate No. LC-EXAMPLE", "30 November 2026"]) expect(content).toContain(value);
});

it("packs the vector report PDFs into the class ZIP", async () => {
  const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:report-zip");
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.stubGlobal("Worker", undefined);
  try {
    const items = ["First Learner", "Second Learner"].map(name => ({
      filename: name + ".pdf",
      buildBlob() {
        const card = document.createElement("section");
        const heading = document.createElement("h2");
        heading.className = "report-card__school-name";
        heading.textContent = name;
        card.append(heading);
        return renderReportPreviewPdf(card);
      },
    }));
    await downloadPdfsAsZip(items, "class.zip");
    const zip = await JSZip.loadAsync(await createUrl.mock.calls[0][0].arrayBuffer());
    expect(Object.keys(zip.files)).toEqual(items.map(item => item.filename));
    for (const name of Object.keys(zip.files)) {
      const data = await zip.file(name).async("uint8array");
      expect(Buffer.from(data).subarray(0, 5).toString()).toBe("%PDF-");
    }
  } finally {
    click.mockRestore();
    createUrl.mockRestore();
    vi.unstubAllGlobals();
  }
});
