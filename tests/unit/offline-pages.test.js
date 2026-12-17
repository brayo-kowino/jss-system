import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetWorkspace, pauseWorkspace, rememberWorkspace, restoreWorkspace, resumeWorkspace, saveSnapshot } from "../../js/services/offline-store.js";
import { offlinePages, renderOfflineWorkspace } from "../../js/components/offline-workspace.js";

const user = { uid: "staff", metadata: { lastSignInTime: "now" } };
const school = { id: "S", currentTerm: "Term 3", currentAcademicYear: "2026", closingDate: "2025-10-15",
  openingDate: "2026-01-12", email: "private@school.example", principalName: "Principal" };
const admin = { uid: user.uid, fullName: "Sam K", status: "active", role: "admin", schoolId: "S" };
const rows = [
  { id: "1", fullName: "Student A", status: "active", grade: "Grade 8", stream: "East", admissionNumber: "ABC", phone: "private" },
  { id: "2", fullName: "Student B", status: "active", grade: "Grade 9", stream: "West", admissionNumber: "XYZ" },
  { id: "3", fullName: "Former", status: "graduated", grade: "Grade 9" },
];
const routes = {
  "/dashboard": { roles: ["admin", "bursar"] }, "/students": { roles: ["admin", "class_teacher"] },
  "/attendance": { roles: ["admin", "class_teacher"] }, "/marks": { roles: ["admin", "class_teacher"] },
  "/timetable": { allRoles: true }, "/fees": { roles: ["admin", "bursar"] },
};
async function prepare(profile = admin) {
  await rememberWorkspace(user, profile, school, Date.now() + 3600000, true);
  await saveSnapshot("students:S", rows, () => true);
  await saveSnapshot("classes:S", [], () => true);
  const session = await restoreWorkspace(user);
  return { ...session, pages: await offlinePages(profile, session.school, routes) };
}
beforeEach(() => pauseWorkspace());
afterEach(async () => { await forgetWorkspace(); resumeWorkspace(); });

it("uses the saved calendar and class counts without setup, financial guesses or unavailable actions", async () => {
  const session = await prepare();
  expect(session.school).toMatchObject({ closingDate: school.closingDate, openingDate: school.openingDate });
  expect(session.school.email).toBeUndefined();
  expect(session.school.principalName).toBeUndefined();
  const home = await renderOfflineWorkspace({ ...session, path: "/dashboard" });
  expect(home.textContent).toContain("Closed 15 Oct 2025");
  expect(home.textContent).toContain("Roster saved");
  expect(home.textContent).not.toMatch(/Unavailable|Setup|Record Fee|Ready for Fee|Former/);
  expect(home.querySelector(".local-grades strong").textContent).toBe("2");
  expect(home.querySelector('a[href="#/attendance"]')).toBeTruthy();
  expect(home.querySelector('a[href="#/marks"]')).toBeNull();
  expect(home.querySelector('a[href="#/fees"]')).toBeNull();
});

it("filters the active read-only roster by name, admission number and grade without exposing full profiles", async () => {
  const session = await prepare();
  const page = await renderOfflineWorkspace({ ...session, path: "/students" });
  expect(page.querySelectorAll(".local-roster__row")).toHaveLength(2);
  expect(page.textContent).not.toMatch(/private|Former|Edit|Admit/);
  const input = page.querySelector("input");
  input.value = "abc";
  input.dispatchEvent(new Event("input"));
  expect(page.textContent).toContain("Student A");
  expect(page.textContent).not.toContain("Student B");
  const grade = page.querySelector("select");
  grade.value = "Grade 9";
  grade.dispatchEvent(new Event("change"));
  expect(page.textContent).toContain("No students match");
});

it("limits a class teacher to saved assignments, even with a school-wide cached roster", async () => {
  const teacher = { ...admin, role: "class_teacher" };
  const session = await prepare(teacher);
  expect(session.pages.has("/students")).toBe(false);
  await saveSnapshot("my_teacher:S:staff", { userId: "staff", status: "active", homeroom: "Grade 8|East" }, () => true);
  const pages = await offlinePages(teacher, school, routes);
  const page = await renderOfflineWorkspace({ ...session, pages, path: "/students" });
  expect(page.textContent).toContain("Student A");
  expect(page.textContent).not.toContain("Student B");
  expect(await offlinePages({ ...teacher, uid: "other" }, school, routes)).not.toContain("/students");
});

it("offers only saved, permitted tools and gives a useful destination for an online-only deep link", async () => {
  const session = await prepare({ ...admin, role: "bursar" });
  expect([...session.pages]).toEqual(["/dashboard"]);
  const page = await renderOfflineWorkspace({ ...session, title: "Fees", path: "/fees" });
  expect(page.querySelector('a[href="#/dashboard"]')).toBeTruthy();
  expect(page.textContent).not.toMatch(/Grade 8|Student A|Attendance|Marks Entry/);
});

it("keeps missing data distinct from a saved empty roster and hides drafts after logout", async () => {
  const session = await prepare();
  await saveSnapshot("students:S", [], () => true);
  const empty = await renderOfflineWorkspace({ ...session, path: "/students" });
  expect(empty.textContent).toContain("No active students");
  await forgetWorkspace();
  const locked = await renderOfflineWorkspace({ ...session, path: "/students", title: "Students", pages: await offlinePages(admin, school, routes) });
  expect(locked.textContent).toContain("Reconnect");
  expect(locked.textContent).not.toContain("No active students");
});
