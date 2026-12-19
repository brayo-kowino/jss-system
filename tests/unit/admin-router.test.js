import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  profile: vi.fn(), gate: vi.fn(), approval: vi.fn(), schools: vi.fn(), tickets: vi.fn(),
  support: vi.fn(), stopTickets: vi.fn(), stopApprovals: vi.fn(), fatal: vi.fn(),
}));

vi.mock("../../js/services/auth.service.js", () => ({
  getCurrentProfile: state.profile, getAuthGateStatus: state.gate, login: vi.fn(), requestPasswordReset: vi.fn(), logout: vi.fn(),
}));
vi.mock("../../js/firebase-config.js", () => ({ auth: {} }));
vi.mock("../../js/components/auth-gate.js", () => ({
  renderApprovalGate: state.approval, renderTwoFactorGate: vi.fn(), renderDeviceLimitGate: vi.fn(), renderRegistrationErrorGate: vi.fn(),
}));
vi.mock("../../js/components/device-approval.js", () => ({ watchDeviceApprovals: () => state.stopApprovals }));
vi.mock("../../js/services/school.service.js", () => ({ listSchools: state.schools }));
vi.mock("../../js/services/support.service.js", () => ({
  listAllPlatformTickets: state.tickets, subscribeToPlatformTickets: () => state.stopTickets,
}));
vi.mock("../../js/services/subscription.service.js", () => ({ getSubscriptionState: school => ({
  active: school.subscriptionStatus === "active", suspended: school.status === "suspended",
}) }));
vi.mock("../../views/platform-tickets.js", () => ({ render: state.support, init: vi.fn() }));
vi.mock("../../js/error-handler.js", () => ({ showFatalError: state.fatal, renderInlineError: vi.fn() }));

import { renderAdminRoute } from "../../js/admin/router.js";
import { closeAdminShell } from "../../js/admin/shell.js";

const admin = { uid: "platform", fullName: "System Operator", role: "super_admin" };
const root = () => document.getElementById("app");

beforeEach(() => {
  vi.resetAllMocks();
  history.replaceState(null, "", "/admin/");
  document.body.innerHTML = '<div id="app"></div>';
  state.profile.mockReturnValue(admin);
  state.gate.mockResolvedValue(null);
  state.schools.mockResolvedValue([{ status: "active", subscriptionStatus: "active" }, { status: "suspended" }]);
  state.tickets.mockResolvedValue([{ id: "support-42", status: "open", subject: "School access" }]);
  state.support.mockImplementation(() => document.createElement("section"));
});

afterEach(() => {
  closeAdminShell();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("keeps an anonymous visitor on the admin sign-in screen without loading platform data", async () => {
  state.profile.mockReturnValue(null);
  history.replaceState(null, "", "/admin/#/platform-tickets?ticket=support-42");
  await renderAdminRoute();
  expect(root().querySelector(".admin-login form")).toBeTruthy();
  expect(document.title).toBe("Eeskia Admin");
  expect(location.hash).toBe("#/platform-tickets?ticket=support-42");
  expect(state.support).not.toHaveBeenCalled();
});

it("sends a signed-in school administrator to the school app before checking platform access", async () => {
  state.profile.mockReturnValue({ uid: "school", role: "admin", schoolId: "school" });
  const redirect = vi.spyOn(location, "replace").mockImplementation(() => {});
  await renderAdminRoute();
  expect(redirect).toHaveBeenCalledWith("/app/");
  expect(state.gate).not.toHaveBeenCalled();
  expect(state.schools).not.toHaveBeenCalled();
});

it("blocks the platform shell and data until device approval clears", async () => {
  const gate = { type: "approval", uid: admin.uid };
  state.gate.mockResolvedValue(gate);
  await renderAdminRoute();
  expect(state.approval).toHaveBeenCalledWith(gate, renderAdminRoute);
  expect(root().querySelector(".admin-console")).toBeNull();
  expect(state.schools).not.toHaveBeenCalled();
});

it("mounts an admin overview and reuses its shell on a support ticket deep link", async () => {
  await renderAdminRoute();
  const shell = root().querySelector(".admin-console");
  expect(shell.querySelector("h1").textContent).toBe("Overview");
  expect(shell.querySelectorAll(".admin-overview__metric")).toHaveLength(4);
  expect(shell.querySelector('a[href="#/platform-tickets?ticket=support-42"]')).toBeTruthy();
  expect(root().querySelector(".shell")).toBeNull();

  history.replaceState(null, "", "/admin/#/platform-tickets?ticket=support-42");
  await renderAdminRoute();
  expect(root().querySelector(".admin-console")).toBe(shell);
  expect(shell.querySelector('[aria-current="page"]').textContent).toContain("Support tickets");
  expect(state.support).toHaveBeenCalledWith(expect.objectContaining({ params: { ticket: "support-42" } }));
  expect(state.fatal).not.toHaveBeenCalled();
});

it("keeps school routes out of the admin console", async () => {
  history.replaceState(null, "", "/admin/#/marks");
  await renderAdminRoute();
  expect(root().querySelector("h1").textContent).toBe("Page not found");
  expect(state.schools).not.toHaveBeenCalled();
});
