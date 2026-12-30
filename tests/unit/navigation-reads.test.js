import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  watchers: [], tables: {}, profile: {}, server: vi.fn(), writes: vi.fn(),
}));
vi.mock("../../js/firebase-config.js", () => ({ db: {}, auth: {} }));
vi.mock("../../js/services/auth.service.js", () => ({
  getCurrentProfile: () => state.profile,
  getCurrentSchoolId: () => state.profile.schoolId,
}));
vi.mock("../../js/services/audit.service.js", () => ({ logAction: vi.fn() }));
vi.mock("../../js/services/fcm.service.js", () => ({ dispatchPush: vi.fn() }));
vi.mock("../../js/services/firestore.js", () => {
  const and = (...tests) => row => tests.every(test => test(row));
  const snapshot = ref => ({
    metadata: { fromCache: false, hasPendingWrites: false },
    docs: (state.tables[ref.name] || []).filter(ref.test).map(({ id, ...data }) => ({ id, data: () => ({ ...data }) })),
  });
  const read = async ref => { state.server(ref.name); return snapshot(ref); };
  const getDoc = async ({ name, id }) => ({
    data: () => state.tables[name]?.find((row) => row.id === id),
  });
  return {
    collection: (_, name) => name, doc: (_, name, id) => ({ name, id }),
    where: (field, op, value) => row => op === "in" ? value.includes(row[field]) :
      op === "<" ? row[field] < value : op === ">=" ? row[field] >= value : row[field] === value,
    and, or: (...tests) => row => tests.some(test => test(row)),
    query: (name, ...tests) => ({ name, test: and(...tests) }),
    getDocsFromServer: read, getDocs: read, getDoc,
    runTransaction: async (_, callback) => {
      const updates = [];
      const result = await callback({ get: getDoc, set: (ref, data) => updates.push({ ref, data }) });
      for (const { ref: { name, id }, data } of updates) {
        state.tables[name] = [...(state.tables[name] || []).filter((row) => row.id !== id), { id, ...data }];
      }
      return result;
    },
    serverTimestamp: () => 1, setDoc: state.writes, updateDoc: state.writes,
    onSnapshot: (ref, options, next, fail) => {
      const watcher = { name: ref.name, matches: ref.test, stop: vi.fn(), fail, send: metadata => next({ ...snapshot(ref), metadata }) };
      state.watchers.push(watcher);
      queueMicrotask(() => watcher.send({ fromCache: false }));
      return watcher.stop;
    },
  };
});

import { confirmedRead, releaseReads } from "../../js/services/navigation-reads.js";
import { getClassLedger, calculateBalances, listPaymentsForStudent, getFeeSummary, saveFeeStructures } from "../../js/services/fee.service.js";
import { listReportHistories, listResultsForStudent, listResultsByPeriod, listSavedModesForPeriod } from "../../js/services/grading.service.js";
import { listAllIssuesForSchool, listIssuesForStudent, listOpenIssues, resolveIssue } from "../../js/services/student-issue.service.js";
import { getTeacherByEmail } from "../../js/services/teacher.service.js";
import { listAttendanceForClassPeriod, saveAttendance } from "../../js/services/attendance.service.js";
import { listNotifications, subscribeToNotifications } from "../../js/services/notification.service.js";

const period = { grade: "G7", stream: "A", academicYear: "2026", term: "T1" };
const scoped = { schoolId: "s", ...period };
const calls = () => state.watchers.map(w => w.name);

beforeEach(() => {
  state.profile = { uid: "u", role: "admin", schoolId: "s", status: "active" };
  state.watchers = [];
  state.tables = {};
  state.server.mockClear();
  state.writes.mockClear();
});
afterEach(() => { releaseReads(); vi.useRealTimers(); });

