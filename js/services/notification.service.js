// ==========================================================================
// Notification Service
// Handles SMS/Email queue records, audience resolution, and templating.
// collection "notifications": { schoolId, title, body, category, channel, 
//   audience: { type, grade?, studentIds?, label }, recipientCount, 
//   status: "queued" | "delivered", createdAt }
// ==========================================================================

import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  query,
  where,
  onSnapshot,
  serverTimestamp,
} from "./firestore.js";
import { db, auth } from "../firebase-config.js";
import { getCurrentProfile, getCurrentSchoolId } from "./auth.service.js";
import { logAction } from "./audit.service.js";
import { requireOnline } from "./offline-store.js";
import { dispatchPush } from "./fcm.service.js";

// ==========================================================================
// Unread-notification tracking
// Stored in localStorage per uid so the badge is independent per browser
// (each device knows what *it* has already seen, which is the right UX).
// ==========================================================================

function lastSeenKey(uid) {
  return `jss_notif_seen_${uid}`;
}

export function getNotificationsLastSeen(uid) {
  try {
    const raw = Number(localStorage.getItem(lastSeenKey(uid)));
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    return 0;
  }
}

export function markNotificationsAsSeen(uid) {
  try {
    localStorage.setItem(lastSeenKey(uid), String(Date.now()));
  } catch {
    // localStorage unavailable (private mode etc.) — badge just won't clear
  }
}

// Returns a count of school notifications created after the last-seen
// timestamp for this uid. Reads from the already-cached list so it's a
// pure in-memory calculation when the cache is warm.
export async function countUnreadNotifications(uid) {
  const since = getNotificationsLastSeen(uid);
  const all = await listNotifications();
  return all.filter((n) => {
    const ts = n.createdAt?.toMillis
      ? n.createdAt.toMillis()
      : n.createdAt?.seconds
      ? n.createdAt.seconds * 1000
      : 0;
    return ts > since;
  }).length;
}

// The shell already receives the whole school inbox. Reuse only its latest
// server-confirmed snapshot, and drop it immediately on session changes.
let inbox;
function forgetInbox() {
  if (inbox) inbox.snapshot = null;
}
globalThis.window?.addEventListener("read-cache-reset", () => { inbox = null; });
globalThis.window?.addEventListener("offline", forgetInbox);

function inboxQuery(schoolId) {
  return query(collection(db, "notifications"), where("schoolId", "==", schoolId));
}

function inboxRows(snap) {
  return snap.docs.map(d => ({ ...d.data(), id: d.id }))
    .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
}

export function subscribeToNotifications(schoolId, callback) {
  if (!schoolId) return () => {};
  const current = { schoolId, uid: getCurrentProfile()?.uid };
  inbox = current;
  const stop = onSnapshot(inboxQuery(schoolId), { includeMetadataChanges: true }, snap => {
    if (current !== inbox) return;
    current.snapshot = null;
    if (snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) return;
    current.snapshot = snap;
    callback(inboxRows(snap));
  }, () => {
    if (current === inbox) { inbox = null; callback([]); }
  });
  return () => {
    if (current === inbox) inbox = null;
    stop();
  };
}

export const CATEGORIES = [
  { value: "fees", label: "Fee Balance Reminder" },
  { value: "results", label: "Results Published" },
  { value: "term_closing", label: "Term Closing" },
  { value: "term_opening", label: "Term Opening" },
  { value: "general", label: "Custom Announcement" },
];

export const CHANNELS = [
  { value: "sms", label: "SMS" },
  { value: "email", label: "Email" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "app", label: "In-App" },
];

export function categoryMeta(category) {
  const map = {
    fees: { icon: "payments", label: "Fees" },
    results: { icon: "grading", label: "Results" },
    term_closing: { icon: "event_busy", label: "Term Closing" },
    term_opening: { icon: "event_available", label: "Term Opening" },
    general: { icon: "campaign", label: "General" },
    subscription: { icon: "workspace_premium", label: "Subscription" },
  };
  return map[category] || { icon: "notifications", label: "Notification" };
}

