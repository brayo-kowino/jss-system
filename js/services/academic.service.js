// Academic Structure: Classes (Grade + Streams) and Subjects.
// classes/{schoolId__slug}:  { schoolId, grade, streams: string[], createdAt, updatedAt }
// subjects/{schoolId__code}: { schoolId, code, name, department, pathway, createdAt, updatedAt }
//
// Doc IDs are namespaced by schoolId so two schools can both have a
// "Grade 7" or a "MATH" subject without colliding on the same doc.
//
// Deletes are guarded: a grade/stream or subject already referenced by a
// student or teacher record cannot be removed until it's unassigned first.
import {
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  query,
  where,
  runTransaction,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from "../firebase-config.js";
import { logAction } from "./audit.service.js";
import { getCurrentSchoolId, getCurrentProfile } from "./auth.service.js";
import { scopedId } from "../utils.js";
import { cached, invalidate } from "./query-cache.js";
import { listStudents } from "./student.service.js";
import { listTeachers } from "./teacher.service.js";
import { getSchoolSettings, saveSchoolSettings } from "./settings.service.js";
import {
  CURRICULUM_MODES, CURRICULUM_STAGES, curriculumModeFor, stageAllowed, stageForGrade,
  starterLearningAreas, subjectAppliesToGrade,
} from "./curriculum.js";

export const DEPARTMENTS = [
  "Sciences",
  "Languages",
  "Humanities",
  "Technical & Applied",
  "Creative Arts",
];

export function slugify(text) {
  return String(text).trim().replace(/\s+/g, "_");
}

// ---------------------------------------------------------------- Classes --

function classesCacheKey() {
  return `classes:${getCurrentSchoolId()}`;
}

export async function listClasses(forceRefresh = false) {
  // Read in nearly every picker/dropdown across the app but changes only
  // from Classes & Streams - cache rather than re-querying on every render.
  // forceRefresh lets a caller that just created/updated/deleted a class
  // skip straight past a still-fresh cache entry instead of waiting out
  // the TTL.
  if (forceRefresh) invalidate(classesCacheKey());
  return cached(classesCacheKey(), 60 * 60_000, async () => {
    const snap = await getDocs(query(collection(db, "classes"), where("schoolId", "==", getCurrentSchoolId())));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.grade || "").localeCompare(b.grade || ""));
  });
}

export async function getClass(id) {
  const snap = await getDoc(doc(db, "classes", id));
  return snap.exists() ? { id, ...snap.data() } : null;
}

export async function addClass(userId, grade, streams = []) {
  const schoolId = getCurrentSchoolId();
  const name = grade.trim();
  const id = scopedId(schoolId, slugify(name));
  const ref = doc(db, "classes", id);
  const school = doc(db, "schools", schoolId);
  await runTransaction(db, async (transaction) => {
    const settings = (await transaction.get(school)).data();
    if (Object.hasOwn(CURRICULUM_MODES, settings?.curriculumMode) &&
        !stageAllowed(settings.curriculumMode, stageForGrade(name))) {
      throw new Error("Enable this level in School Settings → Curriculum before adding its grades.");
    }
    if ((await transaction.get(ref)).exists()) throw new Error(`"${name}" already exists.`);
    transaction.set(ref, {
      schoolId,
      grade: name,
      streams: streams.map((s) => s.trim()).filter(Boolean),
      createdAt: serverTimestamp(),
    });
  });
  invalidate(classesCacheKey());
  await logAction(userId, "create_class", "classes", id);
  return id;
}

export async function saveCurriculumMode(userId, mode) {
  if (!Object.hasOwn(CURRICULUM_MODES, mode)) throw new Error("Choose a school curriculum.");
  const classes = await listClasses(true);
  const outside = classes.filter(({ grade }) => !stageAllowed(mode, stageForGrade(grade)));
  if (outside.length) {
    throw new Error(`Choose a curriculum that includes your configured grades: ${outside.map(({ grade }) => grade).join(", ")}.`);
  }
  await saveSchoolSettings(userId, { curriculumMode: mode });
}

