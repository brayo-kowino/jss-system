import { loadStudentPhoto } from "../js/services/student-photo.js";
import { listClasses } from "../js/services/academic.service.js";
import { getSchoolSettings } from "../js/services/settings.service.js";
import {
  listResultsByPeriod,
  listResultsForStudent,
  listReportHistories,
  summarizeSavedModes,
  updateResultRemarks,
  reportModeLabel,
  positionScopeLabel,
} from "../js/services/grading.service.js";
import { downloadElementAsPdf, downloadPdfsAsZip } from "../js/services/pdf.util.js";
import { savedModesPanel } from "../js/components/saved-modes-panel.js";
import { el, icon, toast, skeleton, spinner, busyButton } from "../js/utils.js";
import { getCurrentSchool } from "../js/services/auth.service.js";
import { isStarterPlan } from "../js/services/subscription.service.js";
import { getTeacherByUserId, getTeacherByEmail, listTeachers } from "../js/services/teacher.service.js";
import { getSmartTeacherRemark, getSmartPrincipalRemark } from "../js/services/smart-remarks.util.js";
import { reportCalendar } from "../js/services/report-context.js";
import { workspaceOption, workspacePeriod } from "../js/services/workspace-selection.js";
import { workspaceResults } from "../js/components/workspace-results.js";

const CAN_EDIT_TEACHER_REMARK = ["admin", "academic_master", "class_teacher"];
const CAN_EDIT_PRINCIPAL_REMARK = ["admin", "principal", "deputy_principal"];
const NO_PORTAL_YET = ["parent", "student"];

let classes = [];
let settings = null;
let allTeachers = [];
let selection = { grade: "", stream: "", academicYear: "", term: "" };
let activeMode = null; // which saved report mode is currently being viewed
let studentSearchQuery = "";
let selectedStreamFilter = "All";
let reportsRequest = 0;

function getTeacherInitials(subjectCode, grade, stream) {
  if (!allTeachers || !allTeachers.length) return "—";
  let teacher = allTeachers.find((t) => {
    return (t.teachingAssignments || []).some(a => 
      a.subjectCode === subjectCode && a.grade === grade && (!a.stream || !stream || a.stream === stream)
    );
  });
  if (!teacher) {
    teacher = allTeachers.find((t) => (t.teachingAssignments || []).some(a => a.subjectCode === subjectCode));
  }  

  if (!teacher || !teacher.fullName) return "—";
  
  // Remove common titles (Mr, Mrs, Miss, Ms, Dr, Prof, Tr) from the beginning of the name
  let cleanName = teacher.fullName.trim().replace(/^(mr|mrs|ms|miss|dr|prof|tr|teacher|madam|sir)\b\.?\s+/i, "");

  const initials = cleanName
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + ".")
    .join("");
  return initials || "—";
}

function getClassTeacherName(grade, stream) {
  if (!allTeachers || !allTeachers.length) return "";
  const target1 = stream ? `${grade}| ${stream}` : `${grade}|`;
  let teacher = allTeachers.find((t) => t.homeroom === target1);
  if (!teacher && stream) {
    teacher = allTeachers.find((t) => t.homeroom === `${grade}|`);
  }
  if (!teacher || !teacher.fullName) return "";
  
  // Clean up title for a cleaner signature line
  let cleanName = teacher.fullName.trim().replace(/^(mr|mrs|ms|miss|dr|prof|tr|teacher|madam|sir)\b\.?\s+/i, "");
  
  // Title case it nicely
  return cleanName.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}

function formatSubjectRemark(rawRemark, gradeKey) {
  const g = (gradeKey || "").trim().toUpperCase();
  if (g.startsWith("EE1") || g === "EE") return "Excellent";
  if (g.startsWith("EE2")) return "Very Good";
  if (g.startsWith("ME1") || g === "ME") return "Good";
  if (g.startsWith("ME2")) return "Fair";
  if (g.startsWith("AE1") || g === "AE") return "Average";
  if (g.startsWith("AE2")) return "Weak";
  if (g.startsWith("BE1") || g === "BE") return "Poor";
  if (g.startsWith("BE2")) return "Poor";

  if (rawRemark) {
    const r = rawRemark.toLowerCase();
    if (r.includes("exceed")) return "Excellent";
    if (r.includes("meet")) return "Good";
    if (r.includes("approach")) return "Average";
    if (r.includes("below")) return "Poor";
    if (rawRemark.length <= 10) return rawRemark;
  }
  return rawRemark || "—";
}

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

export { buildReportsMascotSvg } from "../js/components/mascot.js";

export async function render({ profile, params = {} }) {
  reportsRequest++;
  if (profile.role === "subject_teacher" || NO_PORTAL_YET.includes(profile.role)) {
    return el("div", { class: "empty-state", style: "padding:var(--sp-8) var(--sp-4);" }, [
      icon("lock", "empty-state__icon", "style: font-size:48px; color:var(--color-ink-soft);"),
      el("h2", { style: "color:var(--color-primary-900); margin:8px 0 4px;" }, "Access Restricted"),
      el("p", { class: "text-muted", style: "max-width:440px; margin:0 auto;" }, "Report cards are managed by Class Teachers and School Administrators."),
    ]);
  }

  let schoolTeachers = [];
  [classes, settings, schoolTeachers] = await Promise.all([
    listClasses(),
    getSchoolSettings(),
    listTeachers().catch(() => []),
  ]);
  allTeachers = schoolTeachers || [];

  if (profile.role === "class_teacher") {
    let teacher = null;
    try {
      teacher = await getTeacherByUserId(profile.uid);
    } catch (err) {}
    if (!teacher && profile.email) {
      try {
        teacher = await getTeacherByEmail(profile.email);
      } catch (err) {}
    }
    const assignments = teacher?.teachingAssignments || [];
    const managedGrades = new Set();
      if (profile.role === 'class_teacher' && teacher?.homeroom) {
        managedGrades.add(teacher.homeroom.split('|')[0]);
      } else {
        assignments.forEach(a => managedGrades.add(a.grade));
      }
    classes = classes
      .filter((c) => managedGrades.has(c.grade))
      .map((c) => {
        const streamList = assignments
          .filter((a) => a.grade === c.grade && a.stream)
          .map((a) => a.stream);
        if (streamList.length > 0) {
          return { ...c, streams: (c.streams || []).filter((s) => streamList.includes(s)) };
        }
        return c;
      });
  }

  const linkedGrade = params.grade ?? params.class;
  const { academicYear, term, terms } = workspacePeriod(settings, params);
  const grade = workspaceOption(gradeOptions(), linkedGrade);
  const stream = workspaceOption(["", ...streamOptions(grade)], params.stream);
  selection = { grade: params.stream && !stream ? "" : grade, stream, academicYear, term };
  activeMode = params.reportMode || null;

  const wrap = el("div", { class: "reports-view-wrap" });

  // Configuration & Filter Card
  const pickerCard = el("div", { class: "card module-picker" });
  wrap.append(pickerCard);
  const bodyMount = el("div", { id: "reports-body-mount" });
  wrap.append(bodyMount);

  renderPicker(pickerCard, bodyMount, profile, terms);
  loadList(bodyMount, profile);
  return wrap;
}

