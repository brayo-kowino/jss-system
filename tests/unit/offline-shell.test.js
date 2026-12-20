import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetWorkspace, rememberWorkspace, restoreWorkspace, resumeWorkspace, pauseWorkspace, saveSnapshot } from "../../js/services/offline-store.js";

const fixture = vi.hoisted(() => ({
  user: { uid: "office", metadata: { lastSignInTime: "login" } },
  profile: { uid: "office", role: "admin", schoolId: "S", fullName: "Sam K", status: "active" },
  school: { id: "S", schoolName: "Sample School", status: "active", subscriptionStatus: "active", subscriptionExpiresAt: "2099-01-01" },
  onlineView: vi.fn(), error: vi.fn(),
}));
vi.mock("../../js/services/fcm.service.js", () => ({ registerFCMToken: vi.fn(async () => null) }));
vi.mock("../../js/firebase-config.js", () => ({ db: {}, auth: { currentUser: fixture.user } }));
vi.mock("../../js/services/auth.service.js", () => ({
  getCurrentProfile: () => fixture.profile, getCurrentSchoolId: () => "S", getCurrentSchool: () => fixture.school,
  getAuthGateStatus: async () => null, ROLES: [{ value: "admin", label: "Administrator" }],
}));
vi.mock("../../js/error-handler.js", () => ({ showFatalError: fixture.error, renderInlineError: fixture.error }));
vi.mock("../../views/dashboard.js", () => ({
  render: () => Object.assign(document.createElement("div"), { textContent: "School dashboard" }),
  init: vi.fn(),
}));
vi.mock("../../views/students.js", () => ({ render: fixture.onlineView }));
vi.mock("../../views/login.js", () => ({}));
vi.mock("../../js/services/network-health.service.js", () => ({
  subscribeNetworkHealth: () => () => {},
}));
vi.mock("../../js/services/login-approval.service.js", async (importOriginal) => ({
  ...await importOriginal(), watchPendingApprovals: () => () => {},
}));
vi.mock("../../js/services/notification.service.js", async (importOriginal) => ({
  ...await importOriginal(), subscribeToNotifications: () => () => {},
}));
vi.mock("../../js/services/platform-announcement.service.js", async (importOriginal) => ({
  ...await importOriginal(), subscribeToActiveAnnouncements: () => () => {},
}));
vi.mock("../../views/marks.js", () => ({ render: () => document.createElement("input"), init: vi.fn() }));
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

it("uses the regular dashboard and keeps offline navigation and the read-only roster on cold launch", async () => {
  history.replaceState(null, "", "/app/#/dashboard");
  await renderRoute();
  expect(fixture.error).not.toHaveBeenCalled();
  expect(document.querySelector(".shell--offline main")?.textContent).toContain("School dashboard");
  expect(document.querySelector(".shell--offline main [data-offline-page]")).toBeNull();
  const visible = [...document.querySelectorAll(".nav-link")].filter(link => !link.hidden).map(link => link.dataset.route);
  expect(visible).toEqual(["/dashboard", "/attendance", "/students"]);
  const currentLink = document.querySelector('nav a[aria-current="page"]');
  expect(currentLink.getAttribute("href")).toBe("#/dashboard");
  const groupToggle = currentLink.closest(".nav-group").querySelector("button");
  expect(groupToggle.getAttribute("aria-expanded")).toBe("true");
  groupToggle.click();
  expect(groupToggle.getAttribute("aria-expanded")).toBe("false");
  groupToggle.click();

  const profileButton = document.querySelector(".topbar__profile-btn");
  profileButton.click();
  expect(profileButton.getAttribute("aria-expanded")).toBe("true");
  const appearance = document.querySelector(".topbar__appearance-select");
  expect([...appearance.options].map(option => option.value)).toEqual(["system", "light", "dark"]);
  appearance.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(profileButton.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(profileButton);
  history.replaceState(null, "", "/app/#/students");
  await renderRoute();
  expect(document.querySelector(".local-roster")?.textContent).toContain("Rowan");
  expect(fixture.onlineView).not.toHaveBeenCalled();
  expect(fixture.error).not.toHaveBeenCalled();
  resumeWorkspace();
  expect(document.querySelector(".shell--offline")).toBeNull();
  expect(document.querySelector('[data-route="/fees"]').hidden).toBe(false);
});

it("preserves the dashboard and lets the session open a cached editor after the connection drops", async () => {
  for (const key of ["subjects:S", "assessments:S"]) await saveSnapshot(key, [], () => true);
  resumeWorkspace();
  history.replaceState(null, "", "/app/#/dashboard");
  await renderRoute();
  expect(fixture.error).not.toHaveBeenCalled();
  const dashboard = document.querySelector("main").firstElementChild;
  startRouter();
  pauseWorkspace();
  window.dispatchEvent(new Event("offline"));
  await vi.waitFor(() => expect(document.querySelector('[data-route="/fees"]').hidden).toBe(true));
  expect(document.querySelector("main").firstElementChild).toBe(dashboard);

  location.hash = "#/marks";
  const editor = await vi.waitFor(() => {
    const input = document.querySelector("main input");
    expect(input).not.toBeNull();
    return input;
  });
  expect(fixture.error).not.toHaveBeenCalled();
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
