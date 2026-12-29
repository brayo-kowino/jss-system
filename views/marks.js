import { listClasses, listSubjects, seedDefaultsIfEmpty } from "../js/services/academic.service.js";
import { assessmentAppliesToGrade, assessmentSubjectsForGrades, subjectsForGrade } from "../js/services/curriculum.js";
import { listAssessments, setAssessmentStatus, getAssessmentMaxScore } from "../js/services/assessment.service.js";
import { getTeacherByUserId, getTeacherByEmail } from "../js/services/teacher.service.js";
import { offlineMode } from "../js/components/offline-workspace.js";
import { listStudents } from "../js/services/student.service.js";
import { listMarks, bulkUpsertMarks, listMarksByAssessment, upsertMark } from "../js/services/marks.service.js";
import { openModal } from "../js/components/modal.js";
import { el, icon, toast, skeleton, busyButton } from "../js/utils.js";
import { setDirty } from "../js/services/unsaved-changes.service.js";
import { copyDeepLink, buildDeepLink, internalLink, navigateDeepLink } from "../js/services/deep-link.service.js";
import { rememberWorkspaceSelection, restoreWorkspaceSelection, workspaceCohort, workspaceOption } from "../js/services/workspace-selection.js";
import { workspaceResults } from "../js/components/workspace-results.js";
import { openMarksImport } from "../js/components/marks-import.js";

const CAN_MANAGE = ["admin", "academic_master"];

let classes = [];
let allSubjects = [];
let allAssessments = [];
let allowedSubjectCodes = null; // null = unrestricted (admin/academic_master)
let allowedClassKeys = null; // null = unrestricted (admin/academic_master)
let teachingAssignments = null;
let marksRequest = 0;
let selection = { classKey: "", subjectCode: "", assessmentId: "" };
let loadedSelection = { classKey: "", subjectCode: "", assessmentId: "" };
let roster = []; // students in the selected class
let marksByStudent = {}; // studentId -> mark doc
let dirty = new Set();
let pendingValues = {};
let currentProfile = null;
let activeTab = "entry"; // "entry" | "review"
let tabElements = {
  entryTab: null,
  reviewTab: null,
  entryPanel: null,
  reviewPanel: null,
  bodyMount: null,
};

const AUTO_SAVE_INTERVAL_MS = 7000;
let autoSaveTimer = null;
let autoSaveToastShown = false;
let marksSaveInFlight = null;

/**
 * Contextual help tooltip using dark-slate bubble styling.
 */
function infoTooltip(title, text, align = "center") {
  const alignClass = align === "right" ? " tooltip-bubble--right" : (align === "left" ? " tooltip-bubble--left" : "");
  return el("span", {
    class: "tooltip-wrap tooltip-wrap--inline",
    tabindex: "0",
    role: "button",
    "aria-label": title,
  }, [
    el("span", { class: "tooltip-trigger-icon material-symbols-rounded" }, "help"),
    el("span", { class: `tooltip-bubble tooltip-bubble--wide${alignClass}`, role: "tooltip" }, [
      el("span", { class: "tooltip-bubble__title" }, [
        icon("info"),
        title,
      ]),
      el("span", { class: "tooltip-bubble__text" }, text),
    ]),
  ]);
}

export { buildMarksMascotSvg } from "../js/components/mascot.js";

// ------------------------------------------------------------------ Render --

export async function render({ profile, params = {} }) {
  marksRequest++;
  if (currentProfile && (currentProfile.uid !== profile.uid || currentProfile.schoolId !== profile.schoolId)) {
    dirty.clear();
    pendingValues = {};
    loadedSelection = { classKey: "", subjectCode: "", assessmentId: "" };
  }
  await seedDefaultsIfEmpty();
  currentProfile = profile;
  startAutoSaveLoop();
  [classes, allSubjects, allAssessments] = await Promise.all([listClasses(), listSubjects(), listAssessments()]);

  const linkedGrade = params.grade ?? params.class;
  const linkedSubject = params.subject ?? params.subjectCode;
  const linkedAssessment = params.assessment ?? params.assessmentId;
  const hasContext = [linkedGrade, linkedSubject, linkedAssessment, params.stream].some((value) => value != null);
  const linkedEntry = hasContext && params.tab !== "review";
  const rememberedTab = restoreWorkspaceSelection(profile, "marks").tab;
  activeTab = workspaceOption(["entry", "review"], params.tab ?? (linkedEntry ? "entry" : rememberedTab)) || "entry";

  allowedSubjectCodes = null;
  allowedClassKeys = null;
  teachingAssignments = null;
  if (!CAN_MANAGE.includes(profile.role)) {
    let teacher = null;
    try {
      teacher = await getTeacherByUserId(profile.uid);
    } catch (err) {
      console.warn("Could not fetch teacher profile by uid:", err);
    }
    if (!teacher && profile.email) {
      try {
        teacher = await getTeacherByEmail(profile.email);
      } catch (err) {
        console.warn("Could not fetch teacher profile by email:", err);
      }
    }
    teachingAssignments = teacher?.teachingAssignments || [];
    allowedSubjectCodes = new Set(teachingAssignments.map((a) => a.subjectCode));
    allowedClassKeys = new Set(teachingAssignments.map((a) => `${a.grade}|${a.stream || ""}`));
  }
  selection = {
    classKey: workspaceCohort(classOptions().map(({ value }) => value),
      linkedEntry ? linkedGrade : undefined, linkedEntry ? params.stream : undefined),
    subjectCode: linkedEntry ? linkedSubject : undefined,
    assessmentId: linkedEntry ? linkedAssessment : undefined,
  };

  const wrap = el("div", { class: "marks-view-wrap" });

  const tabBar = el("div", { class: "page-tabs", role: "group", "aria-label": "Marks views" });
  const entryTab = el("button", {
    type: "button",
    class: `profile-tab${activeTab === "entry" ? " profile-tab--active" : ""}`,
    "aria-pressed": String(activeTab === "entry"),
  }, [icon("edit_note", "text-xs"), "Entry"]);
  const reviewTab = el("button", {
    type: "button",
    class: `profile-tab${activeTab === "review" ? " profile-tab--active" : ""}`,
    "aria-pressed": String(activeTab === "review"),
  }, [icon("fact_check", "text-xs"), "Review"]);
  tabBar.append(entryTab, reviewTab);
  wrap.append(el("div", { class: "module-tab-bar" }, [
    tabBar,
    el("button", {
      type: "button",
      class: "btn btn--ghost btn--sm",
      onClick: showMarksInstructionsModal,
    }, [icon("help", "text-xs"), "Guide"]),
  ]));

  // ---- Entry panel (existing) ----
  const entryPanel = el("div", { class: "marks-tab-panel", style: activeTab === "entry" ? "" : "display:none;" });

  // Picker Filter Card
  const pickerCard = el("div", { class: "card module-picker" });
  entryPanel.append(pickerCard);

  // Mount point for the scoresheet
  const bodyMount = el("div", { id: "marks-body-mount" });
  entryPanel.append(bodyMount);

  renderPicker(pickerCard, profile, bodyMount, { load: activeTab === "entry" });
  wrap.append(entryPanel);

  // ---- Review panel (new) ----
  const reviewPanel = el("div", { class: "marks-tab-panel", style: activeTab === "review" ? "" : "display:none;" });
  if (activeTab === "review") renderReviewPanel(reviewPanel, profile, params);
  wrap.append(reviewPanel);

  tabElements = {
    entryTab,
    reviewTab,
    entryPanel,
    reviewPanel,
    pickerCard,
    bodyMount,
    profile,
  };

  // ---- Tab switching ----
  entryTab.addEventListener("click", () => {
    if (activeTab === "entry") return;
    activeTab = "entry";
    rememberWorkspaceSelection(profile, "marks", { tab: activeTab });
    entryTab.classList.add("profile-tab--active");
    reviewTab.classList.remove("profile-tab--active");
    entryTab.setAttribute("aria-pressed", "true");
    reviewTab.setAttribute("aria-pressed", "false");
    entryPanel.style.display = "";
    reviewPanel.style.display = "none";
    maybeLoad(profile, bodyMount);
  });
  reviewTab.addEventListener("click", () => {
    if (activeTab === "review") return;
    activeTab = "review";
    rememberWorkspaceSelection(profile, "marks", { tab: activeTab });
    reviewTab.classList.add("profile-tab--active");
    entryTab.classList.remove("profile-tab--active");
    reviewTab.setAttribute("aria-pressed", "true");
    entryTab.setAttribute("aria-pressed", "false");
    reviewPanel.style.display = "";
    entryPanel.style.display = "none";
    // Re-render the review panel each time it's activated to pick up new marks
    reviewPanel.innerHTML = "";
    renderReviewPanel(reviewPanel, profile);
  });

  return wrap;
}

// -------------------------------------------------------- Instructions Modal --

