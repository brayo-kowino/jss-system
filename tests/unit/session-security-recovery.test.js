import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  auth: { currentUser: null },
  exchange: vi.fn(),
  signOut: vi.fn(),
  verifyIdToken: vi.fn(),
  runTransaction: vi.fn(),
}));

vi.mock("../../js/firebase-config.js", () => ({ auth: fixtures.auth }));
vi.mock("firebase/auth", () => ({
  signInWithCustomToken: fixtures.exchange,
  signOut: fixtures.signOut,
}));
vi.mock("../../js/services/auth.service.js", () => ({
  logout: () => signOutSecuritySession(),
  refreshCurrentSchool: vi.fn(),
}));
vi.mock("../../js/services/login-approval.service.js", () => ({
  watchLoginApproval: vi.fn(), redeemLoginApproval: vi.fn(),
}));
vi.mock("../../js/services/device.service.js", () => ({
  generateDeviceFingerprint: vi.fn(), getDeviceInfo: vi.fn(),
}));
vi.mock("../../js/services/two-factor.service.js", () => ({
  validate2FALogin: vi.fn(), is2FAEnabled: vi.fn(), mark2FAVerifiedThisSession: vi.fn(),
}));
vi.mock("../../netlify/functions/lib/support-store.mjs", () => ({
  supportStore: () => ({
    auth: { verifyIdToken: fixtures.verifyIdToken },
    db: { runTransaction: fixtures.runTransaction },
  }),
}));

import { securityRequest, signOutSecuritySession } from "../../js/services/session-security.js";
import { renderRegistrationErrorGate, renderTwoFactorGate } from "../../js/components/auth-gate.js";
import { validate2FALogin } from "../../js/services/two-factor.service.js";
import handler from "../../netlify/functions/session-security.mjs";

function reply(data, status = 200) {
  return { status, ok: status === 200, json: async () => data };
}

let request;
let user;
beforeEach(() => {
  vi.resetAllMocks();
  user = { uid: "staff", getIdToken: vi.fn(async (refresh) => refresh ? "fresh" : "original") };
  fixtures.auth.currentUser = user;
  fixtures.signOut.mockImplementation(async () => { fixtures.auth.currentUser = null; });
  request = vi.fn();
  vi.stubGlobal("fetch", request);
  localStorage.clear();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Browser session recovery", () => {
  it("keeps letters in backup codes and restores numeric auto-submit after switching back", async () => {
    document.body.innerHTML = '<div id="app"></div>';
    const done = vi.fn();
    renderTwoFactorGate({ uid: "staff" }, done);
    const code = document.querySelector(".twofa-gate__input");
    const toggle = document.querySelector(".twofa-gate__backup-link");
    toggle.click();
    code.value = "abcd2345";
    code.dispatchEvent(new Event("input"));
    expect(validate2FALogin).not.toHaveBeenCalled();
    document.querySelector(".twofa-gate__card button").click();
    await vi.waitFor(() => expect(document.querySelector(".twofa-gate__error").textContent).toContain("Invalid"));
    expect(validate2FALogin).toHaveBeenCalledWith("staff", "ABCD2345");
    toggle.click();
    code.value = "123456";
    code.dispatchEvent(new Event("input"));
    expect(validate2FALogin).toHaveBeenLastCalledWith("staff", "123456");
    expect(done).not.toHaveBeenCalled();
  });
  it("offers explicit sign-out and returns to login from the rejected-session modal", async () => {
    history.replaceState(null, "", "/app/#/dashboard");
    document.body.innerHTML = '<div id="app"></div>';
    renderRegistrationErrorGate({ needsSignIn: true });
    expect(document.querySelector("[role=alertdialog] h2").textContent).toBe("Sign in again");
    const buttons = document.querySelectorAll("#app button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toContain("Sign out");
    buttons[0].click();
    await vi.waitFor(() => expect(location.hash).toBe("#/login"), { timeout: 2000 });
    expect(fixtures.auth.currentUser).toBeNull();
  });

  it("refreshes the token once when verification rejects it as expired", async () => {
    request
      .mockResolvedValueOnce(reply({ code: "SESSION_EXPIRED", error: "Expired" }, 401))
      .mockResolvedValueOnce(reply({ registered: true, sessionToken: "verified-session" }));
    await expect(securityRequest("/device-register", {})).resolves.toMatchObject({ registered: true });
    expect(request.mock.calls.map(([, options]) => options.headers.Authorization)).toEqual(["Bearer original", "Bearer fresh"]);
    expect(fixtures.exchange).toHaveBeenCalledExactlyOnceWith(fixtures.auth, "verified-session");
  });

  it("does not retry or replace a rejected session", async () => {
    request.mockResolvedValue(reply({ code: "REAUTH_REQUIRED", error: "Sign in again." }, 401));
    await expect(securityRequest("/device-register", {})).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
    expect(request).toHaveBeenCalledTimes(1);
    expect(fixtures.exchange).not.toHaveBeenCalled();
  });

  it("discards a verification response arriving after sign-out starts", async () => {
    let respond;
    request.mockImplementation(() => new Promise((resolve) => { respond = resolve; }));
    const verification = securityRequest("/device-register", {});
    const rejected = expect(verification).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
    await vi.waitFor(() => expect(respond).toBeTypeOf("function"));
    await signOutSecuritySession();
    respond(reply({ sessionToken: "old-session" }));
    await rejected;
    expect(fixtures.exchange).not.toHaveBeenCalled();
    expect(fixtures.auth.currentUser).toBeNull();
  });

  it("clears Firebase Auth after an already-started token exchange settles", async () => {
    let finish;
    request.mockResolvedValue(reply({ sessionToken: "verified-session" }));
    fixtures.exchange.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const verification = securityRequest("/device-register", {});
    const rejected = expect(verification).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const signOut = signOutSecuritySession();
    expect(fixtures.signOut).not.toHaveBeenCalled();
    finish();
    await signOut;
    await rejected;
    expect(fixtures.auth.currentUser).toBeNull();
  });
});

describe("Netlify token verification", () => {
  it.each([
    ["auth/id-token-expired", 401, "SESSION_EXPIRED"],
    ["auth/id-token-revoked", 401, "REAUTH_REQUIRED"],
    ["auth/insufficient-permission", 503, undefined],
  ])("handles %s before device registration", async (firebaseCode, status, code) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fixtures.verifyIdToken.mockRejectedValue({ code: firebaseCode, message: "private verification detail" });
    const response = await handler(new Request("https://example.test/security", {
      method: "POST",
      headers: { Authorization: "Bearer test-token" },
      body: JSON.stringify({ action: "device-register" }),
    }));
    expect(response.status).toBe(status);
    expect((await response.json()).code).toBe(code);
    expect(fixtures.verifyIdToken).toHaveBeenCalledWith("test-token", true);
    expect(fixtures.runTransaction).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith("Firebase session verification failed", firebaseCode);
  });
});
