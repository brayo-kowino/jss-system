// @vitest-environment node
import "fake-indexeddb/auto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ auth: {}, reads: vi.fn(), wait: vi.fn(), send: vi.fn(), signOut: vi.fn(), registerDevice: vi.fn(), listeners: new Map() }));
vi.mock("../../js/firebase-config.js", () => ({ auth: fake.auth, db: {}, firebaseApp: {} }));
vi.mock("firebase/auth", () => ({
  onAuthStateChanged: (_, callback) => { fake.change = callback; return () => {}; },
  signInWithEmailAndPassword: async () => ({ user: fake.auth.currentUser }),
  signOut: fake.signOut,
}));
vi.mock("firebase/firestore", () => ({
  doc: (_, ...args) => args.join("/"),
  getDoc: fake.reads,
  waitForPendingWrites: fake.wait,
  getDocFromServer: fake.reads,
  onSnapshot: (path, options, callback) => { fake.listeners.set(path, callback); return () => fake.listeners.delete(path); },
  runTransaction: (_, run) => run({ get: fake.reads, set: fake.send }),
  serverTimestamp: () => 123,
}));
vi.mock("../../js/services/audit.service.js", () => ({ logAction: vi.fn() }));
vi.mock("../../js/services/device.service.js", () => ({
  generateDeviceFingerprint: () => "test-device",
  getDeviceInfo: () => ({}),
  registerTrustedDevice: fake.registerDevice,
}));
vi.mock("../../js/services/login-approval.service.js", () => ({}));
vi.mock("../../js/services/ownership-invitation.service.js", () => ({}));
vi.mock("../../js/services/two-factor.service.js", () => ({ clear2FAVerification: vi.fn() }));

const user = { uid: "teacher", metadata: { lastSignInTime: "one" }, getIdTokenResult: vi.fn(async () => ({ claims: {} })) };
const profile = { uid: user.uid, schoolId: "S", role: "class_teacher", status: "active" };
const school = { id: "S", subscriptionStatus: "active", subscriptionExpiresAt: "2099-12-01" };
const snapshot = data => ({ data: () => data, exists: () => !!data });
const online = onLine => vi.stubGlobal("navigator", { onLine });
let store, cache, auth, sync, off;

async function boot() {
  vi.resetModules();
  store = await import("../../js/services/offline-store.js");
  cache = await import("../../js/services/query-cache.js");
  auth = await import("../../js/services/auth.service.js");
  sync = await import("../../js/services/classwork-sync.js");
  off = auth.onAuthChange(vi.fn());
}

beforeEach(async () => {
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("location", { hash: "#/dashboard" });
  online(true);
  fake.auth.currentUser = user;
  fake.reads.mockImplementation(async path => snapshot(({ "users/teacher": profile, "schools/S": school })[path]));
  await boot();
  await store.forgetWorkspace();
});

