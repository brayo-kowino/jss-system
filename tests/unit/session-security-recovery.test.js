import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  auth: { currentUser: null },
  exchange: vi.fn(),
  signOut: vi.fn(),
  verifyIdToken: vi.fn(),
  runTransaction: vi.fn(),
  doc: vi.fn(),
  collection: vi.fn(),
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
    db: { runTransaction: fixtures.runTransaction, doc: fixtures.doc, collection: fixtures.collection },
  }),
}));

import { securityRequest, signOutSecuritySession } from "../../js/services/session-security.js";
import { renderApprovalGate, renderRegistrationErrorGate, renderTwoFactorGate } from "../../js/components/auth-gate.js";
import { redeemLoginApproval, watchLoginApproval } from "../../js/services/login-approval.service.js";
import { validate2FALogin } from "../../js/services/two-factor.service.js";
import handler from "../../netlify/functions/session-security.mjs";
import { Secret, TOTP } from "otpauth";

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
  it("offers recovery if a device approval listener cannot connect", () => {
    document.body.innerHTML = '<div id="app"></div>';
    watchLoginApproval.mockReturnValue(vi.fn());
    const onDone = vi.fn();
    renderApprovalGate({ uid: "staff", approvalId: "pending" }, onDone);

    const [, , , onError] = watchLoginApproval.mock.lastCall;
    onError(new Error("Connection unavailable"));
    expect(document.querySelector(".approval-wait__spinner")).toBeNull();
    expect(document.querySelector("[role=alert]").textContent).toContain("Could not check the approval request");
    expect(document.querySelector(".approval-wait__cancel").disabled).toBe(false);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("keeps recovery available when the next verification step times out after approval", async () => {
    document.body.innerHTML = '<div id="app"></div>';
    vi.spyOn(console, "warn").mockImplementation(() => {});
    watchLoginApproval.mockReturnValue(vi.fn());
    redeemLoginApproval.mockRejectedValue(new Error("reCAPTCHA Timeout (23)"));
    const onDone = vi.fn();
    renderApprovalGate({ uid: "staff", approvalId: "pending", fingerprint: "device", deviceInfo: {} }, onDone);

    const [, , onApproval] = watchLoginApproval.mock.lastCall;
    await onApproval({ status: "approved" });
    expect(document.querySelector(".approval-wait__spinner")).toBeNull();
    expect(document.querySelector("[role=alert]").textContent).toContain("Couldn’t finish signing in");
    expect(onDone).not.toHaveBeenCalled();
  });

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

describe("Server security actions", () => {
  const authenticator = new TOTP({ secret: new Secret({ size: 20 }) });
  const maintenance = "platform_settings/maintenance";
  let profile, transaction, snapshots, claims;
  function documentAt(path) {
    return {
      path,
      collection: collection => ({
        doc: key => documentAt(`${path}/${collection}/${key}`),
        limit: () => documentAt(`${path}/${collection}`),
      }),
    };
  }
  function call(action, fields) {
    return handler(new Request("https://example.test/security", {
      method: "POST",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...fields }),
    }));
  }
  const change = fields => call("platform-lockdown", fields);
  beforeEach(() => {
    profile = { role: "super_admin", twoFactorEnabled: true };
    claims = { uid: "operator", firebase: { sign_in_provider: "custom" }, sessionVersion: 2, securityGeneration: 0,
      deviceApprovedUntilMs: Date.now() + 60_000, twoFactorVerifiedUntilMs: Date.now() + 60_000 };
    snapshots = {
      "users/operator": profile,
      "users/operator/security_private/factor": { secret: authenticator.secret.base32 },
    };
    transaction = {
      get: vi.fn(async ref => ref.path === "users/operator/trusted_devices"
        ? snapshots[ref.path]
        : { data: () => snapshots[ref.path] }),
      set: vi.fn(),
      create: vi.fn(),
    };
    fixtures.doc.mockImplementation(documentAt);
    fixtures.collection.mockImplementation(path => ({ doc: key => documentAt(`${path}/${key ?? "new"}`) }));
    fixtures.runTransaction.mockImplementation(async run => run(transaction));
    fixtures.verifyIdToken.mockResolvedValue(claims);
  });

  it.each([
    [true, 1, false, "DEVICE_APPROVAL_REQUIRED"],
    [false, 1, true, "REAUTH_REQUIRED"],
    [false, 0, true, "REAUTH_REQUIRED"],
    [true, 5, false, "DEVICE_LIMIT"],
  ])("returns actionable registration codes when policy=%s, devices=%s, sign-in stale=%s",
    async (requireDeviceApproval, count, stale, code) => {
      claims.firebase.sign_in_provider = "password";
      claims.auth_time = Math.floor(Date.now() / 1000) - (stale ? 3600 : 0);
      snapshots["platform_settings/security"] = { requireDeviceApproval };
      snapshots["users/operator/trusted_devices"] = { size: count, empty: count === 0 };
      const response = await call("device-register", { fingerprint: "new-browser", deviceProof: "b".repeat(64) });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code });
      expect(transaction.create).not.toHaveBeenCalled();
    });

  it("rejects an unverified session or school administrator even with a valid code", async () => {
    const fields = { active: true, confirmation: "LOCKDOWN", code: authenticator.generate() };
    claims.deviceApprovedUntilMs = 0;
    expect((await change(fields)).status).toBe(403);
    claims.deviceApprovedUntilMs = Date.now() + 60_000;
    profile.role = "admin";
    expect((await change(fields)).status).toBe(403);
    expect(transaction.set.mock.calls.some(([ref]) => ref.path === maintenance)).toBe(false);
    expect(transaction.create).not.toHaveBeenCalled();
  });

  it("requires a code for each transition and records the verified actor", async () => {
    expect((await change({ active: true, confirmation: "LOCKDOWN", code: "invalid" })).status).toBe(401);
    expect((await change({ active: true, confirmation: "RESTORE", code: authenticator.generate() })).status).toBe(400);
    expect(transaction.create).not.toHaveBeenCalled();
    const enabled = await change({ active: true, confirmation: "LOCKDOWN", code: authenticator.generate(),
      reason: "Database maintenance", actor: "untrusted-body" });
    expect(await enabled.json()).toEqual({ active: true });
    expect(transaction.set).toHaveBeenCalledWith(expect.objectContaining({ path: maintenance }),
      expect.objectContaining({ active: true, reason: "Database maintenance" }));
    expect(transaction.create).toHaveBeenLastCalledWith(expect.objectContaining({ path: "audit_logs/new" }),
      expect.objectContaining({ action: "activate_emergency_killswitch", userId: "operator" }));

    snapshots[maintenance] = { active: true };
    expect((await change({ active: false, confirmation: "RESTORE", code: "invalid" })).status).toBe(401);
    const restored = await change({ active: false, confirmation: "RESTORE", code: authenticator.generate() });
    expect(await restored.json()).toEqual({ active: false });
    expect(transaction.create).toHaveBeenLastCalledWith(expect.objectContaining({ path: "audit_logs/new" }),
      expect.objectContaining({ action: "deactivate_emergency_killswitch", userId: "operator" }));
  });
});
