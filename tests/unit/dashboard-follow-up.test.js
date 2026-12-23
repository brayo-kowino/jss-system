import { afterEach, expect, it, vi } from "vitest";
import { buildQuickInsights, buildRecentActivity, buildSchoolCalendar, buildTermProgress } from "../../js/components/dashboard-follow-up.js";
import { listRecentPayments } from "../../js/services/fee.service.js";
import { listPublishedReleases } from "../../js/services/release.service.js";
import { getTermStatus, schoolToday } from "../../js/services/term-calendar.js";

vi.mock("../../js/services/fee.service.js", () => ({
  listRecentPayments: vi.fn(async () => []),
  formatKES: amount => `KES ${amount}`,
}));
vi.mock("../../js/services/release.service.js", () => ({ listPublishedReleases: vi.fn(async () => []) }));
vi.mock("../../js/services/grading.service.js", () => ({ reportModeLabel: () => "End of term" }));

const today = "2027-01-11";
const settings = {
  currentAcademicYear: "2027", currentTerm: "Term 1",
  termBegins: "2026-09-01", closingDate: "2026-12-11", openingDate: today,
};
const students = [{ id: "student-1", fullName: "Example Learner", grade: "Grade 9", stream: "Blue", admissionDate: "2027-01-09" }];
const only = (...permitted) => path => permitted.includes(path);
const hashes = node => [...node.querySelectorAll("a")].map(link => new URL(link.href).hash);

afterEach(() => {
  document.querySelector(".modal__close")?.click();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

it("links the task list to marks entry, dated roll call and the pending fee ledger", () => {
  const card = buildQuickInsights({
    canOpen: only("/marks", "/attendance", "/fees"),
    assessments: [{ id: "exam", name: "Opening assessment", status: "open", grades: ["Grade 9"] }],
    attendance: { marked: 0, present: 0 },
    activeStudents: students, feeCount: 1, settings, today, termOpen: true,
  });
  expect(hashes(card)).toEqual([
    "#/marks?tab=entry&assessment=exam&grade=Grade+9",
    "#/attendance?grade=Grade+9&stream=Blue&date=2027-01-11",
    "#/fees?grade=Grade+9&stream=Blue&status=pending&academicYear=2027&term=Term+1",
  ]);
  expect(card.textContent).toContain("Opening assessment");
});

it("offers assessment review to staff who can’t enter marks and suppresses roll call after term", () => {
  expect(getTermStatus(settings, today).phase).toBe("closed");
  const card = buildQuickInsights({
    canOpen: only("/assessments", "/attendance"),
    assessments: [{ status: "open" }, { status: "locked" }],
    attendance: { marked: 0, present: 0 },
    activeStudents: students, feeCount: 1, settings, today, termOpen: false,
  });
  expect(hashes(card)).toEqual(["#/assessments?status=open"]);
});

it.each([
  ["2027-01-10", "Opens 11 Jan", false],
  ["2027-01-11", "In session", true],
  ["2027-04-02", "In session", true],
  ["2027-04-03", "Closed", false],
  ["2027-04-12", "Closed", false],
])("uses the saved term dates on %s", (date, label, timetableVisible) => {
  const dates = { termBegins: "2027-01-11", closingDate: "2027-04-02", openingDate: "2027-04-12" };
  const progress = buildTermProgress(getTermStatus(dates, date), true);
  const calendar = buildSchoolCalendar(dates, date, only("/timetable"));

  expect(progress.querySelector("strong").textContent).toBe(label);
  expect(Boolean(calendar.querySelector(".dashboard-timetable-link"))).toBe(timetableVisible);
});

it("opens on the new start date at Nairobi midnight and flags a stale closing date", () => {
  const dates = { termBegins: "2027-01-11", closingDate: "2026-11-13", openingDate: "2027-04-12" };
  const before = schoolToday(new Date("2027-01-10T20:59:59Z"));
  const openingDay = schoolToday(new Date("2027-01-10T21:00:00Z"));

  expect(buildTermProgress(getTermStatus(dates, before), true).querySelector("strong").textContent).toBe("Opens 11 Jan");
  const progress = buildTermProgress(getTermStatus(dates, openingDay), true);
  expect(progress.querySelector("strong").textContent).toBe("In session");
  expect(progress.querySelector("a").textContent).toBe("Review the closing date");
  expect(hashes(progress)).toEqual(["#/settings?tab=calendar"]);
});

it("links both open assessments directly when the user can enter marks", () => {
  const card = buildQuickInsights({
    canOpen: only("/marks"),
    assessments: [
      { id: "quiz", name: "Opening quiz", status: "open", grades: ["Grade 9"] },
      { id: "project", name: "Science project", status: "open" },
      { id: "exam", name: "Closed exam", status: "locked" },
    ],
    attendance: { marked: 0, present: 0 },
    activeStudents: students, feeCount: 0, settings, today, termOpen: false,
  });
  expect(hashes(card)).toEqual([
    "#/marks?tab=entry&assessment=quiz&grade=Grade+9",
    "#/marks?tab=entry&assessment=project",
  ]);
  expect([...card.querySelectorAll("a strong")].map(label => label.textContent)).toEqual([
    "Opening quiz", "Science project",
  ]);
});

it("shows upcoming dates and lets staff open the full calendar without edit access", () => {
  const card = document.body.appendChild(buildSchoolCalendar(settings, "2026-12-21", only("/students", "/timetable")));
  expect(card.textContent).toContain("Next term begins");
  expect(card.textContent).toContain("In 21 days");
  expect(card.textContent).not.toContain("School closes");
  expect(listRecentPayments).not.toHaveBeenCalled();
  expect(listPublishedReleases).not.toHaveBeenCalled();

  card.querySelector("button").click();
  const modal = document.querySelector(".modal");
  expect([...modal.querySelectorAll("time")].map(item => item.dateTime)).toEqual([
    "2026-09-01", "2026-12-11", "2027-01-11",
  ]);
  expect(modal.querySelector("a")).toBeNull();
});

it("combines admissions, payments and published results into dated record links", async () => {
  listRecentPayments.mockResolvedValueOnce([
    { id: "payment", date: "2027-01-10", amount: 2200, studentName: "Example Learner" },
  ]);
  listPublishedReleases.mockResolvedValueOnce([
    { grade: "Grade 9", academicYear: "2027", term: "Term 1", reportMode: "endterm", releasedAt: "2027-01-11" },
  ]);
  const card = buildRecentActivity({
    settings, students, today, showReceipts: true, showReleases: true,
    canOpen: only("/fees", "/students", "/release-results", "/settings"),
  });
  await vi.waitFor(() => expect(card.querySelectorAll("a")).toHaveLength(3));
  expect(listRecentPayments).toHaveBeenCalledWith(6);
  expect(listPublishedReleases).toHaveBeenCalledWith({ academicYear: "2027", term: "Term 1" });
  expect(hashes(card)).toEqual([
    "#/release-results?grade=Grade+9&academicYear=2027&term=Term+1&reportMode=endterm",
    "#/fees?receiptId=payment",
    "#/students?id=student-1",
  ]);
});

it("shows the six newest dated events when enough activity is available", () => {
  const admissions = Array.from({ length: 9 }, (_, index) => {
    const day = index + 4;
    return { id: `student-${day}`, admissionDate: `2027-01-${String(day).padStart(2, "0")}` };
  });
  const card = buildRecentActivity({ settings, students: admissions, today, canOpen: only("/students") });

  expect(hashes(card)).toEqual([11, 10, 9, 8, 7, 6].map(day => `#/students?id=student-${day}`));
});
