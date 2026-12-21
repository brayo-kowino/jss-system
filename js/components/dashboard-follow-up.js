import { el, icon, formatDate } from "../utils.js";
import { buildDeepLink } from "../services/deep-link.service.js";
import { formatKES, listRecentPayments } from "../services/fee.service.js";
import { reportModeLabel } from "../services/grading.service.js";
import { listPublishedReleases } from "../services/release.service.js";
import { getTermStatus, schoolDate } from "../services/term-calendar.js";
import { DAYS } from "../services/timetable-rules.js";
import { openModal } from "./modal.js";

const shortDateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const shortDate = date => el("time", { datetime: date }, shortDateFormat.format(new Date(date)));

export function buildTermProgress(term, canEditCalendar) {
  let label = "Not set";
  let detail = null;
  let progress = null;
  if (term.phase === "upcoming") {
    label = ["Opens ", shortDate(term.begins)];
  } else if (term.phase === "in-session") {
    label = "In session";
    if (term.closes) {
      detail = term.daysLeft === 0 ? "Closes today" : ["Closes ", shortDate(term.closes)];
      progress = el("div", { class: "hero-progress-track", "aria-hidden": "true" }, [
        el("div", { style: `height: 100%; width: ${term.progress}%; background: var(--color-primary-700); border-radius: 4px;` }),
      ]);
    }
  } else if (term.phase === "closed") {
    label = "Closed";
    detail = ["Closed ", shortDate(term.closes)];
  }

  if (term.invalidClosingDate) detail = "Review the closing date";
  else if (term.phase === "unset" && canEditCalendar) detail = "Configure in Settings";
  const canFix = canEditCalendar && (term.invalidClosingDate || term.phase === "unset");
  return el("div", { class: "hero-term-progress" }, [
    el("span", { class: "hero-term-progress__heading" }, "Term Progress"),
    el("strong", { class: "hero-term-progress__status text-primary" }, label),
    detail && (canFix
      ? el("a", { class: "hero-term-progress__detail", href: buildDeepLink("/settings", { tab: "calendar" }) }, detail)
      : el("span", { class: "hero-term-progress__detail" }, detail)),
    progress,
  ]);
}

function dashboardCard(title, body, action, className = "") {
  return el("section", { class: `md3-card dashboard-follow-up-card ${className}`.trim() }, [
    el("div", { class: "md3-card__header" }, [el("h3", { class: "md3-card__title" }, title), action]),
    body,
  ]);
}

function taskLink({ iconName, label, detail, path, params }) {
  return el("li", {}, el("a", {
    class: "dashboard-task",
    href: buildDeepLink(path, params),
  }, [
    icon(iconName, "dashboard-task__icon"),
    el("span", { class: "dashboard-task__copy" }, [
      el("strong", {}, label), detail ? el("span", { class: "dashboard-row__detail" }, detail) : null,
    ]),
    icon("chevron_right", "dashboard-task__chevron"),
  ]));
}

export function buildQuickInsights({
  canOpen, assessments, attendance, activeStudents, feeCount, settings, today, termOpen,
}) {
  const tasks = [];
  const first = activeStudents[0];
  const onlyCohort = first?.grade && activeStudents.every(student =>
    student.grade === first.grade && (student.stream || "") === (first.stream || ""))
    ? { grade: first.grade, stream: first.stream } : {};
  const open = assessments.filter(({ status }) => status === "open");
  if (open.length && (canOpen("/marks") || canOpen("/assessments"))) {
    const canEnter = canOpen("/marks");
    const action = canEnter ? "Enter marks" : "Review open assessments";
    const openCount = `${open.length} open ${open.length === 1 ? "assessment" : "assessments"}`;
    const showBoth = canEnter && open.length === 2 && open.every(({ id, name }) => id && name);
    const entries = showBoth ? open : [open.length === 1 ? open[0] : null];
    for (const assessment of entries) {
      const grade = assessment?.grades?.length === 1 ? assessment.grades[0] : undefined;
      tasks.push({
        iconName: canEnter ? "edit_note" : "assignment",
        label: showBoth ? assessment.name : action,
        detail: showBoth ? action : assessment?.name || openCount,
        path: canEnter ? "/marks" : "/assessments",
        params: canEnter ? { tab: "entry", assessment: assessment?.id, grade } : { status: "open" },
      });
    }
  }
  if (termOpen && canOpen("/attendance") && !attendance.failed && activeStudents.length &&
      (DAYS.includes(weekdayName(today)) || attendance.marked > 0)) {
    const { marked, present } = attendance;
    const attendanceRate = marked ? Math.round((present / activeStudents.length) * 100) : null;
    const outstanding = marked < activeStudents.length;
    if (outstanding || attendanceRate < 90) {
      tasks.push({
        iconName: "fact_check",
        label: outstanding ? (marked ? "Finish today’s roll call" : "Start today’s roll call") : "Review today’s attendance",
        detail: outstanding ? `${marked} of ${activeStudents.length} marked` : `${attendanceRate}% present`,
        path: "/attendance",
        params: { ...onlyCohort, date: today },
      });
    }
  }
  if (feeCount > 0 && canOpen("/fees")) {
    tasks.push({
      iconName: "payments",
      label: "Review outstanding fees",
      detail: `${feeCount} ${feeCount === 1 ? "student" : "students"} with balances`,
      path: "/fees",
      params: { ...onlyCohort, status: "pending", academicYear: settings.currentAcademicYear, term: settings.currentTerm },
    });
  }
  return dashboardCard("Quick Insights", tasks.length
    ? el("ul", { class: "dashboard-rows" }, tasks.map(taskLink))
    : el("p", { class: "dashboard-row__detail" }, "No tasks to show right now."),
  null, "md3-alerts-card");
}

