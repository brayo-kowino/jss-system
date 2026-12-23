import { loadStudentPhoto } from "../js/services/student-photo.js";
import { canReadGuardians, canReadReceipts } from "../js/services/school-permissions.js";
import { listStudents, registerStudent, updateStudent, transferStudent, setStudentStatus } from "../js/services/student.service.js";
import { listParents } from "../js/services/parent.service.js";
import { ALUMNI_ROLES, loadGraduationRecord } from "../js/services/alumni.service.js";
import { listClasses, seedDefaultsIfEmpty } from "../js/services/academic.service.js";
import { getSchoolSettings } from "../js/services/settings.service.js";
import {listFeeStructures, listPaymentsForStudent, recordPayment, getFeeSummary, getGraduateFeeHistory, formatKES, PAYMENT_METHODS,} from "../js/services/fee.service.js";
import { isGraduatePeriod } from "../js/services/graduate-fees.js";
import { listResultsForStudent, reportModeLabel, positionScopeTag, pickHeadlineResult } from "../js/services/grading.service.js";
import { listAttendanceForClassPeriod, summarizeForRoster } from "../js/services/attendance.service.js";
import { listLogsForEntity } from "../js/services/audit.service.js";
import { ISSUE_CATEGORIES, issueCategoryLabel, raiseIssue, listIssuesForStudent, listOpenIssues, resolveIssue } from "../js/services/student-issue.service.js";
import {buildTemplateCsv,downloadTemplateXlsx, parseStudentsFile, parseStudentsCsv, validateStudentRows, commitStudentRows, buildErrorReportCsv, downloadCsv,} from "../js/services/student-import.service.js";
import { openModal } from "../js/components/modal.js";
import { datePickerInput, datePickerField } from "../js/components/datepicker.js";
import { el, icon, toast, formatDate, busyButton, spinner, attachSearchClear, makeCopyable, renderEmptyState, animateNumber } from "../js/utils.js";
import { trackForm } from "../js/services/unsaved-changes.service.js";
import { getCurrentSchool } from "../js/services/auth.service.js";
import { isStarterPlan } from "../js/services/subscription.service.js";
import { copyDeepLink, buildDeepLink } from "../js/services/deep-link.service.js";

let students = [];
let parents = [];
let classes = [];
let settings = null;
let openIssueCounts = new Map(); // studentId -> count of open issues
let filterText = "";
let filterGrade = "";
let filterStatus = "";
let currentPage = 1;
let pageSize = 50;
let sortColumn = "admissionNumber";
let sortDirection = "asc";
let activeSearchInput = null;
let activeGradeSelect = null;
let activeStatusSelect = null;

const STATUS_ACTION_LABEL = { active: "Reinstate", suspended: "Suspend", archived: "Archive", transferred: "Mark Transferred", graduated: "View Alumni" };

export { buildStudentsMascotSvg } from "../js/components/mascot.js";

function studentTabs(active) {
  const tabs = [
    { label: "Directory", path: "#/students", symbol: "groups" },
    { label: "Alumni", path: "#/students?tab=alumni", symbol: "school" },
  ];
  return el("nav", { class: "module-tab-bar", "aria-label": "Students views" },
    el("div", { class: "page-tabs" }, tabs.map(({ label, path, symbol }) => el("a", {
      class: "profile-tab" + (label === active ? " profile-tab--active" : ""),
      href: path, "aria-current": label === active ? "page" : null,
    }, [icon(symbol, "text-xs", { "aria-hidden": "true" }), label]))));
}

export async function render({ profile, params = {} }) {
  const hasAlumniTab = ALUMNI_ROLES.includes(profile.role);
  if (hasAlumniTab && params.tab === "alumni") {
    const { renderAlumni } = await import("./students-alumni.js");
    return el("div", { class: "students-view-wrap" }, [studentTabs("Alumni"), await renderAlumni(params)]);
  }
  await seedDefaultsIfEmpty();
  const [studentsRes, parentsRes, classesRes, settingsRes, openIssuesRes] = await Promise.all([
    listStudents(),
    canReadGuardians(profile.role) ? listParents() : [],
    listClasses(),
    getSchoolSettings(),
    listOpenIssues().catch(() => []),
  ]);
  students = studentsRes;
  parents = parentsRes;
  classes = classesRes;
  settings = settingsRes;
  filterText = "";
  filterGrade = "";
  filterStatus = "";
  currentPage = 1;
  
  openIssueCounts = new Map();
  for (const issue of openIssuesRes) {
    openIssueCounts.set(issue.studentId, (openIssueCounts.get(issue.studentId) || 0) + 1);
  }

  if (profile.role === "class_teacher") {
    let teacher = null;
    try {
      const { getTeacherByUserId, getTeacherByEmail } = await import("../js/services/teacher.service.js");
      teacher = await getTeacherByUserId(profile.uid);
      if (!teacher && profile.email) {
        teacher = await getTeacherByEmail(profile.email);
      }
    } catch (err) {}
    
    const allowedClassKeys = new Set();
    if (teacher) {
      if (teacher.homeroom) allowedClassKeys.add(teacher.homeroom);
      (teacher.teachingAssignments || []).forEach(a => allowedClassKeys.add(`${a.grade}|${a.stream || ""}`));
    }
    
    students = students.filter(s => allowedClassKeys.has(`${s.grade}|${s.stream || ""}`) || allowedClassKeys.has(`${s.grade}|`));
    classes = classes.filter(c => {
       if (allowedClassKeys.has(`${c.grade}|`)) return true;
       if (c.streams) return c.streams.some(s => allowedClassKeys.has(`${c.grade}|${s}`));
       return false;
    });
  }

  const activeCount = students.filter((s) => s.status === "active").length;

  const boysCount = students.filter((s) => (s.gender || "").toLowerCase() === "male").length;
  const girlsCount = students.filter((s) => (s.gender || "").toLowerCase() === "female").length;
  let totalOpenIssues = 0;
  for (const count of openIssueCounts.values()) totalOpenIssues += count;

  const wrap = el("div", { class: "students-view-wrap" });
  if (hasAlumniTab) wrap.append(studentTabs("Directory"));

  if (!classes.length) {
    wrap.append(
      el("div", {
        class: "alert alert--danger",
        style: "display:flex; justify-content:space-between; align-items:center; margin-bottom:20px; padding:16px 20px; flex-wrap:wrap; gap:12px;",
      }, [
        el("div", { style: "display:flex; align-items:center; gap:12px;" }, [
          icon("warning", "", { style: "font-size:28px;" }),
          el("div", {}, [
            el("h4", { style: "margin:0 0 4px; font-weight:600; color:inherit;" }, "Classes & Streams Setup Required"),
            el("p", { style: "margin:0; font-size:14px; opacity:0.9; color:inherit;" }, "You must create your school's classes and streams under Academics before you can enroll or import any students."),
          ]),
        ]),
        el("a", {
          href: "#/academics",
          class: "btn btn--primary btn--sm",
          style: "text-decoration:none; display:inline-flex; align-items:center; gap:6px;",
        }, [icon("school"), "Set Up Classes & Streams"]),
      ])
    );
  }

  // Enrollment summary
  const kpis = [
    { label: "Total Registered", value: students.length, isNum: true, icon: "groups", color: "primary" },
    { label: "Active Learners", value: activeCount, isNum: true, icon: "how_to_reg", color: "primary" },
    { label: "Boys / Girls", value: `${boysCount}B / ${girlsCount}G`, icon: "wc", color: "accent" },
    { label: "Welfare Alerts", value: totalOpenIssues, isNum: true, icon: "report", color: totalOpenIssues > 0 ? "red" : "green" },
  ];
  const kpiGrid = el("div", { class: "md3-kpi-grid module-metrics", style: "margin-bottom:var(--sp-4);" });
  for (const k of kpis) {
    const valEl = el("div", { class: "md3-kpi-chip__value numeric" }, String(k.value));
    if (k.isNum) {
      animateNumber(valEl, k.value);
    }
    const chip = el("div", { class: `md3-kpi-chip md3-kpi-chip--${k.color}` }, [
      el("div", { class: "md3-kpi-chip__icon" }, [icon(k.icon)]),
      el("div", { class: "md3-kpi-chip__data" }, [
        el("div", { class: "md3-kpi-chip__label" }, k.label),
        valEl,
      ]),
    ]);
    kpiGrid.append(chip);
  }
  wrap.append(kpiGrid);

  // 3. Filter Toolbar & Action Buttons (Consolidated Card)
  const searchInput = el("input", {
    id: "students-search-input",
    placeholder: "Search by name, adm no., phone, or parent…",
    style: "width:100%; padding:8px 34px 8px 34px; border:1px solid var(--color-line); border-radius:var(--radius-md); font-size:var(--fs-sm); background:var(--color-white); outline:none;",
  });
  attachSearchClear(searchInput);
  const gradeSelect = el("select", {
    id: "students-grade-filter",
    style: "height:36px; padding:0 10px; border:1px solid var(--color-line); border-radius:var(--radius-md); font-size:var(--fs-sm); background:var(--color-white);",
  }, [
    el("option", { value: "" }, "All Grades"),
    ...classes.map((c) => el("option", { value: c.grade }, c.grade)),
  ]);
  const statusSelect = el("select", {
    id: "students-status-filter",
    style: "height:36px; padding:0 10px; border:1px solid var(--color-line); border-radius:var(--radius-md); font-size:var(--fs-sm); background:var(--color-white);",
  }, [
    el("option", { value: "" }, "All Statuses"),
    el("option", { value: "active" }, "Active"),
    el("option", { value: "transferred" }, "Transferred"),
    el("option", { value: "graduated" }, "Graduated"),
    el("option", { value: "suspended" }, "Suspended"),
    el("option", { value: "archived" }, "Archived"),
  ]);

  activeSearchInput = searchInput;
  activeGradeSelect = gradeSelect;
  activeStatusSelect = statusSelect;

  const filterToolbar = el("div", {
    class: "card",
    style: "padding:var(--sp-3) var(--sp-4); margin-bottom:var(--sp-4);",
  }, [
    el("div", { class: "module-toolbar" }, [
      // Left side: Search & Dropdowns
      el("div", { style: "display:flex; align-items:center; gap:10px; flex:1; min-width:min(100%, 300px); flex-wrap:wrap;" }, [
        el("div", { style: "position:relative; flex:1; min-width:220px;" }, [
          el("span", {
            class: "material-symbols-rounded",
            style: "position:absolute; left:9px; top:50%; transform:translateY(-50%); font-size:18px; color:var(--color-ink-soft); pointer-events:none;",
          }, "search"),
          searchInput,
        ]),
        gradeSelect,
        statusSelect,
      ]),
      // Right side: Admission & Import actions
      el("div", { style: "display:flex; align-items:center; gap:8px; flex-shrink:0;" }, 
        ["admin", "principal", "deputy_principal", "registrar"].includes(profile.role) ? [
          el("button", {
            type: "button",
            class: "btn btn--ghost btn--sm",
            id: "import-students-btn",
            ...(classes.length ? {} : { title: "Set up classes and streams first" }),
          }, [icon("upload_file"), "Import Students"]),
          el("button", {
            type: "button",
            class: "btn btn--primary btn--sm",
            id: "new-admission-btn",
            ...(classes.length ? {} : { title: "Set up classes and streams first" }),
          }, [icon("person_add"), "New Admission"]),
        ] : []
      ),
    ]),
  ]);
  wrap.append(filterToolbar);

  // 4. Modern Table Card
  const tableCard = el("div", { class: "card", style: "padding:0; overflow:hidden;" });
  const tableHeader = el("div", {
    style: "display:flex; justify-content:space-between; align-items:center; padding:var(--sp-3) var(--sp-4); border-bottom:1px solid var(--color-line); flex-wrap:wrap; gap:8px;",
  }, [
    el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
      icon("badge", "text-primary"),
      el("h3", { style: "margin:0; font-size:var(--fs-sm); font-weight:700; color:var(--color-primary-900);" }, "Learner Directory"),
      el("span", { class: "badge badge--neutral", id: "students-count-badge", style: "font-size:11px;" }, `${students.length} Learners`),
    ]),
    el("button", {
      type: "button",
      class: "btn btn--ghost btn--sm deep-link-btn hide-on-mobile",
      title: "Copy direct link with current filters",
      onClick: () => {
        const p = {};
        if (filterGrade) p.grade = filterGrade;
        if (filterStatus) p.status = filterStatus;
        if (filterText) p.q = filterText;
        copyDeepLink("/students", p, "Learner directory link");
      },
    }, [icon("share", "text-xs"), "Share Filtered View"]),
  ]);
  tableCard.append(tableHeader);

  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive" });
  tableCard.append(tableWrap);
  renderTable(tableWrap, profile);
  wrap.append(tableCard);

  searchInput.addEventListener("input", (e) => {
    filterText = e.target.value.toLowerCase();
    currentPage = 1;
    renderTable(tableWrap, profile);
  });
  gradeSelect.addEventListener("change", (e) => {
    filterGrade = e.target.value;
    currentPage = 1;
    renderTable(tableWrap, profile);
  });
  statusSelect.addEventListener("change", (e) => {
    filterStatus = e.target.value;
    currentPage = 1;
    renderTable(tableWrap, profile);
  });

  // Handle dynamic deep link parameters & URL query actions
  const queryParam = params.q || params.search;
  const actionParam = params.action;
  const studentIdParam = params.id || params.studentId || params.admNo || params.admissionNumber;
  const gradeParam = params.grade || params.class;
  const streamParam = params.stream;
  const statusParam = params.status;

  if (gradeParam) {
    const targetGrade = streamParam ? `${gradeParam}|${streamParam}` : gradeParam;
    filterGrade = targetGrade;
    gradeSelect.value = targetGrade;
  }

  if (statusParam) {
    filterStatus = statusParam;
    statusSelect.value = statusParam;
  }

  if (queryParam) {
    filterText = queryParam.toLowerCase();
    searchInput.value = queryParam;
  }

  if (gradeParam || statusParam || queryParam) {
    renderTable(tableWrap, profile);
  }

  if (actionParam === "new" || actionParam === "admit") {
    setTimeout(() => {
      if (classes.length) {
        openStudentForm(profile);
      }
    }, 120);
  }

  if (studentIdParam) {
    setTimeout(() => {
      const match = students.find((s) => s.id === studentIdParam || s.admissionNumber === studentIdParam);
      if (match) {
        openStudentProfile(profile, match, params.tab || "overview");
      }
    }, 150);
  }

  setTimeout(() => {
    document.getElementById("new-admission-btn")?.addEventListener("click", () => {
      if (!classes.length) {
        toast("Please set up classes and streams under Academics before adding students.", "error");
        location.hash = "#/academics";
        return;
      }
      openStudentForm(profile);
    });
    document.getElementById("import-students-btn")?.addEventListener("click", () => {
      if (!classes.length) {
        toast("Please set up classes and streams under Academics before importing students.", "error");
        location.hash = "#/academics";
        return;
      }
      openImportModal(profile);
    });
  });

  return wrap;
}