export async function addStreamToClass(userId, classId, streamName) {
  const cls = await getClass(classId);
  if (!cls) throw new Error("Grade not found.");
  const name = streamName.trim();
  if (!name) throw new Error("Stream name is required.");
  if ((cls.streams || []).some((s) => s.toLowerCase() === name.toLowerCase())) {
    throw new Error(`Stream "${name}" already exists in ${cls.grade}.`);
  }
  const streams = [...(cls.streams || []), name];
  await updateDoc(doc(db, "classes", classId), { streams, updatedAt: serverTimestamp() });
  invalidate(classesCacheKey());
  await logAction(userId, "add_stream", "classes", classId);
}

export async function renameStream(userId, classId, oldName, newName) {
  const cls = await getClass(classId);
  if (!cls) throw new Error("Grade not found.");
  const trimmed = newName.trim();
  if (!trimmed) throw new Error("Stream name is required.");
  const inUse = await countStudentsInStream(cls.grade, oldName);
  if (inUse > 0) {
    throw new Error(`Cannot rename: ${inUse} student(s) are currently in ${cls.grade} ${oldName}. Transfer them first.`);
  }
  const streams = (cls.streams || []).map((s) => (s === oldName ? trimmed : s));
  await updateDoc(doc(db, "classes", classId), { streams, updatedAt: serverTimestamp() });
  invalidate(classesCacheKey());
  await logAction(userId, "rename_stream", "classes", classId);
}

export async function removeStreamFromClass(userId, classId, streamName) {
  const cls = await getClass(classId);
  if (!cls) throw new Error("Grade not found.");
  const inUse = await countStudentsInStream(cls.grade, streamName);
  if (inUse > 0) {
    throw new Error(`Cannot remove: ${inUse} student(s) are currently in ${cls.grade} ${streamName}. Transfer them first.`);
  }
  const streams = (cls.streams || []).filter((s) => s !== streamName);
  await updateDoc(doc(db, "classes", classId), { streams, updatedAt: serverTimestamp() });
  invalidate(classesCacheKey());
  await logAction(userId, "remove_stream", "classes", classId);
}

export async function deleteClass(userId, classId) {
  const cls = await getClass(classId);
  if (!cls) throw new Error("Grade not found.");
  const studentCount = await countStudentsInGrade(cls.grade);
  if (studentCount > 0) {
    throw new Error(`Cannot delete ${cls.grade}: ${studentCount} student(s) are still enrolled in it.`);
  }
  const teacherCount = await countTeachersInGrade(cls.grade);
  if (teacherCount > 0) {
    throw new Error(`Cannot delete ${cls.grade}: ${teacherCount} teacher(s) are still assigned to it.`);
  }
  await deleteDoc(doc(db, "classes", classId));
  invalidate(classesCacheKey());
  await logAction(userId, "delete_class", "classes", classId);
}

async function countStudentsInGrade(grade) {
  const students = await listStudents();
  return students.filter((s) => s.grade === grade && s.status === "active").length;
}

async function countStudentsInStream(grade, stream) {
  const students = await listStudents();
  return students.filter((s) => s.grade === grade && s.stream === stream && s.status === "active").length;
}

async function countTeachersInGrade(grade) {
  const teachers = await listTeachers();
  return teachers.filter((t) => (t.teachingAssignments || []).some((a) => a.grade === grade)).length;
}

// --------------------------------------------------------------- Subjects --

function subjectsCacheKey() {
  return `subjects:${getCurrentSchoolId()}`;
}

export async function listSubjects(forceRefresh = false) {
  // Same reasoning as listClasses() above - read everywhere, written only
  // from the Subjects page.
  if (forceRefresh) invalidate(subjectsCacheKey());
  return cached(subjectsCacheKey(), 60 * 60_000, async () => {
    const snap = await getDocs(query(collection(db, "subjects"), where("schoolId", "==", getCurrentSchoolId())));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  });
}

export async function getSubject(id) {
  const snap = await getDoc(doc(db, "subjects", id));
  return snap.exists() ? { id, ...snap.data() } : null;
}