afterEach(async () => {
  off();
  await store.forgetWorkspace();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("keeps concurrent device checks pending through a temporary outage and still requires two-factor verification", async () => {
  const administrator = { ...profile, role: "admin", twoFactorEnabled: true };
  fake.registerDevice.mockRejectedValueOnce(Object.assign(new Error("Service unavailable"), { status: 503 }))
    .mockResolvedValueOnce(undefined);
  const gate = auth.getAuthGateStatus(administrator);
  expect(auth.getAuthGateStatus(administrator)).toBe(gate);
  await expect(gate).resolves.toMatchObject({ type: "2fa" });
  expect(fake.registerDevice).toHaveBeenCalledTimes(2);
});

it("does not retry a device check that requires a fresh sign-in", async () => {
  fake.registerDevice.mockRejectedValueOnce(Object.assign(new Error("Sign in again"), { code: "REAUTH_REQUIRED", status: 403 }));
  await expect(auth.getAuthGateStatus({ ...profile, role: "admin" })).resolves.toMatchObject({
    type: "registration_error", needsSignIn: true,
  });
  expect(fake.registerDevice).toHaveBeenCalledTimes(1);
});

it("keeps protected access blocked when the verification service stays unavailable", async () => {
  const unavailable = Object.assign(new Error("Service unavailable"), { status: 503 });
  fake.registerDevice.mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable);
  await expect(auth.getAuthGateStatus({ ...profile, role: "admin" })).resolves.toMatchObject({
    type: "registration_error", needsSignIn: false,
  });
  expect(fake.registerDevice).toHaveBeenCalledTimes(2);
});

it("reopens a verified teacher session and class after cold offline reload, then uploads once after revalidation", async () => {
  await auth.login("test@example.org", "test", true);
  expect(store.offlineState().trusted).toBe(true);
  const key = "marks:S:exam:math";
  await cache.cached(key, 1000, async () => []);
  off();
  online(false);
  await boot();
  fake.reads.mockClear();
  user.getIdTokenResult.mockClear();
  await fake.change(user);
  expect(auth.getCurrentProfile()).toEqual(profile);
  expect(await auth.getAuthGateStatus(profile)).toBeNull();
  expect(user.getIdTokenResult).not.toHaveBeenCalled();
  expect(await cache.cached(key, 1000, fake.reads)).toEqual([]);
  const row = { id: "exam_math_1", data: { assessmentId: "exam", subjectCode: "math", score: 25, maxScore: 50 } };
  expect(await sync.saveClasswork("marks", key, user.uid, "S", [row])).toBe(true);
  expect(fake.reads).not.toHaveBeenCalled();
  off();
  await boot();
  await fake.change(user);
  expect(sync.displayedRows(key, [])[0]).toMatchObject({ queued: true, score: 25 });
  online(true);
  await sync.syncClasswork();
  expect(fake.send).not.toHaveBeenCalled();
  await auth.refreshSession();
  await Promise.all([sync.resumeClasswork(), sync.resumeClasswork()]);
  expect(fake.send).toHaveBeenCalledTimes(1);
  expect(store.offlineState().pending).toBe(0);
  await auth.logout();
  expect(await store.restoreWorkspace(user)).toBeNull();
});

it("requires explicit consent, a matching session, active account and valid deadline", async () => {
  await auth.login("test@example.org", "test");
  expect(await store.restoreWorkspace(user)).toBeNull();
  await store.rememberWorkspace(user, profile, school, Date.now() + 30000, true);
  expect(await store.restoreWorkspace({ ...user, uid: "another" })).toBeNull();
  expect(await store.restoreWorkspace({ ...user, metadata: { lastSignInTime: "two" } })).toBeNull();
  expect(store.trustedFor(user, { ...profile, securityGeneration: 5 })).toBe(false);
  expect(store.trustedFor(user, { ...profile, schoolId: "T" })).toBe(false);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60000);
  expect(await store.restoreWorkspace(user)).toBeNull();
  vi.restoreAllMocks();
  online(false);
  await expect(auth.login("test@example.org", "test")).rejects.toThrow(/Reconnect/);
});

it("replaces saved school settings after a confirmed change", async () => {
  await auth.login("test@example.org", "test", true);
  await fake.change(user);
  const listen = fake.listeners.get("schools/S");
  const key = "school_settings:S";
  await cache.cached(key, 60000, async () => school);

  const changed = { ...school, schoolName: "New Name", currentTerm: "Term 2", themeId: "custom", principalSignatureUrl: "private" };
  listen({ ...snapshot(changed), metadata: { fromCache: true } });
  expect(cache.getLastKnown(key)).toEqual(school);
  const saved = new Promise(resolve => window.addEventListener("workspace-change", resolve, { once: true }));
  listen(snapshot({ ...changed, schoolName: "Previous Name" }));
  listen(snapshot(changed));
  expect(cache.getLastKnown(key)).toBeUndefined();
  await saved;

  off();
  online(false);
  await boot();
  await fake.change(user);
  expect(auth.getCurrentSchool()).toMatchObject({ schoolName: "New Name", currentTerm: "Term 2", themeId: "custom" });
  expect(auth.getCurrentSchool()).not.toHaveProperty("principalSignatureUrl");
});

