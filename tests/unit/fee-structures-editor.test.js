import { beforeEach, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => ({ write: vi.fn(), rows: [] }));
vi.mock("../../js/services/academic.service.js", () => ({
  listClasses: async () => [{ grade: "Grade 7", streams: [] }, { grade: "Grade 8", streams: [] }],
}));
vi.mock("../../js/services/settings.service.js", () => ({
  getSchoolSettings: async () => ({ currentAcademicYear: "2027", currentTerm: "Term 1", terms: ["Term 1", "Term 2"] }),
}));
vi.mock("../../js/services/student.service.js", () => ({ listStudents: async () => [] }));
vi.mock("../../js/services/fee.service.js", () => ({
  PAYMENT_METHODS: [], listFeeStructures: async () => saved.rows,
  saveFeeStructures: saved.write, deleteFeeStructure: vi.fn(), recordPayment: vi.fn(),
  getPayment: vi.fn(), getClassLedger: vi.fn(), backfillAllFeeStatuses: vi.fn(),
  formatKES: (amount) => `KES ${amount}`,
}));
vi.mock("../../js/services/deep-link.service.js", () => ({
  copyDeepLink: vi.fn(), buildDeepLink: vi.fn(), internalLink: vi.fn(), navigateDeepLink: vi.fn(),
}));

import { render } from "../../views/fees.js";

const entry = (grade, academicYear, term, amount) => ({ id: `${grade}/${academicYear}/${term}`, grade, academicYear, term, amount });
const button = (label, node = document) => [...node.querySelectorAll("button")].find((item) => item.textContent.trim().endsWith(label));
const change = (selector, value, event = "change") => {
  const input = document.querySelector(selector);
  input.value = value;
  input.dispatchEvent(new Event(event, { bubbles: true }));
};

beforeEach(async () => {
  document.body.replaceChildren();
  saved.rows = [
    entry("Grade 7", "2026", "Term 1", 100),
    entry("Grade 8", "2026", "Term 1", 200),
    entry("Grade 7", "2026", "Term 2", 110),
    entry("Grade 7", "2027", "Term 1", 300),
  ];
  saved.write.mockReset().mockImplementation(async (_, rows) => ({
    rows: rows.map(({ grade, academicYear, term, amount }) => entry(grade, academicYear, term, amount)),
    stalePeriods: [],
  }));
  document.body.append(await render({ profile: { role: "admin", uid: "office" }, params: { tab: "structures" } }));
});

it("copies a full year by matching grade and term and asks before replacing destination fees", async () => {
  button("Set Fee Structure").click();
  change("#fee-structure-source", JSON.stringify(["2026", null]));
  expect(button("Apply Fees").disabled).toBe(true);
  expect(document.querySelector('[role="dialog"] [role="status"]').textContent).toContain("1 existing fee amount will change");
  document.querySelector(".fee-structure-replace input").click();
  button("Apply Fees").click();
  await vi.waitFor(() => expect(saved.write).toHaveBeenCalledExactlyOnceWith("office", [
    { grade: "Grade 7", academicYear: "2027", term: "Term 1", amount: 100, previousAmount: 300 },
    { grade: "Grade 8", academicYear: "2027", term: "Term 1", amount: 200, previousAmount: null },
    { grade: "Grade 7", academicYear: "2027", term: "Term 2", amount: 110, previousAmount: null },
  ]));
});

it("applies one amount to multiple grades in the selected destination term", async () => {
  button("Set Fee Structure").click();
  change("#fee-structure-year", "2028", "input");
  change("#fee-structure-amount", "450", "input");
  button("Select all grades").click();
  button("Apply Fees").click();
  await vi.waitFor(() => expect(saved.write).toHaveBeenCalledExactlyOnceWith("office", [
    { grade: "Grade 7", academicYear: "2028", term: "Term 1", amount: 450, previousAmount: null },
    { grade: "Grade 8", academicYear: "2028", term: "Term 1", amount: 450, previousAmount: null },
  ]));
});

it("edits the amount on a structure from a previous year", async () => {
  const row = [...document.querySelectorAll(".fees-table tbody tr")]
    .find((item) => item.textContent.includes("Grade 7") && item.textContent.includes("2026") && item.textContent.includes("Term 1"));
  button("Edit", row).click();
  change("#fee-structure-amount", "125", "input");
  button("Save Changes").click();
  await vi.waitFor(() => expect(saved.write).toHaveBeenCalledExactlyOnceWith("office", [
    { grade: "Grade 7", academicYear: "2026", term: "Term 1", amount: 125, previousAmount: 100 },
  ]));
});
