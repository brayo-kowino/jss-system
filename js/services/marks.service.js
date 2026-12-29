// Marks Entry.
// marks/{assessmentId_subjectCode_studentId}: { schoolId, assessmentId,
//   subjectCode, studentId, grade, stream, score, maxScore, enteredBy,
//   enteredAt, updatedAt }
//
// One doc per student per subject per assessment, with a deterministic ID so
// re-saving the same cell is a plain upsert (autosave-friendly) instead of
// creating duplicates. assessmentId/studentId are already Firestore auto-IDs
// (globally unique), so this composite key doesn't need schoolId namespacing.
import {
  collection,
  doc,
  setDoc,
  getDocs,
  query,
  where,
  Timestamp,
  writeBatch,
  serverTimestamp,
} from "./firestore.js";
import { db } from "../firebase-config.js";
import { logAction } from "./audit.service.js";
import { getTeacherByUserId } from "./teacher.service.js";
import { getCurrentSchoolId, getCurrentProfile } from "./auth.service.js";
import { offlineState, pendingDrafts, requireOnline } from "./offline-store.js";
import { displayedRows, saveClasswork, refreshReportsForMarks } from "./classwork-sync.js";
import { getAssessment, listAssessments, getAssessmentMaxScore } from "./assessment.service.js";
import { cached, invalidate } from "./query-cache.js";
import { listSubjects } from "./academic.service.js";
import { subjectAppliesToGrade } from "./curriculum.js";
import { readIdentity } from "./navigation-reads.js";

let verifiedAssessments = new Map();
const RETAINED_MARK_QUERIES = 64;
globalThis.window?.addEventListener("read-cache-reset", () => { verifiedAssessments = new Map(); });

function compareTimestamps(left, right) {
  return left.seconds - right.seconds || left.nanoseconds - right.nanoseconds;
}

async function readVerifiedAssessmentMarks(scope, ref, fetchRows, reuseVerified) {
  requireOnline();
  const owner = readIdentity();
  const cache = verifiedAssessments;
  const key = JSON.stringify([owner, scope]);
  const previous = cache.get(key);
  let rows;
  let updates;
  let cursor = new Timestamp(0, 0);

  if (reuseVerified && previous) {
    try {
      // All app edits stamp updatedAt on the mark in the same write.
      updates = await fetchRows(query(ref, where("updatedAt", ">", previous.cursor)));
    } catch (error) {
      // Existing deployments can still verify reports while the index builds.
      if (error?.code !== "failed-precondition" || !/index/i.test(error.message)) throw error;
    }
  }
  if (updates) {
    cursor = previous.cursor;
    rows = previous.rows;
    if (updates.length) {
      const byId = new Map(rows.map(row => [row.id, row]));
      for (const row of updates) byId.set(row.id, row);
      rows = [...byId.values()];
    }
  } else {
    updates = rows = await fetchRows(ref);
  }
  for (const { updatedAt } of updates) {
    if (updatedAt instanceof Timestamp && compareTimestamps(updatedAt, cursor) > 0) cursor = updatedAt;
  }

  requireOnline();
  if (cache !== verifiedAssessments || owner !== readIdentity()) {
    throw Object.assign(new Error("Your school session changed. Reopen saved results."), { code: "cancelled" });
  }
  const current = cache.get(key);
  if (reuseVerified && current && current !== previous && compareTimestamps(current.cursor, cursor) >= 0) return current.rows;
  cache.delete(key);
  cache.set(key, { rows, cursor });
  if (cache.size > RETAINED_MARK_QUERIES) cache.delete(cache.keys().next().value);
  return rows;
}

function markId(assessmentId, subjectCode, studentId) {
  return `${assessmentId}_${subjectCode}_${studentId}`;
}

function marksByAssessmentCacheKey(assessmentId) {
  return `marks_by_assessment:${getCurrentSchoolId()}:${assessmentId}`;
}