function gradeOptions() {
  return classes.map((c) => c.grade);
}
function streamOptions(grade) {
  return classes.find((c) => c.grade === grade)?.streams || [];
}

function renderPicker(container, bodyMount, profile, terms) {
  container.innerHTML = "";
  const row = el("div", { class: "filter-grid" });

  const gradeSelect = el("select", {}, [
    el("option", { value: "" }, "Select grade"),
    ...gradeOptions().map((g) => el("option", { value: g, ...(g === selection.grade ? { selected: "true" } : {}) }, g)),
  ]);
  const streamSelect = el("select", {}, [el("option", { value: "" }, "All streams")]);
  const yearInput = el("input", { type: "text", value: selection.academicYear, placeholder: "2026" });
  const termSelect = el("select", {}, [
    el("option", { value: "" }, "Select term"),
    ...terms.map((t) => el("option", { value: t, ...(t === selection.term ? { selected: "true" } : {}) }, t)),
  ]);

  function refreshStreams() {
    streamSelect.innerHTML = "";
    streamSelect.append(el("option", { value: "" }, "All streams"));
    for (const s of streamOptions(gradeSelect.value)) {
      streamSelect.append(el("option", { value: s, ...(s === selection.stream ? { selected: "true" } : {}) }, s));
    }
  }
  refreshStreams();

  function updateSelection() {
    selection = { grade: gradeSelect.value, stream: streamSelect.value, academicYear: yearInput.value.trim(), term: termSelect.value };
    loadList(bodyMount, profile);
  }
  gradeSelect.addEventListener("change", () => { selection.stream = ""; refreshStreams(); updateSelection(); });
  for (const control of [streamSelect, yearInput, termSelect]) control.addEventListener("change", updateSelection);

  row.append(
    el("div", { class: "field" }, [el("label", { style: "display:flex; align-items:center; gap:4px;" }, [icon("school", "text-xs"), "Grade"]), gradeSelect]),
    el("div", { class: "field" }, [el("label", { style: "display:flex; align-items:center; gap:4px;" }, [icon("meeting_room", "text-xs"), "Stream"]), streamSelect]),
    el("div", { class: "field" }, [el("label", { style: "display:flex; align-items:center; gap:4px;" }, [icon("calendar_today", "text-xs"), "Academic Year"]), yearInput]),
    el("div", { class: "field" }, [el("label", { style: "display:flex; align-items:center; gap:4px;" }, [icon("date_range", "text-xs"), "Term"]), termSelect])
  );
  container.append(row);

  container.append(
    el("div", { class: "module-actions module-picker__footer" }, [
      el("button", {
        type: "button",
        class: "btn btn--primary btn--sm",
        onClick: () => loadList(bodyMount, profile, { scroll: true })
      }, [
        icon("description", "text-xs"),
        "Load Report Cards"
      ]),
    ])
  );
  container.append(el("details", { class: "module-help" }, [
    el("summary", {}, "Report Card Guide"),
    el("ul", {}, [
      el("li", {}, ["Report cards use saved rankings. If marks or weights changed, recompute and save in ", el("a", { href: "#/grading" }, "Grading & Positions"), "."]),
      el("li", {}, "All streams shows cohort positions. Selecting a stream shows positions within that stream."),
      el("li", {}, "Keep this tab active while Download All (ZIP) generates the PDFs."),
      el("li", {}, "Open a student’s report card to enter remarks. Saved remarks also appear on printed cards and PDFs."),
    ]),
  ]));
}

function renderArrearsNotice(amountOwed) {
  const formattedAmount = amountOwed ? `KES ${amountOwed.toLocaleString()}` : "Contact Support";
  
  return el("div", { 
    class: "card", 
    style: "max-width: 540px; margin: 40px auto; padding: 48px 32px; text-align: center; border: 1px solid var(--color-danger-200); border-radius: 16px; box-shadow: 0 12px 32px rgba(239, 68, 68, 0.05); background: var(--color-surface);" 
  }, [
    
    // Icon Container
    el("div", { 
      style: "width: 72px; height: 72px; margin: 0 auto 24px; background: rgba(239,68,68,0.1); border-radius: 50%; display: flex; align-items: center; justify-content: center; color: var(--color-danger-600);" 
    }, [
      icon("lock_clock", "", "style: font-size: 36px;")
    ]),

    // Heading
    el("h2", { 
      style: "color: var(--color-ink-hard); margin: 0 0 12px; font-size: 1.5rem; font-weight: 700; font-family: system-ui, -apple-system, sans-serif; letter-spacing: -0.02em;" 
    }, "Report Generation Temporarily Disabled for Your School"),

    // Amount Pill
    ...(amountOwed ? [
      el("div", { 
        style: "display: inline-flex; align-items: center; gap: 6px; background: var(--color-danger-50); color: var(--color-danger-700); padding: 6px 16px; border-radius: 100px; font-weight: 600; font-size: 0.95rem; margin-bottom: 24px; border: 1px solid var(--color-danger-200);" 
      }, [
        icon("payments", "", "style: font-size: 18px;"),
        `Balance Due: ${formattedAmount}`
      ])
    ] : []),

    // Description text
    el("p", { 
      style: "color: var(--color-ink-soft); font-size: 1.05rem; line-height: 1.6; margin: 0 auto 12px; font-family: system-ui, -apple-system, sans-serif;" 
    }, "Your marks and assessments are securely saved. However, computing results and exporting reports requires an active subscription."),
    
    el("p", { 
      style: "color: var(--color-ink-soft); font-size: 0.95rem; line-height: 1.6; margin: 0 auto 32px; max-width: 400px; font-family: system-ui, -apple-system, sans-serif;" 
    }, "Please settle the outstanding balance to immediately restore these features."),

    // Support Box
    el("div", { 
      style: "background: var(--color-surface-soft); padding: 16px 20px; border-radius: 12px; display: flex; align-items: center; justify-content: space-between; text-align: left; border: 1px solid var(--color-surface-hover);" 
    }, [
      el("div", {}, [
        el("h4", { 
          style: "margin: 0 0 4px; font-size: 0.9rem; color: var(--color-ink-hard); font-weight: 600; font-family: system-ui, -apple-system, sans-serif;" 
        }, "Ready to unlock?"),
        el("p", { 
          style: "margin: 0; font-size: 0.85rem; color: var(--color-ink-soft); font-family: system-ui, -apple-system, sans-serif;" 
        }, "Contact billing to restore access.")
      ]),
      el("a", { 
        href: "mailto:iskify360.tech@gmail.com", 
        class: "btn btn--sm",
        style: "background: var(--color-surface-soft, var(--color-cream-dim)); border: 1px solid var(--color-surface-hover); color: var(--color-ink-hard); text-decoration: none; font-weight: 600;" 
      }, [
        icon("mail", "", "style: font-size: 16px;"), "Email Us"
      ])
    ])
  ]);
}


