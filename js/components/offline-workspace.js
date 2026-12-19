import { disconnected, offlineState, readSnapshotEntry, snapshotKeys } from "../services/offline-store.js";
import { getLastKnown } from "../services/query-cache.js";
import { el } from "../utils.js";

export const offlineMode = () => disconnected() || offlineState().suspended;

const canOpen = (profile, route) => profile.role !== "super_admin" &&
  (route?.allRoles || route?.roles?.includes(profile.role));

// Use data already loaded in this tab or stored by a previously trusted session.
export async function offlinePages(profile, school, routes) {
  const keys = await snapshotKeys(profile).catch(() => new Set());
  const available = key => keys.has(key) || getLastKnown(key) !== undefined;
  const has = name => available(name + ":" + profile.schoolId);
  const teacher = ["class_teacher", "subject_teacher"].includes(profile.role);
  const teacherKey = "my_teacher:" + profile.schoolId + ":" + profile.uid;
  const record = teacher ? await cachedEntry(teacherKey, profile).then(entry => entry?.value) : null;
  const linked = !teacher || (record?.userId === profile.uid && (record.status || "active") === "active");
  const teacherList = !["admin", "academic_master", "principal", "deputy_principal"].includes(profile.role)
    || available("teachers:" + profile.schoolId + ":" + profile.uid);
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
  for (const [path, cached] of Object.entries(ready)) {
    if (cached && canOpen(profile, routes[path])) pages.add(path);
  }
  return pages;
}

function dateLabel(ms) {
  return new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

async function cachedEntry(key, profile) {
  const value = getLastKnown(key);
  if (value !== undefined) return { value };
  return readSnapshotEntry(key, profile).catch(() => null);
}

async function savedRoster(profile) {
  const id = profile.schoolId;
  const entry = await cachedEntry("students:" + id, profile);
  if (!Array.isArray(entry?.value)) return null;
  let students = entry.value.filter(s => s.status === "active");
  if (profile.role === "class_teacher") {
    const teacher = (await cachedEntry("my_teacher:" + id + ":" + profile.uid, profile))?.value;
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
    el("p", {}, (saved ? "Roster saved " + dateLabel(saved) + ". " : "") + "Reconnect to open profiles or make changes."),
    el("div", { class: "local-roster__filters" }, [search, grade]),
    list, el("div", { class: "local-heading" }, [count, pages]),
  ]);
}

const natural = (a, b) => a.localeCompare(b, "en", { numeric: true });

export async function renderOfflineRoster(profile) {
  const roster = await savedRoster(profile);
  if (!roster) throw Object.assign(new Error("Reconnect to load the student roster."), { code: "unavailable" });
  return el("div", { class: "local-workspace", "data-offline-page": "/students" }, rosterPanel(roster));
}