function subjectFields({ name, department, curriculumStages, pathwaysByStage }) {
  const stages = [...new Set(curriculumStages || [])];
  if (stages.some((stage) => !Object.hasOwn(CURRICULUM_STAGES, stage))) {
    throw new Error("Choose valid curriculum stages.");
  }
  const acceptedStages = stages.length ? stages : Object.keys(CURRICULUM_STAGES);
  const pathways = acceptedStages
    .map((stage) => [stage, pathwaysByStage?.[stage]?.trim()])
    .filter(([, name]) => name);
  return {
    name: name.trim(),
    department: department || "",
    curriculumStages: stages,
    pathwaysByStage: Object.fromEntries(pathways),
  };
}

export async function addSubject(userId, data) {
  const schoolId = getCurrentSchoolId();
  const cleanCode = data.code.trim().toUpperCase();
  const id = scopedId(schoolId, cleanCode);
  const existing = await getDoc(doc(db, "subjects", id));
  if (existing.exists()) throw new Error(`Subject code "${cleanCode}" already exists.`);
  await setDoc(doc(db, "subjects", id), {
    schoolId,
    code: cleanCode,
    ...subjectFields(data),
    createdAt: serverTimestamp(),
  });
  invalidate(subjectsCacheKey());
  await logAction(userId, "create_subject", "subjects", id);
  return id;
}

export async function updateSubject(userId, id, data) {
  const fields = subjectFields(data);
  const existing = await getSubject(id);
  if (!existing) throw new Error("Subject not found.");
  const teachers = await listTeachers();
  const incompatible = teachers.some((teacher) => (teacher.teachingAssignments || []).some((assignment) =>
    assignment.subjectCode === existing.code && subjectAppliesToGrade(existing, assignment.grade) &&
    !subjectAppliesToGrade(fields, assignment.grade)
  ));
  if (incompatible) throw new Error("Remove teaching assignments in the excluded grades before changing this subject's levels.");
  await updateDoc(doc(db, "subjects", id), {
    ...fields,
    updatedAt: serverTimestamp(),
  });
  invalidate(subjectsCacheKey());
  await logAction(userId, "update_subject", "subjects", id);
}

export async function deleteSubject(userId, id) {
  const subject = await getSubject(id);
  const subjectCode = subject?.code || id;
  const teachers = await listTeachers();
  const assigned = teachers.filter((t) => (t.teachingAssignments || []).some(a => a.subjectCode === subjectCode));
  if (assigned.length > 0) {
    throw new Error(`Cannot delete: ${assigned.length} teacher(s) are still assigned to teach this subject.`);
  }
  await deleteDoc(doc(db, "subjects", id));
  invalidate(subjectsCacheKey());
  await logAction(userId, "delete_subject", "subjects", id);
}

// ------------------------------------------------------------------ Seed --

export async function seedDefaultsIfEmpty() {
  const profile = getCurrentProfile();
  if (!profile || !["admin", "academic_master"].includes(profile.role)) return;
  // Skip seeding when offline - writes would queue locally but the freshly
  // written docs wouldn't show up in the *existing* Firestore persistence
  // cache that the rest of this session's reads are pulling from (they're
  // just pending mutations until the network comes back), causing a confusing
  // mismatch where the seed "succeeded" but pickers still look empty. The
  // defaults will be written on the next online session instead.
  const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
  if (!isOffline && !(await listSubjects()).length) await addStarterLearningAreas();
}

export async function addStarterLearningAreas() {
  const schoolId = getCurrentSchoolId();
  const [settings, classes] = await Promise.all([getSchoolSettings(), listClasses()]);
  const starters = starterLearningAreas(curriculumModeFor(settings, classes));
  const refs = starters.map(({ code }) => doc(db, "subjects", scopedId(schoolId, code)));
  const count = await runTransaction(db, async (transaction) => {
    const existing = await Promise.all(refs.map((ref) => transaction.get(ref)));
    let added = 0;
    starters.forEach((subject, index) => {
      if (existing[index].exists()) return;
      transaction.set(refs[index], { ...subject, schoolId, pathwaysByStage: {}, createdAt: serverTimestamp() });
      added += 1;
    });
    return added;
  });
  invalidate(subjectsCacheKey());
  return count;
}
