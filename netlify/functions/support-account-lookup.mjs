import { supportStore } from "./lib/support-store.mjs";
import { verifiedSession } from "./lib/session-policy.mjs";
import { recordSupportDiagnostic } from "./lib/support-diagnostics.mjs";

const response = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const date = (value) => value?.toDate?.()?.toISOString?.() || (value instanceof Date ? value.toISOString() : value || null);

export function lookupKeys(input) {
  const raw = String(input || "").trim();
  const value = raw.toLowerCase();
  if (value.length < 3 || value.length > 160) return null;
  if (value.includes("@")) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? { email: value, variants: [...new Set([raw, value])] } : null;
  if (!/^[a-z0-9][a-z0-9-]{2,127}$/.test(value)) return null;
  return { id: raw, codes: [...new Set([value, value.startsWith("ees-") ? value : `ees-${value}`])] };
}

async function resolveSchool(db, keys) {
  if (keys.email) {
    const email = keys.email;
    const [users, schoolAdmins, schoolContacts] = await Promise.all([
      db.collection("users").where("email", "in", keys.variants).limit(3).get(),
      db.collection("schools").where("adminEmail", "in", keys.variants).limit(3).get(),
      db.collection("schools").where("email", "in", keys.variants).limit(3).get(),
    ]);
    const ids = new Set([
      ...users.docs.map((snap) => snap.data().schoolId).filter(Boolean),
      ...schoolAdmins.docs.map((snap) => snap.id),
      ...schoolContacts.docs.map((snap) => snap.id),
    ]);
    if (!ids.size) {
      const legacy = await db.collection("schools").select("adminEmail", "email").get();
      legacy.docs.filter((snap) => [snap.data().adminEmail, snap.data().email].some((address) => address?.toLowerCase() === email))
        .forEach((snap) => ids.add(snap.id));
    }
    if (ids.size > 1) return { ambiguous: true };
    const id = [...ids][0];
    return id ? db.collection("schools").doc(id).get() : null;
  }
  const bySlug = await db.collection("schools").where("slug", "in", keys.codes).limit(3).get();
  if (bySlug.size > 1) return { ambiguous: true };
  if (bySlug.size) return bySlug.docs[0];
  return db.collection("schools").doc(keys.id).get();
}

async function count(db, collection, schoolId, extra = null) {
  let query = db.collection(collection).where("schoolId", "==", schoolId);
  if (extra) query = query.where(extra[0], "==", extra[1]);
  return (await query.count().get()).data().count;
}

