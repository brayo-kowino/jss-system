// @vitest-environment node
import { beforeAll, beforeEach, afterAll, expect, it, vi } from "vitest";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { Secret, TOTP } from "otpauth";
import { authedDb, getTestEnv, schoolFactory, SCHOOL_A_ID } from "./helpers.js";
import { assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";

const store = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../../netlify/functions/lib/support-store.mjs", () => ({ supportStore: store.get }));
import security from "../../netlify/functions/session-security.mjs";

let env, app, db;
const uid = "session-admin";
const proof = "a".repeat(64);
let claims;
async function call(action, fields = {}) {
  const response = await security(new Request("https://test.invalid/security", {
    method: "POST", headers: { authorization: "Bearer fixture", "Content-Type": "application/json" },
    body: JSON.stringify({ action, fingerprint: "test-device", deviceProof: proof, ...fields }),
  }));
  const data = await response.json();
  return { status: response.status, data };
}
beforeAll(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  env = await getTestEnv();
  app = initializeApp({ projectId: "jss-test-project" }, "security-emulator");
  db = getFirestore(app);
});
afterAll(async () => { await env?.cleanup(); if (app) await deleteApp(app); });
beforeEach(async () => {
  await env.clearFirestore();
  await db.doc("users/" + uid).set({ role: "admin", schoolId: SCHOOL_A_ID, status: "active" });
  await db.doc("schools/" + SCHOOL_A_ID).set({ ...schoolFactory(), subscriptionExpiresAt: new Date(Date.now() + 3600000),
    createdAt: new Date(), subscriptionActivatedAt: new Date(), requireDeviceApproval: true });
  claims = { uid, auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "password" } };
  store.get.mockReturnValue({ db, auth: { verifyIdToken: async () => claims,
    createCustomToken: async (_uid, additional) => { claims = { ...claims, ...additional, firebase: { sign_in_provider: "custom" } }; return "fixture"; } } });
});

it("stores factors privately, requires the current factor to replace it, and verifies backup codes once", async () => {
  expect((await call("device-register")).status).toBe(200);
  const factor = new TOTP({ secret: new Secret({ size: 20 }) });
  const enrollment = { secret: factor.secret.base32, code: factor.generate() };
  const enabled = await call("two-factor-enable", enrollment);
  expect(enabled.status).toBe(200);
  expect((await db.doc("users/" + uid).get()).data()).not.toHaveProperty("twoFactorSecret");
  expect((await call("two-factor-enable", enrollment)).status).toBe(403);
  const code = enabled.data.backupCodes[0];
  expect((await call("two-factor-verify", { code })).status).toBe(200);
  expect((await call("two-factor-verify", { code })).status).toBe(401);
  await assertFails(getDoc(doc(authedDb(env, uid), "users", uid, "security_private", "factor")));
});

it("requires approval for a new device and resolves only the selected request", async () => {
  expect((await call("device-register")).status).toBe(200);
  const second = { fingerprint: "second", deviceProof: "b".repeat(64) };
  const third = { fingerprint: "third", deviceProof: "c".repeat(64) };
  expect((await call("device-register", second)).status).toBe(403);
  const first = (await call("login-approval-request", second)).data.id;
  const other = (await call("login-approval-request", third)).data.id;
  expect((await call("login-approval-approve", { approvalId: first, decision: "approved", approverFingerprint: "test-device" })).status).toBe(200);
  expect((await db.doc("users/" + uid + "/login_approvals/" + other).get()).get("status")).toBe("pending");
  expect((await call("login-approval-redeem", { ...second, approvalId: first })).status).toBe(200);
  expect((await call("login-approval-redeem", { ...second, approvalId: first })).status).toBe(403);
});

it("isolates push registration by school and rejects legacy account-wide device grants", async () => {
  const client = authedDb(env, uid);
  const token = doc(client, "fcm_tokens", "fixture");
  await assertFails(setDoc(token, { token: "fixture", uid, schoolId: "other-school" }));
  await assertSucceeds(setDoc(token, { token: "fixture", uid, schoolId: SCHOOL_A_ID }));
  const legacy = authedDb(env, uid, { deviceApprovedUntilMs: Date.now() + 60000 });
  await assertFails(setDoc(doc(legacy, "students", "fixture"), { schoolId: SCHOOL_A_ID }));
});

it("migrates legacy credentials atomically per document and skips completed documents", async () => {
  const { migrateSecurityData } = await import("../../scripts/migrate-security-data.mjs");
  const school = db.collection("schools").doc(SCHOOL_A_ID);
  const user = db.doc("users/" + uid);
  const factor = new TOTP({ secret: new Secret({ size: 20 }) });
  const expiry = new Date(Date.now() + 3600000);
  await school.set({ notificationProviders: { gmail: { address: "school@example.test", appPassword: "fixture" } },
    pendingTransfer: { newAdmin: { tempPassword: "fixture" } }, subscriptionExpiresAt: expiry.toISOString() }, { merge: true });
  await db.doc("platform_settings/email").set({ smtpPass: "fixture" });
  await user.update({ twoFactorEnabled: true, twoFactorSecret: factor.secret.base32, twoFactorBackupCodes: ["fixture"] });
  expect(await migrateSecurityData(db)).toMatchObject({ users: 1, schools: 1 });
  expect((await school.get()).get("notificationProviders.gmail.appPassword")).toBe("fixture");
  await migrateSecurityData(db, true);
  expect((await school.get()).get("notificationProviders.gmail")).toEqual({ address: "school@example.test", configured: true });
  expect((await school.get()).get("pendingTransfer")).toBeNull();
  expect((await school.collection("private").doc("providers").get()).get("appPassword")).toBe("fixture");
  expect((await school.get()).get("subscriptionExpiresAt").toMillis()).toBe(expiry.getTime());
  expect((await db.doc("platform_settings/email").get()).get("smtpPass")).toBeUndefined();
  expect((await user.get()).get("twoFactorSecret")).toBeUndefined();
  expect((await user.collection("security_private").doc("factor").get()).data()).toEqual({
    secret: factor.secret.base32, backupHashes: [],
  });
  expect(await migrateSecurityData(db, true)).toEqual({});
  expect((await call("device-register")).status).toBe(200);
  expect((await call("two-factor-verify", { code: factor.generate() })).status).toBe(200);
});

it("retires an issued device session together with its roster entry", async () => {
  expect((await call("device-register")).status).toBe(200);
  const { uid: ignored, ...oldSession } = claims;
  expect((await call("device-remove", { deviceId: "test-device" })).status).toBe(200);
  expect((await db.doc("users/" + uid + "/trusted_devices/test-device").get()).exists).toBe(false);
  expect((await db.doc("users/" + uid).get()).get("securityGeneration")).toBe(1);
  expect((await call("device-remove", { deviceId: "test-device" })).status).toBe(403);
  await assertFails(setDoc(doc(authedDb(env, uid, oldSession), "students", "example"), { schoolId: SCHOOL_A_ID }));
});