// A student's own record plus, for smarter search, their linked parents'
// names/phones - so front desk can find a student by whoever walked in.
function searchHaystack(s) {
  const parentBits = (s.parentIds || [])
    .map((pid) => parents.find((p) => p.id === pid))
    .filter(Boolean)
    .map((p) => `${p.fullName || ""} ${p.phone || ""}`)
    .join(" ");
  return `${s.fullName} ${s.admissionNumber || ""} ${s.kcpeNumber || ""} ${s.phone || ""} ${parentBits}`.toLowerCase();
}

function renderTable(container, profile) {
  const filtered = students.filter((s) => {
    const matchesText = !filterText || searchHaystack(s).includes(filterText);
    const matchesGrade = !filterGrade || s.grade === filterGrade;
    const matchesStatus = !filterStatus || s.status === filterStatus;
    return matchesText && matchesGrade && matchesStatus;
  });

  const countBadge = document.getElementById("students-count-badge");
  if (countBadge) countBadge.textContent = `${filtered.length} Learners`;

  if (!filtered.length) {
    container.innerHTML = "";
    if (students.length > 0) {
      container.append(renderEmptyState({
        iconName: "search_off",
        title: "No learners match your search or filters",
        message: "No student records match the active query or filter criteria. Clear your filters to see the full student directory.",
        resetText: "Clear filters & search",
        onReset: () => {
          filterText = "";
          filterGrade = "";
          filterStatus = "";
          currentPage = 1;
          const searchInp = activeSearchInput || document.getElementById("students-search-input");
          const gradeSel = activeGradeSelect || document.getElementById("students-grade-filter");
          const statusSel = activeStatusSelect || document.getElementById("students-status-filter");
          if (gradeSel) gradeSel.value = "";
          if (statusSel) statusSel.value = "";
          if (searchInp) {
            searchInp.value = "";
            searchInp.dispatchEvent(new Event("input", { bubbles: true }));
          } else {
            renderTable(container, profile);
          }
        },
      }));
    } else {
      container.append(el("div", { class: "empty-state", style: "padding:var(--sp-6);" }, [
        icon("school", "empty-state__icon"),
        el("h3", {}, "No learners found"),
        el("p", {}, "Click '+ New Admission' to register your first student."),
      ]));
    }
    return;
  }

  const sorted = [...filtered].sort((a, b) => {
    let cmp = 0;
    if (sortColumn === "admissionNumber") {
      const aAdm = a.admissionNumber || "";
      const bAdm = b.admissionNumber || "";
      cmp = aAdm.localeCompare(bAdm, undefined, { numeric: true, sensitivity: "base" });
    } else if (sortColumn === "fullName") {
      cmp = (a.fullName || "").localeCompare(b.fullName || "");
    } else if (sortColumn === "grade") {
      const aClass = `${a.grade || ""} ${a.stream || ""}`;
      const bClass = `${b.grade || ""} ${b.stream || ""}`;
      cmp = aClass.localeCompare(bClass, undefined, { numeric: true });
    } else if (sortColumn === "gender") {
      cmp = (a.gender || "").localeCompare(b.gender || "");
    } else if (sortColumn === "status") {
      cmp = (a.status || "").localeCompare(b.status || "");
    } else if (sortColumn === "admissionDate") {
      const aDate = a.admissionDate ? new Date(a.admissionDate).getTime() : 0;
      const bDate = b.admissionDate ? new Date(b.admissionDate).getTime() : 0;
      cmp = aDate - bDate;
    }
    return sortDirection === "asc" ? cmp : -cmp;
  });

  const effectivePageSize = pageSize === 0 ? Math.max(1, sorted.length) : pageSize;
  const totalPages = Math.max(1, Math.ceil(sorted.length / effectivePageSize));
  if (currentPage > totalPages) currentPage = totalPages;
  const pageStart = (currentPage - 1) * effectivePageSize;
  const pageItems = sorted.slice(pageStart, pageStart + effectivePageSize);

  const makeSortTh = (colKey, label, style = "") => {
    const isActive = sortColumn === colKey;
    const sortIconName = isActive ? (sortDirection === "asc" ? "arrow_upward" : "arrow_downward") : "unfold_more";
    const btn = el("button", {
      type: "button",
      class: `table-sort-btn ${isActive ? "table-sort-btn--active" : ""}`,
      title: `Sort by ${label}`,
      onClick: () => {
        if (sortColumn === colKey) {
          sortDirection = sortDirection === "asc" ? "desc" : "asc";
        } else {
          sortColumn = colKey;
          sortDirection = "asc";
        }
        renderTable(container, profile);
      },
    }, [
      el("span", {}, label),
      icon(sortIconName, "table-sort-icon"),
    ]);
    return el("th", { style }, [btn]);
  };

  const table = el("table", { class: "reports-table" }, [
    el("thead", {}, el("tr", {}, [
      makeSortTh("admissionNumber", "Adm. No.", "width:115px;"),
      makeSortTh("fullName", "Student Name", "min-width:200px;"),
      makeSortTh("grade", "Class / Stream", "width:145px;"),
      makeSortTh("gender", "Gender", "width:95px;"),
      makeSortTh("status", "Status", "width:110px;"),
      makeSortTh("admissionDate", "Admitted", "width:125px;"),
      el("th", { style: "width:80px;" }, "Alerts"),
      el("th", { class: "col-right", style: "width:100px;" }, "Actions"),
    ])),
  ]);

  const tbody = el("tbody", {});
  for (const s of pageItems) {
    const openCount = openIssueCounts.get(s.id) || 0;
    const nameCell = el("td", { "data-label": "Student Name" }, [
      el("a", {
        href: "#",
        style: "font-weight:600; color:var(--color-primary-900); text-decoration:none;",
        onClick: (e) => { e.preventDefault(); openStudentProfile(profile, s, "overview"); },
      }, s.fullName),
    ]);
    tbody.append(el("tr", {}, [
      el("td", { class: "numeric", "data-label": "Adm. No." }, [
        s.admissionNumber
          ? makeCopyable(el("span", { style: "font-family:var(--font-mono); font-weight:600; font-size:var(--fs-xs);" }, s.admissionNumber), s.admissionNumber, { title: "Click to copy admission number" })
          : el("span", { style: "font-family:var(--font-mono); font-size:var(--fs-xs); color:var(--color-ink-soft);" }, "—"),
      ]),
      nameCell,
      el("td", { "data-label": "Class / Stream" }, el("span", { class: "badge badge--muted", style: "font-size:11px;" }, `${s.grade || "N/A"}${s.stream ? " · " + s.stream : ""}`)),
      el("td", { "data-label": "Gender" }, s.gender || "—"),
      el("td", { "data-label": "Status" }, statusBadge(s.status)),
      el("td", { "data-label": "Admitted" }, s.admissionDate ? formatDate(s.admissionDate) : "—"),
      el("td", { "data-label": "Alerts" }, openCount
        ? el("span", { class: "badge badge--danger", title: `${openCount} open issue(s)`, style: "cursor:pointer;", onClick: () => openStudentProfile(profile, s, "activity") }, [icon("report", "text-xs"), ` ${openCount}`])
        : el("span", { class: "text-muted", style: "font-size:var(--fs-xs);" }, "—")),
      el("td", { class: "col-right", "data-label": "Actions" }, [
        el("div", { style: "display:inline-flex; gap:6px; justify-content:flex-end;" }, [
          el("button", {
            class: "btn btn--ghost btn--sm",
            style: "padding:4px 8px; font-size:12px;",
            title: "View profile",
            onClick: () => openStudentProfile(profile, s, "overview"),
          }, [icon("account_circle"), "Profile"]),
        ]),
      ]),
    ]));
  }
  table.append(tbody);
  container.innerHTML = "";
  container.append(table);
  if (sorted.length > 25 || pageSize > 0) {
    container.append(renderPagination(sorted.length, totalPages, container, profile));
  }
}

