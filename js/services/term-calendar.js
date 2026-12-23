import { toDate } from "../utils.js";

const schoolDayFormat = new Intl.DateTimeFormat("en-KE", {
  timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit",
});
const dayMs = 24 * 60 * 60 * 1000;

export function schoolToday(now = new Date()) {
  const parts = Object.fromEntries(schoolDayFormat.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function schoolDate(value) {
  const date = toDate(value);
  return Number.isFinite(date?.getTime()) ? date.toISOString().slice(0, 10) : "";
}

export function termDateError({ termBegins, closingDate, openingDate }) {
  if ([termBegins, closingDate, openingDate].some(date => date && schoolDate(date) !== date)) {
    return "Enter valid term dates.";
  }
  if (termBegins && closingDate && closingDate < termBegins) {
    return "The closing date must be on or after the current term’s start date.";
  }
  if (openingDate && closingDate && openingDate <= closingDate) {
    return "The next term must start after the school closes.";
  }
  if (openingDate && termBegins && openingDate <= termBegins) {
    return "The next term must start after the current term begins.";
  }
  return "";
}

export function getTermStatus(settings, today) {
  const begins = schoolDate(settings.termBegins);
  const savedClose = schoolDate(settings.closingDate);
  // Promotions advance the active period separately from its dates. A close
  // before the new start cannot end the new term.
  const invalidClosingDate = Boolean(begins && savedClose && savedClose < begins);
  const closes = invalidClosingDate ? "" : savedClose;
  const daysLeft = closes ? (Date.parse(closes) - Date.parse(today)) / dayMs : null;
  const termLength = begins && closes ? Math.max(1, (Date.parse(closes) - Date.parse(begins)) / dayMs) : 90;
  const progress = daysLeft === null ? null : Math.round(100 * Math.max(0, Math.min(1, 1 - daysLeft / termLength)));

  let phase = "unset";
  if (begins && today < begins) phase = "upcoming";
  else if (daysLeft !== null && daysLeft < 0) phase = "closed";
  else if (begins || closes) phase = "in-session";

  return { phase, begins, closes, invalidClosingDate, daysLeft, progress };
}