async function loadList(bodyMount, profile, { scroll = false, preserveFilters = false } = {}) {
  const request = ++reportsRequest;
  const context = { ...selection };
  if (!context.grade || !context.academicYear || !context.term) {
    bodyMount.replaceChildren(workspaceResults("Report Cards", !classes.length ? "No grades are available for your account."
      : !context.grade ? "Select a grade to view its saved report cards."
      : "Choose the academic year and term for the report cards.", { symbol: "description" }));
    return;
  }
    const school = getCurrentSchool();
    if (school && school.canComputeOrGenerate === false) {
      bodyMount.innerHTML = "";
      const notice = renderArrearsNotice(school.amountOwed);
      bodyMount.append(notice);
      if (scroll) notice.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
  if (!preserveFilters) {
    studentSearchQuery = "";
    selectedStreamFilter = selection.stream || "All";
  }
  bodyMount.innerHTML = "";
  bodyMount.append(el("p", { class: "module-field-note", role: "status" }, "Checking reports for saved mark changes…"), el("div", { class: "skeleton-rows" }, [
    skeleton("", "90%"), skeleton("", "90%"), skeleton("", "90%"), skeleton("", "60%"),
  ]));
  try {
    const results = await listResultsByPeriod({ ...context, stream: "", syncMarks: true });
    if (request !== reportsRequest) return;
    const savedModes = summarizeSavedModes(results);
    if (!savedModes.length) {
      const params = new URLSearchParams({ grade: context.grade, academicYear: context.academicYear, term: context.term });
      bodyMount.replaceChildren(workspaceResults("Report Cards",
        `No report cards saved for ${context.grade} · ${context.term} ${context.academicYear}. Save the results in Grading & Positions first.`,
        { symbol: "description", action: el("a", { class: "btn btn--outline btn--sm", href: `#/grading?${params}` }, "Open Grading") }));
      return;
    }
    // Keep whichever mode is already selected if it's still valid (e.g.
    // returning here after viewing a card); otherwise default to Average
    // (the closest thing to a "final" report), falling back to whichever
    // mode was most recently saved.
    if (!activeMode || !savedModes.some((m) => m.reportMode === activeMode)) {
      activeMode = savedModes.find((m) => m.reportMode === "average")?.reportMode
        || [...savedModes].sort((a, b) => (b.latestComputedAt || 0) - (a.latestComputedAt || 0))[0].reportMode;
    }
    renderPeriodBody(bodyMount, profile, savedModes, results);
  } catch (err) {
    if (request !== reportsRequest) return;
    bodyMount.innerHTML = "";
    bodyMount.append(el("div", { class: "card" }, [
      el("div", { class: "empty-state" }, [
        icon("wifi_off"),
        el("h3", {}, "Could not verify report marks"),
        el("p", { class: "text-muted" }, err.message || "Please check your internet connection and try again."),
        el("button", { type: "button", class: "btn btn--outline btn--sm", onClick: () => loadList(bodyMount, profile) }, "Retry"),
      ])
    ]));
  }
}

// Renders the "saved so far" chip row for this grade/stream/year/term
// plus the student list for whichever mode is currently active, so
// clicking a different saved mode swaps the list in place without
// re-picking grade/stream/year/term.
function renderPeriodBody(bodyMount, profile, savedModes, results) {
  bodyMount.innerHTML = "";
  bodyMount.append(savedModesPanel(savedModes, {
    activeMode,
    onSelect: (mode) => { activeMode = mode; renderPeriodBody(bodyMount, profile, savedModes, results); },
  }));
  const listMount = el("div", { style: "margin-top:16px;" });
  bodyMount.append(listMount);
  const matched = results.filter((row) => (row.reportMode || "average") === activeMode
    && (!selection.stream || (row.stream || "") === selection.stream));
  if (selection.stream) matched.sort((a, b) => (a.classPosition ?? 999) - (b.classPosition ?? 999));
  renderList(listMount, matched, profile, bodyMount);
}

function renderList(container, results, profile, bodyMount) {
  container.innerHTML = "";

  // Executive Header Card
  const header = el("div", {
    class: "card",
    style: "margin-bottom:var(--sp-4); display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;"
  }, [
    el("div", {}, [
      el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
        icon("description", "text-primary"),
        el("h3", { style: "margin:0; font-family:var(--font-display); color:var(--color-primary-900);" }, [
          `${selection.grade}${selection.stream ? " " + selection.stream : ""}: ${selection.term} ${selection.academicYear}`,
        ]),
        el("span", { class: `badge ${activeMode === "average" ? "badge--success" : "badge--gold"}` }, reportModeLabel(activeMode)),
      ]),
      el("p", { class: "text-muted text-xs", style: "margin:4px 0 0 0;" }, `${results.length} saved report card(s) · Marks checked before export`),
    ]),
  ]);

    if (results.length) {
      const actionsWrap = el("div", { style: "display: flex; gap: 8px;" });

      const bulkBtn = el("button", {
        type: "button",
        class: "btn btn--primary btn--sm hide-on-mobile"
      }, [
        icon("folder_zip", "text-xs"),
        "Download All (ZIP)"
      ]);
      bulkBtn.addEventListener("click", () => handleBulkDownload(bulkBtn, results, profile));
      actionsWrap.append(bulkBtn);

      header.append(actionsWrap);
    }
  container.append(header);

  // Table Card with Toolbar
  const resultsCard = el("div", { class: "reports-results-card table-wrap table-wrap--responsive" });

  // Stream options for quick filtering (if "All streams" selected in top picker)
  const isAllStreams = !selection.stream;
  const streamsSet = new Set(results.map((r) => r.stream).filter(Boolean));
  const streamOptionsList = ["All", ...Array.from(streamsSet)];

  const searchInput = el("input", {
    type: "search",
    class: "subjects-search-input",
    placeholder: "Filter by student name or admission number...",
    value: studentSearchQuery,
    style: "max-width:320px;",
  });

  const streamFilterButtons = el("div", { style: "display:flex; gap:6px; flex-wrap:wrap; align-items:center;" });
  function renderStreamPills() {
    streamFilterButtons.innerHTML = "";
    if (isAllStreams && streamOptionsList.length > 2) {
      streamOptionsList.forEach((stream) => {
        const btn = el("button", {
          type: "button",
          class: `subjects-dept-btn ${selectedStreamFilter === stream ? "subjects-dept-btn--active" : ""}`,
          onClick: () => {
            selectedStreamFilter = stream;
            renderStreamPills();
            renderFilteredRoster(tableBody);
          },
        }, stream === "All" ? "All Streams" : stream);
        streamFilterButtons.append(btn);
      });
    }
  }
  renderStreamPills();

  const toolbar = el("div", { class: "reports-toolbar" }, [
    el("div", { class: "subjects-search-wrap" }, [
      icon("search"),
      searchInput,
    ]),
    streamFilterButtons,
  ]);
  resultsCard.append(toolbar);

  const table = el("table", { class: "reports-table" }, [
    el("thead", {}, el("tr", {}, [
      el("th", { style: "width:90px;" }, "Pos"),
      el("th", { style: "width:130px;" }, "Adm No."),
      el("th", { style: "min-width:180px;" }, "Student Name"),
      el("th", { class: "col-num", style: "width:110px;" }, "Mean"),
      el("th", { class: "col-center", style: "width:120px;" }, "Grade"),
      el("th", { class: "col-right", style: "width:160px;" }, "Action"),
    ])),
  ]);

  const tableBody = el("tbody", {});
  const isStreamView = Boolean(selection.stream);

  function renderFilteredRoster(targetTbody) {
    targetTbody.innerHTML = "";

    const sorted = [...results].sort((a, b) => {
      const posA = isStreamView ? a.classPosition : a.overallPosition;
      const posB = isStreamView ? b.classPosition : b.overallPosition;
      if (posA == null) return 1;
      if (posB == null) return -1;
      return posA - posB;
    });

    const filtered = sorted.filter((r) => {
      const query = (studentSearchQuery || "").toLowerCase();
      const matchesSearch = !query ||
        (r.fullName || "").toLowerCase().includes(query) ||
        (r.admissionNumber || "").toLowerCase().includes(query);
      const matchesStream = !isAllStreams || selectedStreamFilter === "All" || r.stream === selectedStreamFilter;
      return matchesSearch && matchesStream;
    });

    if (!filtered.length) {
      targetTbody.append(el("tr", {}, [
        el("td", { colspan: "6", style: "text-align:center; padding:var(--sp-5); color:var(--color-ink-soft);" }, "No report cards match the current search or stream filter."),
      ]));
      return;
    }

    for (const r of filtered) {
      const pos = isStreamView ? r.classPosition : r.overallPosition;
      const size = isStreamView ? r.streamClassSize : r.classSize;
      const isTop3 = pos && pos <= 3;

      targetTbody.append(el("tr", {}, [
        el("td", { "data-label": "Pos" }, [
          el("span", { class: `reports-pos-badge ${isTop3 ? "reports-pos-badge--top" : ""}` }, [
            isTop3 ? icon("emoji_events", "text-gold", "style: font-size:13px;") : null,
            pos ? `${pos}/${size}` : "N/A",
          ].filter(Boolean)),
        ]),
        el("td", { "data-label": "Adm No." }, [
          el("span", {
            style: "font-family:var(--font-mono, monospace); font-weight:600; font-size:11px; background:var(--color-cream-dim, #f8fafc); padding:2px 7px; border-radius:4px; border:1px solid var(--color-line);",
          }, r.admissionNumber || "N/A"),
        ]),
        el("td", { "data-label": "Name" }, [
          el("span", { style: "font-weight:600; color:var(--color-ink);" }, r.fullName || "Unnamed Learner"),
          (!isStreamView && r.stream) ? el("span", { class: "badge badge--outline", style: "margin-left:6px; font-size:10px;" }, r.stream) : null,
        ].filter(Boolean)),
        el("td", { class: "col-num", "data-label": "Mean" }, [
          el("span", { style: "font-weight:600; font-variant-numeric:tabular-nums;" }, `${r.meanMarks?.toFixed(2) ?? "N/A"}%`),
        ]),
        el("td", { class: "col-center", "data-label": "Grade" }, [
          el("span", { class: "badge badge--gold" }, r.meanGrade || "N/A"),
        ]),
        el("td", { class: "col-right", "data-label": "Action" }, [
          el("div", { style: "display:inline-flex; justify-content:flex-end;" }, [
            el("button", {
              type: "button",
              class: "btn btn--ghost btn--sm",
              onClick: () => openCard(bodyMount, r, profile),
            }, [
              icon("visibility", "text-xs"),
              "View Report Card",
            ]),
          ]),
        ]),
      ]));
    }
  }

  searchInput.addEventListener("input", (e) => {
    studentSearchQuery = e.target.value.trim();
    renderFilteredRoster(tableBody);
  });

  renderFilteredRoster(tableBody);
  table.append(tableBody);
  resultsCard.append(table);
  container.append(resultsCard);
}

