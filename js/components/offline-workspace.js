import { disconnected, offlineState, readSnapshotEntry, snapshotKeys } from "../services/offline-store.js";
import { el, icon } from "../utils.js";

export const offlineMode = () => disconnected() || offlineState().suspended;
const tools = [
  ["/attendance", "fact_check", "Attendance", "Take roll call"],
  ["/marks", "edit_note", "Marks Entry", "Enter scores"],
  ["/students", "school", "Students", "Search the saved roster"],
  ["/timetable", "calendar_month", "Timetable", "View saved lessons"],
];

const canOpen = (profile, route) => profile.role !== "super_admin" &&
  (route?.allRoles || route?.roles?.includes(profile.role));

// Inspect only the names of saved snapshots. Never start a Firestore request
// to decide which tools to offer. The normal route and subscription gates run first.
export async function offlinePages(profile, school, routes) {
  const keys = await snapshotKeys(profile).catch(() => new Set());
  const has = name => keys.has(name + ":" + profile.schoolId);
  const teacher = ["class_teacher", "subject_teacher"].includes(profile.role);
  const teacherKey = "my_teacher:" + profile.schoolId + ":" + profile.uid;
  const record = teacher && keys.has(teacherKey) ? (await readSnapshotEntry(teacherKey, profile).catch(() => null))?.value : null;
  const linked = !teacher || (record?.userId === profile.uid && (record.status || "active") === "active");
  const teacherList = !["admin", "academic_master", "principal", "deputy_principal"].includes(profile.role)
    || keys.has("teachers:" + profile.schoolId + ":" + profile.uid);
  const roster = has("students") && linked;
  const starter = school?.subscriptionStatus !== "trial" && school?.subscriptionPlan?.toLowerCase() === "starter";
  const pages = new Set();
  if (canOpen(profile, routes["/dashboard"])) pages.add("/dashboard");
  const ready = {
    "/students": roster,
    "/attendance": roster && has("classes") && !starter,
    "/marks": roster && has("classes") && has("subjects") && has("assessments"),
    "/timetable": teacherList && has("classes") && has("subjects") && has("periods") && has("timetable_master") && has("timetable_room_mode"),
  };
  for (const [path] of tools) if (ready[path] && canOpen(profile, routes[path])) pages.add(path);
  return pages;
}