function showMarksInstructionsModal() {
  const body = el("div", { class: "marks-instructions-content" });

  // Intro Welcome Banner
  body.append(
    el("div", {
      style: "background:linear-gradient(135deg, rgba(20, 83, 138, 0.08) 0%, rgba(201, 162, 39, 0.1) 100%); border:1px solid rgba(20, 83, 138, 0.15); border-radius:var(--radius-md); padding:14px 18px; margin-bottom:16px; display:flex; align-items:flex-start; gap:12px;",
    }, [
      icon("menu_book", "text-primary", { style: "font-size:24px; margin-top:2px; flex-shrink:0;" }),
      el("div", {}, [
        el("strong", { style: "display:block; color:var(--color-primary-900); font-size:var(--fs-sm); margin-bottom:4px;" }, "How to Use the Marks Module"),
        el("p", { style: "margin:0; font-size:var(--fs-xs); color:var(--color-ink); line-height:1.5;" },
          "This module helps you enter student marks, audit grade-level completeness across all learning areas, and resolve missing marks before report cards are generated."
        ),
      ]),
    ])
  );

  // 4 Core Action Cards Grid
  const grid = el("div", {
    style: "display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap:12px; margin-bottom:16px;",
  });

  const cards = [
    {
      key: "entry",
      num: "1",
      iconName: "edit_note",
      tag: "Entry",
      title: "1. Entering Subject Marks",
      items: [
        "Select your Class & Stream, Subject, and Assessment from the top dropdowns.",
        "Enter each learner's score into the input field (supports decimals, e.g. 28.5).",
        "Scores auto-save in the background every 7 seconds. You can also click 'Save All Now'.",
        "Cloud-saved corrections flow into existing grading results and report cards. Reports check for the latest marks before export.",
        "Use 'Import Scores' to paste the Admission Number and Score columns from Excel or Google Sheets.",
        "Review student matches, then choose which existing scores to replace before applying.",
        "A gold badge indicates unsaved edits. Check your connection before leaving the sheet.",
      ],
    },
    {
      key: "review",
      num: "2",
      iconName: "fact_check",
      tag: "Review",
      title: "2. Reviewing the Whole Grade",
      items: [
        "Switch to the Review tab to inspect all subjects and students together.",
        "Missing marks are clearly flagged with a red indicator so you spot gaps quickly.",
        "Check overall grade completion percentages and subject-by-subject submission counts.",
      ],
    },
    {
      key: "interactive",
      num: "3",
      iconName: "touch_app",
      tag: "Interactive Editing",
      title: "3. Quick Edits & Navigation",
      items: [
        "Click any mark or missing flag in the review matrix to edit the score in a quick modal without leaving the board.",
        "Click the edit icon on any subject column header to jump directly into the full class roster for that subject.",
        "When jumping to the entry tab, the selected student's row is automatically highlighted for you.",
      ],
    },
    {
      key: "rules",
      num: "4",
      iconName: "verified_user",
      tag: "Rules & Limits",
      title: "4. Validation & Security",
      items: [
        "All entered marks must be between 0 and the assessment Max Score.",
        "Subject teachers can only record scores for subjects assigned to their account.",
        "Locked assessments are frozen to protect report cards. Only administrators can unlock them.",
      ],
    },
  ];

  for (const c of cards) {
    const cardEl = el("div", {
      class: `marks-guide-card marks-guide-card--${c.key}`,
    }, [
      el("div", { class: "marks-guide-card__header" }, [
        el("div", { class: "marks-guide-card__title-wrap" }, [
          el("span", { class: "marks-guide-card__icon" }, icon(c.iconName, "text-xs")),
          el("strong", { class: "marks-guide-card__title" }, c.title),
        ]),
        el("span", { class: "marks-guide-card__tag" }, c.tag),
      ]),
      el("ul", { class: "marks-guide-card__list" },
        c.items.map((it) => el("li", {}, it))
      ),
    ]);
    grid.append(cardEl);
  }
  body.append(grid);

  const done = el("button", {
    type: "button",
    class: "btn btn--primary btn--sm",
  }, "Done");
  body.append(el("div", { class: "module-actions" }, done));
  const close = openModal("Marks Guide", body, "modal--instructions");
  done.addEventListener("click", () => close());
}

function classOptions() {
  const opts = [];
  for (const c of classes) {
    if (!c.streams || c.streams.length === 0) {
      const key = `${c.grade}|`;
      if (allowedClassKeys && !allowedClassKeys.has(key)) continue;
      opts.push({ value: key, label: c.grade });
    } else {
      for (const s of c.streams) {
        const key = `${c.grade}|${s}`;
        if (allowedClassKeys && !allowedClassKeys.has(key) && !allowedClassKeys.has(`${c.grade}|`)) continue;
        opts.push({ value: key, label: `${c.grade} ${s}` });
      }
    }
  }
  return opts;
}

function subjectsForClass(classKey) {
  const applicable = subjectsForGrade(allSubjects, classKey.split("|")[0]);
  if (!teachingAssignments) return applicable;
  const codes = classKey
    ? new Set(teachingAssignments.filter((a) => `${a.grade}|${a.stream || ""}` === classKey).map((a) => a.subjectCode))
    : allowedSubjectCodes;
  return applicable.filter((subject) => codes.has(subject.code));
}

function renderPicker(container, profile, bodyMount, { load = true } = {}) {
  container.innerHTML = "";
  const row = el("div", { class: "filter-grid marks-picker-grid" });

  const classChoices = classOptions();
  const classSelect = el("select", { id: "m-class" }, [
    el("option", { value: "" }, "Select class"),
    ...classChoices.map((o) => el("option", { value: o.value, ...(o.value === selection.classKey ? { selected: "true" } : {}) }, o.label)),
  ]);

  const subjectSelect = el("select", { id: "m-subject" });

  function refreshSubjects(requested) {
    const choices = subjectsForClass(classSelect.value);
    selection.subjectCode = workspaceOption(choices.map(({ code }) => code), classSelect.value ? requested : requested ?? "");
    subjectSelect.replaceChildren(
      el("option", { value: "" }, "Select subject"),
      ...choices.map((s) => el("option", { value: s.code }, s.name)),
    );
    subjectSelect.value = selection.subjectCode;
  }
  refreshSubjects(selection.subjectCode);

  const assessmentSelect = el("select", { id: "m-assessment" }, [el("option", { value: "" }, "Select assessment")]);
  const shareSheet = el("button", {
    type: "button",
    class: "btn btn--outline btn--sm deep-link-btn",
    disabled: true,
    title: "Copy direct link to this scoresheet",
    onClick: () => {
      const [grade, stream] = classSelect.value.split("|");
      copyDeepLink("/marks", { tab: "entry", grade, stream, subject: subjectSelect.value, assessment: assessmentSelect.value }, "Scoresheet link");
    },
  }, [icon("share", "text-xs"), "Share Sheet"]);
  const assessmentHintText = el("span");
  const assessmentHint = el("p", { class: "module-field-note", hidden: true, role: "status" }, [
    assessmentHintText,
    " ",
    offlineMode() ? "Open this assessment while connected to save it on this device." : CAN_MANAGE.includes(profile.role)
      ? internalLink("/assessments", { action: "new" }, "Add Assessment")
      : "Contact your school administrator to set one up.",
  ]);

  function updateShareSheet() {
    shareSheet.disabled = !(classSelect.value && subjectSelect.value && assessmentSelect.value);
  }

  row.append(
    el("div", { class: "field" }, [
      el("label", { for: "m-class" }, "Class & Stream"),
      classSelect,
    ]),
    el("div", { class: "field" }, [
      el("label", { for: "m-subject" }, "Subject"),
      subjectSelect,
    ]),
    el("div", { class: "field" }, [
      el("label", { for: "m-assessment" }, "Assessment"),
      assessmentSelect,
    ]),
    shareSheet
  );
  container.append(row, assessmentHint);

  if (!classChoices.length) {
    const emptyClassNotice = el("div", {
      class: "callout callout--warning",
      style: "margin-top:var(--sp-3); padding:10px 14px; font-size:var(--fs-xs);",
    }, [
      icon("warning", "text-amber"),
      el("span", {}, offlineMode() ? "No classes are saved for this account. Open Marks Entry while online." : !allowedClassKeys
        ? [
            "No classes have been configured yet. ",
            internalLink("/academics", {}, "Visit Academics > Classes & Streams"),
            " to add them.",
          ]
        : "You currently have no classes or streams assigned to your teaching account. Contact the school administrator to assign your classes."),
    ]);
    container.append(emptyClassNotice);
  }

  if (!subjectsForClass("").length) {
    const emptyNotice = el("div", {
      class: "callout callout--warning",
      style: "margin-top:var(--sp-3); padding:10px 14px; font-size:var(--fs-xs);",
    }, [
      icon("warning", "text-amber"),
      el("span", {}, offlineMode() ? "Open your subjects while online to use them here." : !allowedSubjectCodes
        ? [
            "No subjects have been configured yet. ",
            internalLink("/subjects", {}, "Visit Academics > Subjects"),
            " to add them.",
          ]
        : "You currently have no subjects assigned to your teaching account. Contact the school administrator to assign your classes and subjects."),
    ]);
    container.append(emptyNotice);
  }

  function refreshAssessmentOptions(requested) {
    const grade = classSelect.value.split("|")[0] || "";
    const subjectCode = subjectSelect.value || "";
    assessmentSelect.innerHTML = "";
    assessmentSelect.append(el("option", { value: "" }, "Select assessment"));
    const relevant = allAssessments.filter(
      (a) =>
        (!grade || !a.grades?.length || a.grades.includes(grade)) &&
        (!subjectCode || !a.subjects?.length || a.subjects.includes(subjectCode))
    );
    selection.assessmentId = workspaceOption(relevant.map(({ id }) => id), grade && subjectCode ? requested : requested ?? "");
    for (const a of relevant) {
      assessmentSelect.append(
        el("option", { value: a.id, ...(a.id === selection.assessmentId ? { selected: "true" } : {}) },
          `${a.name} (${a.term || "N/A"} ${a.academicYear || ""})${a.status === "locked" ? " [Locked]" : ""}`)
      );
    }
    assessmentHint.hidden = allAssessments.length > 0 && (!grade || !subjectCode || relevant.length > 0);
    assessmentHintText.textContent = allAssessments.length
      ? "No assessments match this class and subject."
      : "No assessments have been configured.";
    updateShareSheet();
  }
  selection.classKey = classSelect.value;
  selection.subjectCode = subjectSelect.value;
  refreshAssessmentOptions(selection.assessmentId);

  classSelect.addEventListener("change", () => {
    selection.classKey = classSelect.value;
    refreshSubjects();
    refreshAssessmentOptions();
    maybeLoad(profile, bodyMount);
  });
  subjectSelect.addEventListener("change", () => {
    selection.subjectCode = subjectSelect.value;
    refreshAssessmentOptions();
    maybeLoad(profile, bodyMount);
  });
  assessmentSelect.addEventListener("change", () => {
    selection.assessmentId = assessmentSelect.value;
    updateShareSheet();
    maybeLoad(profile, bodyMount);
  });

  if (load && !shareSheet.disabled) return maybeLoad(profile, bodyMount);
  renderUnselectedScoresheet(bodyMount);
}

function renderUnselectedScoresheet(container) {
  const message = !selection.classKey ? "Select a class to open the marks sheet."
    : !selection.subjectCode ? "Select a subject for this class."
    : "Select an assessment to open the student roster.";
  container.replaceChildren(workspaceResults("Marks Sheet", message, { symbol: "edit_note" }));
}

// ------------------------------------------------------------------ Loading --