// Builds every report card for this list off-screen (one at a time - see
// downloadPdfsAsZip for why) and bundles them into a single .zip. Reuses
// the exact same buildCard() the single "View Report Card" flow uses, so
// a bulk card looks identical to one downloaded individually - just the
// history reads are grouped across the selected learners.
async function handleBulkDownload(button, rows, profile) {
  if (!rows.length || button.disabled) return;
  const context = { ...selection, reportMode: activeMode };
  const restore = busyButton(button, "Checking marks…");
  const progress = button.lastChild;
  const offscreen = el("div", { style: "position:fixed; left:-10000px; top:0; width:900px;" });
  document.body.appendChild(offscreen);
  try {
    const results = await listResultsByPeriod({ ...context, syncMarks: true });
    if (!button.isConnected) return;
    if (!results.length) throw new Error("No saved report cards are available for this selection.");
    const prefetched = await listReportHistories(results.map(row => row.studentId));

    const items = results.map((r, i) => ({
      filename: `${(r.fullName || "student").replace(/\s+/g, "_")}_${r.admissionNumber || r.studentId}.pdf`,
      build: async () => {
        const history = prefetched[i];
        const priorHistory = history
          .filter((h) => !(h.academicYear === r.academicYear && h.term === r.term))
          .filter((h) => (h.reportMode || "average") === (r.reportMode || "average"))
          .sort((a, b) => (b.academicYear + b.term).localeCompare(a.academicYear + a.term))
          .slice(0, 4);
        const card = await buildCard(r, priorHistory, profile);
        offscreen.appendChild(card);
        return card;
      },
    }));
    await downloadPdfsAsZip(
      items,
      `ReportCards_${context.grade}${context.stream ? "_" + context.stream : ""}_${context.term}_${context.academicYear}.zip`,
      { onProgress: (done, total) => { progress.textContent = ` Preparing ${done}/${total}…`; } }
    );
    toast(`Downloaded ${results.length} report card(s).`, "success");
  } catch (err) {
    toast(err.message || "Could not generate the ZIP.", "error");
  } finally {
    offscreen.remove();
    restore();
  }
}