function renderPagination(totalItems, totalPages, tableWrap, profile) {
  const effectivePageSize = pageSize === 0 ? totalItems : pageSize;
  const rangeStart = Math.min((currentPage - 1) * effectivePageSize + 1, totalItems);
  const rangeEnd = Math.min(currentPage * effectivePageSize, totalItems);

  const goTo = (page) => {
    currentPage = Math.min(Math.max(page, 1), totalPages);
    renderTable(tableWrap, profile);
  };

  const sizeSelect = el("select", {
    class: "pagination-size-select",
    "aria-label": "Learners per page",
    onChange: (e) => {
      pageSize = Number(e.target.value);
      currentPage = 1;
      renderTable(tableWrap, profile);
    },
  }, [
    el("option", { value: "25", ...(pageSize === 25 ? { selected: "true" } : {}) }, "25 / page"),
    el("option", { value: "50", ...(pageSize === 50 ? { selected: "true" } : {}) }, "50 / page"),
    el("option", { value: "100", ...(pageSize === 100 ? { selected: "true" } : {}) }, "100 / page"),
    el("option", { value: "0", ...(pageSize === 0 ? { selected: "true" } : {}) }, "Show All"),
  ]);

  const pageButtons = [];
  const maxButtons = 5;
  let startP = Math.max(1, currentPage - Math.floor(maxButtons / 2));
  let endP = Math.min(totalPages, startP + maxButtons - 1);
  if (endP - startP + 1 < maxButtons) {
    startP = Math.max(1, endP - maxButtons + 1);
  }

  for (let p = startP; p <= endP; p++) {
    const isCur = p === currentPage;
    pageButtons.push(
      el("button", {
        type: "button",
        class: `pagination-page-btn ${isCur ? "pagination-page-btn--active" : ""}`,
        "aria-current": isCur ? "page" : undefined,
        onClick: () => goTo(p),
      }, String(p))
    );
  }

  const bar = el("div", { class: "pagination-bar" }, [
    el("div", { style: "display:flex; align-items:center; gap:12px; flex-wrap:wrap;" }, [
      el("span", { style: "color:var(--color-ink-soft); font-size:var(--fs-xs);" },
        `Showing ${rangeStart}–${rangeEnd} of ${totalItems}`),
      el("div", { style: "display:flex; align-items:center; gap:6px;" }, [
        el("span", { class: "text-muted text-xs" }, "Rows:"),
        sizeSelect,
      ]),
    ]),
    el("div", { class: "pagination-controls" }, [
      el("button", {
        type: "button",
        class: "pagination-page-btn",
        title: "First page",
        disabled: currentPage === 1 ? "true" : undefined,
        onClick: () => goTo(1),
      }, [icon("keyboard_double_arrow_left")]),
      el("button", {
        type: "button",
        class: "pagination-page-btn",
        title: "Previous page",
        disabled: currentPage === 1 ? "true" : undefined,
        onClick: () => goTo(currentPage - 1),
      }, [icon("chevron_left")]),
      ...pageButtons,
      el("button", {
        type: "button",
        class: "pagination-page-btn",
        title: "Next page",
        disabled: currentPage === totalPages ? "true" : undefined,
        onClick: () => goTo(currentPage + 1),
      }, [icon("chevron_right")]),
      el("button", {
        type: "button",
        class: "pagination-page-btn",
        title: "Last page",
        disabled: currentPage === totalPages ? "true" : undefined,
        onClick: () => goTo(totalPages),
      }, [icon("keyboard_double_arrow_right")]),
    ]),
  ]);
  return bar;
}

function statusBadge(status) {
  const map = { active: "success", transferred: "gold", suspended: "danger", archived: "muted", graduated: "primary" };
  return el("span", { class: `badge badge--${map[status] || "muted"}` }, status === "graduated" ? "Graduated" : status || "active");
}

function rowActions(student, profile) {
  const box = el("div", { style: "display:flex; gap:6px;" });
  box.append(
    el("button", { class: "btn btn--primary btn--sm", onClick: () => openStudentProfile(profile, student, "overview") }, [icon("account_circle"), "View Profile"])
  );
  return box;
}

async function refresh(profile) {
  // Student writes invalidate the roster. Issue-only edits can reuse it.
  const [studentsRes, openIssuesRes] = await Promise.all([listStudents(), listOpenIssues().catch(() => [])]);
  students = studentsRes;
  openIssueCounts = new Map();
  for (const issue of openIssuesRes) {
    openIssueCounts.set(issue.studentId, (openIssueCounts.get(issue.studentId) || 0) + 1);
  }
  const tableWrap = document.querySelector(".table-wrap");
  if (tableWrap) renderTable(tableWrap, profile);
}

// ===========================================================================
// Student Profile - the "everything about this student" modal.
// ===========================================================================

const PROFILE_TABS = [
  { id: "overview", label: "Overview", icon: "person" },
  { id: "academic", label: "Academic", icon: "school" },
  { id: "fees", label: "Fees", icon: "payments" },
  { id: "attendance", label: "Attendance", icon: "fact_check" },
  { id: "activity", label: "Activity & Issues", icon: "history" },
];

function openStudentProfile(profile, student, initialTab = "overview") {
  const header = el("div", {});
  const tabsNav = el("div", { class: "profile-tabs" });
  const panel = el("div", { class: "profile-tab-panel" });
  const graduated = student.status === "graduated";
  const graduation = graduated ? loadGraduationRecord(student).catch(() => null) : null;
  let closeProfile;
  // Share confirmed results without pinning an old response or a failed
  // request for the entire lifetime of the modal.
  const readResults = () => listResultsForStudent(student.id);

  const loaders = {
    overview: (content) => renderOverviewTab(content, student, graduation, readResults, profile),
    academic: (content) => renderAcademicTab(content, readResults),
    fees: (content) => canReadReceipts(profile.role) && renderFeesTab(content, profile, student, graduation, readResults),
    attendance: (content) => renderAttendanceTab(content, student, graduation, readResults),
    activity: (content) => renderActivityTab(content, profile, student, refreshAll),
  };
  let activeTab = (initialTab && loaders[initialTab] && (initialTab !== "fees" || canReadReceipts(profile.role))) ? initialTab : "overview";

  function rerenderHeader() {
    header.innerHTML = "";
    header.append(buildProfileHeader(profile, student, refreshAll, () => closeProfile()));
  }

  function renderTabsNav() {
    tabsNav.innerHTML = "";
    for (const t of PROFILE_TABS) {
      if (t.id === "fees" && !canReadReceipts(profile.role)) continue;
      const isActive = t.id === activeTab;
      const count = t.id === "activity" ? (openIssueCounts.get(student.id) || 0) : 0;
      tabsNav.append(
        el("button", {
          type: "button",
          class: `profile-tab${isActive ? " profile-tab--active" : ""}`,
          onClick: () => { activeTab = t.id; renderTabsNav(); renderActiveTab(); },
        }, [icon(t.icon), graduated && t.id === "fees" ? "Fee History" : graduated && t.id === "attendance" ? "Attendance History" : t.label,
          count ? el("span", { class: "badge badge--danger" }, String(count)) : ""])
      );
    }
  }

  // Re-renders the header (status/badges) and the tab strip (issue-count
  // badge), then reloads whichever tab is currently open - the single
  // callback every action form (edit, status change, payment, issue) is
  // handed so the whole profile reflects what just happened.
  function refreshAll() {
    rerenderHeader();
    renderTabsNav();
    renderActiveTab();
  }

  function renderActiveTab() {
    // An earlier tab may finish loading after the user switches tabs.
    const content = el("div");
    panel.replaceChildren(content);
    Promise.resolve(loaders[activeTab](content)).catch(() => {
      content.replaceChildren(el("p", { role: "alert" }, "Could not confirm these records."),
        el("button", { class: "btn btn--ghost btn--sm", onClick: renderActiveTab }, "Try again"));
    });
  }

  rerenderHeader();
  renderTabsNav();

  const body = el("div", {}, [header, tabsNav, panel]);
  closeProfile = openModal({ title: student.fullName, body, symbol: "school", extraClass: "modal--wide modal--profile" });
  renderActiveTab();
}