export default async function handler(request) {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const bearer = /^Bearer (\S+)$/.exec(request.headers.get("Authorization") || "");
  if (!bearer) return response({ error: "Sign in to use support lookup." }, 401);
  let db;
  try {
    const store = supportStore();
    db = store.db;
    const token = await store.auth.verifyIdToken(bearer[1], true).catch(() => null);
    if (!token) return response({ error: "Sign in again to use support lookup." }, 401);
    const profile = (await db.collection("users").doc(token.uid).get()).data();
    if (profile?.role !== "super_admin" || !verifiedSession(profile, token)) return response({ error: "Platform administrator access required." }, 403);
    const body = await request.json().catch(() => null);
    const keys = lookupKeys(body?.query);
    if (!keys) return response({ error: "Enter a valid school code or email address." }, 400);
    const schoolSnap = await resolveSchool(db, keys);
    if (schoolSnap?.ambiguous) return response({ error: "More than one school matches this contact. Use the school code." }, 409);
    if (!schoolSnap?.exists) return response({ error: "No school found for that code or email." }, 404);

    const schoolId = schoolSnap.id;
    const school = schoolSnap.data();
    const jobs = {
      students: count(db, "students", schoolId),
      teachers: count(db, "teachers", schoolId),
      staff: count(db, "users", schoolId),
      attendance: count(db, "attendance", schoolId),
      results: count(db, "results", schoolId),
      openStudentIssues: count(db, "student_issues", schoolId, ["status", "open"]),
      fees: count(db, "fees", schoolId),
      payments: count(db, "fee_payments", schoolId),
      tickets: count(db, "support_tickets", schoolId),
      openTickets: count(db, "support_tickets", schoolId, ["status", "open"]),
      errors: count(db, "error_logs", schoolId),
      admins: db.collection("users").where("schoolId", "==", schoolId).where("role", "==", "admin").limit(10).get(),
      recentTickets: db.collection("support_tickets").where("schoolId", "==", schoolId).orderBy("raisedAt", "desc").limit(5).get(),
      recentErrors: db.collection("error_logs").where("schoolId", "==", schoolId).orderBy("createdAt", "desc").limit(5).get(),
      recentActivity: db.collection("audit_logs").where("schoolId", "==", schoolId).orderBy("timestamp", "desc").limit(5).get(),
    };
    const names = Object.keys(jobs);
    const settled = await Promise.allSettled(Object.values(jobs));
    const values = Object.fromEntries(names.map((name, index) => [name, settled[index].status === "fulfilled" ? settled[index].value : null]));
    const adminDocs = values.admins?.docs || [];
    const authDetails = typeof store.auth.getUser === "function"
      ? await Promise.allSettled(adminDocs.map((snap) => store.auth.getUser(snap.id))) : [];

    await db.collection("audit_logs").add({ schoolId, userId: token.uid, action: "view_support_account", entity: "schools", entityId: schoolId, timestamp: new Date() });
    return response({
      school: { id: schoolId, schoolName: school.schoolName || school.name || "School", slug: school.slug || "",
        adminEmail: school.adminEmail || "", email: school.email || "", phone: school.phone || "", address: school.address || "",
        status: school.status || "active", subscriptionStatus: school.subscriptionStatus || "inactive",
        subscriptionPlan: school.subscriptionPlan || null, subscriptionExpiresAt: date(school.subscriptionExpiresAt),
        trialExpiresAt: date(school.trialExpiresAt), createdAt: date(school.createdAt),
        pendingTransfer: Boolean(school.pendingTransfer) },
      counts: Object.fromEntries(["students", "teachers", "staff", "attendance", "results", "openStudentIssues", "fees", "payments", "tickets", "openTickets", "errors"].map((name) => [name, values[name]])),
      admins: values.admins ? adminDocs.map((snap, index) => ({ uid: snap.id, fullName: snap.data().fullName || "Administrator",
        email: snap.data().email || "", status: snap.data().status || "active", twoFactorEnabled: snap.data().twoFactorEnabled === true,
        mustChangePassword: snap.data().mustChangePassword === true,
        emailVerified: authDetails[index]?.status === "fulfilled" ? authDetails[index].value.emailVerified : null,
        lastSignInAt: authDetails[index]?.status === "fulfilled" ? authDetails[index].value.metadata?.lastSignInTime || null : null })) : null,
      recentTickets: values.recentTickets ? values.recentTickets.docs.map((snap) => ({ id: snap.id, subject: snap.data().subject || "Support ticket",
        status: snap.data().status || "open", priority: snap.data().priority || "normal", raisedAt: date(snap.data().raisedAt) })) : null,
      recentErrors: values.recentErrors ? values.recentErrors.docs.map((snap) => ({ code: snap.data().code || "", severity: snap.data().severity || "error",
        message: String(snap.data().message || "").slice(0, 200), createdAt: date(snap.data().createdAt) })) : null,
      recentActivity: values.recentActivity ? values.recentActivity.docs.map((snap) => ({ action: snap.data().action || "activity",
        at: date(snap.data().timestamp) })) : null,
    });
  } catch (error) {
    console.error("Support account lookup failed", error.code || error.name);
    if (db) await recordSupportDiagnostic(db, error, "support-account-lookup", "error").catch(() => {});
    return response({ error: "Couldn’t load the account snapshot. Try again." }, 503);
  }
}