async function openCard(bodyMount, result, profile) {
  const cardMount = el("div", { class: "single-card-view" });
  bodyMount.replaceChildren(cardMount);

  let card;
  const wrapper = el("div", { class: "report-card-wrapper", style: "width: 100%; overflow-x: auto; overflow-y: hidden; display: flex; justify-content: center;" });
  const goBack = () => {
    window.removeEventListener("resize", applyScale);
    cardMount.remove();
    loadList(bodyMount, profile, { preserveFilters: true });
  };
  const refreshCard = async () => {
    const { grade, academicYear, term, studentId } = result;
    const mode = result.reportMode || "average";
    const rows = await listResultsByPeriod({ grade, academicYear, term, reportMode: mode, syncMarks: true });
    const latest = rows.find(row => row.studentId === studentId);
    if (!latest) throw new Error("This learner's saved report is no longer available.");
    const history = await listResultsForStudent(studentId, { fresh: true });
    // Compare with other terms in the same report mode.
    const priorHistory = history
      .filter((h) => !(h.academicYear === academicYear && h.term === term))
      .filter((h) => (h.reportMode || "average") === mode)
      .sort((a, b) => (b.academicYear + b.term).localeCompare(a.academicYear + a.term))
      .slice(0, 4);
    const nextCard = await buildCard(latest, priorHistory, profile);
    if (!cardMount.isConnected) throw new Error("Reopen the report before exporting.");
    const oldRemarks = card?.querySelectorAll("textarea");
    nextCard.querySelectorAll("textarea").forEach((field, i) => {
      const previous = oldRemarks?.[i];
      if (previous && previous.value !== previous.defaultValue) field.value = previous.value;
    });
    result = latest;
    card = nextCard;
    wrapper.replaceChildren(card);
    if (wrapper.isConnected) applyScale();
    return { result, card };
  };

  const applyScale = () => {
    if (!wrapper.isConnected) {
      window.removeEventListener("resize", applyScale);
      return;
    }
    const width = wrapper.clientWidth;
    if (width > 0 && width < 840) {
      card.style.zoom = width / 840;
    } else {
      card.style.zoom = 1;
    }
  };
  
  cardMount.append(el("div", { class: "spinner-overlay", role: "status" }, [spinner("lg", "dark"), "Checking report marks…"]));
  try {
    await refreshCard();
    cardMount.replaceChildren(buildActionBar(profile, () => ({ result, card }), refreshCard, goBack), wrapper);
    window.addEventListener("resize", applyScale);
    applyScale();
  } catch (error) {
    if (cardMount.isConnected) cardMount.replaceChildren(workspaceResults("Could not verify report marks", error.message, {
      action: el("button", { type: "button", class: "btn btn--outline btn--sm", onClick: goBack }, "Back to list"),
    }));
  }
}

function buildActionBar(profile, current, refreshCard, onBack) {
  const bar = el("div", { class: "no-print", style: "display:flex; justify-content:space-between; align-items:center; margin-bottom:16px; flex-wrap:wrap; gap:8px;" });
  const downloadStatus = el("p", { class: "report-card-download-status text-sm", role: "status" });
  
  bar.append(
    el("button", { class: "btn btn--ghost btn--sm", onClick: onBack }, [icon("arrow_back", "text-xs"), "Back to list"])
  );

  const actions = el("div", { style: "display:flex; gap:8px; align-items:center;" });
  let checking = false;
  const withVerifiedCard = async (event, exportCard) => {
    if (checking) return;
    checking = true;
    const button = event.currentTarget;
    const restore = busyButton(button, "Checking marks…");
    downloadStatus.textContent = "Checking report marks…";
    try {
      const refreshed = await refreshCard();
      downloadStatus.textContent = "Report marks checked.";
      restore();
      await exportCard(button, refreshed);
    } catch (error) {
      downloadStatus.textContent = error.message || "Could not verify report marks. Try again.";
    } finally {
      restore();
      checking = false;
    }
  };

  const canEditTeacher = CAN_EDIT_TEACHER_REMARK.includes(profile.role);
  const canEditPrincipal = CAN_EDIT_PRINCIPAL_REMARK.includes(profile.role);
  if (canEditTeacher || canEditPrincipal) {
    const autoBtn = el("button", { class: "btn btn--outline btn--sm" }, [icon("auto_awesome", "text-xs"), "Auto-Generate Remarks"]);
    autoBtn.addEventListener("click", () => {
      const { result, card } = current();
      const boxes = card.querySelectorAll(".report-card__remark-box");
      const teacher = boxes[0]?.querySelector("textarea");
      const principal = boxes[1]?.querySelector("textarea");
      const tRemark = getSmartTeacherRemark(result);
      const pRemark = getSmartPrincipalRemark(result);
      if (teacher && canEditTeacher) teacher.value = tRemark;
      if (principal && canEditPrincipal) principal.value = pRemark;
      toast("Performance remarks generated. Click 'Save Remarks' below to persist.", "success");
    });
    actions.append(autoBtn);
  }

  actions.append(
    el("button", { class: "btn btn--ghost btn--sm hide-on-mobile", onClick: (e) => withVerifiedCard(e, () => window.print()) }, [icon("print", "text-xs"), "Print"]),
    el("button", { class: "btn btn--primary btn--sm hide-on-mobile", onClick: (e) => withVerifiedCard(e, (button, { result, card }) => handleDownload(button, result, card, downloadStatus)) }, [icon("download", "text-xs"), "Download PDF"])
  );

  bar.append(actions, downloadStatus);
  return bar;
}

