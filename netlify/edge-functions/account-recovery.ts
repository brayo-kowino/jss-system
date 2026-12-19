// ==========================================================================
// Account Recovery Edge Function - Super Admin Only
// Incident response tool allowing platform administrators to quarantine,
// wipe unauthorized 2FA/devices, and issue clean credentials to compromised admins.
// ==========================================================================

import type { Context } from "https://edge.netlify.com";
import {
  getAccessToken,
  getFsDoc,
  patchFsDoc,
  addFsDoc,
  commitFsDocs,
  listFsDocs,
  runFsQuery,
  verifyFirebaseIdToken,
  jsonResponse,
} from "./lib/firestore-rest.ts";
import { checkRateLimit, rateLimitedResponse, clientIp } from "./lib/rate-limit.ts";

function generateSecurePassword(length = 14): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const nums = "23456789";
  const syms = "!@#$%^&*()_+~=";
  const all = upper + lower + nums + syms;

  const arr = new Uint8Array(length);
  crypto.getRandomValues(arr);

  let out = "";
  // Ensure at least one from each class
  out += upper[arr[0] % upper.length];
  out += lower[arr[1] % lower.length];
  out += nums[arr[2] % nums.length];
  out += syms[arr[3] % syms.length];

  for (let i = 4; i < length; i++) {
    out += all[arr[i] % all.length];
  }

  // Shuffle
  return out.split("").sort(() => 0.5 - Math.random()).join("");
}

