import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { doc, getDoc } from "firebase/firestore";
import { schoolFactory, SCHOOL_A_ID, authedDb, getTestEnv, seedDoc, userFactory } from "./helpers.js";

const fixture = vi.hoisted(() => ({ db: null }));
vi.mock("../../js/firebase-config.js", () => ({ get db() { return fixture.db; } }));
vi.mock("../../js/services/auth.service.js", () => ({
  getCurrentSchoolId: () => "school-a",
  getCurrentProfile: () => ({ schoolId: "school-a", uid: "admin-a", role: "admin" }),
}));
vi.mock("../../js/services/settings.service.js", () => ({
  getSchoolSettings: async () => ({ terms: ["Term 1", "Term 2", "Term 3"] }),
}));
vi.mock("../../js/services/grading.service.js", () => ({ listResultsForStudent: async () => [] }));

import { releaseReads } from "../../js/services/navigation-reads.js";
import { getClassLedger, getGraduateFeeHistory, getStudentsWithBalancesCount, listPaymentsForStudent, recordPayment } from "../../js/services/fee.service.js";
import { loadGraduationRecord } from "../../js/services/alumni.service.js";

describe("Graduate fee and payment lifecycle against Firestore Rules", () => {
  let env;
  beforeAll(async () => { env = await getTestEnv(); });
  afterAll(async () => { releaseReads(); if (env) await env.cleanup(); });

  it("scopes a multi-batch ledger to the school and counts receipts once across transfers", async () => {
    await env.clearFirestore();
    const selection = { grade: "Grade 8", stream: "East", academicYear: "2026", term: "Term 2" };
    const common = { ...selection, schoolId: SCHOOL_A_ID };
    const roster = Array.from({ length: 43 }, (_, i) => ({ ...common, id: String(i).padStart(2, "0") }));
    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore();
      await Promise.all([
        seedDoc(db, "schools", SCHOOL_A_ID, schoolFactory()),
        seedDoc(db, "users", "admin-a", userFactory("admin", SCHOOL_A_ID)),
        seedDoc(db, "fees", "school-a__Grade_8__2026__Term_2", { ...common, amount: 800 }),
        seedDoc(db, "fee_payments", "current", { ...common, studentId: "20", amount: 150 }),
        seedDoc(db, "fee_payments", "previous", { ...common, stream: "West", studentId: "20", amount: 300 }),
        seedDoc(db, "fee_payments", "departed", { ...common, studentId: "99", amount: 500 }),
        seedDoc(db, "fee_payments", "foreign", { ...common, schoolId: "school-b", studentId: "20", amount: 200 }),
      ]);
    });
    fixture.db = authedDb(env, "admin-a");
    try {
      const ledger = await getClassLedger(roster, selection);
      expect(ledger.rows[20]).toMatchObject({ paid: 450, expected: 800, balance: 350 });
      expect(ledger.payments.map(p => p.id).sort()).toEqual(["current", "departed"]);
    } finally { releaseReads(); }
  });

  it("excludes graduates from current balance counts and only books payments to confirmed past terms", async () => {
    await env.clearFirestore();
    const graduate = {
      id: "graduate", schoolId: SCHOOL_A_ID, fullName: "Sample Graduate", status: "graduated",
      grade: "Grade 9", stream: "Blue", graduationYear: "2026", graduationTerm: "Term 2", graduationFeeExpected: 9000,
    };
    const active = { id: "active", schoolId: SCHOOL_A_ID, fullName: "Sample Learner", status: "active", grade: "Grade 9" };
    const fee = (studentId, academicYear, term) => ({
      schoolId: SCHOOL_A_ID, studentId, academicYear, term, grade: "Grade 9", expected: 15000, balance: 15000, paid: 0,
    });
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await Promise.all([
        seedDoc(db, "schools", SCHOOL_A_ID, schoolFactory()),
        seedDoc(db, "users", "admin-a", userFactory("admin", SCHOOL_A_ID)),
        seedDoc(db, "students", graduate.id, graduate),
        seedDoc(db, "students", active.id, active),
        seedDoc(db, "student_fee_status", "past", fee(graduate.id, "2026", "Term 2")),
        seedDoc(db, "student_fee_status", "future", fee(graduate.id, "2026", "Term 3")),
        seedDoc(db, "student_fee_status", "current-graduate", fee(graduate.id, "2027", "Term 1")),
        seedDoc(db, "student_fee_status", "current-active", fee(active.id, "2027", "Term 1")),
      ]);
    });
    fixture.db = authedDb(env, "admin-a");
    const terms = ["Term 1", "Term 2", "Term 3"];
    const exit = await loadGraduationRecord(graduate);
    expect((await getStudentsWithBalancesCount("2027", "Term 1", [graduate, active])).value).toBe(1);
    const payment = { studentId: graduate.id, amount: 2500, grade: "Grade 9", academicYear: "2026", term: "Term 2" };
    await expect(recordPayment("admin-a", payment)).rejects.toThrow("Fees History");
    await expect(recordPayment("admin-a", { ...payment, term: "Term 3", pastCharge: true })).rejects.toThrow("no confirmed past balance");
    expect(await listPaymentsForStudent(graduate.id)).toEqual([]);

    await recordPayment("admin-a", { ...payment, pastCharge: true });
    const history = await getGraduateFeeHistory(graduate.id, exit, [], terms);
    expect(history.rows).toMatchObject([{ academicYear: "2026", term: "Term 2", expected: 9000, paid: 2500, balance: 6500 }]);
    expect(history.totalBalance).toBe(6500);
    expect(history.payments).toMatchObject([{ studentName: graduate.fullName, stream: "Blue", amount: 2500 }]);
    expect((await getDoc(doc(fixture.db, "student_fee_status", "past"))).data().expected).toBe(15000);
  });
});
