import { beforeEach, describe, expect, it, vi } from "vitest";
import { listResultsByPeriod } from "../../js/services/grading.service.js";

const fixture = vi.hoisted(() => ({
  role: "admin",
  results: new Map(),
  marks: new Map(),
  assessments: [],
  students: [],
  studentReads: [],
  currentTerm: "Term 1",
  markReads: [],
  deltaError: null,
  transactions: 0,
}));

const Timestamp = vi.hoisted(() => class Timestamp {
  constructor(seconds, nanoseconds) {
    this.seconds = seconds;
    this.nanoseconds = nanoseconds;
  }
  toMillis() { return this.seconds * 1000 + this.nanoseconds / 1e6; }
});

vi.mock("../../js/firebase-config.js", () => ({ db: {} }));
vi.mock("../../js/services/firestore.js", () => ({
  Timestamp,
  collection: (_db, name) => name,
  doc: (_db, _name, id) => id,
  where: (...filter) => filter,
  query: (base, ...filters) => [...(Array.isArray(base) ? base : [base]), ...filters],
  getDocs: async ([collection, ...filters]) => {
    expect(filters).toContainEqual(["schoolId", "==", "school"]);
    if (collection === "students") {
      expect(filters).toContainEqual(["grade", "==", "Grade 7"]);
      const rows = fixture.students.filter(row => row.grade === "Grade 7");
      fixture.studentReads.push(rows.map(row => row.id));
      return { docs: rows.map(row => ({ id: row.id, data: () => row })) };
    }
    if (collection === "assessments") {
      expect(filters).toContainEqual(["academicYear", "==", "2025"]);
      expect(filters).toContainEqual(["term", "==", "Term 3"]);
      return { docs: fixture.assessments.map(assessment => ({ id: assessment.id, data: () => assessment })) };
    }
    expect(collection).toBe("marks");
    const assessment = filters.find(([field]) => field === "assessmentId")[2];
    const studentIds = filters.find(([field, op]) => field === "studentId" && op === "in")?.[2];
    expect(studentIds.length).toBeLessThanOrEqual(30);
    const cursor = filters.find(([field]) => field === "updatedAt")?.[2];
    const rows = fixture.marks.get(assessment).filter(row => studentIds.includes(row.studentId)
      && (!cursor || row.updatedAt?.toMillis() > cursor.toMillis()));
    fixture.markReads.push({ assessment, cursor, studentIds, count: rows.length });
    if (cursor && fixture.deltaError) throw fixture.deltaError;
    return { docs: rows.map(row => ({ id: row.studentId, data: () => row })) };
  },
  getDocsFromServer: async () => ({
    docs: [...fixture.results].map(([id, fields]) => ({ id, data: () => fields })),
  }),
  runTransaction: async (_db, callback) => {
    fixture.transactions++;
    const changes = new Map();
    await callback({
      get: async id => ({ data: () => fixture.results.get(id) }),
      set: (id, data) => changes.set(id, data),
    });
    for (const [id, patch] of changes) fixture.results.set(id, { ...fixture.results.get(id), ...patch });
  },
  serverTimestamp: () => new Date(4000),
}));
vi.mock("../../js/services/navigation-reads.js", () => ({
  readIdentity: () => "school-user-session",
  releaseReads: vi.fn(),
}));
vi.mock("../../js/services/auth.service.js", () => ({
  getCurrentSchoolId: () => "school",
  getCurrentSchool: () => ({}),
  getCurrentProfile: () => ({ uid: "staff", role: fixture.role }),
}));
vi.mock("../../js/services/audit.service.js", () => ({ logAction: vi.fn() }));
vi.mock("../../js/services/academic.service.js", () => ({
  listSubjects: async () => [{ code: "SCI", name: "Science" }],
  slugify: value => value,
}));
vi.mock("../../js/services/settings.service.js", () => ({
  getSchoolSettings: async () => ({
    currentAcademicYear: "2025",
    currentTerm: fixture.currentTerm,
    gradingScale: [
      { min: 50, max: 100, grade: "EE", points: 4 },
      { min: 0, max: 49, grade: "BE", points: 1 },
    ],
  }),
}));
const period = { grade: "Grade 7", academicYear: "2025", term: "Term 3", syncMarks: true };

beforeEach(() => {
  window.dispatchEvent(new Event("read-cache-reset"));
  fixture.role = "admin";
  fixture.transactions = 0;
  fixture.markReads = [];
  fixture.studentReads = [];
  fixture.students = [];
  fixture.currentTerm = "Term 1";
  fixture.deltaError = null;
  fixture.assessments = [
    { id: "mid", academicYear: "2025", term: "Term 3", type: "Midterm" },
    { id: "end", academicYear: "2025", term: "Term 3", type: "Endterm" },
  ];
  fixture.results.clear();
  for (const reportMode of ["midterm", "average"]) {
    for (const [studentId, stream] of [["a", "Blue"], ["b", "Green"]]) {
      fixture.results.set(`${reportMode}-${studentId}`, {
        ...period, reportMode, studentId, stream, fullName: studentId, computedAt: new Date(2000),
        teacherRemark: "A saved remark", classSize: 3, streamClassSize: stream === "Blue" ? 2 : 1,
        totalMarks: studentId === "a" ? 40 : 60,
        overallPosition: studentId === "a" ? 2 : 1,
      });
    }
  }
  fixture.marks = new Map([["mid", [90, 60]], ["end", [50, 60]]].map(([id, scores]) => [
    id,
    scores.map((score, index) => ({
      studentId: index ? "b" : "a", grade: "Grade 7", subjectCode: "SCI", score, maxScore: 100,
      updatedAt: new Timestamp(id === "mid" && !index ? 3 : 1, 0),
    })),
  ]));
});