export async function listNotifications(forceRefresh = false) {
  const schoolId = getCurrentSchoolId();
  if (!schoolId) return [];
  requireOnline();
  const uid = getCurrentProfile()?.uid;
  if (!forceRefresh && uid && inbox?.uid === uid && inbox.schoolId === schoolId && inbox.snapshot) {
    return inboxRows(inbox.snapshot);
  }
  const current = inbox;
  const snap = await getDocs(inboxQuery(schoolId));
  if (schoolId !== getCurrentSchoolId() || uid !== getCurrentProfile()?.uid) throw new Error("Account changed.");
  requireOnline();
  if (current && inbox === current && current.uid === uid && current.schoolId === schoolId && !current.snapshot) {
    current.snapshot = snap;
  }
  return inboxRows(snap);
}

export async function createNotification(userId, data) {
  const schoolId = getCurrentSchoolId();
  const ref = await addDoc(collection(db, "notifications"), {
    schoolId,
    title: data.title,
    body: data.body,
    category: data.category,
    channel: data.channel,
    audience: data.audience,
    recipientCount: data.recipients?.length || 0,
    status: "queued",
    createdAt: serverTimestamp(),
  });
  forgetInbox();
  await logAction(userId, "send_notification", "notifications", ref.id);
  
  if (data.channel === "email" || data.channel === "sms") {
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (idToken) {
        await fetch("/.netlify/functions/dispatch-notifications", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${idToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ notificationId: ref.id, schoolId })
        });
        // Invalidate again now that the status has flipped to 'delivered'
        forgetInbox();
      }
    } catch (err) {
      console.error("Failed to trigger notification dispatch:", err);
    }
  }

  // FCM Web Push background broadcast
  if (data.channel === "app" || data.channel === "email" || data.channel === "sms") {
    dispatchPush({
      title: data.title,
      message: data.body,
      schoolId: schoolId
    });
  }

  return ref.id;
}

export async function setNotificationStatus(userId, id, status) {
  await updateDoc(doc(db, "notifications", id), { status });
  forgetInbox();
  await logAction(
    userId,
    status === "delivered" ? "deliver_notification" : "requeue_notification",
    "notifications",
    id
  );
}

export async function deleteNotification(userId, id) {
  await deleteDoc(doc(db, "notifications", id));
  forgetInbox();
  await logAction(userId, "delete_notification", "notifications", id);
}

// Computes the actual target parents based on the selected audience criteria
export function resolveRecipients(audience, { students, parents }) {
  let targetParentIds = new Set();

  if (audience.type === "all") {
    // Only return parents who actually have a contact method
    return parents.filter((p) => p.phone || p.email);
  }

  if (audience.type === "grade") {
    const gradeStudents = students.filter((s) => s.grade === audience.grade);
    for (const s of gradeStudents) {
      (s.parentIds || []).forEach((pid) => targetParentIds.add(pid));
    }
  } else if (audience.type === "individual") {
    const specificStudents = students.filter((s) =>
      (audience.studentIds || []).includes(s.id)
    );
    for (const s of specificStudents) {
      (s.parentIds || []).forEach((pid) => targetParentIds.add(pid));
    }
  }

  return parents.filter(
    (p) => targetParentIds.has(p.id) && (p.phone || p.email)
  );
}

// Pre-fills the compose modal depending on the quick-action template chosen
export function buildTemplate(category, ctx) {
  const termInfo = `${ctx.term || ""} ${ctx.academicYear || ""}`.trim();

  if (category === "fees") {
    return {
      title: `Fee Balance Reminder - ${termInfo}`,
      body: `Dear Parent/Guardian, this is a gentle reminder to clear pending fee balances for ${termInfo} to avoid inconveniences. Please contact the school for inquiries.`,
    };
  }
  if (category === "results") {
    return {
      title: `${termInfo} Results Published`,
      body: `Dear Parent/Guardian, the results for ${
        ctx.grade ? ctx.grade + " " : ""
      }${termInfo} have been published. You can view or collect the report card from the school.`,
    };
  }
  if (category === "term_closing") {
    return {
      title: `Term Closing - ${termInfo}`,
      body: `Dear Parent/Guardian, the school will close for ${termInfo}${
        ctx.closingDate ? " on " + ctx.closingDate : ""
      }. We wish the students a restful holiday.`,
    };
  }
  if (category === "term_opening") {
    return {
      title: `Term Opening Reminder`,
      body: `Dear Parent/Guardian, a reminder that the school opens for the new term${
        ctx.openingDate ? " on " + ctx.openingDate : ""
      }. We look forward to welcoming the students back.`,
    };
  }

  return { title: "", body: "" };
}