async function maybeLoad(profile, bodyMount) {
  const request = ++marksRequest;
  await flushDirtyMarks();
  if (request !== marksRequest) return;
  if (dirty.size) {
    selection = { ...loadedSelection };
    toast("Save or discard the remaining scores before switching sheets.", "error");
    return;
  }

  const { classKey, subjectCode, assessmentId } = selection;
  if (!classKey || !subjectCode || !assessmentId) {
    renderUnselectedScoresheet(bodyMount);
    return;
  }
  const [grade, stream] = classKey.split("|");
  bodyMount.innerHTML = "";
  bodyMount.append(el("div", { class: "skeleton-rows", style: "padding:var(--sp-4);" }, [
    skeleton("", "90%"), skeleton("", "90%"), skeleton("", "90%"), skeleton("", "90%"), skeleton("", "60%"),
  ]));

  try {
    const [students, marks] = await Promise.all([listStudents(), listMarks(assessmentId, subjectCode)]);
    if (request !== marksRequest) return;
    roster = students.filter((s) => s.grade === grade && (s.stream || "") === stream && s.status === "active")
      .sort((a, b) => (a.fullName || "").localeCompare(b.fullName || ""));
    marksByStudent = {};
    for (const m of marks) marksByStudent[m.studentId] = m;
    dirty.clear();
    pendingValues = {};
    loadedSelection = { classKey, subjectCode, assessmentId };

    renderRoster(bodyMount, profile);
  } catch (err) {
    if (request !== marksRequest) return;
    bodyMount.innerHTML = "";
    if (offlineMode() && err.code === "unavailable") {
      bodyMount.append(workspaceResults("Scoresheet not saved", "Choose a sheet you opened on this device, or reconnect to load this selection."));
      return;
    }
    bodyMount.append(el("div", { class: "card" }, [
      el("div", { class: "empty-state" }, [
        icon("wifi_off"),
        el("h3", {}, "Could not load data"),
        el("p", { class: "text-muted text-sm" }, err.message || "Please check your internet connection and try again.")
      ])
    ]));
  }
}

// ---------------------------------------------------------------- CBC Level --

export function getCbcLevel(score, maxScore) {
  if (score == null || score === "" || Number.isNaN(Number(score))) return null;
  const num = Number(score);
  if (num < 0 || (maxScore > 0 && num > maxScore)) {
    return { level: "INV", label: "Invalid", badgeClass: "badge--danger" };
  }
  const pct = maxScore > 0 ? (num / maxScore) * 100 : 0;
  if (pct >= 80) return { level: "EE", label: "Exceeding Expectations", badgeClass: "badge--cbc-ee" };
  if (pct >= 65) return { level: "ME", label: "Meeting Expectations", badgeClass: "badge--cbc-me" };
  if (pct >= 50) return { level: "AE", label: "Approaching Expectations", badgeClass: "badge--cbc-ae" };
  return { level: "BE", label: "Below Expectations", badgeClass: "badge--cbc-be" };
}

function buildDistributionCard(maxScore, isDirect) {
  return el("div", { class: "marks-distribution-card" }, [
    el("div", { class: "marks-distribution-header" }, [
      el("div", { class: "marks-distribution-title" }, [
        icon("insights"),
        el("span", {}, "Live Class Performance & CBC Distribution"),
      ]),
      el("div", { class: "marks-distribution-stats" }, [
        el("span", { class: "marks-stat-item" }, [
          el("span", { class: "marks-stat-label" }, "Entered:"),
          el("strong", { class: "marks-stat-val", id: "dist-progress" }, "0 / 0 (0%)"),
        ]),
        el("span", { class: "marks-stat-item" }, [
          el("span", { class: "marks-stat-label" }, "Class Mean:"),
          el("strong", { class: "marks-stat-val", id: "dist-mean" }, "—"),
        ]),
        el("span", { class: "marks-stat-item" }, [
          el("span", { class: "marks-stat-label" }, "High:"),
          el("strong", { class: "marks-stat-val text-green", id: "dist-high" }, "—"),
        ]),
        el("span", { class: "marks-stat-item" }, [
          el("span", { class: "marks-stat-label" }, "Low:"),
          el("strong", { class: "marks-stat-val text-amber", id: "dist-low" }, "—"),
        ]),
      ]),
    ]),
    el("div", { class: "marks-distribution-bar", title: "Class CBC Distribution" }, [
      el("div", { class: "marks-distribution-segment marks-distribution-segment--ee", id: "dist-bar-ee", style: "width:0%" }),
      el("div", { class: "marks-distribution-segment marks-distribution-segment--me", id: "dist-bar-me", style: "width:0%" }),
      el("div", { class: "marks-distribution-segment marks-distribution-segment--ae", id: "dist-bar-ae", style: "width:0%" }),
      el("div", { class: "marks-distribution-segment marks-distribution-segment--be", id: "dist-bar-be", style: "width:0%" }),
    ]),
    el("div", { class: "marks-distribution-pills" }, [
      el("div", { class: "marks-dist-pill marks-dist-pill--ee" }, [
        el("span", { class: "marks-dist-dot" }),
        el("span", { class: "marks-dist-name" }, "EE (80–100%)"),
        el("strong", { class: "marks-dist-count", id: "dist-count-ee" }, "0"),
        el("span", { class: "marks-dist-pct", id: "dist-pct-ee" }, "(0%)"),
      ]),
      el("div", { class: "marks-dist-pill marks-dist-pill--me" }, [
        el("span", { class: "marks-dist-dot" }),
        el("span", { class: "marks-dist-name" }, "ME (65–79%)"),
        el("strong", { class: "marks-dist-count", id: "dist-count-me" }, "0"),
        el("span", { class: "marks-dist-pct", id: "dist-pct-me" }, "(0%)"),
      ]),
      el("div", { class: "marks-dist-pill marks-dist-pill--ae" }, [
        el("span", { class: "marks-dist-dot" }),
        el("span", { class: "marks-dist-name" }, "AE (50–64%)"),
        el("strong", { class: "marks-dist-count", id: "dist-count-ae" }, "0"),
        el("span", { class: "marks-dist-pct", id: "dist-pct-ae" }, "(0%)"),
      ]),
      el("div", { class: "marks-dist-pill marks-dist-pill--be" }, [
        el("span", { class: "marks-dist-dot" }),
        el("span", { class: "marks-dist-name" }, "BE (0–49%)"),
        el("strong", { class: "marks-dist-count", id: "dist-count-be" }, "0"),
        el("span", { class: "marks-dist-pct", id: "dist-pct-be" }, "(0%)"),
      ]),
    ]),
  ]);
}

function updateDistributionUI(container, maxScore, isDirect) {
  let count = 0;
  let sum = 0;
  let high = -Infinity;
  let low = Infinity;
  let ee = 0;
  let me = 0;
  let ae = 0;
  let be = 0;

  for (const s of roster) {
    const input = container.querySelector(`input[data-student-id="${s.id}"]`);
    const valStr = input ? input.value.trim() : (pendingValues[s.id] !== undefined ? pendingValues[s.id] : (marksByStudent[s.id]?.score != null ? String(marksByStudent[s.id].score) : ""));

    if (valStr !== "") {
      const num = Number(valStr);
      if (!Number.isNaN(num) && num >= 0 && num <= maxScore) {
        count++;
        sum += num;
        if (num > high) high = num;
        if (num < low) low = num;

        const info = getCbcLevel(num, maxScore);
        if (info) {
          if (info.level === "EE") ee++;
          else if (info.level === "ME") me++;
          else if (info.level === "AE") ae++;
          else if (info.level === "BE") be++;
        }
      }
    }
  }

  const total = roster.length;
  const progressPct = total ? Math.round((count / total) * 100) : 0;
  const meanPct = (count > 0 && maxScore > 0) ? ((sum / (count * maxScore)) * 100).toFixed(1) : "0.0";
  const meanScore = count > 0 ? (sum / count).toFixed(1) : "0.0";

  const elProgress = container.querySelector("#dist-progress");
  const elMean = container.querySelector("#dist-mean");
  const elHigh = container.querySelector("#dist-high");
  const elLow = container.querySelector("#dist-low");

  if (elProgress) elProgress.textContent = `${count} / ${total} (${progressPct}%)`;
  if (elMean) elMean.textContent = count > 0 ? `${meanScore}/${maxScore} (${meanPct}%)` : "—";
  if (elHigh) elHigh.textContent = high !== -Infinity ? `${high}` : "—";
  if (elLow) elLow.textContent = low !== Infinity ? `${low}` : "—";

  const eePct = count ? Math.round((ee / count) * 100) : 0;
  const mePct = count ? Math.round((me / count) * 100) : 0;
  const aePct = count ? Math.round((ae / count) * 100) : 0;
  const bePct = count ? Math.max(0, 100 - (eePct + mePct + aePct)) : 0;

  const barEE = container.querySelector("#dist-bar-ee");
  const barME = container.querySelector("#dist-bar-me");
  const barAE = container.querySelector("#dist-bar-ae");
  const barBE = container.querySelector("#dist-bar-be");

  if (barEE) barEE.style.width = `${eePct}%`;
  if (barME) barME.style.width = `${mePct}%`;
  if (barAE) barAE.style.width = `${aePct}%`;
  if (barBE) barBE.style.width = `${bePct}%`;

  const countEE = container.querySelector("#dist-count-ee");
  const pctEE = container.querySelector("#dist-pct-ee");
  if (countEE) countEE.textContent = String(ee);
  if (pctEE) pctEE.textContent = `(${eePct}%)`;

  const countME = container.querySelector("#dist-count-me");
  const pctME = container.querySelector("#dist-pct-me");
  if (countME) countME.textContent = String(me);
  if (pctME) pctME.textContent = `(${mePct}%)`;

  const countAE = container.querySelector("#dist-count-ae");
  const pctAE = container.querySelector("#dist-pct-ae");
  if (countAE) countAE.textContent = String(ae);
  if (pctAE) pctAE.textContent = `(${aePct}%)`;

  const countBE = container.querySelector("#dist-count-be");
  const pctBE = container.querySelector("#dist-pct-be");
  if (countBE) countBE.textContent = String(be);
  if (pctBE) pctBE.textContent = `(${bePct}%)`;

  const summaryRecorded = container.querySelector("#summary-recorded");
  const summaryAvg = container.querySelector("#summary-avg");
  const summaryHigh = container.querySelector("#summary-high");
  if (summaryRecorded) summaryRecorded.textContent = `Recorded: ${count} of ${total} students (${progressPct}% complete)`;
  if (summaryAvg) summaryAvg.textContent = `${meanPct}%`;
  if (summaryHigh) summaryHigh.textContent = `${high !== -Infinity ? high : 0} / ${maxScore}`;
}