export async function listMarks(assessmentId, subjectCode) {
  const key = `marks:${getCurrentSchoolId()}:${assessmentId}:${subjectCode}`;
  const rows = await cached(key, 5 * 60_000, async () => {
    const snap = await getDocs(
      query(
        collection(db, "marks"),
        where("schoolId", "==", getCurrentSchoolId()),
        where("assessmentId", "==", assessmentId),
        where("subjectCode", "==", subjectCode)
      )
    );
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  });
  return displayedRows(key, rows);
}

// All marks (every subject) for a single assessment - the read the
// Assessments page's Results modal needs. Scoped to one assessment instead
// of the whole school, and cached so re-opening the same assessment's
// Results doesn't re-hit Firestore. See listAllMarks() below for why this
// exists as a separate, narrower query.
export async function listMarksByAssessment(assessmentId, includeDrafts = false, { fresh = false, reuseVerified = false, studentIds } = {}) {
  const schoolId = getCurrentSchoolId();
  const ref = query(collection(db, "marks"), where("schoolId", "==", schoolId), where("assessmentId", "==", assessmentId));
  const fetchRows = async (source = ref) => {
    const snap = await getDocs(source);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  };
  if (studentIds) {
    // Scope by learner membership so older rows without a grade still match.
    // Each batch keeps its own cursor because the server reads can finish at different times.
    const ids = [...new Set(studentIds)].sort();
    const batches = [];
    for (let i = 0; i < ids.length; i += 30) {
      const batch = ids.slice(i, i + 30);
      const scoped = query(ref, where("studentId", "in", batch));
      batches.push(readVerifiedAssessmentMarks([assessmentId, batch], scoped, fetchRows, reuseVerified));
    }
    return (await Promise.all(batches)).flat();
  }
  const rows = fresh ? await readVerifiedAssessmentMarks(assessmentId, ref, fetchRows, reuseVerified)
    : await cached(marksByAssessmentCacheKey(assessmentId), 2 * 60_000, fetchRows);
  if (!includeDrafts) return rows;
  return pendingDrafts().reduce((all, { value }) =>
    value.kind === "marks" && value.changes[0]?.data.assessmentId === assessmentId ? displayedRows(value.key, all) : all, rows);
}

