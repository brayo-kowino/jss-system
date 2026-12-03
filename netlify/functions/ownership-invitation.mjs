import { createHash, randomBytes } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { supportStore } from "./lib/support-store.mjs";
import { verifiedSession } from "./lib/session-policy.mjs";

const COOLING_OFF_MS = 86_400_000;
const RESEND_INTERVAL_MS = 60_000;
const INVITATION_CONFLICT = "The ownership request changed. Refresh and try again.";

function recipientEmail(invite) {
  return String(invite?.newAdmin?.email || "").trim().toLowerCase();
}

function invitationUid(...parts) {
  return "invite-" + createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function sameInvitation(current, expected) {
  return current?.invitationId === expected.invitationId
    && current.requestedBy === expected.requestedBy
    && current.requestedAt?.toMillis() === expected.requestedAt.toMillis()
    && recipientEmail(current) === recipientEmail(expected);
}

function currentAdministrator(profile, schoolId) {
  return profile?.schoolId === schoolId && profile.role === "admin" && !["inactive", "suspended"].includes(profile.status);
}

async function findOrCreateRecipient(auth, email, schoolId, invite) {
  const uid = invitationUid(email);
  try {
    return await auth.createUser({ uid, email, password: randomBytes(32).toString("base64url") });
  } catch (err) {
    if (!["auth/uid-already-exists", "auth/email-already-exists"].includes(err.code)) throw err;
    const existing = await auth.getUserByEmail(email);
    // Pending requests from before this flow may already have an Auth account.
    if (existing.uid !== uid && existing.uid !== invitationUid(schoolId, invite.invitationId, email)) return null;
    return existing;
  }
}

async function sendInvitation({ db, auth }, token, appCheckToken, { schoolId, invitationId }) {
  if (typeof schoolId !== "string" || !/^[\w-]{1,128}$/.test(schoolId)) return new Response(null, { status: 400 });
  const callerRef = db.collection("users").doc(token.uid);
  const caller = (await callerRef.get()).data();
  if (caller?.role !== "super_admin" || !verifiedSession(caller, token)) {
    return Response.json({ error: "Verified platform administrator required." }, { status: 403 });
  }

  const school = db.collection("schools").doc(schoolId);
  const invite = (await school.get()).data()?.pendingTransfer;
  const requestedAt = invite?.requestedAt?.toMillis?.();
  if (!invite?.invitationId || !invite.requestedBy || !Number.isFinite(requestedAt) || Date.now() < requestedAt + COOLING_OFF_MS) {
    return Response.json({ error: "An approved transfer requires a pending invitation at least 24 hours old." }, { status: 409 });
  }
  if (invitationId && invitationId !== invite.invitationId) return Response.json({ error: INVITATION_CONFLICT }, { status: 409 });
  const email = recipientEmail(invite);
  if (!email) return Response.json({ error: "The ownership request needs a recipient email." }, { status: 400 });

  const recipient = await findOrCreateRecipient(auth, email, schoolId, invite);
  if (!recipient || recipient.disabled) {
    return Response.json({ error: "That email already belongs to another account or is disabled." }, { status: 409 });
  }
  const previousRef = db.collection("users").doc(invite.requestedBy);
  const recipientRef = db.collection("users").doc(recipient.uid);
  const delivery = db.collection("ownership_invitations").doc(recipient.uid);
  const reserved = await db.runTransaction(async tx => {
    const [schoolSnap, callerSnap, previousSnap, recipientSnap, deliverySnap] = await tx.getAll(school, callerRef, previousRef, recipientRef, delivery);
    const current = schoolSnap.data()?.pendingTransfer;
    const operator = callerSnap.data();
    const saved = deliverySnap.data();
    if (operator?.role !== "super_admin" || !verifiedSession(operator, token)) return 403;
    if (!sameInvitation(current, invite) || !currentAdministrator(previousSnap.data(), schoolId) || recipientSnap.exists) return 409;

    const sameDelivery = saved?.schoolId === schoolId && saved.invitationId === invite.invitationId;
    if (saved && !sameDelivery && saved.schoolId !== schoolId) {
      const other = (await tx.get(db.collection("schools").doc(saved.schoolId))).data()?.pendingTransfer;
      if (other?.invitationId === saved.invitationId) return 409;
    }
    if (sameDelivery && Date.now() - (saved.lastAttemptAt?.toMillis() ?? 0) < RESEND_INTERVAL_MS) return 429;

    const now = FieldValue.serverTimestamp();
    tx.set(delivery, {
      schoolId, invitationId: invite.invitationId, email,
      approvedAt: sameDelivery ? saved.approvedAt : now,
      lastAttemptAt: now,
    });
    if (!sameDelivery) {
      tx.update(school, { "pendingTransfer.status": "approved" });
      tx.create(db.collection("audit_logs").doc(), {
        schoolId, userId: token.uid, action: "approve_ownership_transfer", entity: "schools", entityId: schoolId, timestamp: now,
      });
    }
    return 200;
  });
  if (reserved === 403) return Response.json({ error: "Verified platform administrator required." }, { status: 403 });
  if (reserved === 409) return Response.json({ error: INVITATION_CONFLICT }, { status: 409 });
  if (reserved === 429) return Response.json({ error: "Wait one minute before sending another invitation." }, { status: 429 });

  const apiKey = process.env.FIREBASE_WEB_API_KEY || "AIzaSyCURCEhuxdsfVNqBLdHTLfzZ8mYn_yQsVQ";
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=" + encodeURIComponent(apiKey), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Firebase-AppCheck": appCheckToken },
    body: JSON.stringify({ requestType: "PASSWORD_RESET", email }),
  });
  if (!response.ok) return Response.json({ error: "Invitation delivery failed. The current administrator still has access. Resend in one minute." }, { status: 502 });

  await db.runTransaction(async tx => {
    const current = (await tx.get(school)).data()?.pendingTransfer;
    if (sameInvitation(current, invite)) {
      tx.update(school, { "pendingTransfer.status": "invited", "pendingTransfer.invitationSentAt": FieldValue.serverTimestamp() });
    }
  });
  return Response.json({ success: true });
}