describe("fee structure changes", () => {
  it("saves multiple entries and uses the learner's recorded historical grade for balance refresh", async () => {
    state.tables = {
      schools: [{ id: "s", currentAcademicYear: "2027", currentTerm: "T1" }],
      students: [
        { id: "learner", schoolId: "s", status: "active", grade: "G8" },
        { id: "graduate", schoolId: "s", status: "graduated", grade: "G7" },
      ],
      student_fee_status: [
        { id: "past", schoolId: "s", studentId: "learner", grade: "G7", academicYear: "2026", term: "T1" },
        { id: "graduate-past", schoolId: "s", studentId: "graduate", grade: "G7", academicYear: "2026", term: "T1" },
      ],
      fees: [{ ...scoped, id: "s__G7__2026__T1", amount: 500 }],
      fee_payments: [{ ...scoped, studentId: "learner", amount: 200 }],
    };
    const result = await saveFeeStructures("u", [
      { grade: "G7", academicYear: "2026", term: "T1", amount: 650, previousAmount: 500 },
      { grade: "G8", academicYear: "2027", term: "T1", amount: 800 },
      { grade: "G9", academicYear: "2027", term: "T2", amount: 0 },
    ]);
    expect(result.stalePeriods).toEqual([]);
    expect(state.tables.fees.map(({ amount }) => amount)).toEqual([650, 800, 0]);
    expect(state.writes.mock.calls.map(([, data]) => data)).toMatchObject([
      { studentId: "learner", grade: "G7", expected: 650, paid: 200, balance: 450 },
      { studentId: "learner", grade: "G8", expected: 800, paid: 0, balance: 800 },
    ]);
  });

  it("leaves all destinations intact when one amount changed after review", async () => {
    state.tables.fees = [{ ...scoped, id: "s__G7__2026__T1", amount: 510 }];
    await expect(saveFeeStructures("u", [
      { grade: "G8", academicYear: "2026", term: "T1", amount: 100 },
      { grade: "G7", academicYear: "2026", term: "T1", amount: 100, previousAmount: 500 },
    ])).rejects.toMatchObject({ code: "fee-structure-conflict" });
    expect(state.tables.fees).toEqual([{ ...scoped, id: "s__G7__2026__T1", amount: 510 }]);
    expect(state.writes).not.toHaveBeenCalled();
  });
});