it("lets a verified tab keep reading after a disconnect while pausing writes until revalidation", async () => {
  expect(auth.hasVerifiedWorkspace()).toBe(false);
  await auth.login("test@example.org", "test");
  expect(auth.hasVerifiedWorkspace()).toBe(true);
  const key = "marks:S:exam:math";
  await cache.cached(key, 1000, async () => []);
  online(false);
  store.pauseWorkspace();
  expect(auth.hasVerifiedWorkspace()).toBe(false);
  expect(await auth.getAuthGateStatus(profile)).toBeNull();
  expect(await cache.cached(key, 1000, fake.reads)).toEqual([]);
  expect(store.requireOnline).toThrow(/Reconnect/);
  expect(await store.restoreWorkspace(user)).toBeNull();

  online(true);
  fake.reads.mockRejectedValueOnce(Object.assign(new Error("Disconnected"), { code: "unavailable" }));
  await auth.refreshSession();
  expect(auth.getCurrentProfile()).toEqual(profile);
  expect(store.requireOnline).toThrow(/Reconnect/);
  await auth.refreshSession();
  await auth.getAuthGateStatus(profile);
  expect(store.requireOnline).not.toThrow();
  expect(auth.hasVerifiedWorkspace()).toBe(true);
});

it("never falls back to a cached role on permission denial or suspension", async () => {
  await auth.login("test@example.org", "test", true);
  fake.reads.mockRejectedValueOnce(Object.assign(new Error("denied"), { code: "permission-denied" }));
  await fake.change(user);
  expect(fake.signOut).toHaveBeenCalledOnce();
  expect(auth.getCurrentProfile()).toBeNull();
  expect(await store.restoreWorkspace(user)).toBeNull();
});

it("keeps attendance edits when another device changed the register and blocks unsanctioned writes", async () => {
  await auth.login("test@example.org", "test", true);
  const key = "attendance:S:4:A:2026-11-01";
  await cache.cached(key, 100, () => null);
  online(false);
  const { setDoc } = await import("../../js/services/firestore.js");
  await expect(setDoc()).rejects.toMatchObject({ code: "unavailable" });
  await sync.saveClasswork("attendance", key, user.uid, "S", [{ id: "register", data: { records: { one: "present" } } }]);
  online(true);
  fake.reads.mockResolvedValueOnce(snapshot({ records: { one: "absent" } }));
  await sync.syncClasswork();
  expect(store.offlineState()).toMatchObject({ pending: 1, problem: expect.stringMatching(/Another device/) });
  expect(fake.send).not.toHaveBeenCalled();
  window.__eeskiaEmergencyLockdown = true;
  await expect(store.storeDraft(key, { uid: user.uid, schoolId: "S" })).rejects.toThrow();
});

it("coalesces reads, fences stale promises and respects confirmed empty data", async () => {
  let finish;
  const load = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const both = Promise.all([cache.cached("classes:S", 1000, load), cache.cached("classes:S", 1000, load)]);
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  cache.invalidate("classes:S");
  finish(["old"]);
  await expect(both).rejects.toMatchObject({ code: "cancelled" });
  await cache.cached("classes:S", 0, () => [1]);
  await cache.cached("classes:S", 0, () => []);
  online(false);
  expect(await cache.cached("classes:S", 0, load)).toEqual([]);
  cache.clearAll();
  await expect(cache.cached("classes:S", 1000, load)).rejects.toMatchObject({ code: "unavailable" });
});

it("does not leave stale aggregates fresh after a server error", async () => {
  await cache.cachedWithFallback("count", () => 7, null);
  const unavailable = () => Promise.reject(Object.assign(new Error("Service unavailable"), { code: "unavailable" }));
  expect(await cache.cachedWithFallback("count", unavailable, null)).toEqual({ value: 7, stale: true });
  expect(await cache.cachedWithFallback("count", () => 0, null)).toEqual({ value: 0, stale: false });
});

