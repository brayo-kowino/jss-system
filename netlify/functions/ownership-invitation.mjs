import { createHash, randomBytes } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { supportStore } from "./lib/support-store.mjs";
import { verifiedSession } from "./lib/session-policy.mjs";

export default async function handler(request) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const appCheckToken = request.headers.get("X-Firebase-AppCheck");
  if (!appCheckToken) return Response.json({ error: "App verification required. Refresh and try again." }, { status: 401 });
  const { db, auth } = supportStore();
  const bearer = /^Bearer (\S+)$/.exec(request.headers.get("authorization") || "");
  const token = bearer && await auth.verifyIdToken(bearer[1], true).catch(() => null);
  if (!token) return Response.json({ error: "Sign in again." }, { status: 401 });
  const caller = (await db.collection("users").doc(token.uid).get()).data();
  if (caller?.role !== "super_admin" || !verifiedSession(caller, token)) return Response.json({ error: "Verified platform administrator required." }, { status: 403 });
  const { schoolId } = await request.json();
  if (typeof schoolId !== "string" || !/^[\w-]{1,128}$/.test(schoolId)) return new Response(null, { status: 400 });
  const school = db.collection("schools").doc(schoolId);
  const invite = (await school.get()).data()?.pendingTransfer;
  const time = invite?.requestedAt?.toMillis?.();
  if (!invite?.invitationId || !Number.isFinite(time) || Date.now() < time + 86400000) {
    return Response.json({ error: "An approved transfer requires a pending invitation at least 24 hours old." }, { status: 409 });
  }
  const email = invite.newAdmin.email.trim().toLowerCase();
  const uid = "invite-" + createHash("sha256").update(JSON.stringify([schoolId, invite.invitationId, email])).digest("hex");
  try {
    try {
      await auth.createUser({ uid, email, password: randomBytes(32).toString("base64url") });
    } catch (err) {
      if (!["auth/uid-already-exists", "auth/email-already-exists"].includes(err.code) || (await auth.getUserByEmail(email)).uid !== uid) throw err;
    }
    // Firebase delivers the single-use password setup link directly to its owner.
    const apiKey = process.env.FIREBASE_WEB_API_KEY || "AIzaSyCURCEhuxdsfVNqBLdHTLfzZ8mYn_yQsVQ";
    const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=" + encodeURIComponent(apiKey), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Firebase-AppCheck": appCheckToken },
      body: JSON.stringify({ requestType: "PASSWORD_RESET", email }),
    });
    if (!response.ok) throw new Error("Invitation delivery failed");
    await db.runTransaction(async tx => {
      const current = (await tx.get(school)).data()?.pendingTransfer;
      const previous = db.collection("users").doc(invite.requestedBy);
      const old = (await tx.get(previous)).data();
      if (!current || current.invitationId !== invite.invitationId || current.newAdmin.email.trim().toLowerCase() !== email ||
          current.requestedBy !== invite.requestedBy || current.requestedAt.toMillis() !== time ||
          old?.schoolId !== schoolId || old.role !== "admin") throw new Error("Transfer changed");
      tx.create(db.collection("users").doc(uid), { fullName: invite.newAdmin.fullName, email, role: "admin", schoolId,
        status: "active", mustChangePassword: false, createdAt: FieldValue.serverTimestamp() });
      tx.update(previous, { role: "former_admin", status: "inactive" });
      tx.update(school, { pendingTransfer: null, adminEmail: email });
      tx.create(db.collection("audit_logs").doc(), { action: "approve_ownership_transfer", schoolId, userId: token.uid, entityId: uid, timestamp: FieldValue.serverTimestamp() });
    });
    return Response.json({ success: true });
  } catch (err) {
    console.error("Ownership invitation failed", err.code || err.name);
    return Response.json({ error: "Transfer incomplete. Check the recipient and retry the pending invitation." }, { status: 409 });
  }
}
