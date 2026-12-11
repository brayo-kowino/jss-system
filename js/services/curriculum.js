export const CURRICULUM_STAGES = {
  prePrimary: { label: "Pre-Primary", grades: ["PP1", "PP2"] },
  lowerPrimary: { label: "Lower Primary", grades: ["Grade 1", "Grade 2", "Grade 3"] },
  upperPrimary: { label: "Upper Primary", grades: ["Grade 4", "Grade 5", "Grade 6"] },
  junior: { label: "Junior School", grades: ["Grade 7", "Grade 8", "Grade 9"] },
  custom: { label: "Other grades", grades: [] },
};

const PRIMARY = ["prePrimary", "lowerPrimary", "upperPrimary"];
export const CURRICULUM_MODES = {
  primary: { label: "Pre-Primary & Primary (PP1–Grade 6)", stages: PRIMARY },
  junior: { label: "Junior School (Grades 7–9)", stages: ["junior"] },
  both: { label: "Primary and Junior School (PP1–Grade 9)", stages: [...PRIMARY, "junior"] },
};

export function stageForGrade(grade) {
  const label = String(grade || "").trim().replace(/\s/g, "").toLowerCase();
  return Object.keys(CURRICULUM_STAGES).find((stage) =>
    CURRICULUM_STAGES[stage].grades.some((name) => name.replace(" ", "").toLowerCase() === label)
  ) || "custom";
}

export function curriculumModeFor(settings, classes = []) {
  if (Object.hasOwn(CURRICULUM_MODES, settings?.curriculumMode)) return settings.curriculumMode;
  const stages = classes.map(({ grade }) => stageForGrade(grade));
  if (stages.some((stage) => PRIMARY.includes(stage))) return stages.includes("junior") ? "both" : "primary";
  return "junior";
}

export function stageAllowed(mode, stage) {
  return stage === "custom" || CURRICULUM_MODES[mode].stages.includes(stage);
}

// Codes used by existing schools stay stable when starter learning areas are added.
const core = ["lowerPrimary", "upperPrimary", "junior"];
const upperAndJunior = ["upperPrimary", "junior"];
const presets = [
  ["PP-LANG", "Language Activities", "Languages", ["prePrimary"]],
  ["PP-MATH", "Mathematical Activities", "Sciences", ["prePrimary"]],
  ["PP-ENV", "Environmental Activities", "Sciences", ["prePrimary"]],
  ["PP-CREATIVE", "Creative Activities", "Creative Arts", ["prePrimary"]],
  ["PP-REL", "Religious Activities", "Humanities", ["prePrimary"]],
  ["ENG", "English", "Languages", core],
  ["KIS", "Kiswahili", "Languages", core],
  ["MATH-ACT", "Mathematical Activities", "Sciences", ["lowerPrimary"]],
  ["ENV-ACT", "Environmental Activities", "Sciences", ["lowerPrimary"]],
  ["CREATIVE-ACT", "Creative Activities", "Creative Arts", ["lowerPrimary"]],
  ["CRE", "CRE", "Humanities", core],
  ["MATH", "Mathematics", "Sciences", upperAndJunior],
  ["SCI-TECH", "Science and Technology", "Sciences", ["upperPrimary"]],
  ["AGR", "Agriculture", "Sciences", upperAndJunior],
  ["SST", "Social Studies", "Humanities", upperAndJunior],
  ["UP-CRA", "Creative Arts", "Creative Arts", ["upperPrimary"]],
  ["SCI", "Integrated Science", "Sciences", ["junior"]],
  ["CRA", "Creative Arts and Sports", "Creative Arts", ["junior"]],
  ["PTS", "Pre-Technical Studies", "Technical & Applied", ["junior"]],
];

const legacySeedPathways = {
  MATH: "STEM", ENG: "Social Sciences", KIS: "Social Sciences", SCI: "STEM",
  AGR: "STEM", SST: "Social Sciences", CRA: "Arts & Sports Science", CRE: "Social Sciences", PTS: "STEM",
};

const catalog = presets.map(([code, name, department, curriculumStages]) => ({
  code, name, department, curriculumStages,
}));

export function starterLearningAreas(mode) {
  return catalog.filter(({ curriculumStages }) => curriculumStages.some((stage) => stageAllowed(mode, stage)));
}

function legacySeedSubject(subject) {
  if (!Object.hasOwn(legacySeedPathways, subject.code) || legacySeedPathways[subject.code] !== subject.pathway) return undefined;
  return catalog.find(({ code, name }) => code === subject.code &&
    (name === subject.name || (code === "CRA" && subject.name === "Creative Arts")));
}

export function subjectStages(subject) {
  if (Array.isArray(subject.curriculumStages)) return subject.curriculumStages;
  return legacySeedSubject(subject)?.curriculumStages || [];
}

export function subjectAppliesToGrade(subject, grade) {
  const stages = subjectStages(subject);
  const stage = stageForGrade(grade);
  return !grade || !stages.length || stages.includes(stage) ||
    (stage === "custom" && !Array.isArray(subject.curriculumStages));
}

export function subjectsForGrade(subjects, grade) {
  return subjects.filter((subject) => subjectAppliesToGrade(subject, grade));
}

export function subjectPathwayForStage(subject, stage) {
  if (subject.pathwaysByStage) return subject.pathwaysByStage[stage] || "";
  if (stage !== "junior" && stage !== "custom" && legacySeedSubject(subject)) return "";
  return subject.pathway || "";
}

export function assessmentSubjectsForGrades(subjects, grades, subjectCodes = []) {
  return subjects.filter((subject) =>
    (!subjectCodes.length || subjectCodes.includes(subject.code)) &&
    (!grades.length || grades.some((grade) => subjectAppliesToGrade(subject, grade)))
  );
}

export function assessmentAppliesToGrade(assessment, grade, subjects) {
  return (!grade || !assessment.grades?.length || assessment.grades.includes(grade)) &&
    assessmentSubjectsForGrades(subjects, grade ? [grade] : [], assessment.subjects || []).length > 0;
}