it("retries an interrupted profile lookup and removes a live suspended user", async () => {
  online(false);
  await fake.change(user);
  expect(auth.getCurrentProfile()).toBeNull();
  online(true);
  await auth.refreshSession();
  expect(auth.getCurrentProfile()).toEqual(profile);
  fake.listeners.get("users/teacher")(snapshot({ ...profile, status: "suspended" }));
  await vi.waitFor(() => expect(fake.signOut).toHaveBeenCalledOnce());
  expect(auth.getCurrentProfile()).toBeNull();
});

it("requires fresh second-factor proof and expires the offline grant with that proof", async () => {
  const gated = { ...profile, twoFactorEnabled: true, securityGeneration: 4 };
  fake.reads.mockResolvedValueOnce(snapshot(gated));
  expect((await auth.login("test@example.org", "test", true)).needs2FA).toBe(true);
  expect(await store.restoreWorkspace(user)).toBeNull();
  user.getIdTokenResult.mockResolvedValue({ claims: {
    firebase: { sign_in_provider: "custom" }, sessionVersion: 2, securityGeneration: 4,
    twoFactorVerifiedUntilMs: Date.now() + 10000,
  } });
  try {
    expect(await auth.getAuthGateStatus(gated)).toBeNull();
    expect(store.trustedFor(user, gated)).toBe(true);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 20000);
    online(false);
    expect(auth.getAuthGateStatus(gated)).toMatchObject({ needsSignIn: true });
    expect(await store.restoreWorkspace(user)).toBeNull();
  } finally {
    vi.restoreAllMocks();
    user.getIdTokenResult.mockResolvedValue({ claims: {} });
  }
});

it("does not persist private contact details or accept partial SDK rosters", async () => {
  await auth.login("test@example.org", "test", true);
  await cache.cached("students:S", 100, () => [{ id: "1", fullName: "Learner", parentPhone: "private" }]);
  expect(await store.readSnapshot("students:S")).toEqual([{ id: "1", fullName: "Learner" }]);
  await cache.cached("fees:S", 100, () => [1]);
  expect(await store.readSnapshot("fees:S")).toBeUndefined();
  const { getDoc } = await import("../../js/services/firestore.js");
  fake.reads.mockResolvedValueOnce({ metadata: { fromCache: true } });
  await expect(getDoc()).rejects.toMatchObject({ code: "unavailable" });
});

it("waits for a slow sync and preserves the last successful sync when the server rejects it", async () => {
  const health = await import("../../js/services/network-health.service.js");
  fake.wait.mockResolvedValueOnce();
  const first = await health.triggerSyncCheck();
  expect(first.success).toBe(true);
  fake.wait.mockRejectedValueOnce(new Error("Permission denied"));
  expect(await health.triggerSyncCheck()).toEqual({ ...first, success: false });
  vi.useFakeTimers();
  try {
    let rejectSync;
    fake.wait.mockReturnValueOnce(new Promise((_, reject) => { rejectSync = reject; }));
    const pending = health.triggerSyncCheck();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(health.getNetworkHealthState().status).toBe("syncing");
    rejectSync(new Error("Permission denied"));
    expect(await pending).toEqual({ ...first, success: false });
    expect(health.getNetworkHealthState().status).toBe("pending");
  } finally { vi.useRealTimers(); }
});

it("locks pending drafts at idle timeout until the same user verifies again online", async () => {
  await auth.login("test@example.org", "test", true);
  online(false);
  const key = "attendance:S:4:A:2026-11-01";
  await sync.saveClasswork("attendance", key, user.uid, "S", [{ id: "register", data: { records: { one: "present" } } }]);
  await auth.logout({ idle: true });
  expect(await store.restoreWorkspace(user)).toBeNull();
  expect(store.draftFor(key)).toBeUndefined();
  online(true);
  fake.auth.currentUser = { ...user, metadata: { lastSignInTime: "second" } };
  await auth.login("test@example.org", "test");
  expect(store.draftFor(key).changes[0].data.records.one).toBe("present");
  await auth.logout();
  expect(store.offlineState().pending).toBe(0);
});
