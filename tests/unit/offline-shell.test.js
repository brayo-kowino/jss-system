import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetWorkspace, rememberWorkspace, restoreWorkspace, resumeWorkspace, pauseWorkspace, saveSnapshot } from "../../js/services/offline-store.js";

const fixture = vi.hoisted(() => ({
  user: { uid: "office", metadata: { lastSignInTime: "login" } },
  profile: { uid: "office", role: "admin", schoolId: "S", fullName: "Sam K", status: "active" },
  school: { id: "S", schoolName: "Sample School", status: "active", subscriptionStatus: "active", subscriptionExpiresAt: "2099-01-01" },
  onlineView: vi.fn(), error: vi.fn(),
}));
vi.mock("../../js/services/fcm.service.js", () => ({}));
vi.mock("../../js/firebase-config.js", () => ({ db: {}, auth: { currentUser: fixture.user } }));
vi.mock("../../js/services/auth.service.js", () => ({
  getCurrentProfile: () => fixture.profile, getCurrentSchoolId: () => "S", getCurrentSchool: () => fixture.school,
  getAuthGateStatus: async () => null, ROLES: [{ value: "admin", label: "Administrator" }],
}));
vi.mock("../../js/error-handler.js", () => ({ showFatalError: fixture.error, renderInlineError: fixture.error }));
vi.mock("../../views/dashboard.js", () => ({ render: fixture.onlineView, init: fixture.onlineView }));
vi.mock("../../views/students.js", () => ({ render: fixture.onlineView }));
vi.mock("../../views/login.js", () => ({}));
vi.mock("../../js/services/network-health.service.js", () => ({
  subscribeNetworkHealth: () => () => {},
}));
vi.mock("../../views/marks.js", () => ({ render: () => document.createElement("input") }));
import { startRouter, renderRoute } from "../../js/router.js";
import { stopIdleTimeoutWatcher, stopShellListeners } from "../../js/components/shell.js";

beforeEach(async () => {
  document.body.innerHTML = '<div id="app"></div>';
  await rememberWorkspace(fixture.user, fixture.profile, fixture.school, Date.now() + 3600000, true);
  await saveSnapshot("students:S", [{ id: "1", status: "active", grade: "Grade 8", fullName: "Rowan" }], () => true);
  await saveSnapshot("classes:S", [{ grade: "Grade 8" }], () => true);
  await restoreWorkspace(fixture.user);
});
afterEach(async () => {
  stopShellListeners();
  stopIdleTimeoutWatcher();
  await forgetWorkspace();
  resumeWorkspace();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

it("mounts real offline navigation, a local dashboard, and a read-only roster on cold launch", async () => {
  history.replaceState(null, "", "/app/#/dashboard");
  await renderRoute();
  expect(fixture.error).not.toHaveBeenCalled();
  expect(document.querySelector(".shell--offline main")?.textContent).toContain("On this device");
  const visible = [...document.querySelectorAll(".nav-link")].filter(link => !link.hidden).map(link => link.dataset.route);
  expect(visible).toEqual(["/dashboard", "/attendance", "/students"]);
  history.replaceState(null, "", "/app/#/students");
  await renderRoute();
  expect(document.querySelector(".local-roster")?.textContent).toContain("Rowan");
  expect(fixture.onlineView).not.toHaveBeenCalled();
  expect(fixture.error).not.toHaveBeenCalled();
  resumeWorkspace();
  expect(document.querySelector(".shell--offline")).toBeNull();
  expect(document.querySelector('[data-route="/fees"]').hidden).toBe(false);
});

it("leaves a live editor mounted and restores online navigation after an interruption", async () => {
  for (const key of ["subjects:S", "assessments:S"]) await saveSnapshot(key, [], () => true);
  history.replaceState(null, "", "/app/#/marks");
  await renderRoute();
  startRouter();
  const editor = document.querySelector("main input");
  editor.value = "39";
  resumeWorkspace();
  expect(document.querySelector('[data-route="/fees"]').hidden).toBe(false);
  pauseWorkspace();
  window.dispatchEvent(new Event("offline"));
  await vi.waitFor(() => expect(document.querySelector('[data-route="/fees"]').hidden).toBe(true));
  expect(document.querySelector("main input")).toBe(editor);
  expect(editor.value).toBe("39");
  resumeWorkspace();
  expect(document.querySelector('[data-route="/fees"]').hidden).toBe(false);
  expect(document.querySelector("main input").value).toBe("39");
});
