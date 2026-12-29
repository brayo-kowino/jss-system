import { beforeEach, describe, expect, it, vi } from "vitest";
import { listResultsByPeriod } from "../../js/services/grading.service.js";

const fixture = vi.hoisted(() => ({
  role: "admin",
  results: new Map(),
  marks: new Map(),
  transactions: 0,
}));

vi.mock("../../js/firebase-config.js", () => ({ db: {} }));
vi.mock("../../js/services/firestore.js", () => ({
  collection: (_db, name) => name,
  doc: (_db, _name, id) => id,
  where: (...filter) => filter,
  query: (...query) => query,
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
vi.mock("../../js/services/assessment.service.js", () => ({
  listAssessments: async () => [
    { id: "mid", academicYear: "2025", term: "Term 3", type: "Midterm" },
    { id: "end", academicYear: "2025", term: "Term 3", type: "Endterm" },
  ],
  getAssessmentMaxScore: () => 100,
}));
vi.mock("../../js/services/student.service.js", () => ({
  listStudents: async () => { throw new Error("Historic results must use the saved class roster."); },
}));
vi.mock("../../js/services/settings.service.js", () => ({
  getSchoolSettings: async () => ({
    currentAcademicYear: "2026",
    currentTerm: "Term 1",
    gradingScale: [
      { min: 50, max: 100, grade: "EE", points: 4 },
      { min: 0, max: 49, grade: "BE", points: 1 },
    ],
  }),
}));
vi.mock("../../js/services/marks.service.js", () => ({
  listMarksByAssessment: async (id, drafts, options) => {
    expect(drafts).toBe(false);
    expect(options.fresh).toBe(true);
    return fixture.marks.get(id);
  },
}));

const period = { grade: "Grade 7", academicYear: "2025", term: "Term 3", syncMarks: true };

beforeEach(() => {
  fixture.role = "admin";
  fixture.transactions = 0;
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
      updatedAt: new Date(id === "mid" && !index ? 3000 : 1000),
    })),
  ]));
});

describe("Saved results after a confirmed mark correction", () => {
  it("refreshes each saved mode, reranks both streams and preserves historical class sizes and remarks", async () => {
    const rows = await listResultsByPeriod(period);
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
});