function loadingRow() {
  return el("div", { class: "loading-row" }, [spinner("sm", "dark"), "Loading…"]);
}

function buildProfileHeader(profile, student, refreshAll, closeProfile) {
  const wrap = el("div", { class: "profile-header" });
  const photo = el("img", { class: "profile-photo", alt: "" });
  const starterPlan = isStarterPlan(getCurrentSchool());
  const graduated = student.status === "graduated";
  if (!starterPlan && student.photoUrl) loadStudentPhoto(student.photoUrl).then(src => { if (src) photo.src = src; });
  wrap.append(
    starterPlan
      ? el("div", { class: "profile-photo profile-photo--placeholder" }, [el("span", { class: "material-symbols-rounded" }, "person")])
      : student.photoUrl ? photo : el("div", { class: "profile-photo" }),
    el("div", { class: "profile-identity" }, [
      el("h2", {}, student.fullName),
      el("p", { class: "meta" }, `${student.admissionNumber || "No adm. no."} · ${graduated ? "Final class " : ""}${student.grade || "N/A"} ${student.stream || ""} · ${student.gender || "N/A"}`),
      el("div", { class: "badges" }, [
        statusBadge(student.status),
        student.status === "suspended" && student.suspensionReason
          ? el("span", { class: "badge badge--muted" }, `Reason: ${student.suspensionReason}`)
          : "",
      ]),
    ]),
    el("div", { class: "profile-actions" }, [
      el("button", {
        type: "button",
        class: "btn btn--ghost btn--sm deep-link-btn",
        title: "Copy direct link to this learner's profile",
        onClick: () => copyDeepLink("/students", { id: student.id }, `Student link (${student.fullName})`),
      }, [icon("share", "text-xs"), "Share Link"]),
      graduated && ALUMNI_ROLES.includes(profile.role) ? el("a", {
        class: "btn btn--ghost btn--sm",
        href: "#/students?" + new URLSearchParams({ tab: "alumni", q: student.admissionNumber || student.fullName }),
        onClick: closeProfile,
      }, [icon("description"), "Alumni Documents"]) : null,
      ...(!graduated && ["admin", "principal", "deputy_principal", "registrar"].includes(profile.role) ? [
        el("button", { class: "btn btn--ghost btn--sm", onClick: () => openStudentForm(profile, student, refreshAll) }, [icon("edit"), "Edit Info"]),
        el("button", { class: "btn btn--ghost btn--sm", onClick: () => openTransferForm(profile, student, refreshAll) }, [icon("swap_horiz"), "Transfer/Promote"]),
        student.status !== "suspended"
          ? el("button", { class: "btn btn--ghost btn--sm", onClick: () => openStatusChangeModal(profile, student, "suspended", refreshAll) }, [icon("pause_circle"), "Suspend"])
          : el("button", { class: "btn btn--ghost btn--sm", onClick: () => openStatusChangeModal(profile, student, "active", refreshAll) }, [icon("restart_alt"), "Reinstate"]),
        student.status !== "archived"
          ? el("button", { class: "btn btn--ghost btn--sm", onClick: () => openStatusChangeModal(profile, student, "archived", refreshAll) }, [icon("archive"), "Archive"])
          : "",
      ] : []),
      !graduated ? el("button", { class: "btn btn--danger btn--sm", onClick: () => openIssueForm(profile, student, null, refreshAll) }, [icon("report"), "Raise Issue"]) : null,
    ])
  );
  return wrap;
}

function detailItem(label, value) {
  return el("div", { class: "detail-item" }, [el("label", {}, label), el("div", {}, value || "N/A")]);
}

async function renderOverviewTab(panel, student, graduation, readResults, profile) {
  panel.innerHTML = "";
  panel.append(loadingRow());

  const resultsRequest = readResults().catch(() => null);
  const [feeSummary, results, exit] = await Promise.all([
    (graduation
      ? Promise.all([graduation, resultsRequest]).then(([record, reports]) =>
        record && reports && canReadReceipts(profile?.role) && getGraduateFeeHistory(student.id, record, reports, settings.terms || []))
      : settings.currentAcademicYear && settings.currentTerm
        ? getFeeSummary({ studentId: student.id, grade: student.grade, academicYear: settings.currentAcademicYear, term: settings.currentTerm })
        : Promise.resolve(null)).catch(() => null),
    resultsRequest, graduation,
  ]);
  const latestResult = results && pickHeadlineResult(results);
  const openCount = openIssueCounts.get(student.id) || 0;

  panel.innerHTML = "";
  if (graduation) {
    const period = [exit?.term, exit?.year].filter(Boolean).join(" ");
    panel.append(el("p", { class: "text-sm text-muted" }, period
      ? `Graduated in ${period}. This profile shows historical records.`
      : "This graduate’s profile shows historical records."));
  }

  const pastBalance = feeSummary?.totalBalance;
  const stats = el("div", { class: "profile-stats" }, [
    graduation
      ? statChip("Past Fee Balance", !feeSummary ? "Unavailable" : !pastBalance && feeSummary.hasUnverifiedBalance ? "Needs review"
        : feeSummary.rows.length ? formatKES(pastBalance) : "No recorded charges", pastBalance ? "warn" : "")
      : statChip("Fee Balance (this term)", feeSummary ? formatKES(feeSummary.balance) : "N/A", feeSummary && feeSummary.balance > 0 ? "warn" : "good"),
    statChip("Latest Mean Grade", !results ? "Unavailable" : latestResult ? `${latestResult.meanGrade || "N/A"} (${latestResult.meanMarks?.toFixed(1) ?? "N/A"}%)` : "No results yet"),
    statChip("Latest Position", latestResult?.overallPosition ? `${latestResult.overallPosition} / ${latestResult.classSize} (${positionScopeTag(false)})` : "N/A"),
    statChip("Open Issues", String(openCount), openCount ? "warn" : "good"),
  ]);
  panel.append(stats);

  panel.append(
    el("div", { class: "detail-grid" }, [
      detailItem("Date of Birth", formatDate(student.dob)),
      detailItem("Admission Date", formatDate(student.admissionDate)),
      detailItem("Phone", student.phone),
      detailItem("Address", student.address),
      detailItem("Previous School", student.previousSchool),
      detailItem("KCPE/Assessment No.", student.kcpeNumber),
    ])
  );

  if (student.medicalInfo) {
    panel.append(
      el("h3", { class: "section-title" }, "Medical Information"),
      el("p", { class: "text-sm", style: "margin-bottom:20px;" }, student.medicalInfo)
    );
  }

  panel.append(el("h3", { class: "section-title" }, "Parents / Guardians"));
  const parentIds = student.parentIds || [];
  if (!parentIds.length) {
    panel.append(el("p", { class: "text-sm text-muted" }, graduation
      ? "No parents or guardians are linked." : "No parents/guardians linked. Edit this student to link one."));
  } else {
    for (const pid of parentIds) {
      const p = parents.find((x) => x.id === pid);
      if (!p) continue;
      panel.append(
        el("div", { class: "parent-card" }, [
          el("div", {}, [
            el("div", { class: "name" }, p.fullName),
            el("div", { class: "meta" }, p.relationship || "Parent/Guardian"),
          ]),
          el("div", { class: "meta" }, [p.phone || "No phone", p.email ? ` · ${p.email}` : ""].join("")),
        ])
      );
    }
  }

  if ((student.statusHistory || []).length) {
    panel.append(el("h3", { class: "section-title" }, "Status History"));
    const timeline = el("div", { class: "md3-timeline" });
    for (const h of [...student.statusHistory].reverse()) {
      timeline.append(
        el("div", { class: "md3-timeline-item" }, [
          el("div", { class: "md3-timeline-icon" }, [icon("history")]),
          el("div", { class: "md3-timeline-content" }, [
            el("div", { class: "text" }, `Marked ${h.status}${h.reason ? ` — ${h.reason}` : ""}`),
            el("div", { class: "time text-xs text-muted" }, h.at ? formatDate(h.at) : ""),
          ]),
        ])
      );
    }
    panel.append(timeline);
  }
}

function statChip(label, value, tone = "") {
  return el("div", { class: `profile-stat${tone ? ` profile-stat--${tone}` : ""}` }, [
    el("div", { class: "profile-stat__label" }, label),
    el("div", { class: "profile-stat__value" }, value),
  ]);
}