function dateLabel(ms) {
  return new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function termLabel(school) {
  return [school?.currentTerm, school?.currentAcademicYear].filter(Boolean).join(" · ");
}

function termDetail(school) {
  const today = new Date();
  const date = value => typeof value === "string" && /^\d{4}-\d\d-\d\d/.test(value)
    ? new Date(value.slice(0, 10) + "T00:00:00") : value?.toDate?.();
  const closing = date(school?.closingDate);
  if (!closing || Number.isNaN(+closing)) return "";
  const ended = closing < new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return (ended ? "Closed " : "Closes ") + closing.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

async function savedRoster(profile) {
  const id = profile.schoolId;
  const entry = await readSnapshotEntry("students:" + id, profile);
  if (!Array.isArray(entry?.value)) return null;
  let students = entry.value.filter(s => s.status === "active");
  if (profile.role === "class_teacher") {
    const teacher = (await readSnapshotEntry("my_teacher:" + id + ":" + profile.uid, profile))?.value;
    if (!teacher || teacher.userId !== profile.uid || (teacher.status || "active") !== "active") return null;
    const allowed = new Set((teacher.teachingAssignments || []).map(a => a.grade + "|" + (a.stream || "")));
    if (teacher.homeroom) allowed.add(teacher.homeroom);
    students = students.filter(s => allowed.has(s.grade + "|" + (s.stream || "")) || allowed.has(s.grade + "|"));
  }
  return { students, saved: entry.saved };
}

function rosterPanel({ students, saved }) {
  const list = el("div", { class: "local-roster__list" });
  const search = el("input", { type: "search", placeholder: "Search name or admission number", "aria-label": "Find a student" });
  const grade = el("select", { "aria-label": "Filter by grade" }, [
    el("option", { value: "" }, "All grades"),
    ...[...new Set(students.map(s => s.grade).filter(Boolean))].sort(natural).map(g => el("option", { value: g }, g)),
  ]);
  const count = el("span", { role: "status" });
  let page = 0;
  const size = 30;
  const back = el("button", { class: "btn btn--ghost btn--sm", onClick: () => { page--; draw(); } }, "Previous");
  const next = el("button", { class: "btn btn--ghost btn--sm", onClick: () => { page++; draw(); } }, "Next");
  const pages = el("div", { class: "local-roster__pages" }, [back, next]);
  function draw() {
    const needle = search.value.trim().toLowerCase();
    const rows = students.filter(s => (!grade.value || grade.value === s.grade) &&
      [s.fullName, s.admissionNumber].some(v => String(v || "").toLowerCase().includes(needle)));
    const start = page * size;
    count.textContent = rows.length > size ? `${start + 1}–${Math.min(start + size, rows.length)} of ${rows.length}` :
      `${rows.length} student${rows.length === 1 ? "" : "s"}`;
    pages.hidden = rows.length <= size;
    back.disabled = page === 0;
    next.disabled = start + size >= rows.length;
    list.replaceChildren(...rows.slice(start, start + size).map(s => el("div", { class: "local-roster__row" }, [
      el("div", {}, [el("strong", {}, s.fullName), el("small", {}, s.admissionNumber || "No admission number")]),
      el("span", {}, [s.grade, s.stream].filter(Boolean).join(" · ")),
    ])));
    if (!rows.length) list.append(el("p", {}, students.length ? "No students match these filters." : "No active students in this saved roster."));
  }
  function reset() { page = 0; draw(); }
  search.addEventListener("input", reset);
  grade.addEventListener("change", reset);
  draw();
  return el("section", { class: "local-panel local-roster" }, [
    el("div", { class: "local-heading" }, [el("h2", {}, "Students"), el("span", { class: "local-tag" }, "Read only")]),
    el("p", {}, "Active students · Saved " + dateLabel(saved) + ". Reconnect to open profiles or make changes."),
    el("div", { class: "local-roster__filters" }, [search, grade]),
    list, el("div", { class: "local-heading" }, [count, pages]),
  ]);
}

const natural = (a, b) => a.localeCompare(b, "en", { numeric: true });

function gradeSummary({ students, saved }) {
  const grades = new Map();
  for (const student of students) {
    const grade = student.grade || "Unassigned";
    grades.set(grade, (grades.get(grade) || 0) + 1);
  }
  const largest = Math.max(1, ...grades.values());
  return el("section", { class: "local-panel local-grades" }, [
    el("div", { class: "local-heading" }, [el("h3", {}, "Active students"), el("strong", {}, String(students.length))]),
    el("p", {}, "Roster saved " + dateLabel(saved)),
    ...[...grades].sort(([a], [b]) => natural(a, b)).map(([grade, n]) => el("div", { class: "local-grade" }, [
      el("span", {}, grade), el("div", {}, el("div", { style: "width:" + (n / largest * 100) + "%" })), el("strong", {}, String(n)),
    ])),
    el("a", { href: "#/students" }, ["View student list", icon("arrow_forward")]),
  ]);
}

export async function renderOfflineWorkspace({ profile, school, pages, path, title, routes = {} }) {
  const state = offlineState();
  const roster = pages.has("/students") ? await savedRoster(profile).catch(() => null) : null;
  const wrap = el("div", { class: "local-workspace", "data-offline-page": path });
  if (path === "/students" && roster) {
    wrap.append(rosterPanel(roster));
    return wrap;
  }
  const pending = state.pending;
  const actions = tools.filter(([key]) => pages.has(key) && key !== path && (key !== "/students" || roster));
  const onHome = path === "/dashboard";
  const firstName = profile.fullName?.trim().split(/\s+/)[0];
  const heading = onHome ? (firstName ? "Welcome, " + firstName : "Offline workspace") : (title || "This page") + " needs a connection";
  const description = !state.trusted
    ? "Reconnect to continue. To work offline later, enable offline access when signing in on a private device."
    : !actions.length ? "Open the pages you need while online to save them on this device for your next offline session."
    : !onHome ? "Reconnect to open this page. You can continue with the saved work below."
    : "You can keep working with saved data. Live updates resume when you reconnect.";
  wrap.append(el("section", { class: "local-panel local-hero" }, [
    el("div", {}, [
      el("div", { class: "local-kicker" }, [icon("wifi_off"), "Offline workspace"]),
      el("h2", {}, heading), el("p", {}, description),
    ]),
    termLabel(school) ? el("div", { class: "local-term" }, [
      el("strong", {}, termLabel(school)), el("span", {}, termDetail(school)),
    ]) : null,
  ]));
  const work = el("section", { class: "local-panel local-tools" }, [
    el("h3", {}, "On this device"),
    ...actions.map(([key, glyph, label, hint]) => el("a", { href: "#" + key }, [
      el("span", { class: "local-symbol" }, icon(glyph)),
      el("div", {}, [el("strong", {}, label), el("small", {}, hint)]), icon("chevron_right"),
    ])),
  ]);
  if (pending) {
    work.append(el("button", { type: "button", class: "btn btn--outline", onClick: async () => {
      const { reviewDrafts } = await import("./sync-review.js");
      reviewDrafts(offlineState().problem);
    } }, [icon("sync"), `Review ${pending} pending draft${pending === 1 ? "" : "s"}`]));
  }
  if (actions.some(([key]) => ["/marks", "/attendance"].includes(key))) {
    work.append(el("p", {}, "Drafts stay on this device until you reconnect and the app verifies your account."));
  }
  if (actions.length || pending) wrap.append(el("div", { class: "local-columns" }, [work, roster && path !== "/students" ? gradeSummary(roster) : null]));
  const missing = tools.filter(([key]) => canOpen(profile, routes[key]) && !pages.has(key) &&
    !(key === "/attendance" && school?.subscriptionStatus !== "trial" && school?.subscriptionPlan?.toLowerCase() === "starter"));
  if (state.trusted && missing.length && actions.length) {
    const labels = missing.map(([, , label]) => label).join(", ");
    wrap.append(el("p", { class: "local-help" },
      "To use " + labels + " offline, open the relevant class pages while connected on this device."));
  }
  if (!onHome && pages.has("/dashboard")) wrap.append(el("a", { href: "#/dashboard" }, [icon("arrow_back"), "Dashboard"]));
  return wrap;
}
