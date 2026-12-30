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
  getCurrentProfile: () => fixture.profile, getCurrentSchoolId: () => "S", getCurrentSchool: () => fixture.currentSchool,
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
import { renderShell, stopIdleTimeoutWatcher, stopShellListeners } from "../../js/components/shell.js";
import { clearDirtyTrackers, isFormDirty, setDirty } from "../../js/services/unsaved-changes.service.js";

const sidebarLinks = () => [...document.querySelectorAll(".sidebar .nav-link")]
  .filter(link => !link.hidden && !link.closest(".nav-group").hidden)
  .map(link => link.getAttribute("href"));

beforeEach(async () => {
  document.body.innerHTML = '<div id="app"></div>';
  fixture.currentSchool = { ...fixture.school };
  await rememberWorkspace(fixture.user, fixture.profile, fixture.school, Date.now() + 3600000, true);
  await saveSnapshot("students:S", [{ id: "1", status: "active", grade: "Grade 8", fullName: "Rowan" }], () => true);
  await saveSnapshot("classes:S", [{ grade: "Grade 8" }], () => true);
  await restoreWorkspace(fixture.user);
});
afterEach(async () => {
  stopShellListeners();
  stopIdleTimeoutWatcher();
  clearDirtyTrackers();
  await forgetWorkspace();
  resumeWorkspace();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

it("renders school branding on the first shell paint and updates it in place", () => {
  fixture.currentSchool.logoUrl = "/school-seal.png";
  renderShell(document.getElementById("app"), fixture.profile, "/dashboard");
  const name = document.querySelector(".topbar__school-name");
  const logo = document.querySelector(".sidebar__seal-mount");
  expect(name.textContent).toBe(fixture.school.schoolName);
  expect(logo.querySelector("img").getAttribute("src")).toBe("/school-seal.png");
  expect(document.title).toBe(fixture.school.schoolName);

  fixture.currentSchool = { ...fixture.currentSchool, schoolName: "New School Name", logoUrl: "" };
  window.dispatchEvent(new Event("school-changed"));
  expect(name.textContent).toBe("New School Name");
  expect(name.title).toBe("New School Name");
  expect(logo.querySelector("img").getAttribute("src")).toBe("/assets/logo.png");
  expect(document.title).toBe("New School Name");
});

it("keeps the normal sidebar on cold offline launch and checks availability when opening a page", async () => {
  history.replaceState(null, "", "/app/#/dashboard");
  await renderRoute();
  expect(fixture.error).not.toHaveBeenCalled();
  expect(document.querySelector(".shell--offline main")?.textContent).toContain("School dashboard");
  expect(document.querySelector(".shell--offline main [data-offline-page]")).toBeNull();
  const links = sidebarLinks();
  expect(links).toEqual(expect.arrayContaining(["#/dashboard", "#/attendance", "#/timetable", "#/students", "#/fees", "#/settings"]));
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

  history.replaceState(null, "", "/app/#/fees");
  await renderRoute();
  expect(fixture.error).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({
    code: "unavailable", message: "Reconnect to load this page.",
  }), expect.objectContaining({ offline: true }));
  expect(sidebarLinks()).toEqual(links);
  fixture.error.mockClear();

  history.replaceState(null, "", "/app/#/students");
  await renderRoute();
  expect(document.querySelector(".local-roster")?.textContent).toContain("Rowan");
  expect(fixture.onlineView).not.toHaveBeenCalled();
  expect(fixture.error).not.toHaveBeenCalled();
  resumeWorkspace();
  expect(document.querySelector(".shell--offline")).toBeNull();
  expect(sidebarLinks()).toEqual(links);
});

it("opens cached pages and keeps unsaved edits when clicking an unavailable page offline", async () => {
  for (const key of ["subjects:S", "assessments:S"]) await saveSnapshot(key, [], () => true);
  resumeWorkspace();
  history.replaceState(null, "", "/app/#/dashboard");
  await renderRoute();
  expect(fixture.error).not.toHaveBeenCalled();
  const dashboard = document.querySelector("main").firstElementChild;
  const sidebar = document.querySelector(".sidebar");
  const links = sidebarLinks();
  startRouter();
  pauseWorkspace();
  window.dispatchEvent(new Event("offline"));
  await vi.waitFor(() => expect(document.querySelector(".shell--offline")).not.toBeNull());
  expect(document.querySelector(".sidebar")).toBe(sidebar);
  expect(sidebarLinks()).toEqual(links);
  expect(document.querySelector("main").firstElementChild).toBe(dashboard);

  sidebar.querySelector('[href="#/marks"]').click();
  const editor = await vi.waitFor(() => {
    const input = document.querySelector("main input");
    expect(input).not.toBeNull();
    return input;
  });
  expect(fixture.error).not.toHaveBeenCalled();
  editor.value = "39";
  resumeWorkspace();
  expect(document.querySelector(".shell--offline")).toBeNull();
  expect(sidebarLinks()).toEqual(links);
  pauseWorkspace();
  window.dispatchEvent(new Event("offline"));
  await vi.waitFor(() => expect(document.querySelector(".shell--offline")).not.toBeNull());
  expect(sidebarLinks()).toEqual(links);
  expect(document.querySelector("main input")).toBe(editor);
  expect(editor.value).toBe("39");

  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  try {
    setDirty();
    document.querySelector('.sidebar [href="#/fees"]').click();
    await vi.waitFor(() => expect(document.querySelector("#toast-root [role=status]")?.textContent).toBe("Reconnect to open this page."));
    expect(location.hash).toBe("#/marks");
    expect(document.querySelector('.sidebar [aria-current="page"]').getAttribute("href")).toBe("#/marks");
    expect(document.querySelector("main input")).toBe(editor);
    expect(editor.value).toBe("39");
    expect(isFormDirty()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(fixture.error).not.toHaveBeenCalled();

    location.hash = "#/settings?tab=calendar";
    await vi.waitFor(() => expect(document.querySelectorAll("#toast-root [role=status]")).toHaveLength(2));
    expect(location.hash).toBe("#/marks");
    expect(document.querySelector("main input")).toBe(editor);
    expect(isFormDirty()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }

  resumeWorkspace();
  expect(document.querySelector(".shell--offline")).toBeNull();
  expect(sidebarLinks()).toEqual(links);
  expect(document.querySelector("main input").value).toBe("39");
});