async function renderAcademicTab(panel, readResults) {
  panel.innerHTML = "";
  panel.append(loadingRow());
  const results = await readResults();
  const sorted = [...results].sort((a, b) => (b.academicYear + b.term).localeCompare(a.academicYear + a.term));

  panel.innerHTML = "";
  if (!sorted.length) {
    panel.append(el("div", { class: "empty-state" }, [
      icon("school", "empty-state__icon"),
      el("h3", {}, "No computed results yet"),
      el("p", {}, "Results appear here once a term's marks are computed and saved under Grading & Positions."),
    ]));
    return;
  }

  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive" });
  const table = el("table", {}, [
    el("thead", {}, el("tr", {}, [
      el("th", {}, "Year"), el("th", {}, "Term"), el("th", {}, "Class"), el("th", {}, "Mean %"),
      el("th", {}, "Grade"), el("th", {}, "Points"), el("th", {}, "Class Pos"), el("th", {}, "Overall Pos"), el("th", {}, "Mode"),
    ])),
  ]);
  const tbody = el("tbody", {});
  for (const r of sorted) {
    tbody.append(el("tr", {}, [
      el("td", { "data-label": "Year" }, String(r.academicYear || "N/A")),
      el("td", { "data-label": "Term" }, r.term || "N/A"),
      el("td", { "data-label": "Class" }, `${r.grade || "N/A"} ${r.stream || ""}`),
      el("td", { "data-label": "Mean %" }, `${r.meanMarks?.toFixed(2) ?? "N/A"}%`),
      el("td", { "data-label": "Grade" }, el("span", { class: "badge badge--gold" }, r.meanGrade || "N/A")),
      el("td", { "data-label": "Points" }, String(r.totalPoints ?? "N/A")),
      el("td", { "data-label": "Class Pos" }, r.classPosition ? `${r.classPosition}/${r.streamClassSize}` : "N/A"),
      el("td", { "data-label": "Overall Pos" }, r.overallPosition ? `${r.overallPosition}/${r.classSize}` : "N/A"),
      el("td", { "data-label": "Mode" }, reportModeLabel(r.reportMode)),

    ]));
  }
  table.append(tbody);
  tableWrap.append(table);
  panel.append(tableWrap);
}

function enrolledFeeRows(grade, structures, payments) {
  const periods = new Map(); // "grade|year|term" -> { grade, academicYear, term, expected, paid }
  for (const p of payments) {
    const key = `${p.grade}|${p.academicYear}|${p.term}`;
    if (!periods.has(key)) periods.set(key, { grade: p.grade, academicYear: p.academicYear, term: p.term, expected: 0, paid: 0 });
    periods.get(key).paid += Number(p.amount) || 0;
  }
  for (const s of structures.filter((s) => s.grade === grade)) {
    const key = `${s.grade}|${s.academicYear}|${s.term}`;
    if (!periods.has(key)) periods.set(key, { grade: s.grade, academicYear: s.academicYear, term: s.term, expected: 0, paid: 0 });
  }
  for (const period of periods.values()) {
    const match = structures.find((s) => s.grade === period.grade && s.academicYear === period.academicYear && s.term === period.term);
    period.expected = match ? Number(match.amount) || 0 : 0;
    period.balance = period.expected - period.paid;
  }
  return [...periods.values()].sort((a, b) => (b.academicYear + b.term).localeCompare(a.academicYear + a.term));
}