function openBulkActionsModal(container) {
  const assessment = allAssessments.find((a) => a.id === selection.assessmentId);
  const maxScore = getAssessmentMaxScore(assessment, selection.subjectCode);
  const isDirect = (assessment?.contributionMode || "weighted") === "direct";

  const body = el("div", { style: "display:flex; flex-direction:column; gap:var(--sp-4);" }, [
    el("p", { class: "text-muted text-sm", style: "margin:0;" },
      `Use these rapid bulk tools to quickly fill blanks or set uniform scores across enrolled students (Max Score: ${maxScore}).`
    ),

    // Card 1: Fill blank rows
    el("div", {
      style: "background:var(--color-cream-dim); padding:var(--sp-3) var(--sp-4); border-radius:var(--radius-md); border:1px solid var(--color-line);",
    }, [
      el("h4", { style: "margin:0 0 6px 0; font-size:var(--fs-sm); color:var(--color-primary-900);" }, "1. Fill Remaining Blank Rows"),
      el("p", { class: "text-muted text-xs", style: "margin:0 0 10px 0;" }, "Assigns a score to students who currently have no mark entered (e.g. absent learners or zero default)."),
      el("div", { style: "display:flex; gap:8px; align-items:center;" }, [
        el("input", {
          type: "number",
          id: "bulk-fill-blank-val",
          min: "0",
          max: String(maxScore),
          step: "0.5",
          placeholder: `0 to ${maxScore}`,
          style: "width:110px; padding:6px 10px; border:1px solid var(--color-line); border-radius:var(--radius-sm); font-family:var(--font-mono, monospace);",
        }),
        el("button", {
          type: "button",
          class: "btn btn--primary btn--sm",
          onClick: () => {
            const val = document.getElementById("bulk-fill-blank-val")?.value.trim();
            if (val === "" || Number.isNaN(Number(val))) {
              toast("Please enter a valid score.", "error");
              return;
            }
            const n = Number(val);
            if (n < 0 || n > maxScore) {
              toast(`Score must be between 0 and ${maxScore}.`, "error");
              return;
            }
            let count = 0;
            for (const s of roster) {
              const input = container.querySelector(`input[data-student-id="${s.id}"]`);
              if (input && input.value.trim() === "") {
                input.value = String(n);
                input.dispatchEvent(new Event("input"));
                count++;
              }
            }
            toast(count ? `Filled ${count} blank row(s) with score ${n}.` : "No blank rows found.", count ? "success" : "info");
            close();
          },
        }, [icon("format_color_fill", "text-xs"), "Apply to Blank Rows"]),
      ]),
    ]),

    // Card 2: Set uniform score for all
    el("div", {
      style: "background:var(--color-cream-dim); padding:var(--sp-3) var(--sp-4); border-radius:var(--radius-md); border:1px solid var(--color-line);",
    }, [
      el("h4", { style: "margin:0 0 6px 0; font-size:var(--fs-sm); color:var(--color-primary-900);" }, "2. Set Uniform Score for All Students"),
      el("p", { class: "text-muted text-xs", style: "margin:0 0 10px 0;" }, "Assigns the specified mark to all students in this class (e.g. participation or uniform practical score)."),
      el("div", { style: "display:flex; gap:8px; align-items:center;" }, [
        el("input", {
          type: "number",
          id: "bulk-set-all-val",
          min: "0",
          max: String(maxScore),
          step: "0.5",
          placeholder: `0 to ${maxScore}`,
          style: "width:110px; padding:6px 10px; border:1px solid var(--color-line); border-radius:var(--radius-sm); font-family:var(--font-mono, monospace);",
        }),
        el("button", {
          type: "button",
          class: "btn btn--ghost btn--sm",
          onClick: () => {
            const val = document.getElementById("bulk-set-all-val")?.value.trim();
            if (val === "" || Number.isNaN(Number(val))) {
              toast("Please enter a valid score.", "error");
              return;
            }
            const n = Number(val);
            if (n < 0 || n > maxScore) {
              toast(`Score must be between 0 and ${maxScore}.`, "error");
              return;
            }
            for (const s of roster) {
              const input = container.querySelector(`input[data-student-id="${s.id}"]`);
              if (input) {
                input.value = String(n);
                input.dispatchEvent(new Event("input"));
              }
            }
            toast(`Updated all ${roster.length} students with score ${n}.`, "success");
            close();
          },
        }, [icon("done_all", "text-xs"), "Apply to All"]),
      ]),
    ]),

    // Card 3: Discard unsaved
    el("div", {
      style: "display:flex; justify-content:space-between; align-items:center; padding-top:var(--sp-2); border-top:1px solid var(--color-line);",
    }, [
      el("span", { class: "text-muted text-xs" }, "Made an error? Discard all uncommitted changes:"),
      el("button", {
        type: "button",
        class: "btn btn--ghost btn--sm",
        style: "color:var(--color-red);",
        onClick: () => {
          for (const s of roster) {
            const input = container.querySelector(`input[data-student-id="${s.id}"]`);
            if (input) {
              const savedScore = marksByStudent[s.id]?.score != null ? String(marksByStudent[s.id].score) : "";
              input.value = savedScore;
              dirty.delete(s.id);
              delete pendingValues[s.id];

              const n = Number(savedScore);
              const pctCell = container.querySelector(`#pct-${s.id}`);
              const levelCell = container.querySelector(`#level-${s.id}`);
              const statusCell = container.querySelector(`#status-${s.id}`);

              if (pctCell) pctCell.textContent = savedScore !== "" && !Number.isNaN(n) ? ((n / maxScore) * 100).toFixed(1) + "%" : "—";
              if (levelCell) {
                const info = getCbcLevel(savedScore, maxScore);
                levelCell.className = `badge ${info ? info.badgeClass : "badge--muted"}`;
                levelCell.textContent = info ? info.level : "—";
              }
              if (statusCell) {
                statusCell.className = `badge badge--${savedScore !== "" ? "success" : "muted"}`;
                statusCell.textContent = savedScore !== "" ? "Saved" : "Not entered";
              }
            }
          }
          dirty.clear();
          setDirty(false);
          updateDistributionUI(container, maxScore, isDirect);
          toast("Discarded unsaved edits.", "info");
          close();
        },
      }, [icon("undo", "text-xs"), "Discard Unsaved"]),
    ]),
  ]);

  const close = openModal({ title: "Bulk mark actions", body, symbol: "edit_note" });
}

// ------------------------------------------------------------------ Roster --

