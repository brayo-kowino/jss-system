import { inflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import JSZip from "jszip";
import { renderAlumniCertificatePdf } from "../../js/services/alumni-pdf.js";
import { downloadPdfsAsZip } from "../../js/services/pdf.util.js";
import { renderReportCardVectorPdf } from "../../js/services/pdf-vector.util.js";

vi.mock("../../js/services/alumni.service.js", () => ({
  CERTIFICATE_TYPES: { leaving: "School Leaving Certificate", graduation: "Graduation Certificate" },
}));
vi.mock("../../js/services/grading.service.js", () => ({}));
vi.mock("html2canvas-pro", () => ({
  default: async () => ({
    width: 2520,
    height: 3300,
    toBlob: done => done(new Blob(["canvas image"], { type: "image/jpeg" })),
  }),
}));

async function readPdf(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  const raw = bytes.toString("latin1");
  const streams = [...raw.matchAll(/\/Filter \/FlateDecode\s*>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)];
  const content = streams.map(([, data]) => inflateSync(Buffer.from(data, "latin1")).toString("latin1")).join("\n");
  return { raw, content };
}

it.each([
  ["midterm", "Term 1", false],
  ["cat", "Term 1", false],
  ["endterm", "Term 1", true],
  ["average", "Term 1", true],
  ["endterm", "Term 2", false],
])("prints applicable calendar dates for %s, %s", async (reportMode, term, showDates) => {
  const blob = await renderReportCardVectorPdf({
    fullName: "Sample Learner", grade: "Grade 7", term, academicYear: "2027", reportMode,
    computedAt: "2027-02-12", meanGrade: "ME1", meanMarks: 64,
    _reportModeLabel: reportMode.toUpperCase(), _positionScopeLabel: "Overall Position",
  }, {
    schoolName: "Sample School", currentTerm: "Term 1", currentAcademicYear: "2027",
    closingDate: "2027-04-02", openingDate: "2027-04-12",
  });
  const { content } = await readPdf(blob);
  if (showDates) {
    expect(content).toContain("School Closes On: 02 Apr 2027");
    expect(content).toContain("Next Term Begins: 12 Apr 2027");
  } else {
    expect(content).not.toMatch(/School Closes On|Next Term Begins|02 Apr 2027/);
    expect(content).toContain("Date: 12 Feb 2027");
  }
});

it("produces a landscape alumni certificate without mounting a preview", async () => {
  const font = readFileSync("assets/certificate-font/GreatVibes-Regular.ttf");
  const fetchFont = vi.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true, blob: async () => new Blob([font], { type: "font/ttf" }),
  });
  const blob = await renderAlumniCertificatePdf({
    schoolName: "Example Academy", fullName: "Sample Graduate", type: "leaving", number: "LC-EXAMPLE",
    grade: "Grade 9", stream: "Long Stream Name That Must Fit", admissionNumber: "012", graduationYear: "2026",
    learnerIdentifier: "001234567", admissionDate: "2023-01-09", leavingDate: "2026-11-15", issuedAt: new Date("2026-11-30"),
    conduct: "Very Good", remarks: `${"WWWWWWWWWWWWWWWWWWWWWWWWWWWW ".repeat(6)}End.`,
  }).finally(() => fetchFont.mockRestore());
  const { raw, content } = await readPdf(blob);
  const [, width, height] = raw.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
  expect(Number(width)).toBeCloseTo(841.89);
  expect(Number(height)).toBeCloseTo(595.28);
  expect(raw).toContain("/BaseFont /GreatVibes");
  expect(raw).toContain("/FontFile2");
  for (const value of ["Sample Graduate", "Grade 9", "Long Stream Name That Must Fit",
    "ASSESSMENT NO. / UPI", "001234567", "ENROLLMENT DATE", "09 January 2023", "DATE LEFT", "15 November 2026",
    "Head Teacher / Principal", "SCHOOL STAMP", "Very Good", "End.", "Certificate No. LC-EXAMPLE", "30 November 2026"]) {
    expect(content).toContain(value);
  }
  expect(content).not.toMatch(/ADMISSION NUMBER|GRADUATION YEAR/);
});

it("uses an italic title when the font cannot load and the admission number when the assessment number is absent", async () => {
  const fetchFont = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: false });
  const blob = await renderAlumniCertificatePdf({
    schoolName: "Example Academy", fullName: "Sample Graduate", type: "leaving", admissionNumber: "ADM-012",
  }).finally(() => fetchFont.mockRestore());
  const { content } = await readPdf(blob);
  expect(content).toContain("School Leaving Certificate");
  expect(content).toContain("ADMISSION NUMBER");
  expect(content).toContain("ADM-012");
  expect(content).not.toMatch(/ASSESSMENT NO\.|ENROLLMENT DATE/);
});

it("packs the original report PDFs into the class ZIP", async () => {
  const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:report-zip");
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.stubGlobal("Worker", undefined);
  try {
    const items = ["First Learner", "Second Learner"].map(name => ({
      filename: name + ".pdf",
      build() {
        const card = document.createElement("section");
        card.className = "report-card";
        const heading = document.createElement("h2");
        heading.className = "report-card__school-name";
        heading.textContent = name;
        card.append(heading);
        document.body.append(card);
        return card;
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