async function renderFeesTab(panel, profile, student, graduation, readResults) {
  panel.replaceChildren(loadingRow());
  const reload = () => renderFeesTab(panel, profile, student, graduation, readResults);
  const canRecordPast = Boolean(graduation) && ["admin", "bursar"].includes(profile.role);
  let ledgerRows;
  let payments;
  let totalBalance;
  let hasUnverifiedBalance = false;
  try {
    if (graduation) {
      const [record, reports] = await Promise.all([graduation, readResults()]);
      if (!record) throw new Error("Graduation records unavailable");
      const history = await getGraduateFeeHistory(student.id, record, reports, settings.terms || []);
      ({ rows: ledgerRows, payments, totalBalance, hasUnverifiedBalance } = history);
    } else {
      const [structures, receipts] = await Promise.all([
        listFeeStructures(), listPaymentsForStudent(student.id),
      ]);
      payments = receipts;
      ledgerRows = enrolledFeeRows(student.grade, structures, payments);
      totalBalance = ledgerRows.reduce((sum, row) => sum + Math.max(row.balance, 0), 0);
    }
  } catch {
    panel.replaceChildren(el("p", { class: "text-sm text-muted", role: "alert" }, "Could not load past fees. Try again when the connection is available."),
      el("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: reload }, "Try Again"));
    return;
  }

  panel.innerHTML = "";

  panel.append(
    el("div", { class: "profile-stats" }, [
      statChip(graduation ? "Confirmed Past Balance" : "Total Outstanding",
        graduation && !ledgerRows.length ? "No recorded charges" : !totalBalance && hasUnverifiedBalance ? "Needs review" : formatKES(totalBalance),
        totalBalance > 0 ? "warn" : ""),
      statChip("Payments Recorded", String(payments.length)),
    ]),
    ...(graduation
      ? [el("p", { class: "text-sm text-muted" }, hasUnverifiedBalance
        ? "Entries marked Needs review lack a confirmed enrollment period and are excluded from the balance."
        : "Fees shown here are from the learner’s recorded enrollment.")]
      : [el("div", { style: "display:flex; justify-content:flex-end; margin-bottom:12px;" }, [
        el("button", { class: "btn btn--primary btn--sm", onClick: () => openPaymentForm(profile, student, reload) }, [icon("add_card"), "Record Payment"]),
      ])])
  );

  panel.append(el("h3", { class: "section-title" }, "Fee Ledger by Term"));
  if (!ledgerRows.length) {
    panel.append(el("p", { class: "text-sm text-muted" }, graduation
      ? "No individual fee charges were recorded for this graduate." : "No fee structure or payments found for this student's grade yet."));
  } else {
    const ledgerWrap = el("div", { class: "table-wrap table-wrap--responsive", style: "margin-bottom:20px;" });
    const ledgerTable = el("table", {}, [
      el("thead", {}, el("tr", {}, [
        el("th", {}, "Year"), el("th", {}, "Term"), el("th", {}, "Class"), el("th", {}, "Expected"), el("th", {}, "Paid"), el("th", {}, "Balance"), el("th", {}, "Status"),
        ...(canRecordPast ? [el("th", {}, "Payment")] : []),
      ])),
    ]);
    const ledgerBody = el("tbody", {});
    for (const r of ledgerRows) {
      const statusTone = r.needsReview ? "gold" : r.balance <= 0 ? "success" : (r.paid > 0 ? "gold" : "danger");
      const statusLabel = r.needsReview ? "Needs review" : r.balance <= 0 ? "Paid" : (r.paid > 0 ? "Partial" : "Owing");
      ledgerBody.append(el("tr", {}, [
        el("td", { "data-label": "Year" }, String(r.academicYear || "N/A")),
        el("td", { "data-label": "Term" }, r.term || "N/A"),
        el("td", { "data-label": "Class" }, r.grade || "N/A"),
        el("td", { "data-label": "Expected" }, formatKES(r.expected)),
        el("td", { "data-label": "Paid" }, formatKES(r.paid)),
        el("td", { "data-label": "Balance" }, r.needsReview ? "—" : formatKES(Math.max(r.balance, 0))),
        el("td", { "data-label": "Status" }, el("span", { class: `badge badge--${statusTone}` }, statusLabel)),
        ...(canRecordPast ? [el("td", { "data-label": "Payment" }, !r.needsReview && r.balance > 0
          ? el("button", { type: "button", class: "btn btn--ghost btn--sm",
            "aria-label": `Record payment for ${r.term} ${r.academicYear}`,
            onClick: () => openPaymentForm(profile, student, reload, r) }, "Record Payment") : "—")] : []),
      ]));
    }
    ledgerTable.append(ledgerBody);
    ledgerWrap.append(ledgerTable);
    panel.append(ledgerWrap);
  }

  panel.append(el("h3", { class: "section-title" }, "Payment History"));
  if (!payments.length) {
    panel.append(el("p", { class: "text-sm text-muted" }, "No payments recorded yet."));
  } else {
    const payWrap = el("div", { class: "table-wrap table-wrap--responsive" });
    const payTable = el("table", {}, [
      el("thead", {}, el("tr", {}, [
        el("th", {}, "Date"), el("th", {}, "Year"), el("th", {}, "Term"), el("th", {}, "Amount"), el("th", {}, "Method"), el("th", {}, "Reference"),
      ])),
    ]);
    const payBody = el("tbody", {});
    for (const p of payments) {
      payBody.append(el("tr", {}, [
        el("td", { "data-label": "Date" }, formatDate(p.date)),
        el("td", { "data-label": "Year" }, String(p.academicYear || "N/A")),
        el("td", { "data-label": "Term" }, p.term || "N/A"),
        el("td", { "data-label": "Amount" }, formatKES(p.amount)),
        el("td", { "data-label": "Method" }, p.method || "N/A"),
        el("td", { "data-label": "Reference" }, p.reference || "—"),
      ]));
    }
    payTable.append(payBody);
    payWrap.append(payTable);
    panel.append(payWrap);
  }
}

async function loadGraduateAttendance(student, exit, reports, terms) {
  const cohorts = new Map();
  function add(grade, stream, year) {
    if (!grade || !year) return;
    const fields = [grade, stream || "", String(year)];
    cohorts.set(JSON.stringify(fields), fields);
  }
  add(exit?.grade, exit?.stream, exit?.year);
  for (const result of reports) add(result.grade, result.stream, result.academicYear);

  const registers = await Promise.all([...cohorts.values()].map(([grade, stream, year]) =>
    listAttendanceForClassPeriod(grade, stream, year)));
  const days = new Map();
  for (const day of registers.flat()) {
    if (!Object.hasOwn(day.records || {}, student.id)) continue;
    if (exit && (isGraduatePeriod(day, exit, terms) === false || (exit.date && new Date(day.date) > exit.date))) continue;
    days.set(day.date, day);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

async function renderAttendanceTab(panel, student, graduation, readResults) {
  panel.innerHTML = "";
  panel.append(loadingRow());
  const year = settings.currentAcademicYear || "";
  const term = settings.currentTerm || "";
  let dayDocs;
  try {
    dayDocs = graduation
      ? await loadGraduateAttendance(student, await graduation, await readResults(), settings.terms || [])
      : year && term ? await listAttendanceForClassPeriod(student.grade, student.stream, year, term) : [];
  } catch {
    panel.replaceChildren(el("p", { class: "text-sm text-muted", role: "alert" }, "Could not load attendance history."));
    return;
  }
  const summary = summarizeForRoster(dayDocs, [student.id]);
  const s = summary.perStudent[student.id] || { present: 0, absent: 0, late: 0, excused: 0, marked: 0, percentage: null };

  panel.innerHTML = "";
  panel.append(
    el("p", { class: "text-sm text-muted", style: "margin-bottom:16px;" }, graduation
      ? "Attendance recorded before graduation."
      : `Showing ${term || "current term"} ${year || ""} (${student.grade || "N/A"} ${student.stream || ""}).`),
    el("div", { class: "profile-stats" }, [
      statChip("Attendance Rate", s.percentage === null ? "N/A" : `${s.percentage}%`, s.percentage !== null && s.percentage < 75 ? "warn" : "good"),
      statChip("Days Marked", String(s.marked)),
      statChip("Present", String(s.present), "good"),
      statChip("Absent", String(s.absent), s.absent ? "warn" : ""),
      statChip("Late", String(s.late)),
      statChip("Excused", String(s.excused)),
    ])
  );

  panel.append(el("h3", { class: "section-title" }, graduation ? "Most Recent Recorded Days" : "Recent Days"));
  const recent = [...dayDocs].slice(-15).reverse();
  if (!recent.length) {
    panel.append(el("p", { class: "text-sm text-muted" }, graduation
      ? "No historical attendance is available for this graduate." : "No attendance has been marked for this class yet this term."));
    return;
  }
  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive" });
  const table = el("table", {}, [el("thead", {}, el("tr", {}, [el("th", {}, "Date"), el("th", {}, "Status")]))]);
  const tbody = el("tbody", {});
  for (const day of recent) {
    const status = day.records?.[student.id] || "not marked";
    const tone = { present: "success", late: "gold", excused: "muted", absent: "danger" }[status] || "muted";
    tbody.append(el("tr", {}, [el("td", { "data-label": "Date" }, formatDate(day.date)), el("td", { "data-label": "Status" }, el("span", { class: `badge badge--${tone}` }, status))]));
  }
  table.append(tbody);
  tableWrap.append(table);
  panel.append(tableWrap);
}

async function renderActivityTab(panel, profile, student, refreshAll) {
  panel.innerHTML = "";
  panel.append(loadingRow());
  const [logs, issues] = await Promise.all([
    listLogsForEntity("students", student.id, 30).catch(() => null),
    listIssuesForStudent(student.id).catch(() => null),
  ]);

  panel.innerHTML = "";

  panel.append(
    el("div", { style: "display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;" }, [
      el("h3", { class: "section-title", style: "margin:0;" }, "Issues Raised"),
      student.status === "graduated" ? null
        : el("button", { class: "btn btn--danger btn--sm", onClick: () => openIssueForm(profile, student, null, refreshAll) }, [icon("report"), "Raise Issue"]),
    ])
  );
  if (!issues) {
    panel.append(el("p", { role: "alert" }, "Could not confirm student issues."));
  } else if (!issues.length) {
    panel.append(el("p", { class: "text-sm text-muted" }, "No issues raised for this student. Good record!"));
  } else {
    for (const issue of issues) {
      const isOpen = issue.status === "open";
      panel.append(
        el("div", { class: `issue-item issue-item--${issue.status}` }, [
          el("div", { class: "issue-item__head" }, [
            el("div", {}, [
              el("span", { class: `badge badge--${isOpen ? "danger" : "success"}` }, isOpen ? "Open" : "Resolved"),
              el("span", { class: "badge badge--muted", style: "margin-left:6px;" }, issueCategoryLabel(issue.category)),
            ]),
            isOpen
              ? el("button", { class: "btn btn--ghost btn--sm", onClick: () => openResolveIssueForm(profile, issue, refreshAll) }, [icon("check_circle"), "Resolve"])
              : "",
          ]),
          el("p", { class: "issue-item__desc" }, issue.description),
          issue.context ? el("p", { class: "issue-item__meta" }, `Regarding: ${issue.context.term || ""} ${issue.context.academicYear || ""}`.trim()) : "",
          el("p", { class: "issue-item__meta" }, `Raised ${issue.raisedAt ? formatDate(issue.raisedAt) : "recently"}`),
          issue.status === "resolved" && issue.resolutionNote
            ? el("p", { class: "issue-item__meta" }, `Resolution: ${issue.resolutionNote}`)
            : "",
        ])
      );
    }
  }

  panel.append(el("h3", { class: "section-title", style: "margin-top:24px;" }, "Activity Log"));
  const ACTION_LABELS = {
    admit_student: { icon: "person_add", text: "Student admitted" },
    edit_student: { icon: "edit", text: "Student details edited" },
    transfer_student: { icon: "swap_horiz", text: "Transferred / promoted" },
    active_student: { icon: "restart_alt", text: "Reinstated" },
    suspended_student: { icon: "pause_circle", text: "Suspended" },
    archived_student: { icon: "archive", text: "Archived" },
    raise_student_issue: { icon: "report", text: "Issue raised" },
    resolve_student_issue: { icon: "check_circle", text: "Issue resolved" },
  };
  if (!logs) {
    panel.append(el("p", { role: "alert" }, "Could not load activity."));
    return;
  }
  if (!logs.length) {
    panel.append(el("p", { class: "text-sm text-muted" }, "No recorded activity yet."));
    return;
  }
  const timeline = el("div", { class: "md3-timeline" });
  for (const log of logs) {
    const meta = ACTION_LABELS[log.action] || { icon: "history", text: log.action.replace(/_/g, " ") };
    timeline.append(
      el("div", { class: "md3-timeline-item" }, [
        el("div", { class: "md3-timeline-icon" }, [icon(meta.icon)]),
        el("div", { class: "md3-timeline-content" }, [
          el("div", { class: "text" }, meta.text),
          el("div", { class: "time text-xs text-muted" }, log.timestamp ? formatDate(log.timestamp) : "Just now"),
        ]),
      ])
    );
  }
  panel.append(timeline);
}

// ---------------------------------------------------------------------
// Status change (suspend/reinstate/archive) with a captured reason
// ---------------------------------------------------------------------

function openStatusChangeModal(profile, student, status, onDone) {
  const label = STATUS_ACTION_LABEL[status] || status;
  const reasonRequired = status === "suspended";
  const body = el("form", {});
  body.append(
    el("p", { class: "text-sm" }, `Mark ${student.fullName} as ${status}.`),
    el("div", { class: "field" }, [
      el("label", {}, reasonRequired ? "Reason for suspension (required)" : "Note (optional)"),
      el("textarea", { id: "status-reason", rows: "3" }, ""),
    ]),
    el("button", { type: "submit", class: `btn ${status === "active" ? "btn--primary" : "btn--danger"} btn--block` }, [icon("check"), `Confirm: ${label}`])
  );
  const close = openModal(`${label}: ${student.fullName}`, body);

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const reason = document.getElementById("status-reason").value.trim();
    if (reasonRequired && !reason) return toast("Please provide a reason for the suspension.", "error");
    const restore = busyButton(e.submitter, "Saving…");
    try {
      await setStudentStatus(profile.uid, student.id, status, reason);
      toast(`${student.fullName} marked ${status}.`, "success");
      close();
      student.status = status;
      student.suspensionReason = status === "suspended" ? reason : "";
      student.statusHistory = [...(student.statusHistory || []), { status, reason, by: profile.uid, at: new Date().toISOString() }];
      await refresh(profile);
      onDone?.();
    } catch (err) {
      toast(err.message || "Could not update status.", "error");
      restore();
    }
  });
}

// ---------------------------------------------------------------------
// Raise / resolve an issue
// ---------------------------------------------------------------------

function openIssueForm(profile, student, context, onDone) {
  const body = el("form", {});
  const categorySelect = el("select", { id: "issue-category" }, ISSUE_CATEGORIES.map((c) => el("option", { value: c.value }, c.label)));
  body.append(
    context ? el("p", { class: "text-sm text-muted" }, `Regarding: ${context.term || ""} ${context.academicYear || ""}`.trim()) : "",
    el("div", { class: "field" }, [el("label", {}, "Category"), categorySelect]),
    el("div", { class: "field" }, [el("label", {}, "Describe the issue"), el("textarea", { id: "issue-description", rows: "4", placeholder: "e.g. Parent says Math CAT 2 score of 45 should be 54 please recheck the marked script." }, "")]),
    el("button", { type: "submit", class: "btn btn--danger btn--block" }, [icon("report"), "Raise Issue"])
  );
  const close = openModal(`Raise Issue: ${student.fullName}`, body);

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Saving…");
    try {
      await raiseIssue(profile.uid, {
        studentId: student.id,
        studentName: student.fullName,
        admissionNumber: student.admissionNumber,
        category: categorySelect.value,
        description: document.getElementById("issue-description").value,
        context,
      });
      openIssueCounts.set(student.id, (openIssueCounts.get(student.id) || 0) + 1);
      toast("Issue raised. It's now tracked against this student.", "success");
      close();
      await refresh(profile);
      onDone?.();
    } catch (err) {
      toast(err.message || "Could not raise this issue.", "error");
      restore();
    }
  });
}

function openResolveIssueForm(profile, issue, onDone) {
  const body = el("form", {});
  body.append(
    el("p", { class: "text-sm" }, issue.description),
    el("div", { class: "field" }, [el("label", {}, "Resolution note"), el("textarea", { id: "resolve-note", rows: "3", placeholder: "What was done to fix this?" }, "")]),
    el("button", { type: "submit", class: "btn btn--primary btn--block" }, [icon("check_circle"), "Mark Resolved"])
  );
  const close = openModal("Resolve Issue", body);

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Saving…");
    try {
      await resolveIssue(profile.uid, issue.id, document.getElementById("resolve-note").value);
      const remaining = (openIssueCounts.get(issue.studentId) || 1) - 1;
      if (remaining > 0) openIssueCounts.set(issue.studentId, remaining);
      else openIssueCounts.delete(issue.studentId);
      toast("Issue marked resolved.", "success");
      close();
      await refresh(profile);
      onDone?.();
    } catch (err) {
      toast(err.message || "Could not resolve this issue.", "error");
      restore();
    }
  });
}

// ---------------------------------------------------------------------
// Record a fee payment from within the profile
// ---------------------------------------------------------------------