function renderRoster(container, profile) {
  container.innerHTML = "";
  const assessment = allAssessments.find((a) => a.id === selection.assessmentId);
  const subject = allSubjects.find((s) => s.code === selection.subjectCode);
  const locked = assessment?.status === "locked";
  const canManage = CAN_MANAGE.includes(profile.role);

  const maxScore = getAssessmentMaxScore(assessment, selection.subjectCode);
  const isDirect = (assessment?.contributionMode || "weighted") === "direct";

  // Card wrapper
  const rosterCard = el("div", { class: "marks-roster-card" });

  // Roster Header
  const header = el("div", { class: "marks-roster-header" }, [
    el("div", {}, [
      el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
        icon("assignment_turned_in", "text-gold"),
        el("h3", { style: "margin:0; font-family:var(--font-display); color:var(--color-primary-900);" }, `${assessment?.name || ""}: ${subject?.name || ""}`),
        el("span", { class: `badge badge--${locked ? "danger" : "success"}`, style: "font-weight:700; font-size:11px;" }, locked ? "Locked (Read-Only)" : "Open for Entry"),
      ]),
      el("p", { class: "text-muted text-xs", style: "margin:4px 0 0 0;" }, [
        `Marked out of ${maxScore} · `,
        isDirect ? "Direct score addition" : `Weight ${assessment?.weight ?? "N/A"}%`,
        ` · ${roster.length} student(s) in roster`,
      ]),
    ]),
    el("div", { style: "display:flex; gap:8px; align-items:center; flex-wrap:wrap;" }, [
      el("span", {
        style: "display:inline-flex; align-items:center; gap:4px; font-size:11px; color:#059669; font-weight:600; margin-right:4px;",
      }, [
        el("span", { style: "width:8px; height:8px; border-radius:50%; background:#10b981; display:inline-block;" }),
        "Auto-Saves every 7 seconds",
      ]),
      ...(canManage ? [
        el("button", {
          type: "button",
          class: "btn btn--ghost btn--sm",
          "data-online-only": "",
          onClick: () => toggleLock(profile, assessment, container),
        }, [icon(locked ? "lock_open" : "lock", "text-xs"), locked ? "Reopen" : "Lock"]),
      ] : []),
      ...(!locked ? [
        el("button", {
          type: "button",
          class: "btn btn--ghost btn--sm",
          onClick: () => openBulkActionsModal(container),
        }, [icon("tune", "text-xs"), "Bulk Autofill"]),
        el("button", {
          type: "button",
          class: "btn btn--ghost btn--sm",
          onClick: (event) => openScoreImport(container, assessment, subject, maxScore, event.currentTarget),
        }, [icon("content_paste", "text-xs"), "Import Scores"]),
        el("button", {
          type: "button",
          class: "btn btn--primary btn--sm",
          onClick: (e) => saveAllDirty(profile, e.currentTarget),
        }, [icon("save", "text-xs"), "Save All Now"]),
      ] : []),
    ]),
  ]);
  rosterCard.append(header);

  // Active Disclaimer / Warning Callout Banner
  const disclaimerBanner = el("div", {
    style: "padding:10px 16px; font-size:var(--fs-xs); display:flex; align-items:center; gap:8px; border-bottom:1px solid var(--color-line);",
    class: locked ? "callout--danger" : "callout--info",
  }, [
    icon(locked ? "lock" : "info", locked ? "text-red" : "text-primary"),
    el("span", {}, locked
      ? "Notice: This assessment is LOCKED. All scores are frozen for report card generation and cannot be modified without administrator reopen."
      : `Instructions: Enter scores between 0 and ${maxScore}. The table auto-saves pending changes every 7 seconds. Click 'Save All Now' anytime to save immediately.`),
  ]);
  rosterCard.append(disclaimerBanner);

  if (!locked) {
    const keyboardHint = el("div", { class: "marks-keyboard-hint", style: "margin-bottom:var(--sp-3);" }, [
      icon("keyboard", "text-primary text-xs"),
      el("span", {}, "Quick Entry: Use "),
      el("kbd", { class: "marks-keyboard-key" }, "Enter"),
      el("span", {}, " or "),
      el("kbd", { class: "marks-keyboard-key" }, "↓"),
      el("span", {}, " / "),
      el("kbd", { class: "marks-keyboard-key" }, "↑"),
      el("span", {}, " to seamlessly jump between students without lifting your hands from the numpad."),
    ]);
    rosterCard.append(keyboardHint);
  }

  // Live CBC Grade Distribution & Statistics Card
  const distCard = buildDistributionCard(maxScore, isDirect);
  rosterCard.append(distCard);

  if (!roster.length) {
    rosterCard.append(el("div", { class: "empty-state", style: "padding:var(--sp-6);" }, [
      icon("groups", "empty-state__icon"),
      el("h4", { style: "color:var(--color-primary-900);" }, "No active students enrolled in this class"),
      el("p", { class: "text-muted text-sm" }, "Check student enrollments under Students to register learners for this class."),
    ]));
    container.append(rosterCard);
    return;
  }

  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive" });
  const table = el("table", { class: "marks-table" }, [
    el("thead", {}, el("tr", {}, [
      el("th", { style: "width:130px;" }, "Adm No."),
      el("th", { style: "min-width:200px;" }, "Student Name"),
      el("th", { class: "col-num", style: "width:160px;" }, `Score (Max ${maxScore})`),
      el("th", { class: "col-num", style: "width:100px;" }, isDirect ? "Added" : "Score %"),
      el("th", { class: "col-center", style: "width:100px;" }, "CBC Level"),
      el("th", { class: "col-center", style: "width:120px;" }, "Save Status"),
    ])),
  ]);

  const formatHint = (score) => (isDirect ? `+${Number(score).toFixed(1)}` : `${((Number(score) / maxScore) * 100).toFixed(1)}%`);
  const tbody = el("tbody", {});

  let enteredCount = 0;
  let scoreSum = 0;
  let topScore = 0;

  for (let i = 0; i < roster.length; i++) {
    const student = roster[i];
    const existing = marksByStudent[student.id];
    if (existing?.score != null && existing?.score !== "") {
      enteredCount++;
      const num = Number(existing.score);
      if (!Number.isNaN(num)) {
        scoreSum += num;
        if (num > topScore) topScore = num;
      }
    }

    const input = el("input", {
      type: "number",
      min: "0",
      max: String(maxScore),
      step: "0.5",
      "data-student-id": student.id,
      "data-row-index": String(i),
      value: existing?.score ?? "",
      class: "marks-score-input",
      placeholder: "—",
      ...(locked ? { disabled: "true" } : {}),
    });

    const pctCell = el(
      "span",
      {
        style: "font-family:var(--font-mono, monospace); font-weight:600; color:var(--color-primary-900);",
        id: `pct-${student.id}`,
      },
      existing != null && existing?.score !== "" ? formatHint(existing.score) : "—"
    );

    const initialLvl = existing?.score != null && existing?.score !== ""
      ? getCbcLevel(existing.score, maxScore)
      : null;

    const levelCell = el(
      "span",
      {
        class: `badge ${initialLvl ? initialLvl.badgeClass : "badge--muted"}`,
        id: `level-${student.id}`,
        style: "font-size:11px; font-weight:700; min-width:32px; text-align:center;",
      },
      initialLvl ? initialLvl.level : "—"
    );

    const statusCell = el(
      "span",
      {
        class: `badge badge--${existing ? "success" : "muted"}`,
        id: `status-${student.id}`,
        style: "font-size:11px; font-weight:600;",
      },
      existing?.queued ? "On device" : existing ? "Saved" : "Not entered"
    );

    input.addEventListener("input", (event) => {
      const rawVal = input.value.trim();
      const n = Number(rawVal);

      // Over-max validation check & disclaimer
      if (rawVal !== "" && !Number.isNaN(n) && (n > maxScore || n < 0)) {
        input.classList.add("marks-score-input--invalid");
        statusCell.className = "badge badge--danger";
        statusCell.textContent = n > maxScore ? `Exceeds ${maxScore}` : "Below 0";
        pctCell.textContent = "Invalid";
        levelCell.className = "badge badge--danger";
        levelCell.textContent = "Invalid";
        if (!event.detail?.deferDistribution) updateDistributionUI(rosterCard, maxScore, isDirect);
        return;
      }

      input.classList.remove("marks-score-input--invalid");
      dirty.add(student.id);
      setDirty(true, `Marks Entry (${dirty.size} unsaved student score${dirty.size === 1 ? "" : "s"})`);
      pendingValues[student.id] = rawVal;
      statusCell.className = "badge badge--gold";
      statusCell.textContent = "Unsaved";
      pctCell.textContent = rawVal !== "" && !Number.isNaN(n) ? formatHint(n) : "—";

      const lvl = rawVal !== "" && !Number.isNaN(n) ? getCbcLevel(n, maxScore) : null;
      if (lvl) {
        levelCell.className = `badge ${lvl.badgeClass}`;
        levelCell.textContent = lvl.level;
      } else {
        levelCell.className = "badge badge--muted";
        levelCell.textContent = "—";
      }
      if (!event.detail?.deferDistribution) updateDistributionUI(rosterCard, maxScore, isDirect);
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === "ArrowDown") {
        e.preventDefault();
        const nextInput = tbody.querySelector(`input[data-row-index="${i + 1}"]`);
        if (nextInput) {
          nextInput.focus();
          nextInput.select();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        const prevInput = tbody.querySelector(`input[data-row-index="${i - 1}"]`);
        if (prevInput) {
          prevInput.focus();
          prevInput.select();
        }
      }
    });

    const row = el("tr", { "data-student-row": student.id }, [
      el("td", { "data-label": "Adm No." }, [
        el("span", {
          style: "font-family:var(--font-mono, monospace); font-weight:600; font-size:var(--fs-xs); color:var(--color-ink-soft); background:var(--color-cream-dim); padding:2px 8px; border-radius:var(--radius-sm);",
        }, student.admissionNumber || "—"),
      ]),
      el("td", { "data-label": "Student Name" }, [
        el("strong", { style: "color:var(--color-primary-900);" }, student.fullName),
      ]),
      el("td", { class: "col-num", "data-label": `Score / ${maxScore}` }, [
        el("div", { class: "marks-score-input-wrap", style: "justify-content:flex-end;" }, [
          input,
          el("span", { class: "text-muted text-xs", style: "font-family:var(--font-mono, monospace);" }, `/${maxScore}`),
        ]),
      ]),
      el("td", { class: "col-num", "data-label": isDirect ? "Added" : "%" }, pctCell),
      el("td", { class: "col-center", "data-label": "CBC Level" }, levelCell),
      el("td", { class: "col-center", "data-label": "Status" }, statusCell),
    ]);

    input.addEventListener("focus", () => {
      input.select();
      tbody.querySelectorAll("tr.marks-row--active").forEach((r) => r.classList.remove("marks-row--active"));
      row.classList.add("marks-row--active");
    });
    input.addEventListener("blur", () => {
      row.classList.remove("marks-row--active");
    });

    tbody.append(row);
  }

  table.append(tbody);
  tableWrap.append(table);
  rosterCard.append(tableWrap);

  // Statistics Footer Bar
  const classAvgPct = enteredCount > 0 ? ((scoreSum / (enteredCount * maxScore)) * 100).toFixed(1) : "0.0";
  const summaryBar = el("div", { class: "marks-roster-summary-bar" }, [
    el("div", {}, [
      el("strong", { style: "color:var(--color-primary-900);", id: "summary-recorded" }, `Recorded: ${enteredCount} of ${roster.length} students`),
      el("span", { class: "text-muted text-xs", style: "margin-left:8px;" }, `(${roster.length ? Math.round((enteredCount / roster.length) * 100) : 0}% complete)`),
    ]),
    el("div", { style: "display:flex; gap:16px;" }, [
      el("span", {}, [
        el("span", { class: "text-muted" }, "Class Average: "),
        el("strong", { style: "color:var(--color-primary-900); font-family:var(--font-mono, monospace);", id: "summary-avg" }, `${classAvgPct}%`),
      ]),
      el("span", {}, [
        el("span", { class: "text-muted" }, "Highest Score: "),
        el("strong", { style: "color:#059669; font-family:var(--font-mono, monospace);", id: "summary-high" }, `${topScore} / ${maxScore}`),
      ]),
    ]),
  ]);
  rosterCard.append(summaryBar);

  updateDistributionUI(rosterCard, maxScore, isDirect);
  container.append(rosterCard);
}

// -------------------------------------------------------------- Auto-save --

function startAutoSaveLoop() {
  if (typeof window !== "undefined" && window.__eeskiaEmergencyLockdown) return;
  if (autoSaveTimer) return;
  autoSaveTimer = setInterval(() => {
    if (!marksSaveInFlight) flushDirtyMarks().catch(() => {});
  }, AUTO_SAVE_INTERVAL_MS);
}

if (typeof window !== "undefined") {
  window.addEventListener("shell-closed", () => {
    marksRequest++;
    clearInterval(autoSaveTimer);
    autoSaveTimer = null;
    currentProfile = null;
    dirty.clear();
    marksByStudent = {};
    pendingValues = {};
    roster = [];
    loadedSelection = { classKey: "", subjectCode: "", assessmentId: "" };
  });
  window.addEventListener("classwork-synced", () => {
    import("../js/services/offline-store.js").then(({ draftFor }) => {
      const { assessmentId, subjectCode } = loadedSelection;
      if (draftFor(`marks:${currentProfile?.schoolId}:${assessmentId}:${subjectCode}`)) return;
      for (const [id, mark] of Object.entries(marksByStudent)) {
        if (!mark.queued || dirty.has(id)) continue;
        mark.queued = false;
        markBadge(id, "badge--success", "Saved");
      }
    });
  });
  window.addEventListener("eeskia-platform-lockdown", () => {
    if (autoSaveTimer) {
      clearInterval(autoSaveTimer);
      autoSaveTimer = null;
    }
  });
  window.addEventListener("eeskia-platform-restored", () => {
    startAutoSaveLoop();
  });
}

async function flushDirtyMarks() {
  while (marksSaveInFlight) await marksSaveInFlight;
  marksSaveInFlight = savePendingMarks();
  try {
    return await marksSaveInFlight;
  } finally {
    marksSaveInFlight = null;
  }
}

