export const CURRICULUM_STAGES = {
  //prePrimary: { label: "Pre-Primary", grades: ["PP1", "PP2"] },
  lowerPrimary: { label: "Lower Primary", grades: ["Grade 1", "Grade 2", "Grade 3"] },
  upperPrimary: { label: "Upper Primary", grades: ["Grade 4", "Grade 5", "Grade 6"] },
  junior: { label: "Junior School", grades: ["Grade 7", "Grade 8", "Grade 9"] },
  custom: { label: "Other grades", grades: [] },
};

const PRIMARY = ["lowerPrimary", "upperPrimary"];

export const CURRICULUM_MODES = {
  primary: { label: "Lower and Upper Primary (Grade 1–Grade 6)", stages: PRIMARY },
  junior: { label: "Junior School (Grades 7–9)", stages: ["junior"] },
  both: { label: "Primary and Junior School (Grade 1–Grade 9)", stages: [...PRIMARY, "junior"] },
};

const LEGACY_MODE_MAP = {
  // Map old saved values to current CURRICULUM_MODES keys if needed
  // prePrimary: "primary",
};

function normalizeGradeKey(grade) {
  if (typeof grade !== "string" && typeof grade !== "number") return "";
  return String(grade)
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function resolveModeKey(mode) {
  if (typeof mode !== "string") return null;
  const candidate = Object.hasOwn(LEGACY_MODE_MAP, mode) ? LEGACY_MODE_MAP[mode] : mode;
  return Object.hasOwn(CURRICULUM_MODES, candidate) ? candidate : null;
}

export function stageForGrade(grade) {
  const key = normalizeGradeKey(grade);
  if (!key) return "custom";

  return (
    Object.keys(CURRICULUM_STAGES).find((stage) =>
      CURRICULUM_STAGES[stage].grades.some(
        (name) => normalizeGradeKey(name) === key
      )
    ) || "custom"
  );
}

export function curriculumModeFor(settings, classes = []) {
  const safeSettings = settings && typeof settings === "object" ? settings : {};
  const explicitMode = resolveModeKey(safeSettings.curriculumMode);
  if (explicitMode) return explicitMode;

  const safeClasses = Array.isArray(classes) ? classes : [];
  const stages = safeClasses
    .filter((item) => item && typeof item === "object")
    .map(({ grade }) => stageForGrade(grade));

  const hasPrimary = stages.some((stage) => PRIMARY.includes(stage));
  const hasJunior = stages.includes("junior");

  if (hasPrimary) return hasJunior ? "both" : "primary";
  if (hasJunior) return "junior";

  // Fallback when no primary or junior classes exist (empty or custom-only)
  return "junior";
}

export function stageAllowed(mode, stage) {
  if (stage === "custom") return true;
  const resolvedMode = resolveModeKey(mode);
  if (!resolvedMode) return false;
  return CURRICULUM_MODES[resolvedMode].stages.includes(stage);
}

// Codes used by existing schools stay stable when starter learning areas are added.
const core = ["lowerPrimary", "upperPrimary", "junior"];
const upperAndJunior = ["upperPrimary", "junior"];
const presets = [
  //["PP-LANG", "Language Activities", "Languages", ["prePrimary"]],
  //["PP-MATH", "Mathematical Activities", "Sciences", ["prePrimary"]],
  //["PP-ENV", "Environmental Activities", "Sciences", ["prePrimary"]],
  //["PP-CREATIVE", "Creative Activities", "Creative Arts", ["prePrimary"]],
  //["PP-REL", "Religious Activities", "Humanities", ["prePrimary"]],
  ["ENG", "English", "Languages", core, "Social Sciences"],
  ["KIS", "Kiswahili", "Languages", core, "Social Sciences"],
  ["MATH-ACT", "Mathematical Activities", "Sciences", ["lowerPrimary"]],
  ["ENV-ACT", "Environmental Activities", "Sciences", ["lowerPrimary"]],
  ["CREATIVE-ACT", "Creative Activities", "Creative Arts", ["lowerPrimary"]],
  ["CRE", "CRE", "Humanities", core, "Social Sciences"],
  ["MATH", "Mathematics", "Sciences", upperAndJunior, "STEM"],
  ["SCI-TECH", "Science and Technology", "Sciences", ["upperPrimary"]],
  ["AGR", "Agriculture and Nutrition", "Sciences", upperAndJunior, "STEM"],
  ["SST", "Social Studies", "Humanities", upperAndJunior, "Social Sciences"],
  ["UP-CRA", "Creative Arts", "Creative Arts", ["upperPrimary"]],
  ["SCI", "Integrated Science", "Sciences", ["junior"], "STEM"],
  ["CRA", "Creative Arts and Sports", "Creative Arts", ["junior"], "Arts & Sports Science"],
  ["PTS", "Pre-Technical Studies", "Technical & Applied", ["junior"], "STEM"],
];
  
const catalog = presets.map(([code, name, department, curriculumStages, juniorPathway]) => ({
  code, name, department, curriculumStages,
  pathwaysByStage: juniorPathway ? { junior: juniorPathway } : {},
}));

export function starterLearningAreas(mode) {
  const resolvedMode = resolveModeKey(mode);
  if (!resolvedMode) return [];
  return catalog.filter(({ curriculumStages }) =>
    curriculumStages.some((stage) => stageAllowed(resolvedMode, stage))
  );
}

function legacySeedSubject(subject) {
  if (!subject || typeof subject !== "object" || !subject.pathway) return undefined;
  return catalog.find(({ code, name, pathwaysByStage }) =>
    code === subject.code && pathwaysByStage.junior === subject.pathway && (
      name === subject.name || (code === "AGR" && subject.name === "Agriculture") ||
      (code === "CRA" && subject.name === "Creative Arts")
    ));
}

export function subjectStages(subject) {
  if (!subject || typeof subject !== "object") return [];
  if (Array.isArray(subject.curriculumStages)) return subject.curriculumStages;
  return legacySeedSubject(subject)?.curriculumStages || [];
}

export function subjectAppliesToGrade(subject, grade) {
  if (!subject || typeof subject !== "object") return false;
  const stages = subjectStages(subject);
  const stage = stageForGrade(grade);
  return !grade || !stages.length || stages.includes(stage) ||
    (stage === "custom" && !Array.isArray(subject.curriculumStages));
}

export function subjectsForGrade(subjects, grade) {
  if (!Array.isArray(subjects)) return [];
  return subjects.filter((subject) => subjectAppliesToGrade(subject, grade));
}

export function subjectPathwayForStage(subject, stage) {
  if (!subject || typeof subject !== "object") return "";
  if (subject.pathwaysByStage && typeof subject.pathwaysByStage === "object") {
    return subject.pathwaysByStage[stage] || "";
  }
  if (stage !== "junior" && stage !== "custom" && legacySeedSubject(subject)) return "";
  return subject.pathway || "";
}

export function assessmentSubjectsForGrades(subjects, grades, subjectCodes = []) {
  if (!Array.isArray(subjects)) return [];
  const safeGrades = Array.isArray(grades) ? grades : [];
  const safeCodes = Array.isArray(subjectCodes) ? subjectCodes : [];
  return subjects.filter((subject) =>
    (!safeCodes.length || safeCodes.includes(subject?.code)) &&
    (!safeGrades.length || safeGrades.some((grade) => subjectAppliesToGrade(subject, grade)))
  );
}

export function assessmentAppliesToGrade(assessment, grade, subjects) {
  if (!assessment || typeof assessment !== "object") return false;
  return (!grade || !assessment.grades?.length || assessment.grades.includes(grade)) &&
    assessmentSubjectsForGrades(subjects, grade ? [grade] : [], assessment.subjects || []).length > 0;
}
