import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  profile: vi.fn(), gate: vi.fn(), approval: vi.fn(), schools: vi.fn(), tickets: vi.fn(),
  support: vi.fn(), stopTickets: vi.fn(), stopApprovals: vi.fn(), fatal: vi.fn(),
  logs: vi.fn(), maintenance: vi.fn(), confirmOnline: vi.fn(),
  assetSession: vi.fn(), inlineError: vi.fn(),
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
  listAllPlatformTickets: state.tickets, subscribeToPlatformTickets: () => state.stopTickets, listErrorLogs: state.logs,
}));
vi.mock("../../js/services/connectivity.js", () => ({ confirmOnline: state.confirmOnline, connectionQuality: () => "online" }));
vi.mock("../../js/services/maintenance.service.js", () => ({ fetchMaintenanceStatus: state.maintenance }));
vi.mock("../../js/services/subscription.service.js", () => ({ getSubscriptionState: school => ({
  active: school.subscriptionStatus === "active", suspended: school.status === "suspended",
}) }));
vi.mock("../../views/platform-tickets.js", () => ({ render: state.support, init: vi.fn() }));
vi.mock("../../js/services/workspace-asset-session.js", () => ({ ensureWorkspaceAssetSession: state.assetSession }));
vi.mock("../../js/error-handler.js", () => ({ showFatalError: state.fatal, renderInlineError: state.inlineError, reportError: vi.fn() }));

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
  state.assetSession.mockResolvedValue(undefined);
  state.schools.mockResolvedValue([{ status: "active", subscriptionStatus: "active" }, { status: "suspended" }]);
  state.tickets.mockResolvedValue([{ id: "support-42", status: "open", subject: "School access" }]);
  state.logs.mockResolvedValue([{ severity: "critical", createdAt: new Date() }, { severity: "warning", createdAt: new Date(0) }]);
  state.maintenance.mockResolvedValue({ active: true, reason: "Database maintenance." });
  state.confirmOnline.mockResolvedValue(true);
  state.support.mockImplementation(() => document.createElement("section"));
});

afterEach(() => {
  closeAdminShell();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("keeps an anonymous visitor on the admin sign-in screen without loading platform data", async () => {
  state.profile.mockReturnValue(null);
  history.replaceState(null, "", "/admin-sign-in/#/platform-tickets?ticket=support-42");
  await renderAdminRoute();
  expect(root().querySelector(".admin-login form")).toBeTruthy();
  expect(document.title).toBe("Eeskia Admin");
  expect(location.hash).toBe("#/platform-tickets?ticket=support-42");
  expect(state.support).not.toHaveBeenCalled();
});

it("opens the protected console with the original deep link after establishing a workspace session", async () => {
  history.replaceState(null, "", "/admin-sign-in/#/platform-tickets?ticket=support-42");
  const redirect = vi.spyOn(location, "replace").mockImplementation(() => {});
  await renderAdminRoute();
  expect(state.assetSession).toHaveBeenCalledOnce();
  expect(redirect).toHaveBeenCalledWith("/admin/#/platform-tickets?ticket=support-42");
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
  expect(shell.textContent).toContain("Web status endpointReachable");
  expect(shell.textContent).toContain("Critical1");
  expect(shell.textContent).toContain("Warnings0");
  expect(shell.textContent).toContain("School data accessPaused");
  expect(shell.querySelector('a[href="#/platform-settings?tab=security&section=lockdown"]')).toBeTruthy();
  expect(shell.querySelector('a[href="#/platform-tickets?ticket=support-42"]')).toBeTruthy();
  expect(root().querySelector(".shell")).toBeNull();

  history.replaceState(null, "", "/admin/#/platform-tickets?ticket=support-42");
  await renderAdminRoute();
  expect(root().querySelector(".admin-console")).toBe(shell);
  expect(shell.querySelector('[aria-current="page"]').textContent).toContain("Support tickets");
  expect(state.support).toHaveBeenCalledWith(expect.objectContaining({ params: { ticket: "support-42" } }));
  expect(state.fatal).not.toHaveBeenCalled();
});

it("keeps admin navigation when asset verification is temporarily unavailable", async () => {
  await renderAdminRoute();
  const mount = root().querySelector("#admin-view");
  const error = Object.assign(new Error("Temporary verification failure"), { code: "unavailable" });
  state.assetSession.mockRejectedValueOnce(error);
  history.replaceState(null, "", "/admin/#/platform-tickets");

  await renderAdminRoute();

  expect(mount.isConnected).toBe(true);
  expect(state.inlineError).toHaveBeenCalledWith(mount, error, expect.objectContaining({ onRetry: renderAdminRoute }));
  expect(state.support).not.toHaveBeenCalled();
  expect(state.fatal).not.toHaveBeenCalled();

  await state.inlineError.mock.calls[0][2].onRetry();
  expect(state.support).toHaveBeenCalledOnce();
});

it("shows unavailable operations signals without losing school and ticket data", async () => {
  state.maintenance.mockRejectedValue(new Error("Unavailable"));
  state.logs.mockRejectedValue(new Error("Unavailable"));
  state.confirmOnline.mockResolvedValue(false);
  await renderAdminRoute();
  const shell = root().querySelector(".admin-console");
  expect(shell.textContent).toContain("School data accessStatus unavailable");
  expect(shell.textContent).toContain("Error reports unavailable.");
  expect(shell.textContent).toContain("Firestore responseUnavailable");
  expect(shell.querySelectorAll(".admin-overview__metric")).toHaveLength(4);
});

it("keeps school routes out of the admin console", async () => {
  history.replaceState(null, "", "/admin/#/marks");
  await renderAdminRoute();
  expect(root().querySelector("h1").textContent).toBe("Page not found");
  expect(state.schools).not.toHaveBeenCalled();
});