async function savePendingMarks() {
  if (typeof window !== "undefined" && window.__eeskiaEmergencyLockdown) return;
  if (!dirty.size || !currentProfile) return;
  const sheet = loadedSelection;
  const savedMarks = marksByStudent;
  const { classKey, subjectCode, assessmentId } = sheet;
  if (!classKey || !subjectCode || !assessmentId) return;

  const assessment = allAssessments.find((a) => a.id === assessmentId);
  if (assessment?.status === "locked") return;

  const [grade, stream] = classKey.split("|");
  const maxScore = getAssessmentMaxScore(assessment, subjectCode);
  const ids = Array.from(dirty).filter((id) => pendingValues[id] !== undefined);
  if (!ids.length) return;

  // Verify none exceed max score before bulk saving
  const validIds = [];
  for (const id of ids) {
    const val = Number(pendingValues[id]);
    if (!Number.isNaN(val) && (val > maxScore || val < 0)) {
      markBadge(id, "badge--danger", val > maxScore ? `Exceeds ${maxScore}` : "Below 0");
    } else {
      validIds.push(id);
      markBadge(id, "badge--muted", "Saving…");
    }
  }
  if (!validIds.length) return;

  try {
    const entries = validIds.map((studentId) => ({ studentId, grade, stream, score: pendingValues[studentId] }));
    const results = await bulkUpsertMarks(currentProfile.uid, assessmentId, subjectCode, entries);
    const failedIds = new Set((results.failed || []).map((f) => f.studentId));
    for (const { studentId: id, score } of entries) {
      if (!failedIds.has(id)) savedMarks[id] = { ...savedMarks[id], score: Number(score), queued: !!results.queued };
      // A newer edit or a different sheet may be active when this write finishes.
      if (loadedSelection !== sheet || pendingValues[id] !== score) continue;
      if (failedIds.has(id)) {
        markBadge(id, "badge--danger", "Retry pending");
        continue;
      }
      dirty.delete(id);
      delete pendingValues[id];
      markBadge(id, results.queued ? "badge--warning" : "badge--success", results.queued ? "On device" : "Saved");
    }
    if (loadedSelection === sheet) {
      setDirty(dirty.size > 0, `Marks Entry (${dirty.size} unsaved student score${dirty.size === 1 ? "" : "s"})`);
    }
    autoSaveToastShown = false;
    return results;
  } catch (err) {
    if (loadedSelection !== sheet) return;
    for (const id of validIds) {
      if (dirty.has(id)) markBadge(id, "badge--danger", "Retry pending");
    }
    if (!autoSaveToastShown) {
      autoSaveToastShown = true;
      toast(err.message || "Could not save some scores — will retry automatically.", "error");
    }
  }
}

function markBadge(studentId, className, text) {
  const badge = document.getElementById(`status-${studentId}`);
  if (!badge) return;
  badge.className = `badge ${className}`;
  badge.textContent = text;
}

async function saveAllDirty(profile, button) {
  if (!dirty.size) return toast(Object.values(marksByStudent).some(row => row.queued)
    ? "Scores are on this device. Check the sync indicator for pending edits." : "All scores are already saved.", "info");
  const restore = button ? busyButton(button, "Saving…") : () => {};
  const before = dirty.size;
  try {
    const result = await flushDirtyMarks();
    if (result?.queued) return toast(result.queued + " score(s) saved on this device. Waiting for cloud confirmation.", "info");
    const saved = before - dirty.size;
    toast(
      saved === before
        ? `Saved ${saved} score(s) successfully.`
        : `Saved ${saved} of ${before} score(s) — remaining will retry automatically.`,
      saved === before ? "success" : "error"
    );
  } finally {
    restore();
  }
}

// -------------------------------------------------------------- Import Scores --

function openScoreImport(container, assessment, subject, maxScore, trigger) {
  const sheet = loadedSelection;
  const request = marksRequest;
  const savedMarks = marksByStudent;
  const inputs = new Map(Array.from(container.querySelectorAll("input[data-student-id]"), (input) =>
    [input.dataset.studentId, input]
  ));
  const classLabel = classOptions().find(({ value }) => value === sheet.classKey)?.label;
  const assessmentPeriod = [assessment?.term, assessment?.academicYear].filter(Boolean).join(" ");
  const assessmentLabel = assessmentPeriod ? `${assessment.name} (${assessmentPeriod})` : assessment?.name;

  openMarksImport({
    classLabel,
    subjectLabel: subject?.name || sheet.subjectCode,
    assessmentLabel,
    maxScore,
    students: roster,
    getCurrentScore: (studentId) => inputs.get(studentId)?.value || String(savedMarks[studentId]?.score ?? ""),
    async applyScores(entries) {
      if (request !== marksRequest || sheet !== loadedSelection || activeTab !== "entry" || !trigger.isConnected ||
          entries.some(({ studentId }) => !container.contains(inputs.get(studentId)))) {
        throw new Error("The marks sheet has changed. Reopen Import Scores on the sheet you want to update.");
      }
      if (window.__eeskiaEmergencyLockdown || assessment?.status === "locked") {
        throw new Error("Marks entry is locked. Try again when editing is available.");
      }
      for (const { studentId, score } of entries) {
        const input = inputs.get(studentId);
        input.value = String(score);
        input.dispatchEvent(new CustomEvent("input", { detail: { deferDistribution: true } }));
      }
      updateDistributionUI(container, maxScore, assessment?.contributionMode === "direct");
      await flushDirtyMarks();
      return entries.filter(({ studentId, score }) => savedMarks[studentId]?.score === score).length;
    },
    trigger,
  });
}

async function toggleLock(profile, assessment, container) {
  const next = assessment.status === "locked" ? "open" : "locked";
  try {
    await setAssessmentStatus(profile.uid, assessment.id, next);
    assessment.status = next;
    toast(`${assessment.name} ${next === "locked" ? "locked successfully" : "reopened for editing"}.`, "success");
    allAssessments = await listAssessments();
    renderRoster(container, profile);
  } catch (err) {
    toast(err.message || "Could not update status.", "error");
  }
}

// ============================================================= Marks Review ==

/**
 * Renders the Marks Review panel — a read-only cross-subject matrix showing
 * raw marks for every student × every learning area under a selected grade
 * and assessment. Flags missing marks with a visual indicator so teachers
 * and administrators can quickly spot gaps before grading.
 */
function renderReviewPanel(container, profile, params = {}) {
  container.innerHTML = "";

  // Picker row for the review panel — needs grade and assessment only
  const pickerCard = el("div", { class: "card module-picker" });
  const row = el("div", { class: "filter-grid" });

  const classChoices = classOptions();
  const linkedGrade = params.grade ?? params.class;
  const linkedAssessment = params.assessment ?? params.assessmentId;
  const reviewClassSelect = el("select", { id: "review-class" }, [
    el("option", { value: "" }, "Select class / grade"),
    ...classChoices.map((o) => el("option", { value: o.value }, o.label)),
  ]);
  reviewClassSelect.value = workspaceCohort(classChoices.map(({ value }) => value), linkedGrade, params.stream);

  const reviewAssessmentSelect = el("select", { id: "review-assessment" }, [
    el("option", { value: "" }, "Select assessment"),
  ]);

  function refreshReviewAssessments(requested) {
    const grade = reviewClassSelect.value.split("|")[0] || "";
    reviewAssessmentSelect.innerHTML = "";
    reviewAssessmentSelect.append(el("option", { value: "" }, "Select assessment"));
    const relevant = allAssessments.filter((a) => assessmentAppliesToGrade(a, grade, subjectsForClass(reviewClassSelect.value)));
    for (const a of relevant) {
      reviewAssessmentSelect.append(
        el("option", { value: a.id },
          `${a.name} (${a.term || "N/A"} ${a.academicYear || ""})${a.status === "locked" ? " [Locked]" : ""}`)
      );
    }
    reviewAssessmentSelect.value = workspaceOption(relevant.map(({ id }) => id), grade ? requested : requested ?? "");
  }
  refreshReviewAssessments(linkedAssessment);

  row.append(
    el("div", { class: "field" }, [
      el("label", { for: "review-class" }, "Class & Stream"),
      reviewClassSelect,
    ]),
    el("div", { class: "field" }, [
      el("label", { for: "review-assessment" }, "Assessment"),
      reviewAssessmentSelect,
    ])
  );
  pickerCard.append(row);
  container.append(pickerCard);

  const reviewBody = el("div", { id: "review-body-mount" });
  container.append(reviewBody);

  function renderUnselectedReview() {
    reviewBody.replaceChildren(workspaceResults("Marks Review", reviewClassSelect.value
      ? "Select an assessment to review marks across subjects."
      : "Select a class to review its marks.", { symbol: "fact_check" }));
  }

  let reviewRequest = 0;

  async function loadReview() {
    const request = ++reviewRequest;
    const classKey = reviewClassSelect.value;
    const assessmentId = reviewAssessmentSelect.value;
    if (!classKey || !assessmentId) {
      renderUnselectedReview();
      return;
    }

    const [grade, stream] = classKey.split("|");
    reviewBody.innerHTML = "";
    reviewBody.append(el("div", { class: "skeleton-rows", style: "padding:var(--sp-4);" }, [
      skeleton("", "95%"), skeleton("", "95%"), skeleton("", "95%"), skeleton("", "80%"),
    ]));

    try {
      const [students, marks] = await Promise.all([
        listStudents(),
        listMarksByAssessment(assessmentId, true),
      ]);
      if (request !== reviewRequest) return;
      const assessment = allAssessments.find((a) => a.id === assessmentId);
      const rosterStudents = students
        .filter((s) => s.grade === grade && (s.stream || "") === stream && s.status === "active")
        .sort((a, b) => (a.fullName || "").localeCompare(b.fullName || ""));

      // Determine which subjects this assessment applies to
      const applicableSubjects = assessmentSubjectsForGrades(subjectsForClass(classKey), [grade], assessment?.subjects || []);

      // Build marks index: studentId -> subjectCode -> mark
      const marksMap = {};
      for (const m of marks) {
        if (!marksMap[m.studentId]) marksMap[m.studentId] = {};
        marksMap[m.studentId][m.subjectCode] = m;
      }

      renderReviewMatrix(reviewBody, rosterStudents, applicableSubjects, marksMap, assessment, classKey);
    } catch (err) {
      if (request !== reviewRequest) return;
      reviewBody.innerHTML = "";
      if (offlineMode() && err.code === "unavailable") {
        reviewBody.append(workspaceResults("Review not saved", "Open this assessment in Review while connected to save the full grade."));
        return;
      }
      reviewBody.append(el("div", { class: "card" }, [
        el("div", { class: "empty-state" }, [
          icon("wifi_off"),
          el("h3", {}, "Could not load data"),
          el("p", { class: "text-muted text-sm" }, err.message || "Please check your internet connection and try again."),
        ]),
      ]));
    }
  }

  reviewClassSelect.addEventListener("change", () => {
    refreshReviewAssessments();
    loadReview();
  });
  reviewAssessmentSelect.addEventListener("change", loadReview);
  loadReview();
}