async function acceptInvitation(db, token) {
  if (token.firebase?.sign_in_provider !== "password" || !token.uid.startsWith("invite-")) {
    return Response.json({ error: "Sign in with the password you set for the invitation." }, { status: 403 });
  }
  const delivery = db.collection("ownership_invitations").doc(token.uid);
  const recipient = db.collection("users").doc(token.uid);
  const accepted = await db.runTransaction(async tx => {
    const [deliverySnap, recipientSnap] = await tx.getAll(delivery, recipient);
    if (recipientSnap.exists) return currentAdministrator(recipientSnap.data(), recipientSnap.get("schoolId"));
    const saved = deliverySnap.data();
    if (!saved || typeof token.email !== "string" || saved.email !== token.email.trim().toLowerCase()
      || !Number.isFinite(token.auth_time) || token.auth_time < Math.floor(saved.approvedAt.toMillis() / 1000)) return false;

    const school = db.collection("schools").doc(saved.schoolId);
    const current = (await tx.get(school)).data()?.pendingTransfer;
    if (current?.invitationId !== saved.invitationId || !["approved", "invited"].includes(current.status)
      || recipientEmail(current) !== saved.email) return false;

    const previous = db.collection("users").doc(current.requestedBy);
    if (!currentAdministrator((await tx.get(previous)).data(), saved.schoolId)) return false;

    const now = FieldValue.serverTimestamp();
    tx.create(recipient, {
      fullName: current.newAdmin.fullName, email: saved.email, role: "admin", schoolId: saved.schoolId,
      status: "active", mustChangePassword: false, createdAt: now,
    });
    tx.update(previous, { role: "former_admin", status: "inactive" });
    tx.update(school, { pendingTransfer: null, adminEmail: saved.email, updatedAt: now });
    tx.delete(delivery);
    tx.create(db.collection("audit_logs").doc(), {
      action: "complete_ownership_transfer", schoolId: saved.schoolId, userId: token.uid,
      entity: "schools", entityId: saved.schoolId, timestamp: now,
    });
    return true;
  });
  return accepted ? Response.json({ success: true })
    : Response.json({ error: "This ownership invitation is no longer active. Contact the platform administrator." }, { status: 409 });
}

export default async function handler(request) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const appCheckToken = request.headers.get("X-Firebase-AppCheck");
  if (!appCheckToken) return Response.json({ error: "App verification required. Refresh and try again." }, { status: 401 });
  const bearer = /^Bearer (\S+)$/.exec(request.headers.get("authorization") || "");
  if (!bearer) return Response.json({ error: "Sign in again." }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || ![undefined, "send", "accept"].includes(body.action)) return new Response(null, { status: 400 });
  try {
    const store = supportStore();
    const [token, appCheck] = await Promise.all([
      store.auth.verifyIdToken(bearer[1], true).catch(() => null),
      store.appCheck.verifyToken(appCheckToken).catch(() => null),
    ]);
    if (!token) return Response.json({ error: "Sign in again." }, { status: 401 });
    if (!appCheck) return Response.json({ error: "App verification failed. Refresh and try again." }, { status: 401 });
    return body.action === "accept" ? await acceptInvitation(store.db, token) : await sendInvitation(store, token, appCheckToken, body);
  } catch (err) {
    console.error("Ownership invitation failed", err.code || err.name);
    return Response.json({ error: "Couldn't finish the ownership request. Please try again." }, { status: 500 });
  }
}
