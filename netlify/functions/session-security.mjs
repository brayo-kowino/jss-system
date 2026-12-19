import { createHash, randomBytes, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { TOTP } from "otpauth";
import { supportStore } from "./lib/support-store.mjs";
import { verifiedSession } from "./lib/session-policy.mjs";

const MINUTE = 60_000;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const failure = (status, message, code) => Object.assign(new Error(message), { status, code });
const rejectedSessionCodes = new Set([
  "auth/argument-error", "auth/invalid-id-token", "auth/id-token-revoked",
  "auth/user-disabled", "auth/user-not-found",
]);
const id = (value) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw failure(400, "Invalid identifier.");
  return value;
};

async function takeAttempt(db, ref, limit, now) {
  await db.runTransaction(async tx => {
    const record = (await tx.get(ref)).data();
    const count = record?.until > now ? record.count : 0;
    if (count >= limit) throw failure(429, "Too many attempts. Try again in five minutes.");
    tx.set(ref, { count: count + 1, until: count ? record.until : now + 5 * MINUTE });
  });
}

function checkCode(secret, code) {
  return /^\d{6}$/.test(code) && new TOTP({ secret }).validate({ token: code, window: 1 }) !== null;
}

export default async function handler(req) {
  if (req.method !== "POST") return new Response(null, { status: 405 });
  const reply = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
  try {
    const { db, auth } = supportStore();
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") || "");
    if (!bearer) throw failure(401, "Sign in again.", "REAUTH_REQUIRED");
    let token;
    try {
      token = await auth.verifyIdToken(bearer[1], true);
    } catch (error) {
      const firebaseCode = /^(?:auth|app)\/[a-z-]+$/.test(error?.code) ? error.code : "unknown";
      console.warn("Firebase session verification failed", firebaseCode);
      if (firebaseCode === "auth/id-token-expired") {
        throw failure(401, "Your sign-in session expired.", "SESSION_EXPIRED");
      }
      if (rejectedSessionCodes.has(firebaseCode)) throw failure(401, "Sign in again.", "REAUTH_REQUIRED");
      throw failure(503, "Sign-in verification is temporarily unavailable.");
    }
    const body = await req.json().catch(() => { throw failure(400, "Malformed request."); });
    const action = id(body.action);
    if (!["device-remove", "device-reset", "device-register", "login-approval-request", "login-approval-approve", "login-approval-redeem",
      "two-factor-enable", "two-factor-verify", "two-factor-disable", "platform-device-policy",
      "platform-lockdown"].includes(action)) throw failure(400, "Unknown security operation.");
    const uid = token.uid;
    const user = db.collection("users").doc(uid);
    const factor = user.collection("security_private").doc("factor");
    const devices = user.collection("trusted_devices");
    const approvals = user.collection("login_approvals");
    const now = Date.now();
    const isFactorAction = ["two-factor-verify", "two-factor-enable", "two-factor-disable"].includes(action);
    await takeAttempt(db, user.collection("security_limits").doc(action), isFactorAction || action === "platform-lockdown" ? 8 : 40, now);

    const result = await db.runTransaction(async tx => {
      const profile = (await tx.get(user)).data();
      if (!profile || ["suspended", "inactive"].includes(profile.status)) throw failure(403, "Account unavailable.");
      const generation = profile.securityGeneration || 0;
      const prior = token.firebase?.sign_in_provider === "custom" && token.sessionVersion === 2 && token.securityGeneration === generation;
      const claims = { sessionVersion: 2, sessionId: prior ? token.sessionId : randomUUID(), securityGeneration: generation,
        deviceApprovedUntilMs: prior ? token.deviceApprovedUntilMs || 0 : 0,
        twoFactorVerifiedUntilMs: prior ? token.twoFactorVerifiedUntilMs || 0 : 0,
        factorAt: prior ? token.factorAt || 0 : 0 };
      const protectedRole = ["admin", "super_admin"].includes(profile.role);
      const deviceVerified = !protectedRole || claims.deviceApprovedUntilMs > now;
      const recent = now - token.auth_time * 1000 <= 15 * MINUTE;
      const fullyVerified = verifiedSession(profile, token, now);
      const audit = (action, entityId, entity = "account_security") => tx.create(db.collection("audit_logs").doc(), {
        action, entityId, entity, userId: uid,
        schoolId: entity === "platform_settings" ? null : profile.schoolId || null,
        timestamp: FieldValue.serverTimestamp(),
      });

      if (action === "platform-device-policy" || action === "platform-lockdown") {
        if (profile.role !== "super_admin" || !fullyVerified) throw failure(403, "A verified platform administrator session is required.");
        if (action === "platform-device-policy") {
          const { requireDeviceApproval } = body;
          if (typeof requireDeviceApproval !== "boolean") throw failure(400, "Choose a device approval policy.");
          tx.set(db.doc("platform_settings/security"), {
            requireDeviceApproval, updatedAt: FieldValue.serverTimestamp(), updatedBy: uid,
          }, { merge: true });
          audit("update_platform_security_settings", "security", "platform_settings");
          return { requireDeviceApproval };
        }

        const { active, confirmation, code, reason = "", estimatedDuration = "" } = body;
        if (typeof active !== "boolean" || confirmation !== (active ? "LOCKDOWN" : "RESTORE")
            || typeof reason !== "string" || reason.length > 300 || typeof estimatedDuration !== "string" || estimatedDuration.length > 60) {
          throw failure(400, "Confirm the action and check the maintenance notice.");
        }
        const stored = (await tx.get(factor)).data();
        if (!profile.twoFactorEnabled || !stored?.secret) throw failure(403, "Set up an authenticator before managing lockdown.");
        if (typeof code !== "string" || !checkCode(stored.secret, code)) throw failure(401, "Invalid authenticator code.");
        const ref = db.doc("platform_settings/maintenance");
        const current = (await tx.get(ref)).data();
        if ((current?.active === true) === active) return { active };

        tx.set(ref, {
          active,
          reason: active ? reason.trim() || "Emergency platform maintenance." : "",
          estimatedDuration: active ? estimatedDuration.trim() : "",
          updatedAt: FieldValue.serverTimestamp(),
        });
        audit(active ? "activate_emergency_killswitch" : "deactivate_emergency_killswitch", "maintenance", "platform_settings");
        return { active };
      }

      if (action === "device-remove" || action === "device-reset") {
        if (!protectedRole || !fullyVerified) throw failure(403, "Verify this session before removing devices.");
        const roster = await tx.get(devices);
        const target = action === "device-remove" ? id(body.deviceId) : null;
        const removed = roster.docs.filter(ref => !target || ref.id === target);
        if (!removed.length) return { removed: 0 };
        for (const entry of removed) tx.delete(entry.ref);
        tx.update(user, { securityGeneration: generation + 1, devicesRevokedAtMs: now });
        audit(action, target || uid);
        // Keep the current verified session only if its device remains registered.
        const proof = digest(String(body.deviceProof || ""));
        const retained = roster.docs.some(ref => target && ref.id !== target && ref.data().proofHash === proof);
        return retained ? { removed: removed.length, claims: { ...claims, securityGeneration: generation + 1 } }
          : { removed: removed.length };
      }

      if (isFactorAction) {
        if (!deviceVerified) throw failure(403, "Verify this device first.");
        const stored = (await tx.get(factor)).data();
        if (action === "two-factor-enable") {
          if (!recent || stored || profile.twoFactorEnabled) throw failure(403, "Sign in again. Remove any existing factor before enrolling.");
          if (!/^[A-Z2-7]{32}$/.test(body.secret) || !checkCode(body.secret, body.code)) throw failure(401, "Invalid enrollment code.");
          const backupCodes = Array.from({ length: 10 }, () => Array.from(randomBytes(8), b => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[b & 31]).join(""));
          tx.create(factor, { secret: body.secret, backupHashes: backupCodes.map(digest) });
          tx.update(user, { twoFactorEnabled: true, twoFactorEnabledAt: FieldValue.serverTimestamp() });
          audit("enable_2fa", uid);
          return { claims: { ...claims, twoFactorVerifiedUntilMs: now + 12 * 60 * MINUTE, factorAt: now }, backupCodes, enabled: true };
        }
        if (!stored || !profile.twoFactorEnabled) throw failure(403, "No enrolled authenticator.");
        if (action === "two-factor-disable") {
          if (!fullyVerified || claims.factorAt < now - 5 * MINUTE) throw failure(401, "Verify your authenticator again.");
          tx.delete(factor);
          tx.update(user, { twoFactorEnabled: false, twoFactorEnabledAt: null, securityGeneration: generation + 1 });
          audit("disable_2fa", uid);
          return { disabled: true, claims: { ...claims, securityGeneration: generation + 1, factorAt: 0, twoFactorVerifiedUntilMs: 0 } };
        }
        const code = String(body.code || "").trim().toUpperCase();
        if (!checkCode(stored.secret, code)) {
          const hash = digest(code);
          if (!stored.backupHashes?.includes(hash)) throw failure(401, "Invalid verification code.");
          tx.update(factor, { backupHashes: FieldValue.arrayRemove(hash) });
        }
        audit("verify_2fa", uid);
        return { valid: true, stepUpToken: claims.sessionId, claims: { ...claims, twoFactorVerifiedUntilMs: now + 12 * 60 * MINUTE, factorAt: now } };
      }

      if (!prior && (profile.devicesRevokedAtMs || 0) >= token.auth_time * 1000) {
        throw failure(403, "Devices changed. Sign in again to continue.", "REAUTH_REQUIRED");
      }
      const fp = id(body.approverFingerprint || body.fingerprint);
      if (!/^[0-9a-f]{64}$/.test(body.deviceProof || "")) throw failure(400, "Device proof required.");
      const proofHash = digest(body.deviceProof);
      const device = devices.doc(fp);
      const existing = (await tx.get(device)).data();
      const info = body.deviceInfo || {};
      const metadata = Object.fromEntries(["deviceName", "screenRes", "timezone", "browser", "os"].map(k => [k, String(info[k] || "Unknown").slice(0, 120)]));
      if (action === "login-approval-request") {
        const ref = approvals.doc(digest(JSON.stringify([fp, proofHash, token.auth_time])));
        const pending = (await tx.get(ref)).data();
        if (!pending || pending.expiresAt <= now || pending.status === "denied" || (pending.securityGeneration || 0) !== generation || pending.redeemedAt) {
          tx.set(ref, { ...metadata, deviceFingerprint: fp, proofHash, signInAt: token.auth_time, securityGeneration: generation, status: "pending", expiresAt: now + 15 * MINUTE,
            requestedAt: FieldValue.serverTimestamp(), resolvedAt: null, resolvedBy: null });
        }
        return { id: ref.id };
      }
      if (action === "login-approval-approve") {
        if (!fullyVerified || existing?.proofHash !== proofHash || (profile.twoFactorEnabled && claims.factorAt < now - 5 * MINUTE)) throw failure(403, "Verify the approving device and authenticator.");
        const ref = approvals.doc(id(body.approvalId));
        const pending = (await tx.get(ref)).data();
        if (pending?.status !== "pending" || (pending.securityGeneration || 0) !== generation || !(pending.expiresAt > now) || !["approved", "denied"].includes(body.decision)) throw failure(409, "Approval unavailable.");
        tx.update(ref, { status: body.decision, resolvedAt: FieldValue.serverTimestamp(), resolvedBy: uid });
        audit("login_" + body.decision, ref.id);
        return { status: body.decision };
      }
      if (!["device-remove", "device-reset", "device-register", "login-approval-redeem"].includes(action)) throw failure(400, "Unknown security operation.");
      const roster = await tx.get(devices.limit(6));
      if (!existing && roster.size >= 5) throw failure(403, "Trusted device limit reached.", "DEVICE_LIMIT");
      if (action === "login-approval-redeem") {
        const ref = approvals.doc(id(body.approvalId));
        const approved = (await tx.get(ref)).data();
        if (approved?.status !== "approved" || (approved.securityGeneration || 0) !== generation || !(approved.expiresAt > now) || approved.signInAt !== token.auth_time || approved.proofHash !== proofHash || approved.deviceFingerprint !== fp || approved.redeemedAt) throw failure(403, "Approval expired or unavailable.");
        tx.update(ref, { redeemedAt: FieldValue.serverTimestamp() });
      } else if (existing?.proofHash !== proofHash) {
        const policyRef = profile.role === "super_admin" ? db.doc("platform_settings/security") : db.collection("schools").doc(id(profile.schoolId));
        const policy = (await tx.get(policyRef)).data();
        if (!roster.empty && policy?.requireDeviceApproval !== false) {
          throw failure(403, "Approval from a trusted device is required.", "DEVICE_APPROVAL_REQUIRED");
        }
        if (!recent || (!prior && token.firebase?.sign_in_provider !== "password")) {
          throw failure(403, "Sign in again to verify this device.", "REAUTH_REQUIRED");
        }
      }
      tx.set(device, { ...metadata, fingerprint: fp, proofHash, isPrimary: existing?.isPrimary || roster.empty,
        registeredAt: existing?.registeredAt || FieldValue.serverTimestamp(), lastSeenAt: FieldValue.serverTimestamp() });
      audit("verify_device", fp);
      return { registered: true, claims: { ...claims, deviceApprovedUntilMs: now + 30 * 24 * 60 * MINUTE } };
    });
    const { claims, ...data } = result;
    if (claims) data.sessionToken = await auth.createCustomToken(uid, claims);
    return reply(data);
  } catch (err) {
    if (!err.status) console.error("Account security operation failed", err.code || err.name);
    return reply({
      error: err.status ? err.message : "Account security service unavailable.",
      ...(err.status && err.code ? { code: err.code } : {}),
    }, err.status || 503);
  }
}
