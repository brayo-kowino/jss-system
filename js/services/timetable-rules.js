import { stageForGrade } from "./curriculum.js";

export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
export const MAX_TEACHER_WEEKLY_LESSONS = 28;
export const MAX_TEACHER_DAILY_LESSONS = 6;

export const FREE_PERIOD = { subjectCode: "FREE", subjectName: "Free period", isFree: true };

export const DOUBLE_ELIGIBLE_SUBJECTS = new Set([
  "SCI", "INT_SCI", "INTEGRATED_SCIENCE", "SCIENCE", "SCT", "SCI-TECH", "SCIENCE_AND_TECHNOLOGY",
  "AGR", "AGRICULTURE",
  "PTS", "PRE_TECH", "PRE_TECHNICAL", "PRE_TECHNICAL_STUDIES",
  "COMP", "COMPUTER", "COMPUTER_SCIENCE",
  "HOM", "HOME_SCIENCE",
  "CRA", "UP-CRA", "CREATIVE_ARTS", "PP-CREATIVE", "CREATIVE-ACT", "PA", "PERFORMING_ARTS", "VA", "VISUAL_ARTS",
  "PE", "PHE", "PHYSICAL_EDUCATION",
]);

export function isDoubleEligibleSubject(code, name) {
  return DOUBLE_ELIGIBLE_SUBJECTS.has(String(code || "").toUpperCase().trim()) ||
    /^(?:science (?:and|&) technology|creative arts(?:\s+(?:and|&)\s+sports)?|(?:psychomotor and )?creative activities)$/i
      .test(String(name || "").trim());
}

export function isDoubleAllowed(slot) {
  return !!slot && (slot.isDouble === true || isDoubleEligibleSubject(slot.subjectCode));
}

export function isBreakPeriod(period) {
  return !!period && (period.isBreak === true || period.isBreak === "true" ||
    /break|lunch|recess|tea\b|interval|games\b|clubs\b|assembly|devotion/i.test(period.name || ""));
}

export function timeToMinutes(time) {
  const [hours, minutes] = String(time || "").split(":").map(Number);
  return (hours || 0) * 60 + (minutes || 0);
}

export function isMathematics(code, name) {
  return [code, name].some((value) =>
    /^(mat|math|maths|mathematics|mathematical activities|pp-math|math-act)$/i.test(String(value || "").trim()));
}

export function morningEnd(periods) {
  const lunches = periods.filter((p) => /\blunch\b/i.test(p.name || ""));
  return lunches.length ? Math.min(...lunches.map((p) => timeToMinutes(p.startTime))) : 12 * 60;
}

export function isMorningPeriod(period, cutoff) {
  return timeToMinutes(period.startTime) < 12 * 60 && timeToMinutes(period.endTime) <= cutoff;
}

export function weeklyTeachingCapacity(periods, days) {
  return periods.reduce((total, p) => total + (isBreakPeriod(p) ? 0 :
    p.weekday ? Number(days.includes(p.weekday)) : days.length), 0);
}

export function periodsForGrade(periods, grade) {
  const scoped = periods.filter((period) => period.curriculumStage === stageForGrade(grade));
  return scoped.length ? scoped : periods.filter((period) => !period.curriculumStage);
}

export function timetableDisplayPeriods(periods, grades, slots = []) {
  if (!grades.length) return periods;
  const ids = new Set(grades.flatMap((grade) => periodsForGrade(periods, grade).map(({ id }) => id)));
  for (const slot of slots) ids.add(slot.periodId);
  return periods.filter(({ id }) => ids.has(id));
}

export function periodsOverlap(first, second) {
  return !!first && !!second &&
    timeToMinutes(first.startTime) < timeToMinutes(second.endTime) &&
    timeToMinutes(second.startTime) < timeToMinutes(first.endTime);
}

