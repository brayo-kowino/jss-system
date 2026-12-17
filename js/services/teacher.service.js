// Teachers collection.
// { schoolId, teacherNumber, tscNumber, fullName, phone, email,
//   teachingAssignments:[{grade, stream, subjectCode}],
//   userId (linked login, optional), status, createdAt }
import {
  collection,
  doc,
  addDoc,
  updateDoc,
  getDoc,
  getDocs,
  query,
  where,
  serverTimestamp,
} from "./firestore.js";
import { confirmedRows, releaseReads } from "./navigation-reads.js";
import { db } from "../firebase-config.js";
import { logAction } from "./audit.service.js";
import { getCurrentProfile, getCurrentSchoolId } from "./auth.service.js";
import { cached, invalidate, invalidatePrefix } from "./query-cache.js";

function teachersCacheKey() {
  return `teachers:${getCurrentSchoolId()}:${getCurrentProfile()?.uid || ""}`;
}

function invalidateTeachers() {
  releaseReads("teacher-email");
  invalidate(teachersCacheKey());
  invalidatePrefix("my_teacher:");
  invalidatePrefix("dashboard:count:teachers:");
}

export async function listTeachers(forceRefresh = false) {
  // Full roster - read by the Teachers page and Analytics, written to only
  // by the handful of functions below. forceRefresh lets a caller that
  // just wrote a teacher record bypass a still-fresh cache entry.
  if (forceRefresh) invalidate(teachersCacheKey());
  return cached(teachersCacheKey(), 3 * 60_000, async () => {
    const filters = [where("schoolId", "==", getCurrentSchoolId())];
    const profile = getCurrentProfile();
    if (profile?.role === "subject_teacher") filters.push(where("userId", "==", profile.uid));
    const snap = await getDocs(query(collection(db, "teachers"), ...filters));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter(teacher => teacher.status !== "archived").sort((a, b) => (a.fullName || "").localeCompare(b.fullName || ""));
  });
}

export async function getTeacher(id) {
  const snap = await getDoc(doc(db, "teachers", id));
  return snap.exists() ? { id, ...snap.data() } : null;
}

// Used by Marks Entry (and anywhere else) to find which teacher record a
// logged-in subject/class teacher owns, so their subject/class pickers can
// be limited to what they're actually assigned to teach.
export async function getTeacherByUserId(userId) {
  const schoolId = getCurrentSchoolId();
  return cached(`my_teacher:${schoolId}:${userId}`, 60000, async () => {
    const snap = await getDocs(query(collection(db, "teachers"), where("schoolId", "==", schoolId), where("userId", "==", userId)));
    const teacher = snap.docs.find(item => (item.data().status || "active") === "active");
    return teacher ? { ...teacher.data(), id: teacher.id } : null;
  });
}

export async function getTeacherByEmail(email) {
  // Firestore only permits a subject teacher to look up their linked uid.
  // The caller has already tried that exact query.
  if (!email || getCurrentProfile()?.role === "subject_teacher") return null;
  const rows = await confirmedRows("teacher-email", [email], query(collection(db, "teachers"),
    where("schoolId", "==", getCurrentSchoolId()), where("email", "==", email)));
  return rows.find(row => (row.status || "active") === "active" && (!row.userId || row.userId === getCurrentProfile()?.uid)) || null;
}

export async function createTeacher(userId, data) {
  const ref_ = await addDoc(collection(db, "teachers"), {
    ...data,
    schoolId: getCurrentSchoolId(),
    status: "active",
    teachingAssignments: data.teachingAssignments || [],
    createdAt: serverTimestamp(),
  });
  invalidateTeachers();
  await logAction(userId, "create_teacher", "teachers", ref_.id);
  return ref_.id;
}

export async function updateTeacher(userId, id, data) {
  await updateDoc(doc(db, "teachers", id), { ...data, schoolId: getCurrentSchoolId() });
  invalidateTeachers();
  await logAction(userId, "edit_teacher", "teachers", id);
}

export async function updateTeachingAssignments(userId, id, teachingAssignments) {
  await updateDoc(doc(db, "teachers", id), { teachingAssignments, schoolId: getCurrentSchoolId() });
  invalidateTeachers();
  await logAction(userId, "update_teaching_assignments", "teachers", id);
}

export async function setTeacherStatus(userId, id, status) {
  await updateDoc(doc(db, "teachers", id), { status, schoolId: getCurrentSchoolId() });
  invalidateTeachers();
  await logAction(userId, `${status}_teacher`, "teachers", id);
}

/**
 * One-time migration to convert legacy subjectCodes and classAssignments
 * into the new teachingAssignments cartesian product.
 * You can remove this function after running it once successfully.
 */
export async function migrateLegacyTeachers(userId) {
  const teachers = await listTeachers();
  let migratedCount = 0;

  for (const t of teachers) {
    // If they have the old fields but no teachingAssignments
    if (!t.teachingAssignments && t.subjectCodes && t.classAssignments) {
      const teachingAssignments = [];
      
      // Build cartesian product of their classes x subjects
      for (const cls of t.classAssignments) {
        for (const subj of t.subjectCodes) {
          teachingAssignments.push({
            grade: cls.grade,
            stream: cls.stream || "",
            subjectCode: subj
          });
        }
      }
      
      if (teachingAssignments.length > 0) {
        await updateDoc(doc(db, "teachers", t.id), { 
          teachingAssignments,
          // We don't delete the old fields just in case we need to rollback,
          // they'll just be ignored by the UI.
        });
        migratedCount++;
      }
    }
  }
  
  if (migratedCount > 0) {
    invalidateTeachers();
    await logAction(userId, "migrate_legacy_teachers", "teachers", "all");
  }
  
  return migratedCount;
}
export async function deleteTeacher(userId, id) {
  await updateDoc(doc(db, "teachers", id), { status: "archived" });
  invalidateTeachers();
  await logAction(userId, "delete_teacher", "teachers", id);
}