describe("Saved results after a confirmed mark correction", () => {
  it("reads only the selected grade and saved learners, including legacy marks without a grade", async () => {
    fixture.currentTerm = "Term 3";
    fixture.students = [
      ...Array.from({ length: 30 }, (_, i) => ({ id: `extra-${i}`, grade: "Grade 7", status: "active" })),
      { id: "other-grade", grade: "Grade 8", status: "active" },
    ];
    const midterm = fixture.marks.get("mid");
    delete midterm[0].grade;
    midterm.push({ ...midterm[0], studentId: "other-grade" });
    const rows = await listResultsByPeriod(period);

    expect(rows.find(row => row.id === "midterm-a").totalMarks).toBe(90);
    expect(fixture.studentReads[0]).toHaveLength(30);
    const reads = fixture.markReads.filter(read => read.assessment === "mid");
    expect(reads.map(read => read.studentIds.length)).toEqual([30, 2]);
    expect(reads.flatMap(read => read.studentIds)).toContain("a");
    expect(reads.reduce((sum, read) => sum + read.count, 0)).toBe(2);
  });
  it("refreshes each saved mode, reranks both streams and preserves historical class sizes and remarks", async () => {
    const rows = await listResultsByPeriod(period);
    expect(fixture.studentReads).toEqual([]);
    expect(rows.find(row => row.id === "midterm-a")).toMatchObject({
      totalMarks: 90, overallPosition: 1, classPosition: 1, classSize: 3, streamClassSize: 2,
      teacherRemark: "A saved remark",
    });
    expect(rows.find(row => row.id === "midterm-b")).toMatchObject({ overallPosition: 2, classPosition: 1 });
    expect(fixture.results.get("average-a")).toMatchObject({
      totalMarks: 70, overallPosition: 1, teacherRemark: "A saved remark",
    });
    expect(fixture.transactions).toBe(2);
    await listResultsByPeriod(period);
    expect(fixture.transactions).toBe(2);
  });

  it("shows corrected report data to staff without granting them grading writes", async () => {
    fixture.role = "principal";
    const rows = await listResultsByPeriod({ ...period, reportMode: "average", stream: "Blue" });
    expect(rows).toMatchObject([{ id: "average-a", totalMarks: 70, overallPosition: 1 }]);
    expect(fixture.transactions).toBe(0);
    expect(fixture.results.get("average-a").totalMarks).toBe(40);
  });

  it("reuses verified marks on repeat exports and fetches only changes from other devices", async () => {
    await listResultsByPeriod(period);
    expect(fixture.markReads.map(read => read.count)).toEqual([2, 2]);

    const report = { ...period, reportMode: "midterm", stream: "Blue" };
    const opened = await listResultsByPeriod(report);
    expect(opened[0].totalMarks).toBe(90);
    expect(fixture.markReads.slice(-2).map(read => read.count)).toEqual([0, 0]);

    Object.assign(fixture.marks.get("mid")[0], { score: 80, updatedAt: new Timestamp(5, 2000) });
    const exported = await listResultsByPeriod(report);
    expect(exported[0].totalMarks).toBe(80);
    expect(fixture.markReads.slice(-2).map(read => read.count)).toEqual([1, 0]);

    Object.assign(fixture.marks.get("mid")[0], { score: 70, updatedAt: new Timestamp(5, 3000) });
    expect((await listResultsByPeriod(report))[0].totalMarks).toBe(70);
    expect(fixture.markReads.at(-2)).toMatchObject({ cursor: new Timestamp(5, 2000), count: 1 });
  });

  it("reads the full source if the index is unavailable and surfaces a rejected server check", async () => {
    await listResultsByPeriod(period);
    fixture.deltaError = Object.assign(new Error("This query requires an index."), { code: "failed-precondition" });
    await listResultsByPeriod(period);
    expect(fixture.markReads.slice(2).filter(read => !read.cursor).map(read => read.count)).toEqual([2, 2]);

    fixture.deltaError = Object.assign(new Error("Permission denied."), { code: "permission-denied" });
    await expect(listResultsByPeriod(period)).rejects.toMatchObject({ code: "permission-denied" });
    expect(fixture.markReads.slice(-2).every(read => read.cursor)).toBe(true);
  });

  it("includes an assessment added between opening and exporting a report", async () => {
    const report = { ...period, reportMode: "average", stream: "Blue" };
    expect((await listResultsByPeriod(report))[0].totalMarks).toBe(70);
    fixture.assessments.push({ ...fixture.assessments[0], id: "new", type: "CAT" });
    fixture.marks.set("new", [{ ...fixture.marks.get("mid")[0], score: 40, updatedAt: new Timestamp(5, 0) }]);

    expect((await listResultsByPeriod(report))[0].totalMarks).toBeCloseTo(60);
    expect(fixture.markReads.slice(-3).map(read => read.count)).toEqual([0, 0, 1]);
  });
});
