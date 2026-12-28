import { formatDate, toDate } from "../utils.js";
import { CERTIFICATE_TYPES } from "./alumni.service.js";
import { positionScopeLabel, reportModeLabel } from "./grading.service.js";
import { renderReportVectorPdfBlob, triggerBlobDownload } from "./pdf.util.js";
import { loadJsPDF } from "./pdf-vector.util.js";

const issueDate = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "long", year: "numeric", timeZone: "Africa/Nairobi",
});

export function formatCertificateDate(timestamp) {
  const date = toDate(timestamp);
  return date ? issueDate.format(date) : "Date unavailable";
}

export async function renderAlumniCertificatePdf(certificate) {
  const jsPDF = await loadJsPDF();
  const pdf = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape", compress: true, putOnlyUsedFonts: true });
  const width = pdf.internal.pageSize.getWidth();
  const height = pdf.internal.pageSize.getHeight();
  const center = width / 2;
  const ink = "#19374f";
  const contentWidth = width - 150;
  let y = 92;

  function centered(value, size, style = "normal", family = "helvetica") {
    pdf.setFont(family, style);
    pdf.setFontSize(size);
    const lines = pdf.splitTextToSize(value || "", contentWidth);
    if (lines.length) pdf.text(lines, center, y, { align: "center", lineHeightFactor: 1.15 });
    y += lines.length * size * 1.15;
  }

  pdf.setDrawColor("#b5985d");
  pdf.setLineWidth(1.5);
  pdf.rect(24, 24, width - 48, height - 48);
  pdf.setTextColor(ink);
  centered(certificate.schoolName, 21, "bold");
  y += 15;
  centered(CERTIFICATE_TYPES[certificate.type], 32, "bold");
  y += 26;
  centered(certificate.type === "leaving"
    ? "The school confirms that the learner named below has left as a graduate."
    : "The school confirms that the learner named below is recorded as having graduated.", 12);
  y += 25;
  centered(certificate.fullName, 33, "bold", "times");
  y += 20;

  const details = [
    ["Admission number", certificate.admissionNumber],
    ["Class at graduation", [certificate.grade, certificate.stream].filter(Boolean).join(" · ")],
    ["Graduation year", certificate.graduationYear],
  ].filter(([, value]) => value !== "" && value != null);
  const column = contentWidth / Math.max(3, details.length);
  const start = center - column * details.length / 2;
  details.forEach(([label, value], index) => {
    const x = start + column * (index + 0.5);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(11);
    pdf.text(label, x, y, { align: "center" });
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(14);
    pdf.text(pdf.splitTextToSize(String(value), column - 14), x, y + 19, { align: "center" });
  });

  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(11);
  pdf.setDrawColor(ink);
  pdf.setLineWidth(0.65);
  for (const [index, label] of ["Authorized signature", "School stamp"].entries()) {
    const x = center + (index ? 125 : -125);
    pdf.line(x - 88, height - 112, x + 88, height - 112);
    pdf.text(label, x, height - 94, { align: "center" });
  }
  pdf.text("Certificate No. " + certificate.number, 59, height - 55);
  pdf.text("Issued " + formatCertificateDate(certificate.issuedAt), width - 59, height - 55, { align: "right" });
  return pdf.output("blob");
}

export async function downloadAlumniCertificate(certificate) {
  triggerBlobDownload(await renderAlumniCertificatePdf(certificate), certificate.number + ".pdf");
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
