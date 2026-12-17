// Daily Attendance.
// attendance/{schoolId__grade_stream_date}: { schoolId, grade, stream,
//   date ("YYYY-MM-DD"), academicYear, term,
//   records: { [studentId]: "present"|"absent"|"late"|"excused" },
//   markedBy, markedAt }
//
// One doc per class per day (not per student) - a class teacher marks the
// whole roster in a single save, which is also what keeps this cheap to
// read back for percentage roll-ups (one doc per school day, not one per
// student per day).
import {
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  query,
  where,
  serverTimestamp,
} from "./firestore.js";
import { confirmedRows, currentRows, releaseReads } from "./navigation-reads.js";
import { db } from "../firebase-config.js";
import { draftFor, offlineState, disconnected } from "./offline-store.js";
import { saveClasswork } from "./classwork-sync.js";
import { slugify } from "./academic.service.js";
import { logAction } from "./audit.service.js";
import { getCurrentSchoolId } from "./auth.service.js";
import { scopedId } from "../utils.js";
import { cached, invalidate } from "./query-cache.js";

export const STATUSES = [
  { value: "present", label: "Present" },
  { value: "absent", label: "Absent" },
  { value: "late", label: "Late" },
  { value: "excused", label: "Excused" },
];

export function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function attendanceId(schoolId, grade, stream, date) {
  return scopedId(schoolId, slugify(grade), slugify(stream), date);
}

export async function getAttendanceForClassDate(grade, stream, date) {
  const key = `attendance:${getCurrentSchoolId()}:${grade}:${stream}:${date}`;
  const draft = draftFor(key)?.changes[0];
  if (draft) return { ...draft.data, id: draft.id, queued: true };
  return cached(key, 5 * 60_000, async () => {
    const snap = await getDoc(doc(db, "attendance", attendanceId(getCurrentSchoolId(), grade, stream, date)));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  }).catch(error => {
    if (error.code === "unavailable" && disconnected() && offlineState().trusted) return { unverified: true };
    throw error;
  });
}

/**
 * Upserts the whole day's roster for a class in one write. `records` is a
 * plain object of { studentId: status }.
 */
export async function saveAttendance(userId, { grade, stream, date, academicYear, term, records, teacherId = null, assignmentSubject = "" }) {
  const schoolId = getCurrentSchoolId();
  const id = attendanceId(schoolId, grade, stream, date);
  if (offlineState().trusted) {
    const data = { schoolId, grade, stream, date, academicYear: academicYear || "", term: term || "",
      records: { ...records }, teacherId, assignmentSubject, markedBy: userId };
    const queued = await saveClasswork("attendance", `attendance:${schoolId}:${grade}:${stream}:${date}`, userId, schoolId, [{ id, data }]);
    return queued ? { queued, id } : id;
  }
  await setDoc(
    doc(db, "attendance", id),
    {
      schoolId,
      grade,
      stream,
      date,
      academicYear: academicYear || "",
      term: term || "",
      records,
      teacherId,
      assignmentSubject,
      markedBy: userId,
      markedAt: serverTimestamp(),
    },
    { merge: true }
  );
  invalidate(`attendance:${schoolId}:${grade}:${stream}:${date}`);
  releaseReads("attendance-period");
  invalidate("attendance_today:" + schoolId);
  void logAction(userId, "mark_attendance", "attendance", id);
  return id;
}

// Equality-only filters (no orderBy on a different field), same pattern used
// elsewhere in this codebase to avoid needing a composite index.
export async function listAttendanceForClassPeriod(grade, stream, academicYear, term) {
  const schoolId = getCurrentSchoolId();
  const year = term === undefined ? null : currentRows("attendance-period", [grade, stream, academicYear, false, null]);
  if (year) return year.filter(day => day.term === term).sort((a, b) => a.date.localeCompare(b.date));
  const ref = query(collection(db, "attendance"),
    where("schoolId", "==", schoolId), where("grade", "==", grade),
    where("stream", "==", stream), where("academicYear", "==", academicYear),
    ...(term === undefined ? [] : [where("term", "==", term)]));
  const rows = await confirmedRows("attendance-period", [grade, stream, academicYear, term !== undefined, term], ref);
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Rolls up a set of attendance day-docs into per-student totals + percentage
 * (present + late count toward "present" for the percentage, per common CBC
 * school practice; absent and excused don't).
 */
export function summarizeForRoster(dayDocs, studentIds) {
  const perStudent = {};
  for (const id of studentIds) perStudent[id] = { present: 0, absent: 0, late: 0, excused: 0, marked: 0 };

  for (const day of dayDocs) {
    for (const [studentId, status] of Object.entries(day.records || {})) {
      if (!perStudent[studentId]) continue;
      if (perStudent[studentId][status] !== undefined) perStudent[studentId][status] += 1;
      perStudent[studentId].marked += 1;
    }
  }

  let classPresentPct = 0;
  let counted = 0;
  for (const id of studentIds) {
    const s = perStudent[id];
    const attended = s.present + s.late;
    s.percentage = s.marked ? Math.round((attended / s.marked) * 1000) / 10 : null;
    if (s.percentage !== null) {
      classPresentPct += s.percentage;
      counted += 1;
    }
  }

  return {
    daysMarked: dayDocs.length,
    perStudent,
    classAveragePercentage: counted ? Math.round((classPresentPct / counted) * 10) / 10 : null,
  };
}

/**
 * Raw totals for the dashboard's "Attendance Today" stat - across every
 * class marked today, how many students were recorded and how many of
 * those were present/late. Returns raw counts rather than a percentage
 * because a percentage of only the *marked* students is misleading this
 * early in the day: if one class of 8 has been marked (all present) out
 * of a school of 22, that's not "100% attendance today" - it's 8 of 22
 * students accounted for. The caller (dashboard.js) turns this into a
 * percentage against the whole active roster, not just who's been marked
 * so far.
 */
export async function getTodayAttendanceStat() {
  try {
    return await cached("attendance_today:" + getCurrentSchoolId(), 60000, async () => {
    const snap = await getDocs(
      query(collection(db, "attendance"), where("schoolId", "==", getCurrentSchoolId()), where("date", "==", todayStr()))
    );
    let present = 0;
    let marked = 0;
    for (const d of snap.docs) {
      const records = d.data().records || {};
      for (const status of Object.values(records)) {
        marked += 1;
        if (status === "present" || status === "late") present += 1;
      }
    }
    return { marked, present, classesMarked: snap.docs.length };
    });
  } catch {
    return { marked: 0, present: 0, classesMarked: 0, failed: true };
  }
}