function openPaymentForm(profile, student, onDone, pastPeriod) {
  const body = el("form", {});
  const yearInput = el("input", { id: "pay-year", type: "text", value: settings?.currentAcademicYear || "" });
  const termSelect = el("select", { id: "pay-term" }, (settings?.terms || []).map((t) =>
    el("option", { value: t, ...(t === settings?.currentTerm ? { selected: "true" } : {}) }, t)
  ));
  const methodSelect = el("select", { id: "pay-method" }, PAYMENT_METHODS.map((m) => el("option", { value: m }, m)));

  body.append(
    ...(pastPeriod
      ? [el("p", { class: "text-sm" }, `${pastPeriod.term} ${pastPeriod.academicYear} · Past balance ${formatKES(pastPeriod.balance)}`)]
      : [el("div", { class: "field" }, [el("label", { for: yearInput.id }, "Academic Year"), yearInput]),
        el("div", { class: "field" }, [el("label", { for: termSelect.id }, "Term"), termSelect])]),
    el("div", { class: "field" }, [el("label", {}, "Amount (KES)"), el("input", { id: "pay-amount", type: "number", min: "1", step: "0.01" })]),
    el("div", { class: "field" }, [el("label", {}, "Method"), methodSelect]),
    el("div", { class: "field" }, [el("label", {}, "Reference (optional)"), el("input", { id: "pay-reference", type: "text" })]),
    el("div", { class: "field" }, [el("label", {}, "Date"), datePickerInput({ id: "pay-date", value: new Date().toISOString().slice(0, 10) })]),
    el("button", { type: "submit", class: "btn btn--primary btn--block" }, [icon("add_card"), "Record Payment"])
  );
  const close = openModal({ title: `${pastPeriod ? "Record Past Payment" : "Record Payment"}: ${student.fullName}`, body, symbol: "payments", extraClass: "modal--columns" });

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Saving…");
    try {
      await recordPayment(profile.uid, {
        studentId: student.id,
        studentName: student.fullName,
        grade: student.grade,
        stream: student.stream,
        academicYear: pastPeriod ? String(pastPeriod.academicYear) : yearInput.value.trim(),
        term: pastPeriod?.term || termSelect.value,
        pastCharge: Boolean(pastPeriod),
        amount: document.getElementById("pay-amount").value,
        method: methodSelect.value,
        reference: document.getElementById("pay-reference").value.trim(),
        date: document.getElementById("pay-date").value,
      });
      toast("Payment recorded.", "success");
      close();
      onDone?.();
    } catch (err) {
      toast(err.message || "Could not record payment.", "error");
      restore();
    }
  });
}

// ---------------------------------------------------------------------
// Transfer / promote
// ---------------------------------------------------------------------

function openTransferForm(profile, student, onDone) {
  const body = el("div", {});
  const gradeSelect = el("select", { id: "t-grade" }, classes.map((c) =>
    el("option", { value: c.grade, ...(c.grade === student.grade ? { selected: "true" } : {}) }, c.grade)
  ));
  const streamSelect = el("select", { id: "t-stream" });
  const streamField = el("div", { class: "field" }, [el("label", {}, "Stream"), streamSelect]);
  function fillStreams(grade) {
    streamSelect.innerHTML = "";
    const cls = classes.find((c) => c.grade === grade);
    const streams = cls?.streams || [];
    if (streams.length === 0) {
      streamField.style.display = "none";
    } else {
      streamField.style.display = "";
      streams.forEach((s) =>
        streamSelect.append(el("option", { value: s, ...(s === student.stream ? { selected: "true" } : {}) }, s))
      );
    }
  }
  fillStreams(student.grade);
  gradeSelect.addEventListener("change", (e) => fillStreams(e.target.value));

  body.append(
    el("p", { class: "modal__summary" }, [ "Current class • ", el("strong", {}, [student.grade, student.stream].filter(Boolean).join(" ")) ]),
    el("div", { class: "field" }, [el("label", {}, "Destination grade"), gradeSelect]),
    streamField,
    el("div", { style: "display:flex; gap:8px;" }, [
      el("button", { class: "btn btn--primary", onClick: async (e) => {
        const restore = busyButton(e.currentTarget, "Moving…");
        try {
          await transferStudent(profile.uid, student.id, gradeSelect.value, streamSelect.value);
          toast("Student moved.", "success");
          close();
          student.grade = gradeSelect.value;
          student.stream = streamSelect.value;
          await refresh(profile);
          onDone?.();
        } catch (err) {
          toast(err.message || "Could not move student.", "error");
          restore();
        }
      }}, [icon("swap_horiz"), "Move student"]),
    ])
  );
  const close = openModal({ title: `Move ${student.fullName}`, body, symbol: "swap_horiz" });
}

// ---------------------------------------------------------------------
// Bulk import
// ---------------------------------------------------------------------

const STATUS_LABEL = { ready: "Ready", warning: "Needs review", blocked: "Blocked" };
const STATUS_BADGE = { ready: "success", warning: "gold", blocked: "danger" };

function openImportModal(profile) {
  if (!classes.length) {
    toast("Please set up classes and streams under Academics before importing students.", "error");
    location.hash = "#/academics";
    return;
  }
  const body = el("div", {});
  const fileInput = el("input", {
    type: "file",
    accept: ".csv,.xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv",
  });
  const previewArea = el("div", {});
  const instructions = el("p", { class: "text-sm text-muted" },
    "Use the Excel or CSV template and keep the first row of headings unchanged. Extra columns are ignored. Review the student records before importing."
  );
  body.append(
    instructions,
    el("div", { style: "display:flex; gap:8px; align-items:center; margin-bottom:16px; flex-wrap:wrap;" }, [
      el("button", {
        type: "button",
        class: "btn btn--primary btn--sm",
        onClick: async (e) => {
          const restore = busyButton(e.currentTarget, "Preparing…");
          try {
            await downloadTemplateXlsx("students-import-template.xlsx", classes);
          } catch (err) {
            toast(err.message || "Failed to download Excel template.", "error");
          } finally {
            restore();
          }
        },
      }, [icon("download"), "Download Excel Template (.xlsx)"]),
      el("button", {
        type: "button",
        class: "btn btn--ghost btn--sm",
        onClick: () => downloadCsv("students-import-template.csv", buildTemplateCsv(classes)),
      }, [icon("download"), "Download CSV Template"]),
    ]),
    el("label", { class: "modal__upload" }, [el("strong", {}, "Choose a student spreadsheet"), fileInput]),
    previewArea
  );
  const close = openModal({ title: "Import students", body, symbol: "upload_file", extraClass: "modal--wide" });

  // rowNumber -> action override ("create" | "update" | "skip"), so a
  // user's choice survives re-validation after they fix a field.
  const actionOverrides = new Map();
  let rawRows = [];

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    if (!file) return;
    previewArea.innerHTML = "";
    previewArea.append(el("div", { class: "loading-row" }, [spinner("sm", "dark"), " Reading spreadsheet…"]));

    let result;
    try {
      result = await parseStudentsFile(file);
    } catch {
      toast("Could not read that file.", "error");
      previewArea.innerHTML = "";
      return;
    }
    const { rows, error } = result;
    if (error) {
      previewArea.innerHTML = "";
      previewArea.append(el("div", { class: "empty-state" }, [icon("error", "empty-state__icon"), el("p", {}, error)]));
      return;
    }
    if (!rows.length) {
      previewArea.innerHTML = "";
      toast("No data rows found in that file.", "error");
      return;
    }
    rawRows = rows;
    actionOverrides.clear();
    renderPreview();
  });

  function annotate() {
    const annotated = validateStudentRows(rawRows, { classes, existingStudents: students, schoolName: settings?.schoolName || "" });
    for (const row of annotated) {
      if (row.status === "blocked") { row.action = "skip"; continue; }
      const override = actionOverrides.get(row.rowNumber);
      if (override) row.action = override;
    }
    return annotated;
  }

  function renderPreview() {
    previewArea.innerHTML = "";
    const annotated = annotate();
    const counts = { ready: 0, warning: 0, blocked: 0 };
    for (const r of annotated) counts[r.status]++;
    const importable = annotated.filter((r) => r.action !== "skip");

    previewArea.append(
      el("div", { style: "display:flex; gap:16px; align-items:center; margin-bottom:12px; flex-wrap:wrap;" }, [
        el("span", { class: "badge badge--success" }, `${counts.ready} ready`),
        el("span", { class: "badge badge--gold" }, `${counts.warning} need review`),
        el("span", { class: "badge badge--danger" }, `${counts.blocked} blocked`),
        counts.warning || counts.blocked
          ? el("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => downloadCsv("import-issues.csv", buildErrorReportCsv(annotated.filter((r) => r.status !== "ready"))) }, [icon("download"), "Download issues report"])
          : "",
      ])
    );

    const tableWrap = el("div", { class: "table-wrap table-wrap--responsive", style: "margin-bottom:16px; max-height:420px; overflow:auto;" });
    const table = el("table", {}, [
      el("thead", {}, el("tr", {}, [
        el("th", {}, ""), el("th", {}, "Status"), el("th", {}, "Full Name"), el("th", {}, "Adm. No."),
        el("th", {}, "Gender"), el("th", {}, "Grade"), el("th", {}, "Stream"), el("th", {}, "DOB"), el("th", {}, "Assessment No."), el("th", {}, "Issues"),
      ])),
    ]);
    const tbody = el("tbody", {});
    for (const row of annotated) tbody.append(renderPreviewRow(row));
    table.append(tbody);
    tableWrap.append(table);
    previewArea.append(tableWrap);

    previewArea.append(
      el("div", { style: "display:flex; justify-content:flex-end; gap:8px;" }, [
        el("button", {
          type: "button",
          class: "btn btn--primary",
          ...(importable.length ? {} : { disabled: "true" }),
          onClick: async (e) => {
            const restore = busyButton(e.currentTarget, "Importing…");
            try {
              const result = await commitStudentRows(profile.uid, importable);
              toast(`Imported ${result.created} new and updated ${result.updated} existing student(s).`, "success");
              close();
              await refresh(profile);
            } catch (err) {
              toast(err.message || "Import failed - nothing was changed for rows that didn't complete.", "error");
              restore();
            }
          },
        }, [icon("upload_file"), `Import ${importable.length} row${importable.length === 1 ? "" : "s"}`]),
      ])
    );

    // rowNumber -> raw field edit, then re-validate and redraw. `change`
    // fires on blur for text inputs (so it doesn't fight the user mid-
    // keystroke) and immediately for selects.
    function renderPreviewRow(row) {
      const tr = el("tr", {});
      const setRaw = (field, value) => { row.raw[field] = value; renderPreview(); };

      const nameInput = el("input", { value: row.raw.fullName, style: "min-width:140px;" });
      nameInput.addEventListener("change", () => setRaw("fullName", nameInput.value));

      const admInput = el("input", { value: row.data.admissionNumber, style: "min-width:110px;" });
      admInput.addEventListener("change", () => setRaw("admissionNumber", admInput.value));

      const genderSelect = el("select", {}, ["", "Male", "Female"].map((g) =>
        el("option", { value: g, ...(row.data.gender === g ? { selected: "true" } : {}) }, g || "—")
      ));
      genderSelect.addEventListener("change", () => setRaw("gender", genderSelect.value));

      const gradeSelect = el("select", {}, [
        el("option", { value: "" }, "—"),
        ...classes.map((c) => el("option", { value: c.grade, ...(row.data.grade === c.grade ? { selected: "true" } : {}) }, c.grade)),
      ]);
      gradeSelect.addEventListener("change", () => { row.raw.stream = ""; setRaw("grade", gradeSelect.value); });

      const cls = classes.find((c) => c.grade === row.data.grade);
      const streamSelect = el("select", {}, [
        el("option", { value: "" }, "—"),
        ...(cls?.streams || []).map((s) => el("option", { value: s, ...(row.data.stream === s ? { selected: "true" } : {}) }, s)),
      ]);
      streamSelect.addEventListener("change", () => setRaw("stream", streamSelect.value));

      const dobInput = el("input", { type: "text", value: row.raw.dob, placeholder: "YYYY-MM-DD", style: "min-width:100px;" });
      dobInput.addEventListener("change", () => setRaw("dob", dobInput.value));

      const assessInput = el("input", { value: row.raw.kcpeNumber || "", placeholder: "Optional", style: "min-width:110px;" });
      assessInput.addEventListener("change", () => setRaw("kcpeNumber", assessInput.value));

      const issuesCell = el("div", { style: "font-size:var(--fs-xs);" }, row.issues.map((i) => el("div", { class: i.level === "blocked" ? "text-red" : "text-muted" }, i.message)));

      let actionControl;
      if (row.status === "blocked") {
        actionControl = el("span", { class: "text-xs text-muted" }, "Fix required");
      } else if (row.duplicateOf) {
        actionControl = el("select", {}, [
          el("option", { value: "skip", ...(row.action === "skip" ? { selected: "true" } : {}) }, "Skip (duplicate)"),
          el("option", { value: "update", ...(row.action === "update" ? { selected: "true" } : {}) }, "Update existing"),
          el("option", { value: "create", ...(row.action === "create" ? { selected: "true" } : {}) }, "Add as new anyway"),
        ]);
        actionControl.addEventListener("change", () => { actionOverrides.set(row.rowNumber, actionControl.value); renderPreview(); });
      } else {
        const checkbox = el("input", { type: "checkbox", ...(row.action !== "skip" ? { checked: "true" } : {}) });
        checkbox.addEventListener("change", () => { actionOverrides.set(row.rowNumber, checkbox.checked ? "create" : "skip"); renderPreview(); });
        actionControl = checkbox;
      }

      tr.append(
        el("td", { "data-label": "Include" }, actionControl),
        el("td", { "data-label": "Status" }, el("span", { class: `badge badge--${STATUS_BADGE[row.status]}` }, STATUS_LABEL[row.status])),
        el("td", { "data-label": "Full Name" }, nameInput),
        el("td", { "data-label": "Adm. No." }, admInput),
        el("td", { "data-label": "Gender" }, genderSelect),
        el("td", { "data-label": "Grade" }, gradeSelect),
        el("td", { "data-label": "Stream" }, streamSelect),
        el("td", { "data-label": "DOB" }, dobInput),
        el("td", { "data-label": "Assessment No." }, assessInput),
        el("td", { "data-label": "Issues" }, issuesCell),
      );
      return tr;
    }
  }
}