describe("short-lived reads across navigation", () => {
  it("coalesces concurrent requests, handles changes and waits out pending writes", async () => {
    vi.useFakeTimers();
    const read = () => confirmedRead("test", [], { name: "data", test: () => true });
    await Promise.all([read(), read()]);
    expect(calls()).toEqual(["data"]);
    const [watcher] = state.watchers;
    watcher.send({ hasPendingWrites: true });
    const done = vi.fn();
    const waiting = read().then(done);
    watcher.send({ fromCache: true });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(done).not.toHaveBeenCalled();
    expect(watcher.stop).not.toHaveBeenCalled();
    watcher.send({});
    await waiting;
    expect(done).toHaveBeenCalledOnce();
    watcher.fail({ code: "permission-denied" });
    expect(watcher.stop).toHaveBeenCalledOnce();
    const denied = read();
    state.watchers.at(-1).fail({ code: "permission-denied" });
    await expect(denied).rejects.toMatchObject({ code: "permission-denied" });
  });

  it("releases a waiting read on a confirmed disconnect", async () => {
    const read = () => confirmedRead("test", [], { name: "data", test: () => true });
    await read();
    const [watcher] = state.watchers;
    watcher.send({ fromCache: true });
    const waiting = read();
    window.dispatchEvent(new Event("offline"));
    await expect(waiting).rejects.toMatchObject({ code: "unavailable" });
    expect(watcher.stop).toHaveBeenCalledOnce();
  });

  it("discards expired entries and separates identity, role, school and security generation", async () => {
    vi.useFakeTimers();
    await listOpenIssues();
    await vi.advanceTimersByTimeAsync(45001);
    expect(state.watchers[0].stop).toHaveBeenCalledOnce();
    await listOpenIssues();
    for (const change of [{ uid: "v" }, { role: "registrar" }, { schoolId: "b" }, { securityGeneration: 2 }]) {
      Object.assign(state.profile, change);
      await listOpenIssues();
    }
    expect(calls()).toHaveLength(6);
    state.profile.status = "disabled";
    await expect(listOpenIssues()).rejects.toMatchObject({ code: "unauthenticated" });
  });

  it("serves narrower issue views from an active school query and drops it on reset", async () => {
    state.tables.student_issues = [
      { ...scoped, id: "i", status: "open", studentId: "a" },
      { ...scoped, id: "j", status: "resolved", studentId: "b" },
    ];
    await listAllIssuesForSchool();
    expect(await listOpenIssues()).toMatchObject([{ id: "i" }]);
    expect(await listIssuesForStudent("b")).toMatchObject([{ id: "j" }]);
    expect(calls()).toEqual(["student_issues"]);
    window.dispatchEvent(new Event("read-cache-reset"));
    expect(state.watchers[0].stop).toHaveBeenCalledOnce();
    await listOpenIssues();
    expect(calls()).toHaveLength(2);
  });

  it("refreshes issue and attendance results after edits", async () => {
    state.tables.student_issues = [{ ...scoped, id: "i", status: "open" }];
    const attendance = () => listAttendanceForClassPeriod("G7", "A", "2026", "T1");
    await Promise.all([listOpenIssues(), attendance(), listOpenIssues(), attendance()]);
    expect(calls()).toEqual(["student_issues", "attendance"]);
    await resolveIssue("u", "i", "fixed");
    await saveAttendance("u", { ...period, records: {}, date: "2026-02-02" });
    expect(state.watchers.every(w => w.stop.mock.calls.length === 1)).toBe(true);
    await Promise.all([listOpenIssues(), attendance()]);
    expect(calls()).toHaveLength(4);
  });

  it("shares email lookups and drops inactive or differently linked teachers", async () => {
    const teacher = { ...scoped, email: "a@example.org", id: "t", userId: "u" };
    state.tables.teachers = [teacher];
    const lookup = () => getTeacherByEmail(teacher.email);
    expect((await lookup()).id).toBe("t");
    teacher.status = "archived";
    state.watchers[0].send({});
    expect(await lookup()).toBeNull();
    Object.assign(teacher, { status: "active", userId: "other" });
    state.watchers[0].send({});
    expect(await lookup()).toBeNull();
    state.profile.role = "subject_teacher";
    expect(await lookup()).toBeNull();
    expect(calls()).toEqual(["teachers"]);
  });

  it("shares the shell inbox with the page and forgets it on listener teardown", async () => {
    state.tables.notifications = [{ ...scoped, id: "n" }];
    const stop = subscribeToNotifications("s", vi.fn());
    await Promise.resolve();
    expect(await listNotifications()).toHaveLength(1);
    expect(state.server).not.toHaveBeenCalled();
    state.tables.notifications = [];
    state.watchers[0].send({});
    expect(await listNotifications()).toEqual([]);
    stop();
    expect(await listNotifications()).toEqual([]);
    expect(state.server).toHaveBeenCalledOnce();
  });

  it("uses one grade read across streams and modes, and two history queries for 41 learners", async () => {
    state.tables.results = [{ ...scoped, id: "r", studentId: "34" }, { ...scoped, id: "q", stream: "B", studentId: "0" }];
    await listSavedModesForPeriod(period);
    expect(await listResultsByPeriod(period)).toMatchObject([{ id: "r" }]);
    expect(await listResultsByPeriod({ ...period, stream: "B" })).toMatchObject([{ id: "q" }]);
    const ids = Array.from({ length: 41 }, (_, i) => String(i));
    const histories = await listReportHistories(ids);
    expect(histories[34]).toMatchObject([{ id: "r" }]);
    expect(histories[2]).toEqual([]);
    await listReportHistories(ids.reverse());
    expect(await listResultsForStudent("34")).toMatchObject([{ id: "r" }]);
    expect(calls()).toEqual(["results", "results", "results"]);
  });
});