export default async (request: Request, context: Context) => {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }

  const rl = await checkRateLimit(`recovery:${clientIp(request, context)}`, 30, 60);
  if (!rl.allowed) return rateLimitedResponse(rl.retryAfterSeconds);

  const authHeader = request.headers.get("authorization") || "";
  const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  const callerUid = await verifyFirebaseIdToken(idToken);
  if (!callerUid) return jsonResponse({ error: "You must be signed in." }, 401);

  let accessToken: string;
  try {
    accessToken = await getAccessToken();
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    console.error("account-recovery: service account auth failed", errorMessage);
    return jsonResponse({ error: "Recovery service unavailable." }, 500);
  }

  // Ensure caller is super_admin
  let caller: Record<string, any> | null;
  try {
    caller = await getFsDoc(accessToken, `users/${callerUid}`);
  } catch (err) {
    console.error("account-recovery: caller lookup failed", err);
    return jsonResponse({ error: "Authentication failed." }, 500);
  }
  if (!caller || caller.status === "suspended" || caller.role !== "super_admin") {
    return jsonResponse({ error: "Only platform administrators can perform account recovery." }, 403);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Malformed request." }, 400);
  }

  const action = String(body.action || "").trim();
  // verifyFirebaseIdToken already checked this exact JWT signature and session policy.
  if (action !== "get_details") {
    const claims = JSON.parse(atob(idToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (!caller.twoFactorEnabled || claims.sessionVersion !== 2 || !(claims.factorAt > Date.now() - 300000)) {
      return jsonResponse({ error: "Fresh authenticator verification is required for recovery." }, 403);
    }
  }
  let targetUid = String(body.uid || "").trim();
  const schoolId = String(body.schoolId || "").trim();

  if ([targetUid, schoolId].some(id => id && !/^[\w-]{1,128}$/.test(id))) return jsonResponse({ error: "Invalid identifier." }, 400);

  // If uid not provided but schoolId is, find the admin user of this school
  let school: Record<string, any> | null = null;
  if (schoolId) {
    try {
      school = await getFsDoc(accessToken, `schools/${schoolId}`);
    } catch {}
  }

  if (!targetUid && schoolId) {
    try {
      const schoolAdmins = await runFsQuery(accessToken, "users", [
        ["schoolId", "EQUAL", schoolId],
        ["role", "EQUAL", "admin"],
      ]);
      if (schoolAdmins.length > 0) {
        targetUid = schoolAdmins[0].id;
      } else if (school?.adminEmail) {
        const byEmail = await runFsQuery(accessToken, "users", [
          ["email", "EQUAL", school.adminEmail],
        ]);
        if (byEmail.length > 0) targetUid = byEmail[0].id;
      }
    } catch (err) {
      console.warn("account-recovery: failed to query admin by schoolId", err);
    }
  }

  if (!targetUid) {
    return jsonResponse({ error: "Target administrator UID or valid school ID is required." }, 400);
  }

  let targetUser: Record<string, any> | null = null;
  try {
    targetUser = await getFsDoc(accessToken, `users/${targetUid}`);
  } catch (err) {
    console.error("account-recovery: target user lookup failed", err);
    return jsonResponse({ error: "Target account lookup failed." }, 500);
  }
  if (!targetUser) {
    return jsonResponse({ error: "Target account does not exist." }, 404);
  }
  if (targetUser.role !== "admin") return jsonResponse({ error: "Recovery is limited to school administrator accounts." }, 403);
  if (schoolId && targetUser.schoolId !== schoolId) return jsonResponse({ error: "The administrator does not belong to this school." }, 409);

  // Action 1: Get Details
  if (action === "get_details") {
    let devicesCount = 0;
    try {
      const devices = await listFsDocs(accessToken, `users/${targetUid}/trusted_devices`);
      devicesCount = devices.length;
    } catch {}

    const resolvedSchoolId = targetUser.schoolId || schoolId;
    if (!school && resolvedSchoolId) {
      try {
        school = await getFsDoc(accessToken, `schools/${resolvedSchoolId}`);
      } catch {}
    }

    return jsonResponse({
      user: {
        uid: targetUid,
        email: targetUser.email,
        fullName: targetUser.fullName,
        role: targetUser.role,
        status: targetUser.status || "active",
        twoFactorEnabled: targetUser.twoFactorEnabled === true,
        mustChangePassword: targetUser.mustChangePassword === true,
        frozenAt: targetUser.frozenAt || null,
        freezeReason: targetUser.freezeReason || null,
      },
      trustedDevicesCount: devicesCount,
      pendingTransfer: school?.pendingTransfer || null,
      schoolName: school?.schoolName || school?.name || "School",
      schoolId: resolvedSchoolId,
    }, 200);
  }

  // Action 2: Toggle Quarantine (Suspend / Reinstate)
  if (action === "toggle_quarantine") {
    const nextStatus = body.status === "active" ? "active" : "suspended";
    const now = new Date();

    try {
      if (nextStatus === "suspended") {
        // Invalidate active sessions immediately
        await fetch("https://identitytoolkit.googleapis.com/v1/accounts:update", {
          method: "POST",
          headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            localId: targetUid,
            validSince: String(Math.floor(Date.now() / 1000)),
          }),
        });
      }

      await patchFsDoc(accessToken, `users/${targetUid}`, {
        status: nextStatus,
        freezeReason: nextStatus === "suspended" ? (body.reason || "Quarantined by Super Admin") : null,
        frozenAt: nextStatus === "suspended" ? now : null,
        updatedAt: now,
      });

      await addFsDoc(accessToken, "audit_logs", {
        userId: callerUid,
        action: nextStatus === "suspended" ? "quarantine_user_account" : "reinstate_user_account",
        entity: "users",
        entityId: targetUid,
        timestamp: now,
        details: { targetEmail: targetUser.email },
      });

      return jsonResponse({ success: true, status: nextStatus }, 200);
    } catch (err: any) {
      console.error("account-recovery: toggle quarantine failed", err);
      return jsonResponse({ error: err.message || "Failed to update quarantine status." }, 500);
    }
  }

  if (action === "wipe_security" || action === "issue_temp_credentials") {
    const now = new Date();
    const tempPassword = action === "issue_temp_credentials" ? generateSecurePassword() : null;
    try {
      const base = "users/" + targetUid;
      const devices = await listFsDocs(accessToken, base + "/trusted_devices");
      const factor = await getFsDoc(accessToken, base + "/security_private/factor");
      const ownerSchool = targetUser.schoolId ? await getFsDoc(accessToken, "schools/" + targetUser.schoolId) : null;
      const writes: Parameters<typeof commitFsDocs>[1] = [
        { path: base, currentDocument: { updateTime: targetUser._updateTime }, fields: {
          twoFactorEnabled: false, twoFactorEnabledAt: null, securityGeneration: (targetUser.securityGeneration || 0) + 1, devicesRevokedAtMs: now.getTime(), updatedAt: now,
          ...(tempPassword && { status: "active", mustChangePassword: true, freezeReason: null, frozenAt: null }),
        } },
        { path: "audit_logs/" + crypto.randomUUID(), currentDocument: { exists: false }, fields: {
          userId: callerUid, action: tempPassword ? "issue_recovery_temp_password" : "wipe_user_security_credentials",
          schoolId: null, entity: "users", entityId: targetUid, timestamp: now, details: { clearedDevices: devices.length },
        } },
      ];
      for (const device of devices) writes.push({ path: base + "/trusted_devices/" + device.id, delete: true, currentDocument: { updateTime: device._updateTime } });
      if (factor) writes.push({ path: base + "/security_private/factor", delete: true, currentDocument: { updateTime: factor._updateTime } });
      if (ownerSchool?.pendingTransfer) writes.push({ path: "schools/" + targetUser.schoolId,
        fields: { pendingTransfer: null, updatedAt: now }, currentDocument: { updateTime: ownerSchool._updateTime } });

      const authResult = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:update", {
        method: "POST", headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({ localId: targetUid, validSince: String(Math.floor(now.getTime() / 1000)),
          ...(tempPassword && { password: tempPassword, returnSecureToken: false }) }),
      });
      if (!authResult.ok) return jsonResponse({ error: "Firebase Auth declined the recovery request." }, 502);
      if (!await commitFsDocs(accessToken, writes)) return jsonResponse({ error: "Account changed during recovery. Refresh and retry to finish." }, 409);
      return jsonResponse(tempPassword ? { success: true, tempPassword, email: targetUser.email, fullName: targetUser.fullName }
        : { success: true, clearedDevicesCount: devices.length }, 200);
    } catch (error) {
      console.error("Account recovery incomplete", error instanceof Error ? error.name : "unknown");
      return jsonResponse({ error: "Recovery incomplete. Refresh the account details and retry." }, 503);
    }
  }

  return jsonResponse({ error: `Unknown action "${action}".` }, 400);
};

export const config = {
  path: "/account-recovery",
};
