import { FieldValue } from "firebase-admin/firestore";
import { supportStore } from "./lib/support-store.mjs";
import { verifiedSession } from "./lib/session-policy.mjs";

export default async function handler(request) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const bearer = /^Bearer (\S+)$/.exec(request.headers.get("authorization") || "");
  if (!bearer) return Response.json({ error: "Sign in again." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const { schoolId, canComputeOrGenerate, amountOwed } = body || {};
  if (typeof schoolId !== "string" || !/^[\w-]{1,128}$/.test(schoolId)
    || typeof canComputeOrGenerate !== "boolean" || !Number.isSafeInteger(amountOwed) || amountOwed < 0) {
    return Response.json({ error: "Enter a valid school and a non-negative whole amount in KES." }, { status: 400 });
  }

  try {
    const { db, auth } = supportStore();
    const token = await auth.verifyIdToken(bearer[1], true).catch(() => null);
    if (!token) return Response.json({ error: "Sign in again." }, { status: 401 });

    const status = await db.runTransaction(async tx => {
      const caller = (await tx.get(db.collection("users").doc(token.uid))).data();
      if (caller?.role !== "super_admin" || !verifiedSession(caller, token)) return 403;

      const school = db.collection("schools").doc(schoolId);
      const current = (await tx.get(school)).data();
      if (!current) return 404;
      if (current.canComputeOrGenerate === canComputeOrGenerate && current.amountOwed === amountOwed) return 200;

      tx.update(school, { canComputeOrGenerate, amountOwed, updatedAt: FieldValue.serverTimestamp() });
      tx.create(db.collection("audit_logs").doc(), {
        schoolId, userId: token.uid, action: "update_school_arrears", entity: "schools", entityId: schoolId,
        canComputeOrGenerate, amountOwed, timestamp: FieldValue.serverTimestamp(),
      });
      return 200;
    });
    if (status === 403) return Response.json({ error: "Verified platform administrator required." }, { status });
    if (status === 404) return Response.json({ error: "That school doesn't exist." }, { status });
    return Response.json({ canComputeOrGenerate, amountOwed });
  } catch (err) {
    console.error("School arrears update failed", err.code || err.name);
    return Response.json({ error: "Couldn't save the arrears policy. Please try again." }, { status: 500 });
  }
}
