import { formatDate, toDate } from "../utils.js";
import { CERTIFICATE_TYPES } from "./alumni.service.js";
import { positionScopeLabel, reportModeLabel } from "./grading.service.js";
import { renderReportVectorPdfBlob, triggerBlobDownload } from "./pdf.util.js";
import { loadJsPDF } from "./pdf-vector.util.js";
import greatVibesUrl from "../../assets/certificate-font/GreatVibes-Regular.ttf?url";

const issueDate = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "long", year: "numeric", timeZone: "Africa/Nairobi",
});

export function formatCertificateDate(timestamp, fallback = "Date unavailable") {
  const date = toDate(timestamp);
  return date ? issueDate.format(date) : fallback;
}

const NAVY = "#19374f";
const GOLD = "#b5985d";
const GREY = "#5f6b76";
const SCRIPT_FONT = "GreatVibes";
const SCRIPT_FILE = "GreatVibes-Regular.ttf";

function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function loadLeavingTitleFont(pdf) {
  try {
    const response = await fetch(greatVibesUrl);
    if (!response.ok) return false;
    const data = await readDataUrl(await response.blob());
    pdf.addFileToVFS(SCRIPT_FILE, data.split(",")[1]);
    pdf.addFont(SCRIPT_FILE, SCRIPT_FONT, "normal");
    return typeof pdf.getFont(SCRIPT_FONT, "normal").metadata.characterToGlyph === "function";
  } catch {
    return false;
  }
}

// Turns an image link into a data URL. Returns "" if it cannot load, so the certificate still downloads.
async function loadLogo(source) {
  if (!source || String(source).startsWith("data:")) return source || "";
  try {
    const response = await fetch(source);
    if (!response.ok) {
      console.warn("Certificate badge did not load. Status:", response.status);
      return "";
    }
    return await readDataUrl(await response.blob());
  } catch (error) {
    console.warn("Certificate badge did not load:", error);
    return "";
  }
}

