import { afterEach, expect, it, vi } from "vitest";
import { render } from "../../views/platform-settings.js";

const stubs = vi.hoisted(() => ({
  enable2FA: vi.fn(),
  renderRoute: vi.fn(),
}));

vi.mock("../../js/firebase-config.js", () => ({
  auth: { currentUser: { uid: "platform-admin", getIdToken: async () => "test-id-token" } },
}));

vi.mock("../../js/services/platform-settings.service.js", () => ({
  getPlatformSecuritySettings: async () => ({}),
  getPlatformEmailSettings: async () => ({}),
  getPlatformTrialConfig: async () => ({}),
  fetchMaintenanceStatus: async () => ({ active: false }),
  savePlatformSecuritySettings: vi.fn(),
  savePlatformEmailSettings: vi.fn(),
  savePlatformTrialConfig: vi.fn(),
  setEmergencyKillswitch: vi.fn(),
}));

vi.mock("../../js/services/device.service.js", () => ({
  listTrustedDevices: async () => [],
  removeTrustedDevice: vi.fn(),
  resetAllTrustedDevices: vi.fn(),
}));

vi.mock("../../js/services/two-factor.service.js", () => ({
  is2FAEnabled: async () => false,
  generate2FASetup: async () => ({ secret: "test-secret" }),
  enable2FA: stubs.enable2FA,
  disable2FA: vi.fn(),
}));

vi.mock("../../js/router.js", () => ({ renderRoute: stubs.renderRoute }));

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