// Whole-school marks fetch - expensive (grows without bound as terms pass) -
// so nothing in the app calls this anymore (the grading engine now uses
// listMarksByAssessment() per assessment, and the Assessments page uses it
// too - see listMarksByAssessment() below). Kept only as an explicit "don't
// do this" whole-collection option, not wired into any current view.
export async function listAllMarks() {
  const snap = await getDocs(query(collection(db, "marks"), where("schoolId", "==", getCurrentSchoolId())));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

function validateScore(score, maxScore) {
  const n = Number(score);
  if (score === "" || score === null || !Number.isFinite(n)) throw new Error("Enter a number.");
  if (n < 0 || n > maxScore) throw new Error(`Score must be between 0 and ${maxScore}.`);
  return n;
}

async function teacherReference(userId) {
  if (!["class_teacher", "subject_teacher"].includes(getCurrentProfile()?.role)) return {};
  const teacher = await getTeacherByUserId(userId);
  if (!teacher) throw new Error("Ask an administrator to link your teaching assignment.");
  return { teacherId: teacher.id };
}

async function getMarkEntryScope(assessmentId, subjectCode) {
  const [assessment, subjects] = await Promise.all([
    offlineState().trusted ? listAssessments().then(rows => rows.find(row => row.id === assessmentId)) : getAssessment(assessmentId),
    listSubjects(),
  ]);
  if (!assessment) throw new Error("This assessment is no longer available.");
  if (assessment.status === "locked") {
    throw new Error("This assessment is locked. Ask an admin to reopen it before entering marks.");
  }
  const subject = subjects.find(({ code }) => code === subjectCode);
  if (!subject || (assessment.subjects?.length && !assessment.subjects.includes(subjectCode))) {
    throw new Error("This learning area is unavailable for the assessment.");
  }
  return {
    maxScore: getAssessmentMaxScore(assessment, subjectCode),
    validateGrade(grade) {
      if ((assessment.grades?.length && !assessment.grades.includes(grade)) || !subjectAppliesToGrade(subject, grade)) {
        throw new Error(`This assessment and learning area do not apply to ${grade}.`);
      }
    },
  };
}

export async function upsertMark(userId, { assessmentId, subjectCode, studentId, grade, stream, score }) {
  if (offlineState().trusted) {
    const result = await bulkUpsertMarks(userId, assessmentId, subjectCode, [{ studentId, grade, stream, score }]);
    if (result.failed.length) throw new Error(result.failed[0].error);
    return result;
  }
  requireOnline();
  const { maxScore, validateGrade } = await getMarkEntryScope(assessmentId, subjectCode);
  validateGrade(grade);
  const teacher = await teacherReference(userId);
  const n = validateScore(score, maxScore);
  await setDoc(
    doc(db, "marks", markId(assessmentId, subjectCode, studentId)),
    {
      schoolId: getCurrentSchoolId(),
      assessmentId,
      subjectCode,
      studentId,
      grade,
      stream,
      score: n,
      maxScore,
      ...teacher,
      enteredBy: userId,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  invalidate(marksByAssessmentCacheKey(assessmentId));
  invalidate(`marks:${getCurrentSchoolId()}:${assessmentId}:${subjectCode}`);
  refreshReportsForMarks(assessmentId, [grade]);
}

export async function bulkUpsertMarks(userId, assessmentId, subjectCode, entries) {
  const { maxScore, validateGrade } = await getMarkEntryScope(assessmentId, subjectCode);
  const schoolId = getCurrentSchoolId();
  const results = { saved: 0, failed: [] };

  // Validate every entry up front (pure, no network) before touching
  // Firestore at all - this used to be interleaved with a setDoc-per-entry
  // loop below, which meant the "single bulkUpsertMarks call" the 7-second
  // autosave loop was built around actually still fired one network
  // round-trip per dirty cell (40 students changed -> 40 sequential
  // writes). Validating first, batching second, means an invalid score
  // can't abort or slow down everyone else's marks, and a full class only
  // ever costs one round trip.
  const valid = [];
  for (const entry of entries) {
    try {
      validateGrade(entry.grade);
      const n = validateScore(entry.score, maxScore);
      valid.push({ ...entry, score: n });
    } catch (err) {
      results.failed.push({ studentId: entry.studentId, error: err.message });
    }
  }

  // Firestore caps a single batch at 500 writes - chunk defensively even
  // though a single class roster (the only caller of this today) will
  // essentially never approach that ceiling.
  const teacher = await teacherReference(userId);
  if (valid.length && offlineState().trusted) {
    const rows = valid.map(({ studentId, grade, stream, score }) => ({
      id: markId(assessmentId, subjectCode, studentId),
      data: { schoolId, assessmentId, subjectCode, studentId, grade, stream, score, maxScore, ...teacher, enteredBy: userId },
    }));
    const queued = await saveClasswork("marks", `marks:${schoolId}:${assessmentId}:${subjectCode}`, userId, schoolId, rows);
    return { ...results, saved: queued ? 0 : valid.length, queued: queued ? valid.length : 0 };
  }
  requireOnline();
  const BATCH_LIMIT = 12; // Rules also verify each student in teacher batches.
  for (let i = 0; i < valid.length; i += BATCH_LIMIT) {
    const chunk = valid.slice(i, i + BATCH_LIMIT);
    const batch = writeBatch(db);
    for (const entry of chunk) {
      batch.set(
        doc(db, "marks", markId(assessmentId, subjectCode, entry.studentId)),
        {
          schoolId,
          assessmentId,
          subjectCode,
          studentId: entry.studentId,
          grade: entry.grade,
          stream: entry.stream,
          score: entry.score,
          maxScore,
          ...teacher,
          enteredBy: userId,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
    await batch.commit();
    results.saved += chunk.length;
    invalidate(marksByAssessmentCacheKey(assessmentId));
    invalidate(`marks:${schoolId}:${assessmentId}:${subjectCode}`);
    refreshReportsForMarks(assessmentId, chunk.map(({ grade }) => grade));
  }

  void logAction(userId, "bulk_enter_marks", "marks", `${assessmentId}_${subjectCode}`);
  return results;
}