function weekdayName(date) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
}

function calendarCountdown(date, today) {
  const days = (Date.parse(date) - Date.parse(today)) / 86400000;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

export function buildSchoolCalendar(settings, today, canOpen) {
  const term = getTermStatus(settings, today);
  const milestones = [
    ["Current term begins", term.begins], ["School closes", term.closes],
    ["Next term begins", schoolDate(settings.openingDate)],
  ].map(([label, date]) => ({ label, date }))
    .filter(({ date }) => date).sort((a, b) => a.date.localeCompare(b.date));
  const upcoming = milestones.filter(({ date }) => date >= today);
  const dateRows = (items, showCountdown = false) => el("ul", { class: "dashboard-rows" }, items.map(({ label, date }) =>
    el("li", { class: "dashboard-calendar-row" }, [
      el("time", { datetime: date }, formatDate(`${date}T00:00:00`)),
      el("span", { class: "dashboard-calendar-row__copy" }, [
        el("strong", {}, label),
        showCountdown ? el("span", { class: "dashboard-row__detail" }, calendarCountdown(date, today)) : null,
      ]),
    ])));
  const editLink = () => canOpen("/settings")
    ? el("a", { class: "btn btn--outline btn--sm", href: buildDeepLink("/settings", { tab: "calendar" }) }, "Edit calendar")
    : null;
  const viewCalendar = milestones.length ? el("button", {
    type: "button", class: "btn btn--outline btn--xs",
    onClick: () => {
      const edit = editLink();
      const dismiss = () => close({ immediate: true });
      const close = openModal({
        title: "School Calendar", symbol: "calendar_month",
        body: el("div", {}, [dateRows(milestones), edit]),
        onClose: () => window.removeEventListener("hashchange", dismiss),
      });
      window.addEventListener("hashchange", dismiss);
      edit?.addEventListener("click", () => close());
    },
  }, "View calendar") : editLink();
  const day = weekdayName(today);
  const timetable = canOpen("/timetable") && DAYS.includes(day) && term.phase === "in-session"
    ? el("a", {
        class: "dashboard-timetable-link",
        href: buildDeepLink("/timetable", { day }),
      }, [icon("schedule"), "View timetable", icon("chevron_right")])
    : null;
  return dashboardCard("School Calendar", el("div", {}, [
    upcoming.length ? dateRows(upcoming, true)
      : el("p", { class: "dashboard-row__detail" }, "No upcoming school dates are set."),
    timetable,
  ]), viewCalendar);
}

export function buildRecentActivity({ students, settings, today, canOpen, showReceipts, showReleases, offline }) {
  const dateOrder = (a, b) => b.date.localeCompare(a.date);
  const limit = 6;
  const admissions = (canOpen("/students") ? students : []).map(student => ({
    label: student.fullName || "New learner",
    detail: ["Admission", [student.grade, student.stream].filter(Boolean).join(" ")].filter(Boolean).join(" · "),
    iconName: "person_add",
    date: schoolDate(student.admissionDate ?? student.createdAt),
    href: !offline && student.id ? buildDeepLink("/students", { id: student.id }) : null,
  })).filter(({ date }) => date && date <= today).sort(dateOrder).slice(0, limit);
  const body = el("div");
  const sources = [];
  if (!offline && showReceipts && canOpen("/fees")) sources.push(listRecentPayments(limit).then(payments =>
    payments.map(payment => ({
      label: `${formatKES(payment.amount)} fee payment`,
      detail: payment.studentName,
      iconName: "receipt_long",
      date: schoolDate(payment.date),
      href: buildDeepLink("/fees", { receiptId: payment.id }),
    }))));
  if (!offline && showReleases && settings.currentAcademicYear && settings.currentTerm) {
    const path = canOpen("/release-results") ? "/release-results" : canOpen("/reports") ? "/reports" : null;
    if (path) sources.push(listPublishedReleases({ academicYear: settings.currentAcademicYear, term: settings.currentTerm }).then(releases =>
      releases.map(({ grade, academicYear, term, reportMode, releasedAt }) => ({
        label: `Results released · ${grade}`,
        detail: reportModeLabel(reportMode),
        iconName: "published_with_changes",
        date: schoolDate(releasedAt),
        href: buildDeepLink(path, { grade, academicYear, term, reportMode }),
      }))));
  }

  function renderActivity(items, loading, failed = false) {
    const entries = items.filter(({ date }) => date && date <= today).sort(dateOrder).slice(0, limit);
    body.replaceChildren(entries.length ? el("ul", { class: "dashboard-rows" }, entries.map(item => {
      const content = [
        icon(item.iconName, "dashboard-task__icon"),
        el("span", { class: "dashboard-task__copy" }, [
          el("strong", {}, item.label),
          item.detail ? el("span", { class: "dashboard-row__detail" }, item.detail) : null,
        ]),
        el("time", { datetime: item.date }, formatDate(item.date)),
      ];
      return el("li", {}, item.href ? el("a", { class: "dashboard-activity-row", href: item.href }, content)
        : el("div", { class: "dashboard-activity-row" }, content));
    })) : el("p", { class: "dashboard-row__detail" },
      loading ? "Loading recent activity…" : failed || offline ? "Some activity is unavailable." : "No recent activity to show."));
    if (failed && entries.length) body.append(el("p", { class: "dashboard-row__detail" }, "Some activity couldn’t load."));
  }

  renderActivity(admissions, sources.length > 0);
  if (sources.length) void Promise.allSettled(sources).then(results => {
    const entries = results.flatMap(result => result.status === "fulfilled" ? result.value : []);
    renderActivity([...admissions, ...entries], false, results.some(result => result.status === "rejected"));
  });
  return dashboardCard("Recent Activity", body);
}
