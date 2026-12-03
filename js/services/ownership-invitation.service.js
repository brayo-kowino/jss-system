import { getToken } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js";
import { collection, doc, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db, firebaseApp, attachAppCheck } from "../firebase-config.js";

export async function requestOwnershipInvitation(user, payload) {
  if (!user) throw new Error("Sign in again.");
  const appCheck = attachAppCheck(firebaseApp);
  if (!appCheck) throw new Error("App verification is unavailable. Check your connection and try again.");
  const [idToken, appCheckResult] = await Promise.all([user.getIdToken(), getToken(appCheck)]);
  const response = await fetch("/.netlify/functions/ownership-invitation", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json",
      "X-Firebase-AppCheck": appCheckResult.token,
    },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error || "Couldn't finish the ownership request.");
}

export async function clearOwnershipRequest({ schoolId, invitationId, userId, platform }) {
  const school = doc(db, "schools", schoolId);
  await runTransaction(db, async tx => {
    const pending = (await tx.get(school)).data()?.pendingTransfer;
    if (!pending || pending.invitationId !== invitationId) throw new Error("The ownership request changed. Refresh and try again.");
    tx.update(school, { pendingTransfer: null, updatedAt: serverTimestamp() });
    tx.set(doc(collection(db, "audit_logs")), {
      schoolId: platform ? null : schoolId,
      userId,
      action: platform ? "reject_ownership_transfer" : "cancel_ownership_transfer",
      entity: "schools",
      entityId: schoolId,
      timestamp: serverTimestamp(),
    });
  });
}