async function handleDownload(button, result, card, status) {
  if (button.disabled) return;
  const restore = busyButton(button, "Preparing PDF…");
  status.textContent = "";
  try {
    await downloadElementAsPdf(card, `${(result.fullName || "student").replace(/\s+/g, "_")}_${result.term}_${result.academicYear}.pdf`);
  } catch (err) {
    console.error("Report card PDF generation failed:", err);
    if (err?.code === "pdf-build-changed") {
      status.textContent = "Eeskia has been updated. Reload to use the new PDF tools, or use Print to save this report.";
    } else if (err?.code === "pdf-engine-load") {
      status.textContent = "Couldn’t load the PDF tools. Check your connection and click Download PDF again.";
    } else {
      status.textContent = "Couldn’t finish the PDF. Click Download PDF to retry, or use Print to save a copy.";
    }
  } finally {
    restore();
  }
}

async function buildCard(result, priorHistory, profile) {
  const card = el("div", { class: "report-card" });

  // Header: logo + school details + banner
  card.append(
    el("div", { class: "report-card__header" }, [
      settings.logoUrl
        ? el("img", { class: "report-card__logo", src: settings.logoUrl, crossorigin: "anonymous" })
        : el("img", { class: "report-card__logo", src: "/assets/logo.png", alt: "logo" }),
      el("div", {}, [
        el("h2", { class: "report-card__school-name" }, settings.schoolName || "School Name"),
        el("p", { class: "report-card__motto" }, settings.motto || ""),
      ]),
      el("p", { class: "report-card__address" }, [settings.address, settings.phone].filter(Boolean).join(" · ")),
    ])
  );
  card.append(el("div", { class: "report-card__banner" }, `${result.term} ${result.academicYear}: ${reportModeLabel(result.reportMode)}`));

  // Student identity row - a real table so labels/values line up in even
  // columns across the full width, the way a printed official record
  // would, rather than a loose two-column list.
  // Student photos are reserved for Growth/District plans - Starter schools
  // see a person-icon placeholder, which also avoids a Cloudinary network
  // fetch during PDF rendering.
  const starterPlan = isStarterPlan(getCurrentSchool());
  const photo = !starterPlan && result.photoUrl ? await loadStudentPhoto(result.photoUrl) : "";
  card.append(
    el("div", { class: "report-card__student" }, [
      starterPlan
        ? el("div", { class: "report-card__photo report-card__photo--placeholder" }, [el("span", { class: "material-symbols-rounded" }, "person")])
        : photo
          ? el("img", { class: "report-card__photo", src: photo })
          : el("div", { class: "report-card__photo" }),
      infoTable([
        ["Name", result.fullName, "Adm No", result.admissionNumber || "N/A"],
        ["Class", `${result.grade}${result.stream ? " " + result.stream : ""}`, "Gender", result.gender || "N/A"],
        ["Exam", reportModeLabel(result.reportMode), "Assessment No", result.kcpeNumber || "N/A"],
      ]),
    ])
  );

  // Summary stats - a real table (header row of labels, one row of
  // values) so it reads as part of the same tabular record as the rest
  // of the card, instead of a separate boxed stat grid.
  const isStreamView = Boolean(selection.stream);
  const cardPos = isStreamView ? result.classPosition : result.overallPosition;
  const cardSize = isStreamView ? result.streamClassSize : result.classSize;
  card.append(el("h4", { class: "report-card__section-title" }, "Performance Summary"));
  card.append(summaryTable([
    ["Total Marks", `${result.totalMarks.toFixed(1)}/${result.totalOutOf}`],
    ["Mean Marks", `${result.meanMarks.toFixed(2)}%`],
    ["Mean Grade", result.meanGrade ?? "N/A"],
    ["Total Pts", String(result.totalPoints)],
    [positionScopeLabel(isStreamView), `${cardPos}/${cardSize}`],
  ]));

  if (result.pathwayBreakdown?.length) {
    card.append(
      el("h4", { class: "report-card__section-title" }, "Pathway Performance"),
      el("div", { class: "report-card__pathways" }, result.pathwayBreakdown.map((p) =>
        el("div", { class: "report-card__pathway" }, [
          el("div", { class: "report-card__pathway-name" }, p.pathway),
          el("div", { class: "report-card__pathway-value" }, `${p.percentage.toFixed(1)}%`),
          el("div", { class: "text-sm text-muted" }, `${p.points} pts`),
        ])
      )),
    );
  }

  card.append(el("h4", { class: "report-card__section-title" }, "Subject Performance"));
  // Subject table - only show the Midt/End reference columns when the
  // report is an average of both; a Midterm-only or Endterm-only report
  // is a single exam's results, so a second reference column would just
  // repeat (or worse, imply an exam that isn't part of this report at all).
  const showBothColumns = (result.reportMode || "average") === "average";
  const tableWrap = el("div", { class: "table-wrap", style: "margin-bottom:16px;" });
  const table = el("table", { class: "report-card__subject-table" }, [
    el("thead", {}, el("tr", {}, [
      el("th", {}, "Subject"),
      ...(showBothColumns ? [el("th", {}, "Midt"), el("th", {}, "End")] : []),
      el("th", {}, "Score"), el("th", {}, "Grade"), el("th", {}, "Pts"), el("th", {}, "Rank"), el("th", {}, "Remarks"), el("th", { class: "col-center", title: "Subject Teacher" }, "Teacher"),
    ])),
  ]);
  const tbody = el("tbody", {});
  for (const s of [...result.subjects].sort((a, b) => a.name.localeCompare(b.name))) {
    const remark = formatSubjectRemark(s.remark, s.grade);
    const teacherInitials = getTeacherInitials(s.code, result.grade, result.stream);
    tbody.append(el("tr", {}, [
      el("td", {}, [s.name, s.incomplete ? el("span", { class: "badge badge--warning", style: "margin-left:2px;", title: `Only ${s.weightUsed}% of ${s.weightExpected}% assessment weight marked` }, "") : ""]),
      ...(showBothColumns ? [
        el("td", {}, s.midtScore == null ? el("span", { class: "text-muted" }, "") : s.midtScore.toFixed(1)),
        el("td", {}, s.endScore == null ? el("span", { class: "text-muted" }, "") : s.endScore.toFixed(1)),
      ] : []),
      el("td", {}, s.average.toFixed(1)),
      el("td", {}, s.grade),
      el("td", {}, String(s.points)),
      el("td", {}, isStreamView ? `${s.classPosition}/${cardSize}` : `${s.position}/${cardSize}`),
      el("td", {}, remark),
      el("td", { class: "col-center", style: "font-weight:600; font-size:11px;" }, teacherInitials),
    ]));
  }
  table.append(tbody);
  tableWrap.append(table);
  card.append(tableWrap);

  // Performance Chart
  card.append(el("h4", { class: "report-card__section-title" }, priorHistory.length ? "Performance Trend" : "Current Subject Performance Trend"));
  const chartWrap = el("div", { class: "report-card__chart" });

  if (priorHistory.length) {
    // Plot priorHistory + current result
    const historyPoints = priorHistory.map(h => ({
      label: `${h.term} '${String(h.academicYear).slice(-2)}`,
      value: h.meanMarks || 0
    })).concat([{
      label: "Current",
      value: result.meanMarks || 0,
      highlight: true
    }]);

    let prevValue = null;
    historyPoints.forEach(pt => {
      const barHeight = Math.max(0, Math.min(100, pt.value));
      const col = el("div", { class: "report-card__chart-col" });
      
      let gainNode = el("div", { class: "report-card__chart-gain" }, "");
      if (prevValue !== null) {
        const diff = pt.value - prevValue;
        const color = diff > 0 ? "var(--color-green)" : diff < 0 ? "var(--color-red)" : "var(--color-ink-soft)";
        const sign = diff > 0 ? "+" : "";
        gainNode = el("div", { class: "report-card__chart-gain", style: `color: ${color};` }, `${sign}${diff.toFixed(1)}`);
      }

      const valNode = el("div", { class: "report-card__chart-val" }, `${pt.value.toFixed(1)}%`);
      const barNode = el("div", { 
        class: "report-card__chart-bar",
        style: `height: ${barHeight}%; background: ${pt.highlight ? "var(--color-primary-600)" : "var(--color-primary-100)"};` 
      });
      const lblNode = el("div", { class: "report-card__chart-lbl" }, pt.label);
      
      col.append(gainNode, valNode, barNode, lblNode);
      chartWrap.append(col);
      prevValue = pt.value;
    });
  } else {
    // Plot current subjects
    const subjects = [...result.subjects].sort((a, b) => a.name.localeCompare(b.name));
    
    // Add Mean Score Benchmark Line
    const avgScore = result.meanMarks || 0;
    if (avgScore > 0) {
      chartWrap.style.position = "relative";
      const ghostCol = el("div", {
        style: "position: absolute; top: 16px; bottom: 0; left: 8px; right: 8px; display: flex; flex-direction: column; justify-content: flex-end; pointer-events: none; z-index: 0;"
      });
      const ghostGain = el("div", { class: "report-card__chart-gain" });
      const ghostVal = el("div", { class: "report-card__chart-val" });
      const ghostBarWrap = el("div", {
        style: `height: ${avgScore}%; width: 100%; border-top: 1.5px dashed var(--color-primary-600); position: relative;`
      }, [
        el("span", { style: "position: absolute; top: -14px; right: 0; font-size: 10px; font-weight: bold; color: var(--color-primary-600); background: var(--color-surface); padding: 0 4px; border-radius: 2px;" }, `MEAN: ${avgScore.toFixed(0)}`)
      ]);
      const ghostLbl = el("div", { class: "report-card__chart-lbl" });
      ghostCol.append(ghostGain, ghostVal, ghostBarWrap, ghostLbl);
      chartWrap.append(ghostCol);
    }

    subjects.forEach(sub => {
      const barHeight = Math.max(0, Math.min(100, sub.average));
      const col = el("div", { class: "report-card__chart-col", style: "z-index: 1;" });
      
      let gainNode = el("div", { class: "report-card__chart-gain" }, "");
      if (sub.midtScore != null && sub.endScore != null) {
        const diff = sub.endScore - sub.midtScore;
        const color = diff > 0 ? "var(--color-green)" : diff < 0 ? "var(--color-red)" : "var(--color-ink-soft)";
        const sign = diff > 0 ? "+" : "";
        gainNode = el("div", { class: "report-card__chart-gain", style: `color: ${color};` }, `${sign}${diff.toFixed(1)}`);
      }
      
      const valNode = el("div", { class: "report-card__chart-val" }, `${sub.average.toFixed(0)}`);
      const barNode = el("div", { 
        class: "report-card__chart-bar",
        style: `height: ${barHeight}%; background: var(--color-primary-600);` 
      });
      
      // Smart abbreviations to prevent CRE duplication
      let subName = sub.name.toUpperCase();
      let lblStr = subName;
      if (subName.includes("CREATIVE") || subName.includes("ART")) lblStr = "CRA";
      else if (subName.includes("CHRISTIAN") || subName === "CRE") lblStr = "CRE";
      else if (subName.includes("AGRICULTURE")) lblStr = "AGR";
      else if (subName.includes("ENGLISH")) lblStr = "ENG";
      else if (subName.includes("KISWAHILI")) lblStr = "KIS";
      else if (subName.includes("MATH")) lblStr = "MAT";
      else if (subName.includes("INTEGRATED") || subName.includes("SCIENCE")) lblStr = "SCI";
      else if (subName.includes("SOCIAL")) lblStr = "SOC";
      else if (subName.includes("PRE-TECHNICAL") || subName.includes("PRE TECH")) lblStr = "PRE";
      else if (subName.includes("COMPUTER")) lblStr = "COM";
      else if (subName.includes("HOME")) lblStr = "HOM";
      else if (subName.includes("PHYSICAL") || subName.includes("PHE")) lblStr = "PHE";
      else if (subName.includes("BUSINESS")) lblStr = "BUS";
      else if (subName.includes("LIFE")) lblStr = "LIF";
      else if (lblStr.length > 4) lblStr = lblStr.substring(0, 3);
      
      const lblNode = el("div", { class: "report-card__chart-lbl" }, lblStr);
      col.append(gainNode, valNode, barNode, lblNode);
      chartWrap.append(col);
    });
  }

  card.append(chartWrap);

  // Remarks
  const canEditTeacher = CAN_EDIT_TEACHER_REMARK.includes(profile.role);
  const canEditPrincipal = CAN_EDIT_PRINCIPAL_REMARK.includes(profile.role);
  const classTeacherName = getClassTeacherName(result.grade, result.stream);

  const defaultTeacherRemark = getSmartTeacherRemark(result);
  const defaultPrincipalRemark = getSmartPrincipalRemark(result);
  const effectiveTeacherRemark = result.teacherRemark || defaultTeacherRemark;
  const effectivePrincipalRemark = result.principalRemark || defaultPrincipalRemark;
  const calendar = reportCalendar(result, settings);

  const teacherBox = remarkBox("Class Teacher Remarks", effectiveTeacherRemark, canEditTeacher,
    { name: classTeacherName, title: "Class Teacher" }, { reportDate: calendar.signatureDate });
  const principalBox = remarkBox("Principal Remarks", effectivePrincipalRemark, canEditPrincipal, {
    name: settings.principalName,
    title: settings.principalTitle || "Principal",
  }, { isPrincipal: true, reportDate: calendar.signatureDate });
  card.append(el("div", { class: "report-card__remarks" }, [teacherBox.node, principalBox.node]));

  if (canEditTeacher || canEditPrincipal) {
    card.append(
      el("div", { class: "no-print", style: "text-align:right; margin-bottom:16px;" }, [
        el("button", {
          class: "btn btn--ghost btn--sm",
          onClick: async (e) => {
            const restore = busyButton(e.currentTarget, "Saving…");
            const submitted = [...card.querySelectorAll("textarea")].map(field => [field, field.value]);
            try {
              await updateResultRemarks(profile.uid, result.id, {
                ...(canEditTeacher ? { teacherRemark: teacherBox.getValue() } : {}),
                ...(canEditPrincipal ? { principalRemark: principalBox.getValue() } : {}),
              });
              for (const [field, value] of submitted) field.defaultValue = value;
              toast("Remarks saved.", "success");
            } catch (err) {
              toast(err.message || "Could not save remarks.", "error");
            } finally {
              restore();
            }
          },
        }, [icon("save"), "Save Remarks"]),
      ])
    );
  }

  if (calendar.notices.length) {
    card.append(el("div", { class: "report-card__dates" }, calendar.notices.map((notice) => el("span", {}, notice))));
  }

  return card;
}

