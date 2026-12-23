import { describe, expect, it, vi } from "vitest";
import {
  curriculumModeFor, stageForGrade, starterLearningAreas, subjectPathwayForStage, subjectsForGrade,
} from "../../js/services/curriculum.js";
import { computeClassResults } from "../../js/services/grading.service.js";

const fixtures = vi.hoisted(() => ({
  subjects: [
    { code: "ENV-ACT", name: "Environmental Activities", curriculumStages: ["lowerPrimary"] },
    { code: "SCI", name: "Integrated Science", department: "Sciences", pathway: "STEM" },
    {
      code: "ENG", name: "English", curriculumStages: ["lowerPrimary", "junior"],
      pathwaysByStage: { lowerPrimary: "Literacy", junior: "Languages" },
    },
  ],
  students: [
    { id: "primary", grade: "Grade 2", status: "active" },
    { id: "junior", grade: "Grade 7", status: "active" },
  ],
  assessments: [
    { id: "shared", academicYear: "2026", term: "Term 1", type: "Midterm" },
    { id: "junior-science", academicYear: "2026", term: "Term 1", type: "Endterm", subjects: ["SCI"] },
  ],
  marks: {
    shared: [
      { studentId: "primary", grade: "Grade 2", subjectCode: "ENG", score: 80, maxScore: 100 },
      { studentId: "primary", grade: "Grade 2", subjectCode: "ENV-ACT", score: 70, maxScore: 100 },
      { studentId: "primary", grade: "Grade 2", subjectCode: "SCI", score: 99, maxScore: 100 },
      { studentId: "junior", grade: "Grade 7", subjectCode: "ENG", score: 60, maxScore: 100 },
      { studentId: "junior", grade: "Grade 7", subjectCode: "SCI", score: 80, maxScore: 100 },
    ],
    "junior-science": [{ studentId: "junior", grade: "Grade 7", subjectCode: "SCI", score: 90, maxScore: 100 }],
  },
}));

vi.mock("../../js/services/academic.service.js", () => ({
  listSubjects: async () => fixtures.subjects,
  slugify: (value) => value,
}));
vi.mock("../../js/services/student.service.js", () => ({ listStudents: async () => fixtures.students }));
vi.mock("../../js/services/assessment.service.js", () => ({
  listAssessments: async () => fixtures.assessments,
  getAssessmentMaxScore: () => 100,
}));
vi.mock("../../js/services/marks.service.js", () => ({
  listMarksByAssessment: async (id) => fixtures.marks[id],
}));

describe("School curriculum", () => {
  it("recognizes CBC stages and infers a mode for existing schools", () => {
    expect(["PP 2", "grade3", "Grade 6", "Grade 9", "Grade 10", "Form 2"].map(stageForGrade))
      .toEqual(["custom", "lowerPrimary", "upperPrimary", "junior", "custom", "custom"]);
    expect(curriculumModeFor({}, [{ grade: "Grade 2" }])).toBe("primary");
    expect(curriculumModeFor({}, [{ grade: "Grade 2" }, { grade: "Grade 7" }])).toBe("both");
    expect(curriculumModeFor({}, [])).toBe("junior");
    expect(curriculumModeFor({ curriculumMode: "both" }, [])).toBe("both");
  });

  it("provides the starter subjects and pathways for each curriculum level", () => {
    const subjects = starterLearningAreas("both");
    const codesFor = (grade) => subjectsForGrade(subjects, grade).map(({ code }) => code).sort();
    expect(subjects).toHaveLength(14);
    expect(codesFor("Grade 1")).toEqual(["CRE", "CREATIVE-ACT", "ENG", "ENV-ACT", "KIS", "MATH-ACT"]);
    expect(codesFor("Grade 4")).toEqual(["AGR", "CRE", "ENG", "KIS", "MATH", "SCI-TECH", "SST", "UP-CRA"]);
    expect(codesFor("Grade 7")).toEqual(["AGR", "CRA", "CRE", "ENG", "KIS", "MATH", "PTS", "SCI", "SST"]);
    expect(subjects.find(({ code }) => code === "AGR")).toMatchObject({
      name: "Agriculture and Nutrition", department: "Sciences", pathwaysByStage: { junior: "STEM" },
    });
    const pathwaysFor = (stage) => Object.fromEntries(subjects.flatMap((subject) => {
      const pathway = subjectPathwayForStage(subject, stage);
      return pathway ? [[subject.code, pathway]] : [];
    }));
    expect(pathwaysFor("junior")).toEqual({
      AGR: "STEM", CRA: "Arts & Sports Science", CRE: "Social Sciences", ENG: "Social Sciences",
      KIS: "Social Sciences", MATH: "STEM", PTS: "STEM", SCI: "STEM", SST: "Social Sciences",
    });
    expect(pathwaysFor("lowerPrimary")).toEqual({});
    expect(pathwaysFor("upperPrimary")).toEqual({});
    expect(starterLearningAreas("junior").map(({ code }) => code)).not.toContain("ENV-ACT");
    expect(starterLearningAreas("primary").map(({ code }) => code)).not.toContain("PTS");
  });

  it("preserves legacy Junior pathways and uncategorized custom subjects", () => {
    const sci = fixtures.subjects[1];
    const agriculture = { code: "AGR", name: "Agriculture", department: "Sciences", pathway: "STEM" };
    const custom = { code: "CUS", name: "Custom Subject" };
    expect(subjectPathwayForStage(sci, "junior")).toBe("STEM");
    expect(subjectPathwayForStage(sci, "lowerPrimary")).toBe("");
    expect(subjectsForGrade([sci, custom], "Grade 2")).toEqual([custom]);
    expect(subjectsForGrade([sci, custom], "Form 2")).toEqual([sci, custom]);
    expect(subjectsForGrade([agriculture], "Grade 2")).toEqual([]);
    expect(subjectsForGrade([agriculture], "Grade 4")).toEqual([agriculture]);
    expect(subjectPathwayForStage(agriculture, "junior")).toBe("STEM");
  });

  it("processes a mixed-school assessment using each grade's subjects and pathway groups", async () => {
    const base = { academicYear: "2026", term: "Term 1" };
    const [primary, junior] = await Promise.all([
      computeClassResults({ ...base, grade: "Grade 2" }),
      computeClassResults({ ...base, grade: "Grade 7" }),
    ]);

    expect(primary.meta.assessmentsUsed).toBe(1);
    expect(primary.students[0].subjects.map(({ code }) => code)).toEqual(["ENV-ACT", "ENG"]);
    expect(primary.students[0].meanMarks).toBe(75);
    expect(primary.students[0].pathwayBreakdown).toMatchObject([{ pathway: "Literacy", percentage: 80, subjectCount: 1 }]);
    expect(junior.meta.assessmentsUsed).toBe(2);
    expect(junior.students[0].subjects.map(({ code }) => code)).toEqual(["SCI", "ENG"]);
    expect(junior.students[0].subjects.map(({ average }) => average)).toEqual([85, 60]);
    expect(junior.students[0].pathwayBreakdown.map(({ pathway }) => pathway)).toEqual(["STEM", "Languages"]);
    expect(fixtures.assessments[0]).not.toHaveProperty("weight");
  });
});
