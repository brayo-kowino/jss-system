import { afterEach, expect, it, vi } from "vitest";
import { render } from "../../views/platform-settings.js";

const stubs = vi.hoisted(() => ({
  enable2FA: vi.fn(),
  renderRoute: vi.fn(),
  security: vi.fn(async () => ({ requireDeviceApproval: false })),
  savePolicy: vi.fn(),
  setLockdown: vi.fn(),
  has2FA: vi.fn(async () => false),
}));

vi.mock("../../js/firebase-config.js", () => ({
  auth: { currentUser: { uid: "platform-admin", getIdToken: async () => "test-id-token" } },
}));

vi.mock("../../js/services/platform-settings.service.js", () => ({
  getPlatformSecuritySettings: stubs.security,
  getPlatformEmailSettings: async () => ({}),
  getPlatformTrialConfig: async () => ({}),
  fetchMaintenanceStatus: async () => ({ active: false }),
  savePlatformSecuritySettings: stubs.savePolicy,
  savePlatformEmailSettings: vi.fn(),
  savePlatformTrialConfig: vi.fn(),
  setEmergencyKillswitch: stubs.setLockdown,
}));

vi.mock("../../js/services/device.service.js", () => ({
  listTrustedDevices: async () => [],
  removeTrustedDevice: vi.fn(),
  resetAllTrustedDevices: vi.fn(),
}));

vi.mock("../../js/services/two-factor.service.js", () => ({
  is2FAEnabled: stubs.has2FA,
  generate2FASetup: async () => ({ secret: "test-secret" }),
  enable2FA: stubs.enable2FA,
  disable2FA: vi.fn(),
}));

vi.mock("../../js/admin/router.js", () => ({ renderAdminRoute: stubs.renderRoute }));

const profile = { uid: "platform-admin", role: "super_admin", email: "admin@example.test" };

function button(label) {
  return [...document.querySelectorAll("button")].find((entry) => entry.textContent.endsWith(label));
}

afterEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, "", "#/platform-settings");
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("switches sections with the keyboard and exposes the selected panel", async () => {
  history.replaceState(null, "", "#/platform-settings");
  document.body.append(await render({ profile }));
  const security = document.querySelector('[role="tab"][data-tab="security"]');
  const email = document.querySelector('[role="tab"][data-tab="email"]');
  security.focus();
  security.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(document.activeElement).toBe(email);
  expect(email.getAttribute("aria-selected")).toBe("true");
  expect(document.querySelector("#panel-security").hidden).toBe(true);
  expect(document.querySelector("#panel-email").hidden).toBe(false);
  expect(location.hash).toBe("#/platform-settings?tab=email");
});

it("keeps the checkbox and saved policy separate, then stops saving before showing success", async () => {
  let confirmSave;
  stubs.savePolicy.mockImplementationOnce(() => new Promise(resolve => { confirmSave = resolve; }));
  document.body.append(await render({ profile }));
  const checkbox = document.querySelector("#ps-device-approval");
  const save = button("Save");
  const status = document.querySelector("#panel-security [role=status]");
  expect(checkbox.checked).toBe(false);
  expect(save.disabled).toBe(true);

  checkbox.click();
  expect(checkbox.checked).toBe(true);
  expect(status.textContent).toBe("Approval off");
  save.click();
  expect(save.textContent).toContain("Saving…");
  expect(checkbox.disabled).toBe(true);
  expect(stubs.savePolicy).toHaveBeenCalledExactlyOnceWith(true);

  confirmSave({ requireDeviceApproval: true });
  await vi.waitFor(() => expect(document.body.textContent).toContain("Device policy updated."));
  expect(save.textContent).toContain("Save");
  expect(save.disabled).toBe(true);
  expect(checkbox.disabled).toBe(false);
  expect(status.textContent).toBe("Approval required");
  expect(stubs.renderRoute).not.toHaveBeenCalled();
});

it("leaves a rejected change available to retry without changing the saved badge", async () => {
  stubs.savePolicy.mockRejectedValueOnce(new Error("Policy unavailable."));
  document.body.append(await render({ profile }));
  const checkbox = document.querySelector("#ps-device-approval");
  const save = button("Save");
  checkbox.click();
  save.click();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Policy unavailable."));
  expect(checkbox.checked).toBe(true);
  expect(save.disabled).toBe(false);
  expect(save.textContent).toContain("Save");
  expect(document.querySelector("#panel-security [role=status]").textContent).toBe("Approval off");
});

it("submits typed confirmation and an authenticator code for lockdown", async () => {
  stubs.has2FA.mockResolvedValueOnce(true);
  stubs.setLockdown.mockResolvedValueOnce({ active: true });
  document.body.append(await render({ profile, params: { section: "lockdown" } }));
  expect(document.querySelector("#panel-security h3").textContent).toContain("Emergency platform lockdown");
  button("Activate lockdown").click();
  const modal = document.querySelector("[role=dialog]");
  modal.querySelector("#lockdown-confirmation").value = "LOCKDOWN";
  modal.querySelector("#lockdown-authenticator").value = "123456";
  const submitter = modal.querySelector("button[type=submit]");
  submitter.form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }));
  await vi.waitFor(() => expect(modal.isConnected).toBe(false));
  expect(stubs.setLockdown).toHaveBeenCalledExactlyOnceWith({
    active: true, confirmation: "LOCKDOWN", code: "123456",
    reason: "Emergency platform maintenance.", estimatedDuration: "",
  });
});

it("lets a platform administrator save the backup codes returned by enrollment", async () => {
  const backupCodes = ["TEST-CODE-ONE", "TEST-CODE-TWO"];
  stubs.enable2FA.mockResolvedValue(backupCodes);
  document.body.append(await render({ profile }));
  button("Set Up Authenticator App").click();

  const input = await vi.waitFor(() => {
    const field = document.querySelector("#twofa-code");
    expect(field).toBeTruthy();
    return field;
  });
  input.value = "123456";
  const submitter = button("Enable 2FA");
  submitter.form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }));

  await vi.waitFor(() => expect(
    [...document.querySelectorAll(".backup-codes__code")].map((entry) => entry.textContent),
  ).toEqual(backupCodes));
  expect(stubs.enable2FA).toHaveBeenCalledWith(profile.uid, "test-secret", "123456");
  expect(stubs.renderRoute).not.toHaveBeenCalled();

  button("Done").click();
  await vi.waitFor(() => expect(stubs.renderRoute).toHaveBeenCalledOnce());
  expect(document.querySelector(".backup-codes")).toBeNull();
});

it("authenticates the platform SMTP test for its selected recipient", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    success: true, broadcastCount: 1, dispatchedTo: [profile.email],
  })));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("prompt", vi.fn(() => profile.email));
  document.body.append(await render({ profile }));
  button("Send Test Email").click();

  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toBe("/.netlify/functions/broadcast-service-announcement");
  expect(options.headers.Authorization).toBe("Bearer test-id-token");
  expect(JSON.parse(options.body).testRecipient).toBe(profile.email);
});