// Performance summary as a table: one header row of labels, one row of
// values, so it lines up as columns rather than a grid of boxed stats.
function summaryTable(pairs) {
  const headRow = el("tr", {}, pairs.map(([label]) => el("th", {}, label)));
  const valueRow = el("tr", {}, pairs.map(([, value]) => el("td", {}, value ?? "N/A")));
  return el("div", { class: "table-wrap", style: "margin-bottom:16px;" }, [
    el("table", { class: "report-card__summary-table" }, [
      el("thead", {}, headRow),
      el("tbody", {}, valueRow),
    ]),
  ]);
}

// Student identity as a real table: two label/value pairs per row, four
// even columns across the full width, matching how the printed record is
// laid out (rows = [label, value, label, value]).
function infoTable(rows) {
  const tbody = el("tbody", {});
  for (const [l1, v1, l2, v2] of rows) {
    tbody.append(el("tr", {}, [
      el("th", {}, l1), el("td", {}, v1 || "N/A"),
      el("th", {}, l2), el("td", {}, v2 || "N/A"),
    ]));
  }
  return el("table", { class: "report-card__info-table" }, [tbody]);
}

function remarkBox(title, value, editable, signer, { isPrincipal = false, reportDate }) {
  const box = el("div", { class: "report-card__remark-box" });
  box.append(el("h4", {}, title));
  let control;
  if (editable) {
    control = el("textarea", { placeholder: "Write remarks here..." }, value || "");
    control.value = value || "";
  } else {
    control = el("p", { class: "text-sm", style: "min-height:48px; color:var(--color-ink); margin:0;" }, value || "No remarks recorded.");
  }
  box.append(control);

  const sigUrl = isPrincipal ? settings?.principalSignatureUrl : settings?.teacherSignatureUrl;
  const signerName = signer?.name || (isPrincipal ? (settings?.principalName || "Principal") : "Class Teacher");

  const signatureNode = sigUrl
    ? el("div", {
        class: "report-card__signature-wrap",
        style: "height:38px; display:flex; align-items:flex-end; margin-left:44px; margin-bottom:-2px;"
      }, [
        el("img", {
          src: sigUrl,
          alt: "Signature",
          crossorigin: "anonymous",
          class: "report-card__signature-img",
          style: "max-height:38px; max-width:140px; object-fit:contain; display:block;"
        })
      ])
    : el("div", {
        class: "report-card__cursive-sig",
        style: "font-family:'Dancing Script', 'Brush Script MT', 'Caveat', 'Segoe Script', cursive, sans-serif; font-size:22px; color:#14538A; font-weight:600; height:36px; display:flex; align-items:flex-end; margin-left:44px; margin-bottom:-2px; transform:rotate(-2deg); user-select:none; letter-spacing:0.5px;"
      }, signerName);

  if (isPrincipal) {
    const footer = el("div", { class: "report-card__principal-footer" }, [
      el("div", { style: "flex:1;" }, [
        signatureNode,
        el("div", { class: "report-card__sign-line", style: "margin-top:2px;" }, `Sign: ………………………… Date: ${reportDate}`),
        el("div", { class: "report-card__signer" }, `${signer?.name ? signer.name + ", " : ""}${signer?.title || "Principal"}`),
      ]),
    ]);
    box.append(footer);
  } else {
    box.append(
      signatureNode,
      el("div", { class: "report-card__sign-line", style: "margin-top:2px;" }, `Sign: ………………………… Date: ${reportDate}`),
      el("div", { class: "report-card__signer" }, `${signer?.name ? signer.name + ", " : ""}${signer?.title || "Class Teacher"}`)
    );
  }

  return { node: box, getValue: () => (editable ? control.value.trim() : value || ""), setValue: (v) => { if (editable) control.value = v; } };
}