/**
 * Switches from the Marks Review tab directly into the Marks Entry tab,
 * pre-populating the class, subject, and assessment filters, and optionally
 * scrolling to and focusing a specific student's score input.
 */
async function switchToEntryTab({ classKey, subjectCode, assessmentId, studentId = "" }) {
  if (!subjectsForClass(classKey).some(({ code }) => code === subjectCode)) {
    const subj = allSubjects.find((s) => s.code === subjectCode);
    toast(`You are not assigned to teach ${subj?.name || subjectCode}. Contact your school administrator.`, "warning");
    return;
  }

  activeTab = "entry";
  rememberWorkspaceSelection(currentProfile, "marks", { tab: activeTab });
  if (tabElements.entryTab) tabElements.entryTab.classList.add("profile-tab--active");
  if (tabElements.reviewTab) tabElements.reviewTab.classList.remove("profile-tab--active");
  tabElements.entryTab?.setAttribute("aria-pressed", "true");
  tabElements.reviewTab?.setAttribute("aria-pressed", "false");
  if (tabElements.entryPanel) tabElements.entryPanel.style.display = "";
  if (tabElements.reviewPanel) tabElements.reviewPanel.style.display = "none";

  selection.classKey = classKey;
  selection.subjectCode = subjectCode;
  selection.assessmentId = assessmentId;

  if (tabElements.bodyMount && tabElements.pickerCard && currentProfile) {
    await renderPicker(tabElements.pickerCard, currentProfile, tabElements.bodyMount);
    if (studentId) {
      setTimeout(() => {
        const input = tabElements.bodyMount.querySelector(`input[data-student-id="${studentId}"]`);
        if (input) {
          input.scrollIntoView({ behavior: "smooth", block: "center" });
          input.focus();
          input.select();
          const tr = input.closest("tr");
          if (tr) {
            tr.classList.add("row-highlight");
            setTimeout(() => tr.classList.remove("row-highlight"), 2500);
          }
        }
      }, 150);
    }
  }
}

/**
 * Opens a focused Quick Edit modal to enter or update a single student's mark
 * directly from the Review matrix, without losing the matrix view.
 */
function openQuickEditModal({ student, subject, assessment, classKey, currentScore, onSaved }) {
  const [grade, stream] = classKey.split("|");
  const maxScore = getAssessmentMaxScore(assessment, subject.code);
  const locked = assessment?.status === "locked";
  const isDirect = (assessment?.contributionMode || "weighted") === "direct";

  if (allowedSubjectCodes && !allowedSubjectCodes.has(subject.code)) {
    toast(`You are not assigned to teach ${subject.name} (${subject.code}). Contact your administrator.`, "warning");
    return;
  }

  const form = el("form", { style: "display:flex; flex-direction:column; gap:16px;" });

  form.append(
    el("div", {
      style: "background:var(--color-cream-dim, #f8fafc); border:1px solid var(--color-line); border-radius:var(--radius-md); padding:12px 14px; font-size:var(--fs-xs); line-height:1.6;",
    }, [
      el("div", { style: "font-size:var(--fs-sm); font-weight:700; color:var(--color-primary-900); margin-bottom:4px; display:flex; align-items:center; gap:6px;" }, [
        icon("person", "text-xs"),
        student.fullName,
        el("span", { style: "font-family:var(--font-mono); font-size:var(--fs-xs); font-weight:normal; color:var(--color-ink-soft);" }, `(${student.admissionNumber || "No Adm"})`),
      ]),
      el("div", { style: "display:flex; gap:12px; flex-wrap:wrap; color:var(--color-ink-soft);" }, [
        el("span", {}, [el("strong", {}, "Subject: "), `${subject.name} (${subject.code})`]),
        el("span", {}, [el("strong", {}, "Class: "), `${grade} ${stream || ""}`]),
        el("span", {}, [el("strong", {}, "Assessment: "), `${assessment?.name || ""}`]),
        el("span", {}, [el("strong", {}, "Max Score: "), `${maxScore}`]),
      ]),
    ])
  );

  if (locked) {
    form.append(
      el("div", { class: "callout callout--danger", style: "padding:10px 12px; font-size:var(--fs-xs);" }, [
        icon("lock", "text-red"),
        el("span", {}, "Notice: This assessment is locked. Marks are frozen for report cards and cannot be modified until an admin reopens the assessment."),
      ])
    );
  }

  const scoreInput = el("input", {
    type: "number",
    min: "0",
    max: String(maxScore),
    step: "0.5",
    value: currentScore != null ? String(currentScore) : "",
    placeholder: `Enter 0 - ${maxScore}`,
    style: "font-size:var(--fs-lg); font-family:var(--font-mono); font-weight:700; padding:10px 12px; width:100%; text-align:center; border:2px solid var(--color-line); border-radius:var(--radius-md);",
    ...(locked ? { disabled: "true" } : {}),
  });

  const previewBadge = el("span", {
    class: `badge badge--${currentScore != null ? "success" : "muted"}`,
    style: "font-size:12px; font-weight:600; padding:4px 10px;",
  }, currentScore != null ? (isDirect ? `+${Number(currentScore).toFixed(1)}` : `${((Number(currentScore) / maxScore) * 100).toFixed(1)}%`) : "Not entered");

  scoreInput.addEventListener("input", () => {
    const raw = scoreInput.value.trim();
    if (raw === "") {
      previewBadge.className = "badge badge--muted";
      previewBadge.textContent = "Not entered";
      scoreInput.classList.remove("marks-score-input--invalid");
      return;
    }
    const n = Number(raw);
    if (Number.isNaN(n) || n < 0 || n > maxScore) {
      scoreInput.classList.add("marks-score-input--invalid");
      previewBadge.className = "badge badge--danger";
      previewBadge.textContent = n > maxScore ? `Exceeds ${maxScore}` : "Below 0";
    } else {
      scoreInput.classList.remove("marks-score-input--invalid");
      previewBadge.className = "badge badge--success";
      previewBadge.textContent = isDirect ? `+${n.toFixed(1)}` : `${((n / maxScore) * 100).toFixed(1)}%`;
    }
  });

  form.append(
    el("div", { class: "field", style: "margin:0;" }, [
      el("div", { style: "display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;" }, [
        el("label", { style: "font-weight:600; font-size:var(--fs-sm); margin:0;" }, `Raw Score (Max ${maxScore})`),
        previewBadge,
      ]),
      scoreInput,
    ])
  );

  const saveBtn = el("button", {
    type: "submit",
    class: "btn btn--primary btn--block",
    ...(locked ? { disabled: "true" } : {}),
  }, [icon("save", "text-xs"), "Save Mark"]);

  const switchTabBtn = el("button", {
    type: "button",
    class: "btn btn--ghost btn--block",
    style: "font-size:var(--fs-xs); display:flex; align-items:center; justify-content:center; gap:6px; margin-top:4px;",
  }, [icon("open_in_new", "text-xs"), `Open in Marks Entry Tab (${subject.code})`]);

  form.append(saveBtn, switchTabBtn);

  const close = openModal(`Edit Mark: ${student.fullName}`, form);

  setTimeout(() => {
    if (!locked) {
      scoreInput.focus();
      scoreInput.select();
    }
  }, 120);

  switchTabBtn.addEventListener("click", () => {
    close();
    switchToEntryTab({ classKey, subjectCode: subject.code, assessmentId: assessment.id, studentId: student.id });
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (locked) return;
    const raw = scoreInput.value.trim();
    if (raw === "") {
      toast("Please enter a numeric score.", "error");
      return;
    }
    const n = Number(raw);
    if (Number.isNaN(n) || n < 0 || n > maxScore) {
      toast(`Score must be between 0 and ${maxScore}.`, "error");
      return;
    }

    const restore = busyButton(saveBtn, "Saving…");
    try {
      const result = await upsertMark(currentProfile.uid, {
        assessmentId: assessment.id,
        subjectCode: subject.code,
        studentId: student.id,
        grade,
        stream,
        score: n,
      });
      if (result?.queued) toast("Saved on this device. Waiting for cloud confirmation.", "info");
      else toast(`Mark saved for ${student.fullName}: ${n}/${maxScore}`, "success");
      close();
      if (typeof onSaved === "function") {
        onSaved(n);
      }
    } catch (err) {
      toast(err.message || "Failed to save mark.", "error");
    } finally {
      restore();
    }
  });
}

/**
 * Renders the review matrix table — rows = students, columns = learning areas
 * (subjects). Cells show the raw score or a "missing" flag.
 * Clicking any cell opens a quick edit modal or allows jumping straight into Marks Entry.
 */
