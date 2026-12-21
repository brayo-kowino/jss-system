import { afterEach, expect, it, vi } from "vitest";
import { buildDashboardFollowUp, buildQuickInsights, isDuringTerm } from "../../js/components/dashboard-follow-up.js";
import { listRecentPayments } from "../../js/services/fee.service.js";
import { listPublishedReleases } from "../../js/services/release.service.js";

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
  expect(isDuringTerm(settings, today)).toBe(false);
  const card = buildQuickInsights({
    canOpen: only("/assessments", "/attendance"),
    assessments: [{ status: "open" }, { status: "locked" }],
    attendance: { marked: 0, present: 0 },
    activeStudents: students, feeCount: 1, settings, today, termOpen: false,
  });
  expect(hashes(card)).toEqual(["#/assessments?status=open"]);
});

it("shows upcoming dates and lets staff open the full calendar without edit access", () => {
  const row = document.body.appendChild(buildDashboardFollowUp({
    settings, students, today, canOpen: only("/students", "/timetable"),
  }));
  expect(row.firstElementChild.textContent).toContain("Next term begins");
  expect(row.firstElementChild.textContent).not.toContain("School closes");
  expect(listRecentPayments).not.toHaveBeenCalled();
  expect(listPublishedReleases).not.toHaveBeenCalled();

  row.querySelector("button").click();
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
  const row = buildDashboardFollowUp({
    settings, students, today, showReceipts: true, showReleases: true,
    canOpen: only("/fees", "/students", "/release-results", "/settings"),
  });
  await vi.waitFor(() => expect(row.lastElementChild.querySelectorAll("a")).toHaveLength(3));
  expect(listPublishedReleases).toHaveBeenCalledWith({ academicYear: "2027", term: "Term 1" });
  expect(hashes(row.lastElementChild)).toEqual([
    "#/release-results?grade=Grade+9&academicYear=2027&term=Term+1&reportMode=endterm",
    "#/fees?receiptId=payment",
    "#/students?id=student-1",
  ]);
});