export function validateBellSchedule(periods) {
  const sorted = [...periods].sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
  const previousByBellAndDay = new Map();
  const validTime = /^(?:[01]?\d|2[0-3]):[0-5]\d$/;
  for (const period of sorted) {
    if (!validTime.test(period.startTime) || !validTime.test(period.endTime) ||
        timeToMinutes(period.endTime) <= timeToMinutes(period.startTime)) {
      throw new Error(`Set valid start and end times for ${period.name}.`);
    }
    if (period.weekday && (!DAYS.includes(period.weekday) || isBreakPeriod(period))) {
      throw new Error("Choose a school weekday for a weekly teaching period.");
    }
    for (const day of period.weekday ? [period.weekday] : DAYS) {
      const key = `${period.curriculumStage || ""}:${day}`;
      const previous = previousByBellAndDay.get(key);
      if (previous && timeToMinutes(period.startTime) < timeToMinutes(previous.endTime)) {
        throw new Error(`${period.name} overlaps ${previous.name} on ${day}. Adjust the bell schedule first.`);
      }
      previousByBellAndDay.set(key, period);
    }
  }
}

export function checkLessonPeriod(slot, period, cutoff) {
  if (!DAYS.includes(slot.day)) throw new Error("Choose a school weekday for the lesson.");
  if (!period || isBreakPeriod(period) || (period.weekday && period.weekday !== slot.day)) {
    throw new Error(`Select a teaching period available on ${slot.day}.`);
  }
  if (isMathematics(slot.subjectCode, slot.subjectName) && !isMorningPeriod(period, cutoff)) {
    throw new Error(`Mathematics requires a morning period on ${slot.day}.`);
  }
}

export function validateTeacherLoads(slots, previous = []) {
  function counts(lessons) {
    const totals = new Map();
    for (const { isFree, teacherId, teacherName, day } of lessons) {
      if (isFree || !teacherId) continue;
      if (!totals.has(teacherId)) totals.set(teacherId, { name: teacherName || teacherId, days: new Map(), week: 0 });
      const load = totals.get(teacherId);
      load.week++;
      load.days.set(day, (load.days.get(day) || 0) + 1);
    }
    return totals;
  }
  const before = counts(previous);
  for (const [id, load] of counts(slots)) {
    const old = before.get(id);
    for (const [day, count] of load.days) {
      if (count > MAX_TEACHER_DAILY_LESSONS && count > (old?.days.get(day) || 0)) {
        throw new Error(`${load.name} exceeds the ${MAX_TEACHER_DAILY_LESSONS}-period daily limit on ${day}.`);
      }
    }
    if (load.week > MAX_TEACHER_WEEKLY_LESSONS && load.week > (old?.week || 0)) {
      throw new Error(`${load.name} exceeds the ${MAX_TEACHER_WEEKLY_LESSONS}-period weekly limit.`);
    }
  }
}

export function areAdjacentTeachingPeriods(first, next) {
  return !!(first?.endTime && next?.startTime && !isBreakPeriod(first) && !isBreakPeriod(next) &&
    timeToMinutes(first.endTime) === timeToMinutes(next.startTime));
}

export function namedTimetableRoom(room) {
  const name = String(room || "").trim();
  return /^(classroom(?:\s*\/\s*hall)?|homeroom|assigned club rooms)$/i.test(name) ? "" : name;
}

export function canMergeLessons(first, next, period, nextPeriod, { useNamedRooms = true } = {}) {
  return !!(first && next && !first.isFree && !next.isFree && first.subjectCode && isDoubleAllowed(first) && isDoubleAllowed(next) &&
    areAdjacentTeachingPeriods(period, nextPeriod) &&
    first.subjectCode === next.subjectCode &&
    (first.subjectName || first.subjectCode) === (next.subjectName || next.subjectCode) &&
    (first.teacherId || "") === (next.teacherId || "") &&
    (first.teacherId || (first.teacherName || "") === (next.teacherName || "")) &&
    (!useNamedRooms || namedTimetableRoom(first.room).toLowerCase() === namedTimetableRoom(next.room).toLowerCase()) &&
    first.grade === next.grade && (first.stream || "") === (next.stream || "") &&
    !!first.isActivity === !!next.isActivity);
}

export const SHARED_VENUES = [
  "field", "sports field", "pitch", "sports field / pitch", "playground", "assembly ground",
  "school grounds", "school hall", "hall", "dining hall",
];

export function roomBookingKey(room) {
  const name = namedTimetableRoom(room).toLowerCase();
  return SHARED_VENUES.includes(name) ? "" : name;
}