function renderReviewMatrix(container, students, subjects, marksMap, assessment, classKey) {
  container.innerHTML = "";

  const reviewCard = el("div", { class: "marks-roster-card" });

  // Header
  const header = el("div", { class: "marks-roster-header" }, [
    el("div", {}, [
      el("div", { style: "display:flex; align-items:center; gap:8px; flex-wrap:wrap;" }, [
        icon("fact_check", "text-gold"),
        el("h3", { style: "margin:0; font-family:var(--font-display); color:var(--color-primary-900);" }, `Marks Review: ${assessment?.name || ""}`),
        el("span", { class: `badge badge--${assessment?.status === "locked" ? "danger" : "success"}`, style: "font-weight:700; font-size:11px;" },
          assessment?.status === "locked" ? "Locked" : "Open"),
      ]),
      el("p", { class: "text-muted text-xs", style: "margin:4px 0 0 0;" }, [
        `${students.length} student(s) · ${subjects.length} learning area(s) · Click any cell to edit or jump to entry tab`,
      ]),
    ]),
  ]);
  reviewCard.append(header);

  if (!students.length) {
    reviewCard.append(el("div", { class: "empty-state", style: "padding:var(--sp-6);" }, [
      icon("groups", "empty-state__icon"),
      el("h4", { style: "color:var(--color-primary-900);" }, "No active students in this class"),
      el("p", { class: "text-muted text-sm" }, "Enrol students under the Students module first."),
    ]));
    container.append(reviewCard);
    return;
  }

  if (!subjects.length) {
    reviewCard.append(el("div", { class: "empty-state", style: "padding:var(--sp-6);" }, [
      icon("menu_book", "empty-state__icon"),
      el("h4", { style: "color:var(--color-primary-900);" }, "No learning areas configured for this assessment"),
      el("p", { class: "text-muted text-sm" }, "Configure subjects under Academics, or update the assessment's subject scope."),
    ]));
    container.append(reviewCard);
    return;
  }

  // Summary stats
  let totalCells = students.length * subjects.length;
  let filledCells = 0;
  let missingCells = 0;

  for (const st of students) {
    for (const subj of subjects) {
      const mark = marksMap[st.id]?.[subj.code];
      if (mark && mark.score != null && mark.score !== "") {
        filledCells++;
      } else {
        missingCells++;
      }
    }
  }

  const completionPct = totalCells > 0 ? Math.round((filledCells / totalCells) * 100) : 0;

  // Status banner
  const statusBanner = el("div", {
    style: "padding:10px 16px; font-size:var(--fs-xs); display:flex; align-items:center; gap:12px; border-bottom:1px solid var(--color-line); flex-wrap:wrap;",
    class: missingCells > 0 ? "callout--warning" : "callout--info",
  }, [
    icon(missingCells > 0 ? "warning" : "check_circle", missingCells > 0 ? "text-amber" : "text-green"),
    el("div", { style: "display:flex; flex-direction:column; gap:2px;" }, [
      el("span", { style: "font-weight:600;" }, missingCells > 0
        ? `${missingCells} missing mark(s) detected across ${subjects.length} learning area(s). Review flagged cells below.`
        : `All marks recorded — ${filledCells} of ${totalCells} cells complete.`),
      el("span", { class: "text-muted", style: "font-size:11px;" },
        "Click any cell to quickly enter or edit that mark, or click the edit icon on any subject header to open it in Marks Entry."),
    ]),
    el("span", { style: "margin-left:auto; font-weight:700; color:var(--color-primary-900); font-size:var(--fs-sm);" }, `${completionPct}% Complete`),
  ]);
  reviewCard.append(statusBanner);

  // Scrollable table wrapper
  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive", style: "overflow-x:auto;" });
  const table = el("table", { class: "marks-table marks-review-table" });

  // Build thead — #, Adm No., Student Name, then one col per subject
  const headRow = el("tr", {}, [
    el("th", { style: "width:44px; text-align:center;" }, "#"),
    el("th", { style: "width:110px;" }, "Adm No."),
    el("th", { style: "min-width:180px;" }, "Student Name"),
    ...subjects.map((subj) => {
      const maxScore = getAssessmentMaxScore(assessment, subj.code);
      const editBtn = el("button", {
        type: "button",
        class: "marks-review-subj-btn",
        title: `Open all ${subj.name} (${subj.code}) marks in Marks Entry tab`,
        onClick: (e) => {
          e.stopPropagation();
          switchToEntryTab({ classKey, subjectCode: subj.code, assessmentId: assessment.id });
        },
      }, [
        icon("edit_note", "text-xs"),
      ]);

      const th = el("th", {
        class: "col-num marks-review-subj-th",
        style: "min-width:88px; text-align:center; font-size:11px; line-height:1.3; padding:8px 6px;",
        title: `Click to enter/edit all ${subj.name} (${subj.code}) marks in Marks Entry tab`,
      }, [
        el("div", { style: "display:flex; align-items:center; justify-content:center; gap:5px;" }, [
          el("span", { style: "font-weight:700; color:#ffffff; letter-spacing:0.04em;" }, subj.code),
          editBtn,
        ]),
        el("div", { style: "font-weight:500; color:rgba(255, 255, 255, 0.7); font-size:10px; margin-top:2px;" }, `/${maxScore}`),
      ]);
      th.addEventListener("click", () => {
        switchToEntryTab({ classKey, subjectCode: subj.code, assessmentId: assessment.id });
      });
      return th;
    }),
    el("th", { class: "col-center", style: "width:80px;" }, "Status"),
  ]);
  table.append(el("thead", {}, headRow));

  const tbody = el("tbody", {});

  for (let i = 0; i < students.length; i++) {
    const student = students[i];
    let studentMissing = 0;
    let studentTotal = 0;

    const cells = [
      el("td", { style: "text-align:center; color:var(--color-ink-soft); font-size:var(--fs-xs);" }, String(i + 1)),
      el("td", { "data-label": "Adm No." }, [
        el("span", {
          style: "font-family:var(--font-mono, monospace); font-weight:600; font-size:var(--fs-xs); color:var(--color-ink-soft); background:var(--color-cream-dim); padding:2px 8px; border-radius:var(--radius-sm);",
        }, student.admissionNumber || "—"),
      ]),
      el("td", { "data-label": "Student Name" }, [
        el("strong", { style: "color:var(--color-primary-900);" }, student.fullName),
      ]),
    ];

    for (const subj of subjects) {
      const mark = marksMap[student.id]?.[subj.code];
      const hasScore = mark && mark.score != null && mark.score !== "";
      const maxScore = getAssessmentMaxScore(assessment, subj.code);

      if (hasScore) {
        const score = Number(mark.score);
        const pct = maxScore > 0 ? (score / maxScore) * 100 : 0;
        // Color code: red if below 30%, amber if 30-49%, green if 50%+
        const colorClass = pct < 30 ? "color:var(--color-red);" : (pct < 50 ? "color:#B45309;" : "color:var(--color-green);");
        const cell = el("td", {
          class: "col-num marks-review-cell",
          "data-label": subj.code,
          style: "text-align:center;",
          title: `${student.fullName} — ${subj.name}: ${score}/${maxScore} (Click to edit)`,
        }, [
          el("span", {
            style: `font-family:var(--font-mono, monospace); font-weight:600; font-size:var(--fs-sm); ${colorClass}`,
          }, String(score)),
        ]);
        cell.addEventListener("click", () => {
          openQuickEditModal({
            student,
            subject: subj,
            assessment,
            classKey,
            currentScore: score,
            onSaved: (newScore) => {
              marksMap[student.id][subj.code] = { studentId: student.id, subjectCode: subj.code, score: newScore, maxScore };
              renderReviewMatrix(container, students, subjects, marksMap, assessment, classKey);
            },
          });
        });
        cells.push(cell);
        studentTotal += score;
      } else {
        studentMissing++;
        const cell = el("td", {
          class: "col-num marks-review-missing marks-review-cell",
          "data-label": subj.code,
          style: "text-align:center;",
          title: `Missing: ${subj.name} mark not entered for ${student.fullName} (Click to enter)`,
        }, [
          el("span", { class: "marks-missing-flag" }, [
            icon("report", "text-xs"),
          ]),
        ]);
        cell.addEventListener("click", () => {
          openQuickEditModal({
            student,
            subject: subj,
            assessment,
            classKey,
            currentScore: null,
            onSaved: (newScore) => {
              marksMap[student.id] = marksMap[student.id] || {};
              marksMap[student.id][subj.code] = { studentId: student.id, subjectCode: subj.code, score: newScore, maxScore };
              renderReviewMatrix(container, students, subjects, marksMap, assessment, classKey);
            },
          });
        });
        cells.push(cell);
      }
    }

    // Status cell
    const statusBadge = studentMissing > 0
      ? el("span", { class: "badge badge--danger", style: "font-size:11px; font-weight:600;" }, `${studentMissing} missing`)
      : el("span", { class: "badge badge--success", style: "font-size:11px; font-weight:600;" }, "Complete");
    cells.push(el("td", { class: "col-center", "data-label": "Status" }, statusBadge));

    tbody.append(el("tr", { class: studentMissing > 0 ? "marks-review-row--incomplete" : "" }, cells));
  }

  table.append(tbody);

  // Footer summary row per subject
  const footRow = el("tr", { class: "marks-review-footer" }, [
    el("td", { colspan: "3", style: "font-weight:700; color:var(--color-primary-900); font-size:var(--fs-xs);" }, "Completion per Subject"),
    ...subjects.map((subj) => {
      let entered = 0;
      for (const st of students) {
        const mark = marksMap[st.id]?.[subj.code];
        if (mark && mark.score != null && mark.score !== "") entered++;
      }
      const pct = students.length > 0 ? Math.round((entered / students.length) * 100) : 0;
      const color = pct === 100 ? "var(--color-green)" : (pct >= 50 ? "#B45309" : "var(--color-red)");
      return el("td", {
        class: "col-num",
        style: `text-align:center; font-size:11px; font-weight:700; color:${color};`,
      }, `${entered}/${students.length}`);
    }),
    el("td", { class: "col-center", style: "font-weight:700; font-size:11px; color:var(--color-primary-900);" }, `${completionPct}%`),
  ]);
  const tfoot = el("tfoot", {}, footRow);
  table.append(tfoot);

  tableWrap.append(table);
  reviewCard.append(tableWrap);

  // Summary bar
  const summaryBar = el("div", { class: "marks-roster-summary-bar" }, [
    el("div", {}, [
      el("strong", { style: "color:var(--color-primary-900);" }, `${filledCells} of ${totalCells} marks entered`),
      el("span", { class: "text-muted text-xs", style: "margin-left:8px;" }, `(${completionPct}% complete)`),
    ]),
    el("div", { style: "display:flex; gap:16px;" }, [
      el("span", {}, [
        el("span", { class: "text-muted" }, "Missing: "),
        el("strong", { style: `font-family:var(--font-mono, monospace); color:${missingCells > 0 ? "var(--color-red)" : "var(--color-green)"};` }, String(missingCells)),
      ]),
      el("span", {}, [
        el("span", { class: "text-muted" }, "Students: "),
        el("strong", { style: "color:var(--color-primary-900); font-family:var(--font-mono, monospace);" }, String(students.length)),
      ]),
      el("span", {}, [
        el("span", { class: "text-muted" }, "Subjects: "),
        el("strong", { style: "color:var(--color-primary-900); font-family:var(--font-mono, monospace);" }, String(subjects.length)),
      ]),
    ]),
  ]);
  reviewCard.append(summaryBar);

  container.append(reviewCard);
}

export function init() {}
