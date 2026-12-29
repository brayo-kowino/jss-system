import { doc, getDocFromServer, runTransaction, serverTimestamp } from "./firestore.js";
import { releaseReads } from "./navigation-reads.js";
import { db } from "../firebase-config.js";
import { getCurrentProfile, getCurrentSchool } from "./auth.service.js";
import { logAction } from "./audit.service.js";
import { getLastKnown, setLastKnown, invalidate } from "./query-cache.js";
import { waitForConnection } from "./connection-wait.js";
import { disconnected, offlineState, draftFor, storeDraft, flushDrafts, requireOnline } from "./offline-store.js";

export function displayedRows(key, rows) {
  const draft = draftFor(key);
  if (!draft) return rows;
  const merged = new Map(rows.map(row => [row.id, row]));
  for (const { id, data } of draft.changes) merged.set(id, { ...merged.get(id), ...data, id, queued: true });
  return [...merged.values()];
}

function content(kind, row) {
  if (!row) return null;
  return kind === "marks" ? [row.score, row.maxScore] : Object.entries(row.records || {}).sort(([a], [b]) => a.localeCompare(b));
}

export async function saveClasswork(kind, key, uid, schoolId, rows) {
  const existing = draftFor(key);
  const prior = new Map(existing?.changes.map(item => [item.id, item]) || []);
  const baseline = getLastKnown(key) ?? (kind === "marks" ?
    getLastKnown("marks_by_assessment:" + schoolId + ":" + rows[0]?.data.assessmentId) : null);
  // An unseen daily register or review cell is create-only. The transaction
  // will reject a different existing value instead of overwriting it.
  for (const { id, data } of rows) {
    const old = kind === "marks" ? baseline?.find(record => record.id === id) : baseline;
    const before = prior.has(id) ? prior.get(id).before : content(kind, old);
    prior.set(id, { id, data, before });
  }
  await storeDraft(key, { key, kind, schoolId, uid, changes: [...prior.values()] });
  if (!disconnected() && !offlineState().suspended) {
    await waitForConnection(syncClasswork).catch(() => {});
  }
  if (!offlineState().trusted) throw new Error("Offline access expired. Reconnect to check your saved work.");
  return !!draftFor(key);
}

function checkOwner(draft) {
  requireOnline();
  const profile = getCurrentProfile();
  if (!offlineState().trusted || profile?.uid !== draft.uid || profile?.schoolId !== draft.schoolId || profile.mustChangePassword) {
    throw new Error("Sign in to the original account to sync these edits.");
  }
}

// Firestore retries the transaction if another device writes between the
// comparison and commit. Replaying a previously acknowledged chunk is safe.
async function upload(draft) {
  const { kind, key, changes, uid, schoolId } = draft;
  if (!["marks", "attendance"].includes(kind)) throw new Error("Unsupported draft.");
  const timestamp = kind === "marks" ? "updatedAt" : "markedAt";
  for (let offset = 0; offset < changes.length; offset += 12) {
    checkOwner(draft);
    const chunk = changes.slice(offset, offset + 12);
    await runTransaction(db, async transaction => {
      const refs = chunk.map(({ id }) => doc(db, kind, id));
      const live = await Promise.all(refs.map(ref => transaction.get(ref)));
      checkOwner(draft);
      chunk.forEach(({ data, before }, i) => {
        const actual = JSON.stringify(content(kind, live[i].data()));
        if (actual === JSON.stringify(content(kind, data))) return;
        if (actual !== JSON.stringify(before)) {
          throw new Error("Another device changed this " + (kind === "marks" ? "score" : "register") + ". Review your local edits before discarding them.");
        }
        transaction.set(refs[i], { ...data, schoolId, [timestamp]: serverTimestamp() }, { merge: true });
      });
    });
    checkOwner(draft);
    if (kind === "marks") {
      const current = getLastKnown(key);
      if (current) {
        const rows = new Map(current.map(row => [row.id, row]));
        for (const { id, data } of chunk) rows.set(id, { id, ...data });
        await setLastKnown(key, [...rows.values()]);
      } else invalidate(key);
      invalidate("marks_by_assessment:" + schoolId + ":" + chunk[0].data.assessmentId);
      refreshReportsForMarks(chunk[0].data.assessmentId, chunk.map(({ data }) => data.grade));
    } else {
      await setLastKnown(key, { id: chunk[0].id, ...chunk[0].data });
      releaseReads("attendance-period");
      invalidate("attendance_today:" + schoolId);
    }
  }
  void logAction(uid, kind === "marks" ? "bulk_enter_marks" : "mark_attendance", kind, key);
}

export async function resumeClasswork() {
  if (!offlineState().pending) return;
  requireOnline();
  const maintenance = await waitForConnection(() => getDocFromServer(doc(db, "platform_settings", "maintenance")));
  if (maintenance.data()?.active) return;
  return syncClasswork();
}

export function syncClasswork() {
  return flushDrafts(upload);
}

const reportRefreshes = new Map();

export function refreshReportsForMarks(assessmentId, grades) {
  const profile = getCurrentProfile();
  if (!["admin", "academic_master"].includes(profile?.role) || getCurrentSchool()?.canComputeOrGenerate === false) return;
  const key = JSON.stringify([profile.schoolId, profile.uid, assessmentId]);
  let pending = reportRefreshes.get(key);
  if (!pending) {
    pending = new Set();
    reportRefreshes.set(key, pending);
    setTimeout(async () => {
      reportRefreshes.delete(key);
      try {
        const [{ getAssessment }, { listResultsByPeriod }] = await Promise.all([
          import("./assessment.service.js"),
          import("./grading.service.js"),
        ]);
        if (getCurrentProfile() !== profile) return;
        const assessment = await getAssessment(assessmentId);
        if (!assessment || getCurrentProfile() !== profile) return;
        const { academicYear, term } = assessment;
        await Promise.all([...pending].map(grade => listResultsByPeriod({ grade, academicYear, term, syncMarks: true })));
      } catch (error) {
        // Opening a saved result checks the source again if this background refresh fails.
        console.warn("Could not refresh saved results after saving marks:", error);
      }
    }, 300);
  }
  for (const grade of grades) pending.add(grade);
}
