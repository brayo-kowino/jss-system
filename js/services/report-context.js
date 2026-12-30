import { formatDate } from "../utils.js";
import { schoolDate } from "./term-calendar.js";

export function reportRemarkContext(mode) {
  // Results written before report modes existed are final averages.
  if (!mode || mode === "endterm" || mode === "average") return "end-of-term";
  return mode === "midterm" ? "mid-term" : "assessment";
}

export function reportCalendar(result, settings, { historical = false } = {}) {
  const sameTerm = !result.term || !settings.currentTerm || result.term === settings.currentTerm;
  const sameYear = !result.academicYear || !settings.currentAcademicYear ||
    String(result.academicYear) === String(settings.currentAcademicYear);
  const showTermDates = !historical && sameTerm && sameYear && reportRemarkContext(result.reportMode) === "end-of-term";
  const closingDate = showTermDates ? schoolDate(settings.closingDate) : "";
  const openingDate = showTermDates ? schoolDate(settings.openingDate) : "";
  const reportDate = closingDate || schoolDate(result.computedAt) || new Date();
  return {
    signatureDate: formatDate(reportDate),
    notices: [
      closingDate ? `School Closes On: ${formatDate(closingDate)}` : "",
      openingDate ? `Next Term Begins: ${formatDate(openingDate)}` : "",
    ].filter(Boolean),
  };
}
