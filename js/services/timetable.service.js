// Timetable.
// periods/{autoId}: { schoolId, name, startTime, endTime, isBreak, createdAt }
// timetable_slots stores a school state document and one weekly document per
// class or stream in each generation. Older generations can contain individual
// period documents. Both formats are exposed as the same lesson records.
import {
  collection,
  doc,
  setDoc,
  deleteDoc,
  getDoc,
  getDocFromServer,
  runTransaction,
  getDocs,
  getDocsFromServer,
  query,
  where,
  writeBatch,
  serverTimestamp,
} from "./firestore.js";
import { db } from "../firebase-config.js";
import { listSubjects, slugify } from "./academic.service.js";
import { CURRICULUM_STAGES, subjectAppliesToGrade } from "./curriculum.js";
import { logAction } from "./audit.service.js";
import { getCurrentSchoolId } from "./auth.service.js";
import { escapeHtml, scopedId } from "../utils.js";
import { renderTimetableChart } from "../components/timetable-grid.js";
import { sharedTimetableDisplay } from "./timetable-layout.js";
import timetableGridCss from "../../css/timetable-grid.css?raw";
import { cached, invalidate } from "./query-cache.js";
import { buildDeepLink } from "./deep-link.service.js";

import {
  createTimetableDraft, defaultTimetablePlan, loadTimetablePlans, mergeTimetablePlan, suggestedTimetablePlans,
} from "./timetable-engine.js";
import {
  DAYS, FREE_PERIOD, areAdjacentTeachingPeriods, canMergeLessons, isBreakPeriod, namedTimetableRoom, roomBookingKey, timeToMinutes,
  checkLessonPeriod, morningEnd, validateBellSchedule, validateTeacherLoads,
  periodsForGrade, periodsOverlap,
} from "./timetable-rules.js";

export {
  DAYS, DOUBLE_ELIGIBLE_SUBJECTS, MAX_TEACHER_DAILY_LESSONS, MAX_TEACHER_WEEKLY_LESSONS,
  SHARED_VENUES, isBreakPeriod, isDoubleAllowed, isDoubleEligibleSubject, timeToMinutes,
} from "./timetable-rules.js";
export { createTimetableDraft, defaultTimetablePlan, loadTimetablePlans, mergeTimetablePlan, suggestedTimetablePlans };

export const DEFAULT_PERIODS = [
  { name: "Period 1", startTime: "08:00", endTime: "08:40", isBreak: false },
  { name: "Period 2", startTime: "08:40", endTime: "09:20", isBreak: false },
  { name: "Period 3", startTime: "09:20", endTime: "10:00", isBreak: false },
  { name: "Short Break", startTime: "10:00", endTime: "10:20", isBreak: true },
  { name: "Period 4", startTime: "10:20", endTime: "11:00", isBreak: false },
  { name: "Period 5", startTime: "11:00", endTime: "11:40", isBreak: false },
  { name: "Period 6", startTime: "11:40", endTime: "12:20", isBreak: false },
  { name: "Lunch", startTime: "12:20", endTime: "13:10", isBreak: true },
  { name: "Period 7", startTime: "13:10", endTime: "13:50", isBreak: false },
  { name: "Period 8", startTime: "13:50", endTime: "14:30", isBreak: false },
  { name: "Games & Clubs", startTime: "14:30", endTime: "15:30", isBreak: true },
];

// ------------------------------------------------------------------ Periods --

function periodsCacheKey() {
  return `periods:${getCurrentSchoolId()}`;
}

function periodSignature(p) {
  return JSON.stringify([p.curriculumStage || "", p.name?.trim().toLowerCase(), p.startTime, p.endTime, isBreakPeriod(p), p.weekday || ""]);
}

export async function listPeriods(forceRefresh = false) {
  // Read on every Timetable render but changes only from this page's own
  // period editor - same cache-with-forceRefresh pattern as
  // listClasses()/listSubjects() in academic.service.js.
  if (forceRefresh) invalidate(periodsCacheKey());
  return cached(periodsCacheKey(), 5 * 60_000, async () => {
    const snap = await getDocs(query(collection(db, "periods"), where("schoolId", "==", getCurrentSchoolId())));
    const all = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ...data,
        isBreak: isBreakPeriod(data),
      };
    }).sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
    
    // Deduplicate periods that have identical name, start and end times
    const seen = new Set();
    const unique = [];
    for (const p of all) {
      const key = periodSignature(p);
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(p);
      }
    }
    return unique;
  });
}

export async function seedDefaultPeriodsIfEmpty() {
  const schoolId = getCurrentSchoolId();
  if (!schoolId) return;
  const snap = await getDocs(query(collection(db, "periods"), where("schoolId", "==", schoolId)));
  const existingDocs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

  // If duplicate periods exist from a previous concurrent seed, clean up unassigned duplicates
  if (new Set(existingDocs.map(periodSignature)).size < existingDocs.length) {
    const usedPeriodIds = new Set((await readSchedule(schoolId)).slots.map((slot) => slot.periodId));
    
    const seen = new Map();
    const duplicateIdsToDelete = [];
    for (const p of existingDocs) {
      const key = periodSignature(p);
      if (seen.has(key)) {
        // If this duplicate is not used by any slot, queue for deletion
        if (!usedPeriodIds.has(p.id)) {
          duplicateIdsToDelete.push(p.id);
        } else if (!usedPeriodIds.has(seen.get(key).id)) {
          // If the previous one wasn't used, delete the previous one instead
          duplicateIdsToDelete.push(seen.get(key).id);
          seen.set(key, p);
        }
      } else {
        seen.set(key, p);
      }
    }

    if (duplicateIdsToDelete.length > 0) {
      const batch = writeBatch(db);
      for (const id of duplicateIdsToDelete) {
        batch.delete(doc(db, "periods", id));
      }
      await batch.commit();
      invalidate(periodsCacheKey());
    }
    return;
  }

  if (existingDocs.length) return;

  const stateRef = timetableRef(schoolId);
  await runTransaction(db, async (transaction) => {
    const state = (await transaction.get(stateRef)).data();
    if (state?.skipDefaultPeriods) return;
    for (const p of DEFAULT_PERIODS) {
      const periodId = scopedId(schoolId, slugify(p.name), slugify(p.startTime));
      transaction.set(doc(db, "periods", periodId), { ...p, schoolId, createdAt: serverTimestamp() }, { merge: true });
    }
  });
  invalidate(periodsCacheKey());
}