describe("fee reads", () => {
  const students = Array.from({ length: 40 }, (_, i) => ({ ...scoped, id: String(i).padStart(2, "0"), status: "active" }));
  beforeEach(() => {
    state.tables.fees = [{ ...scoped, id: "s__G7__2026__T1", amount: 500 }];
    state.tables.fee_payments = [
      { ...scoped, studentId: "39", id: "a", amount: 25 },
      { ...scoped, studentId: "39", id: "b", amount: 75, stream: "B" },
      { ...scoped, studentId: "left", id: "c", amount: 50 },
      { ...scoped, studentId: "39", id: "d", amount: 200, schoolId: "other" },
    ];
  });
  it("counts transfers once and keeps former pupils in the correct receipt history", async () => {
    const ledger = await getClassLedger(students, period);
    for (const receipt of state.tables.fee_payments.slice(0, 3)) {
      expect(state.watchers.filter(w => w.name === "fee_payments" && w.matches(receipt))).toHaveLength(1);
    }
    expect(ledger.rows[39]).toMatchObject({ paid: 100, expected: 500, balance: 400 });
    expect(ledger.payments.map(p => p.id)).toEqual(["a", "c"]);
    await getClassLedger(students, period);
    expect(calls()).toEqual(["fees", "fee_payments", "fee_payments"]);
    expect(state.writes).not.toHaveBeenCalled();
    state.tables.fee_payments.push({ ...scoped, id: "e", studentId: "01", amount: 30 });
    state.watchers[1].send({});
    expect((await getClassLedger(students, period)).rows[1].paid).toBe(30);
    expect(calls()).toHaveLength(3);
  });
  it("reuses confirmed structures and the learner history for the profile overview", async () => {
    await getClassLedger(students, period);
    expect((await getFeeSummary({ ...period, studentId: "39" })).balance).toBe(400);
    expect(calls()).toHaveLength(3);
    await listPaymentsForStudent("39");
    expect(await getFeeSummary({ ...period, studentId: "39" })).toEqual({ expected: 500, paid: 100, balance: 400 });
    expect(calls()).toHaveLength(4);
  });

  it("bypasses the preview when rechecking the reminder audience", async () => {
    await getClassLedger(students, period);
    state.tables.fee_payments.push({ ...scoped, id: "e", studentId: "01", amount: 500 });
    expect((await calculateBalances(students, "2026", "T1")).get("01").balance).toBe(0);
    expect(state.server.mock.calls.flat().sort()).toEqual(["fee_payments", "fees"]);
  });
  it("uses only summaries for principals and refuses unconfirmed balances", async () => {
    state.profile.role = "principal";
    state.tables.student_fee_status = [{ ...scoped, studentId: "00", expected: 500, paid: 0, balance: 500 }];
    const ledger = await getClassLedger(students.slice(0, 1), period);
    expect(ledger.payments).toEqual([]);
    await expect(getClassLedger(students, period)).rejects.toThrow(/unconfirmed/);
    await expect(listPaymentsForStudent("00")).rejects.toMatchObject({ code: "permission-denied" });
    expect(calls()).toEqual(["student_fee_status"]);
  });
  it("can load a large class while the range index is being built", async () => {
    const reading = getClassLedger(students, period);
    state.watchers[1].fail({ code: "failed-precondition", message: "The query requires an index" });
    const ledger = await reading;
    expect(ledger.rows[39].balance).toBe(400);
    expect(ledger.payments.map(row => row.id)).toEqual(["a", "c"]);
    const count = calls().length;
    await getClassLedger(students, period);
    expect(calls()).toHaveLength(count);
  });
});