function openStudentForm(profile, existing = null, onDone) {
  if (!classes.length && !existing) {
    toast("Please set up classes and streams under Academics before adding students.", "error");
    location.hash = "#/academics";
    return;
  }
  const isEdit = !!existing;
  const body = el("form", {});

  const gradeSelect = el("select", { id: "s-grade" }, classes.map((c) =>
    el("option", { value: c.grade, ...(c.grade === existing?.grade ? { selected: "true" } : {}) }, c.grade)
  ));
  const streamSelect = el("select", { id: "s-stream" });
  function fillStreams(grade) {
    streamSelect.innerHTML = "";
    const cls = classes.find((c) => c.grade === grade);
    (cls?.streams || []).forEach((s) =>
      streamSelect.append(el("option", { value: s, ...(s === existing?.stream ? { selected: "true" } : {}) }, s))
    );
  }
  fillStreams(existing?.grade || classes[0]?.grade);
  gradeSelect.addEventListener("change", (e) => fillStreams(e.target.value));

  const genderSelect = el("select", { id: "s-gender" }, [
    el("option", { value: "Male", ...(existing?.gender === "Male" ? { selected: "true" } : {}) }, "Male"),
    el("option", { value: "Female", ...(existing?.gender === "Female" ? { selected: "true" } : {}) }, "Female"),
  ]);

  const parentChecklist = el("div", { class: "checklist" });
  const selectedParentIds = new Set(existing?.parentIds || []);
  if (!parents.length) {
    parentChecklist.append(el("p", { class: "text-sm text-muted" }, "No parents yet - add one from the Parents page, then link them here."));
  }
  for (const p of parents) {
    const checkbox = el("input", { type: "checkbox", value: p.id, ...(selectedParentIds.has(p.id) ? { checked: "true" } : {}) });
    parentChecklist.append(el("label", { class: "checklist-item" }, [checkbox, `${p.fullName} (${p.relationship || "parent"})`]));
  }

  body.append(
    el("h4", {}, "Student details"),
    field("s-admissionNumber", "Admission Number", existing?.admissionNumber),
    field("s-fullName", "Full Name", existing?.fullName),
    el("div", { class: "field" }, [el("label", {}, "Gender"), genderSelect]),
    field("s-dob", "Date of Birth", existing?.dob, "date"),
    el("h4", {}, "Class and school history"),
    el("div", { class: "field" }, [el("label", {}, "Grade"), gradeSelect]),
    el("div", { class: "field" }, [el("label", {}, "Stream"), streamSelect]),
    field("s-previousSchool", "Previous School", existing?.previousSchool),
    field("s-kcpeNumber", "KCPE/Assessment Number", existing?.kcpeNumber),
    el("h4", {}, "Contact and care"),
    field("s-address", "Address", existing?.address),
    field("s-phone", "Phone", existing?.phone),
    el("div", { class: "field" }, [el("label", {}, "Medical Information"), el("textarea", { id: "s-medicalInfo", rows: "2" }, existing?.medicalInfo || "")]),
    isStarterPlan(getCurrentSchool())
      ? el("div", { class: "field" }, [el("label", {}, "Photo"), el("p", { class: "text-sm text-muted", style: "margin:0" }, "Upgrade to Growth to add student photos.")])
      : el("div", { class: "field" }, [el("label", {}, "Photo"), el("input", { type: "file", id: "s-photo", accept: "image/*" })]),
    el("div", { class: "field field--wide" }, [el("label", {}, "Linked Parents/Guardians"), parentChecklist]),
    el("button", { type: "submit", class: "btn btn--primary btn--block" }, [icon(isEdit ? "save" : "person_add"), isEdit ? "Save changes" : "Register student"]),
  );

  const close = openModal({ title: isEdit ? `Edit: ${existing.fullName}` : "New admission", body, symbol: isEdit ? "edit" : "person_add", extraClass: "modal--columns" });
  trackForm(body, { name: isEdit ? `Edit Student (${existing.fullName})` : "Student Admission Form" });

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fullName = val("s-fullName");
    const grade = gradeSelect.value;
    const stream = streamSelect.value;

    if (!fullName) return toast("Full Name is required.", "error");
    if (!grade) return toast("Please select a Grade.", "error");
    const cls = classes.find((c) => c.grade === grade);
    if (cls?.streams?.length && !stream) {
      return toast(`Stream is required for ${cls.grade}. Please choose a stream.`, "error");
    }

    const restore = busyButton(e.submitter, isEdit ? "Saving…" : "Registering…");
    const photoFile = document.getElementById("s-photo")?.files[0];
    const parentIds = Array.from(parentChecklist.querySelectorAll("input:checked")).map((c) => c.value);
    const data = {
      admissionNumber: val("s-admissionNumber"),
      fullName,
      gender: genderSelect.value,
      dob: val("s-dob"),
      grade: gradeSelect.value,
      stream: streamSelect.value,
      address: val("s-address"),
      phone: val("s-phone"),
      previousSchool: val("s-previousSchool"),
      kcpeNumber: val("s-kcpeNumber"),
      medicalInfo: document.getElementById("s-medicalInfo").value.trim(),
      parentIds,
    };
    try {
      if (isEdit) {
        await updateStudent(profile.uid, existing.id, data, photoFile, existing.parentIds || []);
        toast("Student updated.", "success");
        Object.assign(existing, data);
      } else {
        await registerStudent(profile.uid, data, photoFile);
        toast("Student registered.", "success");
      }
      close();
      await refresh(profile);
      onDone?.();
    } catch (err) {
      toast(err.message || "Could not save student.", "error");
      restore();
    }
  });
}

function field(id, label, value = "", type = "text") {
  if (type === "date") {
    return datePickerField(id, label, value, { maxDate: id === "s-dob" ? "today" : undefined });
  }
  return el("div", { class: "field" }, [el("label", { for: id }, label), el("input", { id, type, value: value || "" })]);
}
function val(id) {
  return document.getElementById(id).value.trim();
}

export function init() {}