export function minutesToTime(totalMins) {
  const normalized = ((totalMins % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function addMinutesToTime(timeStr, mins) {
  return minutesToTime(timeToMinutes(timeStr) + (mins || 0));
}

export function calculateDurationMinutes(startTime, endTime) {
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  return end >= start ? end - start : (1440 - start + end);
}

async function savePeriodChanges(userId, changes, action, newId = "") {
  const schoolId = getCurrentSchoolId();
  const [schedule, current] = await Promise.all([readSchedule(schoolId, { fromServer: true }), listPeriods(true)]);
  const byId = new Map(current.map((p) => [p.id, p]));
  const writes = changes.map((change) => {
    if (!change.name?.trim()) throw new Error("Period name is required.");
    if (change.id !== newId && !byId.has(change.id)) throw new Error("The period was removed. Refresh and try again.");
    const previous = byId.get(change.id);
    const period = { ...previous, ...change };
    const curriculumStage = previous ? previous.curriculumStage || "" : period.curriculumStage || "";
    if (curriculumStage && !Object.hasOwn(CURRICULUM_STAGES, curriculumStage)) throw new Error("Choose a curriculum level.");
    const data = {
      name: period.name.trim(), startTime: period.startTime, endTime: period.endTime,
      isBreak: isBreakPeriod(period), weekday: period.weekday || "", curriculumStage,
    };
    byId.set(change.id, { ...data, id: change.id });
    return { id: change.id, data };
  });
  const updated = [...byId.values()];
  validateBellSchedule(updated);
  const changedIds = new Set(writes.map(({ id }) => id));
  for (const slot of schedule.slots) {
    const before = current.find(({ id }) => id === slot.periodId);
    const after = byId.get(slot.periodId);
    if (!after) continue;
    const scope = after.curriculumStage || "";
    const cutoff = morningEnd(updated.filter((period) => (period.curriculumStage || "") === scope));
    const previousCutoff = morningEnd(current.filter((period) => (period.curriculumStage || "") === (before?.curriculumStage || "")));
    if (changedIds.has(slot.periodId) || previousCutoff !== cutoff) checkLessonPeriod(slot, after, cutoff);
  }
  const bookingConflict = detectTimetableConflicts(schedule.slots, { periods: updated, useNamedRooms: schedule.useNamedRooms === true })
    .find(({ periodIds }) => periodIds.some((id) => changedIds.has(id)));
  if (bookingConflict) throw new Error(bookingConflict.message);
  await commitTimetableChange(schoolId, schedule.revision, (transaction) => {
    for (const { id, data } of writes) {
      transaction.set(doc(db, "periods", id), {
        ...data, schoolId, updatedAt: serverTimestamp(), ...(id === newId ? { createdAt: serverTimestamp() } : {}),
      }, { merge: true });
    }
  });
  invalidate(periodsCacheKey());
  await logAction(userId, action, "periods", changes.length === 1 ? changes[0].id : schoolId);
}

export async function addPeriod(userId, period, shiftedPeriods = []) {
  const id = doc(collection(db, "periods")).id;
  await savePeriodChanges(userId, [...shiftedPeriods, { ...period, id }], "create_period", id);
  return id;
}

export function updatePeriod(userId, id, period) {
  return savePeriodChanges(userId, [{ ...period, id }], "update_period");
}

export async function batchUpdatePeriods(userId, updatedPeriods) {
  if (updatedPeriods?.length) await savePeriodChanges(userId, updatedPeriods, "batch_update_periods");
}

export function starterLessonMinutes(stage) {
  if (stage === "lowerPrimary") return 30;
  if (stage === "upperPrimary") return 35;
  return 40;
}

export function starterBellSchedule(stage) {
  if (stage !== "lowerPrimary" && stage !== "upperPrimary") return DEFAULT_PERIODS;
  const minutes = starterLessonMinutes(stage);
  const count = stage === "lowerPrimary" ? 6 : 7;
  let time = 8 * 60;
  const makePeriod = (name, duration, isBreak = false) => {
    const startTime = minutesToTime(time);
    time += duration;
    return { name, startTime, endTime: minutesToTime(time), isBreak };
  };
  const template = [];
  for (let n = 1; n <= count; n++) {
    template.push(makePeriod(`Period ${n}`, minutes));
    if (n === 3) template.push(makePeriod("Short Break", 20, true));
    if (n === 5 && stage === "upperPrimary") template.push(makePeriod("Lunch", 50, true));
  }
  if (stage === "lowerPrimary") template.push({ ...makePeriod("Friday session", minutes), weekday: "Friday" });
  return template;
}

export async function resetToStandardPeriods(userId, curriculumStage = "") {
  const schoolId = getCurrentSchoolId();
  if (!schoolId) return;
  if (curriculumStage && !Object.hasOwn(CURRICULUM_STAGES, curriculumStage)) throw new Error("Choose a curriculum level.");
  const [snap, schedule] = await Promise.all([
    getDocsFromServer(query(collection(db, "periods"), where("schoolId", "==", schoolId))),
    readSchedule(schoolId, { fromServer: true }),
  ]);
  const template = starterBellSchedule(curriculumStage);
  const current = snap.docs.filter((item) => (item.data().curriculumStage || "") === curriculumStage);
  const currentIds = new Set(current.map(({ id }) => id));
  const standard = new Map(template.map((period) => [
    scopedId(schoolId, ...[curriculumStage].filter(Boolean), slugify(period.name), slugify(period.startTime)), period,
  ]));
  const scopedSlots = schedule.slots.filter(({ periodId }) => currentIds.has(periodId));
  if (scopedSlots.some(({ periodId }) => !standard.has(periodId) || isBreakPeriod(standard.get(periodId)))) {
    throw new Error("The saved timetable uses custom periods. Move or clear those lessons before resetting the bell schedule.");
  }

  const cutoff = morningEnd(template);
  for (const slot of scopedSlots) checkLessonPeriod(slot, standard.get(slot.periodId), cutoff);
  const updated = [...snap.docs.filter(({ id }) => !currentIds.has(id)).map((item) => ({ ...item.data(), id: item.id })),
    ...[...standard].map(([id, period]) => ({ ...period, id, curriculumStage }))];
  const conflict = detectTimetableConflicts(schedule.slots, { periods: updated, useNamedRooms: schedule.useNamedRooms === true })
    .find(({ periodIds }) => periodIds.some((id) => standard.has(id)));
  if (conflict) throw new Error(conflict.message);
  await commitTimetableChange(schoolId, schedule.revision, (transaction) => {
    for (const item of current) {
      if (!standard.has(item.id)) transaction.delete(item.ref);
    }
    for (const [periodId, period] of standard) {
      transaction.set(doc(db, "periods", periodId), {
        ...period, weekday: period.weekday || "", curriculumStage, schoolId, createdAt: serverTimestamp(),
      }, { merge: true });
    }
  });

  invalidate(periodsCacheKey());
  await logAction(userId, "reset_periods", "periods", schoolId);
}

function doubleLessonPartners(schedule, entries, bell) {
  const partners = new Set();
  const options = { useNamedRooms: schedule.useNamedRooms === true };
  for (const entry of entries) {
    const dayBell = bell.filter(({ weekday }) => !weekday || weekday === entry.day);
    const lessons = new Map(schedule.slots.filter((slot) => slot.day === entry.day && sameClass(slot, entry))
      .map((slot) => [slot.periodId, slot]));
    for (let index = 0; index < dayBell.length - 1; index++) {
      const first = lessons.get(dayBell[index].id);
      const next = lessons.get(dayBell[index + 1].id);
      if (!canMergeLessons(first, next, dayBell[index], dayBell[index + 1], options)) continue;
      const partner = first === entry ? next : next === entry ? first : undefined;
      if (partner?.isDouble) partners.add(partner.id);
      index++;
    }
  }
  return partners;
}

async function readPeriodDeletion(schoolId, id) {
  if (!schoolId) throw new Error("Open the timetable for your current school.");
  const schedule = await readSchedule(schoolId, { fromServer: true });
  const snap = await getDocsFromServer(query(collection(db, "periods"), where("schoolId", "==", schoolId)));
  const latest = (await getDocFromServer(timetableRef(schoolId))).data();
  if (schedule.revision !== latest?.revision) throw new Error("The timetable changed. Review the affected entries again before deleting.");
  const record = snap.docs.find((item) => item.id === id);
  if (!record) throw new Error("This period has already been removed. Refresh the bell schedule.");
  const period = { ...record.data(), id };
  const entries = schedule.slots.filter((slot) => slot.periodId === id);
  const bell = snap.docs.map((item) => ({ ...item.data(), id: item.id }))
    .filter((item) => (item.curriculumStage || "") === (period.curriculumStage || ""))
    .sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
  return { schedule, record, period, entries, partners: doubleLessonPartners(schedule, entries, bell) };
}

export async function previewPeriodDeletion(id) {
  const schoolId = getCurrentSchoolId();
  const { schedule, period, entries, partners } = await readPeriodDeletion(schoolId, id);
  return { schoolId, revision: schedule.revision, period, entries, singleLessons: partners.size };
}

export async function deletePeriod(userId, id, preview) {
  const schoolId = getCurrentSchoolId();
  if (preview && (preview.schoolId !== schoolId || preview.period?.id !== id)) {
    throw new Error("Review the period in your current school's bell schedule before deleting it.");
  }
  const { schedule, record, entries, partners } = await readPeriodDeletion(schoolId, id);
  if (preview && preview.revision !== schedule.revision) {
    throw new Error("The timetable changed. Review the affected entries again before deleting.");
  }
  if (!preview && entries.length) throw new Error("Review the affected timetable entries before deleting this period.");
  const result = await removeBellPeriods(userId, schedule, [record], partners);
  await logAction(userId, "delete_period", "periods", id);
  return result;
}

export async function clearBellSchedule(userId, curriculumStage = "") {
  const schoolId = getCurrentSchoolId();
  if (!schoolId) throw new Error("Open the timetable for your current school.");
  if (curriculumStage && !Object.hasOwn(CURRICULUM_STAGES, curriculumStage)) throw new Error("Choose a curriculum level.");
  const [schedule, snap] = await Promise.all([
    readSchedule(schoolId, { fromServer: true }),
    getDocsFromServer(query(collection(db, "periods"), where("schoolId", "==", schoolId))),
  ]);
  const selected = snap.docs.filter((record) => (record.data().curriculumStage || "") === curriculumStage);
  if (!selected.length) return { periodsCleared: 0, slotsCleared: 0 };

  const result = await removeBellPeriods(userId, schedule, selected);
  await logAction(userId, "clear_bell_schedule", "periods", scopedId(schoolId, curriculumStage || "shared"));
  return result;
}

async function removeBellPeriods(userId, schedule, selected, singleLessonIds = new Set()) {
  const { schoolId } = schedule;
  const periodIds = new Set(selected.map(({ id }) => id));
  const retained = schedule.slots.filter(({ periodId }) => !periodIds.has(periodId))
    .map((slot) => singleLessonIds.has(slot.id) ? { ...slot, isDouble: false } : slot);
  const affected = schedule.docs.flatMap((record) => {
    const data = record.data();
    if (!isClassWeek(data)) {
      if (periodIds.has(data.periodId)) return [{ ref: record.ref, update: null }];
      return singleLessonIds.has(record.id) ? [{ ref: record.ref, update: { isDouble: false } }] : [];
    }
    const lessons = data.lessons.filter(({ periodId }) => !periodIds.has(periodId))
      .map((lesson) => singleLessonIds.has(lessonId(record.id, lesson)) ? { ...lesson, isDouble: false } : lesson);
    if (lessons.length === data.lessons.length && lessons.every((lesson, index) => lesson === data.lessons[index])) return [];
    return [{ ref: record.ref, update: lessons.length ? { lessons } : null }];
  });
  const deletePeriods = (transaction) => {
    for (const record of selected) transaction.delete(record.ref);
    return { skipDefaultPeriods: true };
  };

  if (selected.length + affected.length > 450) {
    await replaceTimetableGeneration(userId, retained, schedule, deletePeriods);
  } else {
    await commitTimetableChange(schoolId, schedule.revision, (transaction) => {
      for (const { ref, update } of affected) {
        if (update) transaction.set(ref, { ...update, updatedBy: userId, updatedAt: serverTimestamp() }, { merge: true });
        else transaction.delete(ref);
      }
      return deletePeriods(transaction);
    });
  }
  invalidate(periodsCacheKey());
  return { periodsCleared: selected.length, slotsCleared: schedule.slots.length - retained.length };
}

//--------- Slots -------

function masterTimetableCacheKey() {
  return `timetable_master:${getCurrentSchoolId()}`;
}

/** Returns all currently published slots for the school. */
export async function getMasterTimetable(forceRefresh = false) {
  const schoolId = getCurrentSchoolId();
  const key = masterTimetableCacheKey();
  if (forceRefresh) invalidate(key);
  return cached(key, 5 * 60_000, async () => (await readSchedule(schoolId)).slots);
}

/**
 * Scans a list of slots and identifies any teacher or room double-bookings.
 * Returns an array of detected conflict descriptors.
 */
function lessonsOverlap(first, second, byId) {
  return first.day === second.day && (first.periodId === second.periodId ||
    periodsOverlap(byId.get(first.periodId), byId.get(second.periodId)));
}

export function detectTimetableConflicts(slots, { useNamedRooms = true, periods = [] } = {}) {
  const conflicts = [];
  const byId = new Map(periods.map((period) => [period.id, period]));
  const bookings = new Map();
  for (const slot of slots) {
    if (!slot.day || !slot.periodId) continue;
    const resources = [["teacher", slot.teacherId], ["room", useNamedRooms && roomBookingKey(slot.room)]];
    for (const [type, resource] of resources) {
      if (!resource) continue;
      const key = JSON.stringify([type, slot.day, resource]);
      if (!bookings.has(key)) bookings.set(key, { type, slots: [] });
      bookings.get(key).slots.push(slot);
    }
  }

  for (const { type, slots: reserved } of bookings.values()) {
    const remaining = new Set(reserved);
    for (const sample of remaining) {
      remaining.delete(sample);
      const group = [sample];
      for (const slot of group) {
        for (const other of remaining) {
          if (!lessonsOverlap(slot, other, byId)) continue;
          group.push(other);
          remaining.delete(other);
        }
      }
      if (group.length < 2) continue;
      const classes = group.map((slot) => [slot.grade, slot.stream].filter(Boolean).join(" "));
      const teacherName = sample.teacherName || "Teacher";
      const label = type === "teacher" ? teacherName : `Room "${sample.room}"`;
      conflicts.push({
        type,
        key: `${sample.day}_${sample.periodId}_${type === "teacher" ? sample.teacherId : roomBookingKey(sample.room)}`,
        day: sample.day,
        periodId: sample.periodId,
        periodIds: [...new Set(group.map(({ periodId }) => periodId))],
        ...(type === "teacher" ? { teacherId: sample.teacherId, teacherName } : { room: sample.room }),
        classes,
        slotIds: group.map(({ id }) => id),
        message: `${label} is double-booked on ${sample.day} in ${classes.join(" & ")}.`,
      });
    }
  }

  return conflicts;
}

/**
 * Pure scheduler that distributes subjects and teachers across instructional periods
 * guaranteeing ZERO teacher collisions and balanced daily distribution.
 */
export function buildCollisionFreeSchedule(options) {
  const draft = createTimetableDraft({ fillStudy: !options.plan, ...options });
  requireCompletePlan(draft);
  return draft.slots;
}

function timetableRef(schoolId) {
  return doc(db, "timetable_slots", scopedId(schoolId, "timetable_state"));
}

function roomModeCacheKey(schoolId) {
  return `timetable_room_mode:${schoolId}`;
}

export async function getTimetableRoomMode() {
  const schoolId = getCurrentSchoolId();
  return cached(roomModeCacheKey(schoolId), 60_000, async () =>
    (await getDoc(timetableRef(schoolId))).data()?.useNamedRooms === true);
}

export async function setTimetableRoomMode(userId, enabled) {
  const schoolId = getCurrentSchoolId();
  const state = (await getDocFromServer(timetableRef(schoolId))).data();
  await commitTimetableChange(schoolId, state?.revision, () => ({ useNamedRooms: enabled === true }));
  invalidate(roomModeCacheKey(schoolId));
   await logAction(userId, "update_timetable_room_mode", "timetable_slots", schoolId);
}

function classWeekId(schoolId, generation, { grade, stream }) {
  return scopedId(schoolId, "week", generation, encodeURIComponent(JSON.stringify([grade, stream || ""])));
}

function lessonKey({ day, periodId }) {
  return JSON.stringify([day, periodId]);
}

function sameClass(slot, { grade, stream }) {
  return slot.grade === grade && (slot.stream || "") === (stream || "");
}

function lessonId(weekId, slot) {
  return scopedId(weekId, encodeURIComponent(lessonKey(slot)));
}

function isClassWeek(data) {
  return data.kind === "class_week" && Array.isArray(data.lessons);
}

function classWeekData({ grade, stream }, slots, { schoolId, generation, userId }) {
  const lessons = slots.map(({ id, grade: slotGrade, stream: slotStream, schoolId: oldSchoolId,
    generation: oldGeneration, updatedBy, updatedAt, ...lesson }) => lesson);
  return {
    kind: "class_week", schoolId, generation, grade, stream: stream || "", lessons,
    updatedBy: userId, updatedAt: serverTimestamp(),
  };
}

function readLessons(record) {
  const data = record.data();
  if (!isClassWeek(data)) return [{ ...data, id: record.id }];
  const { schoolId, generation, grade, stream, lessons, updatedBy, updatedAt } = data;
  return lessons.map((lesson) => ({
    ...lesson, id: lessonId(record.id, lesson), schoolId, generation, grade, stream, updatedBy, updatedAt,
  }));
}

async function generationDocs(schoolId, generation, { fromServer = false } = {}) {
  const filters = [where("schoolId", "==", schoolId)];
  if (generation) filters.push(where("generation", "==", generation));
  const readSlots = fromServer ? getDocsFromServer : getDocs;
  const snap = await readSlots(query(collection(db, "timetable_slots"), ...filters));
  return snap.docs.filter((d) => {
    const slot = d.data();
    return (isClassWeek(slot) || slot.periodId) && (slot.generation || "") === generation;
  });
}

async function readSchedule(schoolId, { fromServer = false } = {}) {
  const ref = timetableRef(schoolId);
  const readState = fromServer ? getDocFromServer : getDoc;
  for (let attempt = 0; attempt < 3; attempt++) {
    const state = (await readState(ref)).data() || {};
    const docs = await generationDocs(schoolId, state.generation || "", { fromServer });
    const latest = (await readState(ref)).data();
    if (state.revision === latest?.revision) {
      return { ...state, schoolId, docs, slots: docs.flatMap(readLessons) };
    }
  }
  throw new Error("The timetable is being edited. Try again in a moment.");
}

export function loadTimetableDraftInputs() {
  return readSchedule(getCurrentSchoolId(), { fromServer: true });
}

function invalidateTimetable(schoolId) {
  invalidate(`timetable_master:${schoolId}`);
}

async function commitTimetableChange(schoolId, expectedRevision, update) {
  const stateRef = timetableRef(schoolId);
  const revision = generateSecureShareToken();
  await runTransaction(db, async (transaction) => {
    const state = (await transaction.get(stateRef)).data() || {};
    if ((state.revision || "") !== (expectedRevision || "")) {
      throw new Error("The saved timetable changed while you were working. Refresh and try again.");
    }
    const updates = update(transaction) || {};
    transaction.set(stateRef, { ...updates, schoolId, revision }, { merge: true });
  });
  invalidateTimetable(schoolId);
  return revision;
}

export async function saveTimetableLessonPlans(userId, { plan, levelPlans, cohortPlans, savedPlanLevels }, base) {
  const schoolId = getCurrentSchoolId();
  if (!schoolId || base.schoolId !== schoolId) throw new Error("Open the timetable for your current school.");
      const updates = { plan, levelPlans, cohortPlans, ...(savedPlanLevels ? { savedPlanLevels } : {}) };
  const revision = await commitTimetableChange(schoolId, base.revision, () => updates);
  await logAction(userId, "save_timetable_lesson_plan", "timetable_slots", schoolId);
  return { ...base, ...updates, revision };
}

async function removeGeneration(schoolId, generation, knownDocs) {
  try {
    const docs = knownDocs || await generationDocs(schoolId, generation || "");
    for (let start = 0; start < docs.length; start += 450) {
      const batch = writeBatch(db);
      for (const item of docs.slice(start, start + 450)) batch.delete(item.ref);
      await batch.commit();
    }
  } catch (error) {
    console.warn("Could not remove superseded timetable slots:", error);
  }
}

function requireCompletePlan(draft) {
  if (draft.scheduled < draft.target || draft.issues.some((issue) => issue.unscheduled > 0)) {
    throw new Error("Resolve the unscheduled lessons before saving this draft.");
  }
  if (draft.issues.some((issue) => issue.missingDouble)) {
    throw new Error("Resolve the requested double lessons before saving this draft.");
  }
}

function validateLessonCurriculum(slots, subjects) {
  const subjectsByCode = new Map(subjects.map((subject) => [subject.code, subject]));
  for (const slot of slots) {
    if (slot.isActivity || slot.isFree) continue;
    const subject = subjectsByCode.get(slot.subjectCode);
    if (subject && !subjectAppliesToGrade(subject, slot.grade)) {
      throw new Error(`${subject.name} is outside the configured learning areas for ${slot.grade}.`);
    }
  }
}

export async function publishTimetableDraft(userId, draft, base) {
  const schoolId = getCurrentSchoolId();
  if (!schoolId || base.schoolId !== schoolId) throw new Error("Open the timetable for your current school.");
  requireCompletePlan(draft);
  if (!draft.slots.length) throw new Error("The draft has no lessons to save.");
  const [periods, subjects] = await Promise.all([listPeriods(true), listSubjects(true)]);
  validateLessonCurriculum(draft.slots, subjects);
  validateBellSchedule(periods);
  const byId = new Map(periods.map((period) => [period.id, period]));
  const schedules = new Map();
  for (const slot of draft.slots) {
    if (!schedules.has(slot.grade)) {
      const bell = periodsForGrade(periods, slot.grade);
      schedules.set(slot.grade, { ids: new Set(bell.map(({ id }) => id)), cutoff: morningEnd(bell) });
    }
    const { ids, cutoff } = schedules.get(slot.grade);
    if (!ids.has(slot.periodId)) throw new Error(`This period is outside the bell schedule for ${slot.grade}.`);
    checkLessonPeriod(slot, byId.get(slot.periodId), cutoff);
  }
  validateTeacherLoads(draft.slots);
  const conflicts = detectTimetableConflicts(draft.slots, { periods, useNamedRooms: base.useNamedRooms === true });
  if (conflicts.length) throw new Error(conflicts[0].message);

  await replaceTimetableGeneration(userId, draft.slots, base, () => ({
    plan: draft.plan, levelPlans: draft.levelPlans ?? base.levelPlans ?? [], cohortPlans: draft.cohortPlans || [],
    ...(draft.planLevels ? { savedPlanLevels: draft.planLevels } : {}),
  }));
  await logAction(userId, "generate_master_timetable", "timetable_slots", schoolId);
  return {
    totalSlots: draft.slots.length, conflictsCount: 0,
    unassignedCount: draft.issues.reduce((sum, issue) => sum + issue.unassigned, 0),
  };
}

async function replaceTimetableGeneration(userId, slots, base, update) {
  const { schoolId } = base;
  const generation = generateSecureShareToken();
  const weeksById = new Map();
  for (const slot of slots) {
    const id = classWeekId(schoolId, generation, slot);
    if (!weeksById.has(id)) weeksById.set(id, new Map());
    const lessons = weeksById.get(id);
    const key = lessonKey(slot);
    if (lessons.has(key)) throw new Error("The draft contains duplicate class periods.");
    lessons.set(key, slot);
  }
  const weeks = [...weeksById].map(([id, lessons]) => ({ id, slots: [...lessons.values()] }));
  // Stage the whole draft before switching the school's active timetable.
  // Manual edits and simultaneous publishes change the revision and invalidate this switch.
  try {
    for (let start = 0; start < weeks.length; start += 450) {
      const batch = writeBatch(db);
      for (const { id, slots } of weeks.slice(start, start + 450)) {
        batch.set(doc(db, "timetable_slots", id), classWeekData(slots[0], slots, { schoolId, generation, userId }));
      }
      await batch.commit();
    }
    await commitTimetableChange(schoolId, base.revision, (transaction) => ({ ...update(transaction), generation }));
  } catch (error) {
    // A transport error can follow a successful commit. Check the pointer
    // before removing staged data, and leave it intact if the server is unreachable.
    const state = await getDocFromServer(timetableRef(schoolId)).catch(() => null);
    if (!state) throw error;
    if (state.data()?.generation !== generation) {
      await removeGeneration(schoolId, generation);
      throw error;
    }
    invalidateTimetable(schoolId);
  }
  await removeGeneration(schoolId, base.generation, base.docs);
}

export async function generateCollisionFreeTimetable(userId, { classes, subjects, teachers, periods, days = DAYS }) {
  const base = await loadTimetableDraftInputs();
  const cohorts = classes.flatMap(({ grade, streams }) =>
    (streams?.length ? streams : [""]).map((stream) => ({ grade, stream })));
  const { plan, levelPlans, cohortPlans } = loadTimetablePlans(subjects, cohorts, base);
  const draft = createTimetableDraft({
    cohorts, instructionalPeriods: periods, periods, days, subjects, teachers, useNamedRooms: base.useNamedRooms === true,
    plan: base.plan ? plan : undefined, levelPlans: base.plan ? levelPlans : base.levelPlans, cohortPlans,
    lockedSlots: base.slots.filter((slot) => slot.isFree || slot.isActivity),
  });
  return publishTimetableDraft(userId, draft, base);
}

export async function clearAllTimetableSlots(userId) {
  const schoolId = getCurrentSchoolId();
  const state = (await getDocFromServer(timetableRef(schoolId))).data() || {};
  await commitTimetableChange(schoolId, state.revision, () => ({ generation: generateSecureShareToken() }));
  await removeGeneration(schoolId, state.generation);
  await logAction(userId, "clear_all_timetable_slots", "timetable_slots", schoolId);
}

export async function clearClassTimetableSlots(userId, grade, stream) {
  const schoolId = getCurrentSchoolId();
  const schedule = await readSchedule(schoolId, { fromServer: true });
  const cohort = { grade, stream };
  if (!schedule.slots.some((slot) => sameClass(slot, cohort))) return;
  await saveClassWeek(userId, schedule, cohort, []);
  await logAction(userId, "clear_class_timetable_slots", "timetable_slots", `${grade}_${stream}`);
}

/** Returns a lookup map keyed by day and period. */
export async function getClassTimetable(grade, stream, forceRefresh = false) {
  const slots = await getMasterTimetable(forceRefresh);
  return Object.fromEntries(slots.filter((slot) => sameClass(slot, { grade, stream }))
    .map((slot) => [`${slot.day}_${slot.periodId}`, slot]));
}

export async function getTeacherTimetable(teacherId, forceRefresh = false) {
  const slots = await getMasterTimetable(forceRefresh);
  return Object.fromEntries(slots.filter((slot) => slot.teacherId === teacherId)
    .map((slot) => [`${slot.day}_${slot.periodId}`, slot]));
}

function findSlotConflict(slots, slot, useNamedRooms, byId) {
  const { teacherId, teacherName, room } = slot;
  const venue = useNamedRooms ? roomBookingKey(room) : "";
  for (const other of slots) {
    if (!lessonsOverlap(slot, other, byId)) continue;
    if (sameClass(other, slot)) {
      if (slot.periodId !== other.periodId) {
        return { hasConflict: true, reason: "This class already has a period at that time. Clear the overlapping period first." };
      }
      continue;
    }
    const otherClass = [other.grade, other.stream].filter(Boolean).join(" ");
    if (teacherId && other.teacherId === teacherId) {
      return { hasConflict: true, reason: `${teacherName || "This teacher"} is already teaching ${otherClass} at that time.` };
    }
    if (venue && venue === roomBookingKey(other.room)) {
      return { hasConflict: true, reason: `Room "${room}" is already booked by ${otherClass} at that time.` };
    }
  }
  return { hasConflict: false };
}

export async function checkSlotConflict(slot) {
  const [{ slots, useNamedRooms }, periods] = await Promise.all([readSchedule(getCurrentSchoolId()), listPeriods()]);
  return findSlotConflict(slots, slot, useNamedRooms === true, new Map(periods.map((period) => [period.id, period])));
}

async function saveAssignedSlots(userId, assignments, removePeriodIds = []) {
  const schoolId = getCurrentSchoolId();
  const [schedule, periods, subjects] = await Promise.all([
    readSchedule(schoolId, { fromServer: true }), listPeriods(true),
    assignments.some((slot) => !slot.isActivity && !slot.isFree) ? listSubjects(true) : [],
  ]);
  validateLessonCurriculum(assignments, subjects);
  const { slots, useNamedRooms } = schedule;
  validateBellSchedule(periods);
  const first = assignments[0];
  const activeBell = periodsForGrade(periods, first.grade);
  const byId = new Map(periods.map((period) => [period.id, period]));
  const assignmentPeriods = assignments.map(({ periodId }) => byId.get(periodId));
  assignments.forEach((slot, index) => {
    const existing = slots.some((other) => sameClass(other, slot) && lessonKey(other) === lessonKey(slot));
    const period = assignmentPeriods[index];
    if (!activeBell.some(({ id }) => id === slot.periodId) && !existing) {
      throw new Error(`This period is outside the bell schedule for ${slot.grade}.`);
    }
    const scope = period?.curriculumStage || "";
    const cutoff = morningEnd(periods.filter((item) => (item.curriculumStage || "") === scope));
    checkLessonPeriod(slot, period, cutoff);
  });
  if (assignments.length === 2 && (!areAdjacentTeachingPeriods(...assignmentPeriods) ||
      (assignmentPeriods[0].curriculumStage || "") !== (assignmentPeriods[1].curriculumStage || ""))) {
    throw new Error("A double lesson needs two consecutive teaching periods from the same bell schedule.");
  }
  if (assignments.length === 2 && slots.some((slot) => sameClass(slot, assignments[1]) &&
      lessonKey(slot) === lessonKey(assignments[1]) && slot.isFree)) {
    throw new Error("The second period is marked free. Edit that period to release it first.");
  }
  const otherSlots = slots.filter((slot) => !sameClass(slot, first) || slot.day !== first.day || !removePeriodIds.includes(slot.periodId));
  for (const slot of assignments) {
    const conflict = findSlotConflict(otherSlots, slot, useNamedRooms === true, byId);
    if (conflict.hasConflict) throw new Error(conflict.reason);
  }
  const week = new Map(slots.filter((slot) => sameClass(slot, first)).map((slot) => [lessonKey(slot), slot]));
  for (const periodId of removePeriodIds) {
    if (!assignments.some((slot) => slot.periodId === periodId)) week.delete(lessonKey({ day: first.day, periodId }));
  }
  for (const slot of assignments) {
    const key = lessonKey(slot);
    const previous = week.get(key);
    if (slot.isFree && previous) {
      const scope = byId.get(slot.periodId)?.curriculumStage || "";
      const dayPeriods = periods.filter((p) => (p.curriculumStage || "") === scope && (!p.weekday || p.weekday === slot.day));
      const index = dayPeriods.findIndex(({ id }) => id === slot.periodId);
      for (const offset of [-1, 1]) {
        const neighborPeriod = dayPeriods[index + offset];
        if (!neighborPeriod) continue;
        const neighborKey = lessonKey({ day: slot.day, periodId: neighborPeriod.id });
        const neighbor = week.get(neighborKey);
        const mergeOptions = { useNamedRooms: useNamedRooms === true };
        const linked = offset === -1
          ? canMergeLessons(neighbor, previous, neighborPeriod, dayPeriods[index], mergeOptions)
          : canMergeLessons(previous, neighbor, dayPeriods[index], neighborPeriod, mergeOptions);
        if (linked && neighbor.isDouble) week.set(neighborKey, { ...neighbor, isDouble: false });
      }
    }
    const sameLesson = previous && previous.subjectCode === slot.subjectCode &&
      !!previous.isFree === !!slot.isFree && !!previous.isActivity === slot.isActivity;
    const room = useNamedRooms === true ? slot.room : sameLesson ? previous.room || "" : "";
    week.set(key, { ...slot, room });
  }
  const revisedWeek = [...week.values()];
  validateTeacherLoads([...slots.filter((slot) => !sameClass(slot, first)), ...revisedWeek], slots);
  const weekId = await saveClassWeek(userId, schedule, first, revisedWeek);
  const id = lessonId(weekId, first);
  await logAction(userId, "assign_timetable_slot", "timetable_slots", id);
  return id;
}

async function saveClassWeek(userId, schedule, cohort, slots) {
  const { schoolId, revision, docs } = schedule;
  const generation = schedule.generation || "";
  const id = classWeekId(schoolId, generation, cohort);
  await commitTimetableChange(schoolId, revision, (transaction) => {
    for (const record of docs) {
      if (sameClass(record.data(), cohort) && (!slots.length || record.id !== id)) transaction.delete(record.ref);
    }
    if (slots.length) {
      transaction.set(doc(db, "timetable_slots", id), classWeekData(cohort, slots, { schoolId, generation, userId }));
    }
  });
  return id;
}

function assignedSlot({
  grade, stream = "", day, periodId, subjectCode, subjectName = "", teacherId = "",
  teacherName = "", room = "", isActivity = false, activityType = "", isDouble = false,
}) {
  return { grade, stream, day, periodId, subjectCode, subjectName, teacherId, teacherName,
    room: namedTimetableRoom(room), isActivity, activityType, isDouble };
}

export function markSlotFree(userId, { grade, stream, day, periodId }) {
  return saveAssignedSlots(userId, [{ ...assignedSlot({ grade, stream, day, periodId }), ...FREE_PERIOD }]);
}

export function assignSlot(userId, assignment, { removePeriodIds = [] } = {}) {
  return saveAssignedSlots(userId, [assignedSlot(assignment)], removePeriodIds);
}

export function assignDoubleSlot(userId, { period1Id, period2Id, ...assignment }) {
  const pair = [period1Id, period2Id].map((periodId) => assignedSlot({ ...assignment, periodId, isDouble: true }));
  return saveAssignedSlots(userId, pair);
}

async function clearSlots(userId, grade, stream, day, periodIds) {
  const schoolId = getCurrentSchoolId();
  const schedule = await readSchedule(schoolId, { fromServer: true });
  const cohort = { grade, stream };
  const week = schedule.slots.filter((slot) => sameClass(slot, cohort));
  const shouldClear = (slot) => slot.day === day && periodIds.includes(slot.periodId);
  const first = week.find(shouldClear);
  if (!first) return;
  await saveClassWeek(userId, schedule, cohort, week.filter((slot) => !shouldClear(slot)));
  await logAction(userId, "clear_timetable_slot", "timetable_slots", first.id);
}

export function clearSlot(userId, grade, stream, day, periodId) {
  return clearSlots(userId, grade, stream, day, [periodId]);
}

export function clearDoubleSlot(userId, grade, stream, day, period1Id, period2Id) {
  return clearSlots(userId, grade, stream, day, [period1Id, period2Id]);
}

export function generateSecureShareToken() {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(18);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  throw new Error("Secure random numbers are unavailable. Open Eeskia over HTTPS.");
}

/**
 * Creates an unguessable, secure shared timetable document in Firestore.
 * Anyone with the resulting link can view this timetable without logging in.
 */
export async function createSharedTimetable(userId, {
  type = "master", // "master" | "teacher" | "class"
  targetId = "master",
  title = "",
  subTitle = "",
  slots = [],
  periods = [],
  cohorts = [],
  schoolSettings = {},
  pin = null,
}) {
  const schoolId = getCurrentSchoolId();
  const useNamedRooms = (await getDocFromServer(timetableRef(schoolId))).data()?.useNamedRooms === true;
  const shareId = `sec_${generateSecureShareToken()}`;

  const payload = {
    id: shareId,
    schoolId,
    type,
    targetId,
    title: title || (type === "master" ? "Institutional Master Timetable" : type === "teacher" ? "Teacher Schedule" : "Class Schedule"),
    subTitle: subTitle || "",
    useNamedRooms,
    schoolInfo: {
      name: schoolSettings.schoolName || schoolSettings.name || "School Timetable",
      motto: schoolSettings.motto || "Excellence in Competency-Based Education",
      logoUrl: schoolSettings.logoUrl || "",
      address: schoolSettings.address || "",
      phone: schoolSettings.phone || "",
      email: schoolSettings.email || "",
      academicYear: schoolSettings.currentAcademicYear || schoolSettings.academicYear || new Date().getFullYear(),
      term: schoolSettings.currentTerm || schoolSettings.term || "Term 1",
    },
    cohorts: cohorts.map(({ grade, stream = "" }) => ({ grade, stream })),
    periods: (periods || []).map((p) => ({
      id: p.id,
      name: p.name,
      startTime: p.startTime,
      endTime: p.endTime,
      isBreak: isBreakPeriod(p),
      ...(p.weekday ? { weekday: p.weekday } : {}),
      ...(p.curriculumStage ? { curriculumStage: p.curriculumStage } : {}),
    })),
    slots: (slots || []).map((s) => ({
      grade: s.grade || "",
      stream: s.stream || "",
      day: s.day,
      periodId: s.periodId,
      subjectCode: s.subjectCode || "",
      subjectName: s.subjectName || "",
      teacherId: s.teacherId || "",
      teacherName: s.teacherName || "",
      room: useNamedRooms ? namedTimetableRoom(s.room) : "",
      isActivity: !!s.isActivity,
      isDouble: !!s.isDouble,
      ...(s.isFree ? { isFree: true } : {}),
      category: s.category || "",
    })),
    pin: pin ? String(pin).trim() : null,
    createdAt: serverTimestamp(),
    createdBy: userId,
  };

  await setDoc(doc(db, "shared_timetables", shareId), payload);
  await logAction(userId, "create_shared_timetable", "shared_timetables", shareId);

  const shareUrl = buildDeepLink("/shared-timetable", { id: shareId });

  return { shareId, shareUrl, payload };
}

export async function revokeSharedTimetable(shareId) {
  await deleteDoc(doc(db, "shared_timetables", shareId));
}

export async function getSharedTimetable(shareId, pin) {
  const response = await fetch("/api/shared-timetable", {
    method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ shareId, pin }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Timetable unavailable.");
  return data;
}

/**
 * Builds a 100% self-contained standalone HTML document that can be saved
 * locally to any phone, tablet, or PC and opened offline forever in any browser.
 */
export function generateStandaloneHtml(data) {
  const { grid, letterhead } = sharedTimetableDisplay(data);
  // A remote crest may require a connection. The saved grid and letterhead are fully embedded.
  const content = renderTimetableChart(grid, letterhead).outerHTML;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(letterhead.title)}</title>
<style>
${timetableGridCss}
body { margin: clamp(12px, 3vw, 32px); font-family: system-ui, sans-serif; }
.print-actions { margin: 0 0 18px; text-align: right; }
.print-actions button { padding: 8px 14px; cursor: pointer; }
@page { size: ${grid.kind === "master" ? "A3" : "A4"} landscape; margin: 9mm; }
@media print {
  * { print-color-adjust: exact; }
  body { margin: 0; }
  .print-actions { display: none; }
  .tt-chart .tt-chart-scroll { overflow: visible; max-height: none; }
  .tt-chart-table :is(thead, .tt-chart-day, .tt-chart-class) { position: static; }
  .tt-chart-lesson, .tt-chart-table .tt-chart-break, .tt-chart-table .tt-chart-class { min-width: 0; }
  .tt-chart-day-col, .tt-chart-break-col, .tt-chart-class-col { width: auto; }
  .tt-chart-table { min-width: 0; font: 9pt/1.15 Georgia, serif; }
  .tt-chart-table .tt-chart-cell { min-height: 0; }
  .tt-chart-table tr { break-inside: avoid; }
}
</style>
</head>
<body>
<div class="print-actions"><button type="button" onclick="window.print()">Print timetable</button></div>
${content}
</body>
</html>`;
}

export function downloadStandaloneTimetableHtml(data) {
  const html = generateStandaloneHtml(data);
  const schoolSlug = ((data.schoolInfo && data.schoolInfo.name) || "School").replace(/[^a-zA-Z0-9_-]/g, "_");
  const titleSlug = (data.title || "Timetable").replace(/[^a-zA-Z0-9_-]/g, "_");
  const filename = `${schoolSlug}_${titleSlug}_Offline.html`;

  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 150);
}