export async function renderAlumniCertificatePdf(certificate) {
  const jsPDF = await loadJsPDF();
  const pdf = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape", compress: true, putOnlyUsedFonts: true });
  const width = pdf.internal.pageSize.getWidth();
  const height = pdf.internal.pageSize.getHeight();
  const center = width / 2;
  const leaving = certificate.type === "leaving";
  const [logo, scriptTitle] = await Promise.all([
    loadLogo(certificate.logoDataUrl || certificate.logoUrl),
    leaving ? loadLeavingTitleFont(pdf) : false,
  ]);

  function setFont(size, style = "normal", family = "helvetica", color = NAVY) {
    pdf.setFont(family, style);
    pdf.setFontSize(size);
    pdf.setTextColor(color);
  }

  // One centred line that shrinks if it is too long (long names, long school names).
  function fitted(value, y, size, style, family, color, maxWidth = width - 160) {
    setFont(size, style, family, color);
    const text = String(value || "");
    const textWidth = pdf.getTextWidth(text);
    if (textWidth > maxWidth) pdf.setFontSize(size * maxWidth / textWidth);
    pdf.text(text, center, y, { align: "center" });
  }

  function diamond(x, y, r) {
    pdf.setFillColor(GOLD);
    pdf.triangle(x - r, y, x, y - r, x + r, y, "F");
    pdf.triangle(x - r, y, x, y + r, x + r, y, "F");
  }

  function rule(y, half) {
    pdf.setDrawColor(GOLD);
    pdf.setLineWidth(1);
    pdf.line(center - half, y, center - 10, y);
    pdf.line(center + 10, y, center + half, y);
    diamond(center, y, 4);
  }

  // Border
  pdf.setDrawColor(NAVY);
  pdf.setLineWidth(4);
  pdf.rect(20, 20, width - 40, height - 40);
  pdf.setDrawColor(GOLD);
  pdf.setLineWidth(1.2);
  pdf.rect(29, 29, width - 58, height - 58);
  pdf.setLineWidth(0.4);
  pdf.rect(34, 34, width - 68, height - 68);
  for (const x of [34, width - 34]) {
    for (const y of [34, height - 34]) diamond(x, y, 9);
  }

  // School logo (optional)
  let hasLogo = false;
  if (logo) {
    try {
      const image = pdf.getImageProperties(logo);
      const scale = Math.min(70 / image.width, 56 / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      pdf.addImage(logo, center - w / 2, 44, w, h);
      hasLogo = true;
    } catch {
      hasLogo = false; // unsupported image type, e.g. SVG
    }
  }

  const top = hasLogo ? 122 : 108;

  // Heading
  fitted(certificate.schoolName, top, leaving ? 15 : 26, "bold", leaving ? "helvetica" : "times", NAVY);
  const contact = [certificate.address, certificate.motto && `"${certificate.motto}"`].filter(Boolean).join("   |   ");
  if (contact) fitted(contact, top + (leaving ? 15 : 17), 10, "italic", "helvetica", GREY);
  if (leaving) {
    rule(top + 29, 118);
    fitted(CERTIFICATE_TYPES.leaving, top + 74, scriptTitle ? 43 : 33,
      scriptTitle ? "normal" : "italic", scriptTitle ? SCRIPT_FONT : "times", NAVY);
  } else {
    rule(top + 31, 170);
    fitted(String(CERTIFICATE_TYPES[certificate.type] || "").toUpperCase(), top + 68, 28, "bold", "times", NAVY);
  }

  // Learner
  fitted("This is to certify that", top + 99, 13, "italic", "times", GREY);
  fitted(certificate.fullName, top + 141, 38, "bold", "times", NAVY);
  pdf.setDrawColor(GOLD);
  pdf.setLineWidth(0.8);
  pdf.line(center - 190, top + 153, center + 190, top + 153);
  fitted(leaving
    ? "was a learner at this school and has left as a graduate."
    : "is recorded as having graduated from this school.", top + 184, 14, "normal", "times", NAVY);

  // Keep identification and enrollment together, above the graduation details.
  const identifier = String(certificate.learnerIdentifier ?? "").trim();
  const detailRows = [
    [
      identifier ? ["ASSESSMENT NO. / UPI", identifier] : ["ADMISSION NUMBER", certificate.admissionNumber],
      ["ENROLLMENT DATE", formatCertificateDate(certificate.admissionDate, "")],
    ],
    [
      ["CLASS AT GRADUATION", [certificate.grade, certificate.stream].filter(Boolean).join(" · ")],
      ["DATE LEFT", formatCertificateDate(certificate.leavingDate, "")],
      ["CONDUCT", certificate.conduct],
    ],
  ].map((row) => row.filter(([, value]) => value != null && String(value).trim())).filter((row) => row.length);
  detailRows.forEach((row, rowIndex) => {
    const labelY = top + 218 + rowIndex * 37;
    const column = Math.min(172, (width - 180) / row.length);
    const start = center - column * row.length / 2;
    row.forEach(([label, value], index) => {
      const x = start + column * (index + 0.5);
      setFont(8.5, "normal", "helvetica", GREY);
      pdf.text(label, x, labelY, { align: "center" });
      setFont(13, "bold");
      const text = String(value);
      const textWidth = pdf.getTextWidth(text);
      if (textWidth > column - 12) pdf.setFontSize(13 * (column - 12) / textWidth);
      pdf.text(text, x, labelY + 16, { align: "center" });
    });
  });

  // Head teacher's remarks
  if (certificate.remarks) {
    const text = `Remarks: ${certificate.remarks}`;
    let size = 11;
    setFont(size, "italic", "times", NAVY);
    let lines = pdf.splitTextToSize(text, 620);
    while (lines.length > 3 && size > 8) {
      pdf.setFontSize(--size);
      lines = pdf.splitTextToSize(text, 620);
    }
    pdf.text(lines, center, top + 222 + detailRows.length * 37, { align: "center", lineHeightFactor: 1.25 });
  }

  // Signature, stamp and date
  const signY = height - 92;
  pdf.setDrawColor(NAVY);
  pdf.setLineWidth(0.65);
  pdf.line(95, signY, 275, signY);
  pdf.line(width - 275, signY, width - 95, signY);
  setFont(10);
  pdf.text(certificate.principalTitle || "Head Teacher / Principal", 185, signY + 15, { align: "center" });
  if (certificate.principalName) {
    setFont(11, "bold");
    pdf.text(String(certificate.principalName), 185, signY - 6, { align: "center" });
  }
  setFont(10);
  pdf.text("Date Signed", width - 185, signY + 15, { align: "center" });

  pdf.setDrawColor(GOLD);
  pdf.setLineWidth(1);
  pdf.setLineDashPattern([3, 3], 0);
  pdf.circle(center, height - 101, 37, "S");
  pdf.setLineDashPattern([], 0);
  setFont(8.5, "normal", "helvetica", GREY);
  pdf.text(["OFFICIAL", "SCHOOL STAMP"], center, height - 103, { align: "center" });

  // Footer
  setFont(9, "normal", "helvetica", GREY);
  pdf.text(`Certificate No. ${certificate.number}`, 52, height - 45);
  pdf.text("Not valid without signature and official stamp", center, height - 45, { align: "center" });
  pdf.text(`Issued ${formatCertificateDate(certificate.issuedAt)}`, width - 52, height - 45, { align: "right" });

  return pdf.output("blob");
}

// Older certificates have no school branding saved, so take any missing items from School Settings.
export async function downloadAlumniCertificate(certificate, school = {}) {
  const record = { ...certificate };
  for (const key of ["logoUrl", "address", "motto", "principalName", "principalTitle"]) {
    record[key] = record[key] || school[key] || "";
  }
  triggerBlobDownload(await renderAlumniCertificatePdf(record), record.number + ".pdf");
}

export async function downloadSavedAlumniReport(result, settings) {
  const isStreamView = Boolean(result.stream);
  const report = await renderReportVectorPdfBlob({
    ...result, _reportModeLabel: reportModeLabel(result.reportMode), _positionScopeLabel: positionScopeLabel(isStreamView),
    _isStreamView: isStreamView, _formatDate: formatDate,
  }, {
    ...settings, closingDate: "", openingDate: "", teacherSignatureUrl: "", principalName: "", principalSignatureUrl: "",
  }, { historical: true });
  triggerBlobDownload(report, `${result.admissionNumber || result.studentId}_${result.term}_${result.academicYear}_${result.reportMode || "average"}.pdf`);
}
