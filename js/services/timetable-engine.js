import {
  DAYS, MAX_TEACHER_DAILY_LESSONS, MAX_TEACHER_WEEKLY_LESSONS,
  areAdjacentTeachingPeriods, isBreakPeriod, isDoubleEligibleSubject, isMathematics, isMorningPeriod, morningEnd,
  checkLessonPeriod, periodsForGrade, periodsOverlap, roomBookingKey, timeToMinutes, validateBellSchedule, validateTeacherLoads,
} from "./timetable-rules.js";
import { CURRICULUM_STAGES, stageForGrade, starterLearningAreas, subjectAppliesToGrade } from "./curriculum.js";

const JUNIOR_WEEKLY = {
  ENG: 5, KIS: 4, MATH: 5, SCI: 5, AGR: 4, PTS: 4, SST: 4, CRE: 4, CRA: 5,
};
const UPPER_PRIMARY_WEEKLY = {
  ENG: 5, KIS: 4, CRE: 3, MATH: 5, "SCI-TECH": 4, AGR: 4, SST: 3, "UP-CRA": 6,
};
const LOWER_PRIMARY_WEEKLY = {
  ENG: 5, KIS: 4, CRE: 3, "MATH-ACT": 5, "ENV-ACT": 4, "CREATIVE-ACT": 7,
};
const LEGACY_WEEKLY = { ...JUNIOR_WEEKLY, KSL: 4, IRE: 4, HRE: 4, RE: 4, PPI: 1 };
const STARTER_SUBJECTS = new Map(starterLearningAreas("both").map((subject) => [subject.code, subject]));

const AREA_CODES = new Map([
  ["english", "ENG"], ["integrated science", "SCI"], ["creative arts and sports", "CRA"],
  ["kiswahili", "KIS"], ["kenya sign language", "KSL"], ["religious education", "RE"],
  ["christian religious education", "CRE"], ["islamic religious education", "IRE"], ["hindu religious education", "HRE"],
  ["social studies", "SST"], ["pre technical studies", "PTS"], ["agriculture and nutrition", "AGR"],
  ["science and technology", "SCT"], ["creative arts", "CRA"],
  ["indigenous language activities", "IND"], ["indigenous language", "IND"], ["indigenous languages", "IND"],
  ["english language activities", "ENG"], ["kiswahili language activities", "KIS"], ["kenya sign language activities", "KSL"],
  ["mathematical activities", "MATH"], ["environmental activities", "ENV"],
  ["creative activities", "CREATIVE"],
  ["religious activities", "RE"], ["religious education activities", "RE"],
  ["pastoral religious instruction programme", "PPI"],
]);

function timetableStage(grade) {
  const label = String(grade || "").trim();
  return stageForGrade(/^[1-9]$/.test(label) ? `Grade ${label}` : label);
}

const planDefaults = {
  lowerPrimary: { weekly: LOWER_PRIMARY_WEEKLY, double: "CREATIVE-ACT" },
  upperPrimary: { weekly: UPPER_PRIMARY_WEEKLY, double: "UP-CRA" },
  junior: { weekly: JUNIOR_WEEKLY, double: "SCI" },
};

export function timetableSubjectAppliesToGrade(subject, grade) {
  const stage = timetableStage(grade);
  const starter = STARTER_SUBJECTS.get(subject.code.trim().toUpperCase());
  return subjectAppliesToGrade(subject, grade) && (!starter || stage === "custom" || starter.curriculumStages.includes(stage));
}

export function timetableSubjectName(subject) {
  return STARTER_SUBJECTS.get(subject.code.trim().toUpperCase())?.name || subject.name || subject.code;
}

export function defaultTimetablePlan(subjects, grade) {
  const stage = timetableStage(grade);
  const defaults = planDefaults[stage];
  const eligible = new Set(subjects.filter((subject) => timetableSubjectAppliesToGrade(subject, grade)).map(({ code }) => code));
  const codes = subjects.map(({ code, name }) => {
    const key = code.trim().toUpperCase();
    if (defaults) return key;
    const area = (name || "").toLowerCase().replace(/&/g, "and").replace(/[-_/]/g, " ").replace(/\s+/g, " ").trim();
    return AREA_CODES.get(area) || key;
  });
  const alternatives = defaults ? [] : [["KIS", "KSL"], ["RE", "CRE", "IRE", "HRE"]]
    .filter((group) => codes.filter((key, index) => eligible.has(subjects[index].code) && group.includes(key)).length > 1).flat();
  const { weekly, double } = defaults || { weekly: LEGACY_WEEKLY, double: "SCI" };
  return subjects.map(({ code, name }, index) => {
    const key = codes[index];
    const suggestedCount = !defaults && isMathematics(code, name) ? 5 : Object.hasOwn(weekly, key) ? weekly[key] : 0;
    const count = eligible.has(code) && !alternatives.includes(key)
      ? suggestedCount : 0;
    return { code, count, double: count >= 2 && key === double && isDoubleEligibleSubject(code, name), room: "" };
  });
}

export function suggestedTimetablePlans(subjects, cohorts, referenceGrade) {
  const sharedGrade = referenceGrade || cohorts.find(({ grade }) => timetableStage(grade) === "junior")?.grade || cohorts[0]?.grade;
  const sharedStage = stageForGrade(sharedGrade);
  const gradeByLevel = new Map(cohorts.map(({ grade }) => [stageForGrade(grade), grade]));
  gradeByLevel.delete(sharedStage);
  return {
    plan: defaultTimetablePlan(subjects, sharedGrade),
    levelPlans: [...gradeByLevel].map(([stage, grade]) => ({ stage, plan: defaultTimetablePlan(subjects, grade) })),
  };
}

export function mergeTimetablePlan(saved, defaults) {
  const byCode = new Map((saved || []).map((item) => [item.code, item]));
  return defaults.map((item) => byCode.get(item.code) || item);
}

function teacherCandidates(teachers, cohort, code) {
  const matches = teachers.map((teacher) => {
    const assignments = (teacher.teachingAssignments || []).filter((a) =>
      a.subjectCode === code && a.grade === cohort.grade);
    const exact = cohort.stream && assignments.some((a) => a.stream === cohort.stream);
    return { teacher, priority: exact ? 2 : Number(assignments.some((a) => !a.stream)) };
  }).filter(({ teacher, priority }) => teacher.id && priority);
  const bestPriority = Math.max(0, ...matches.map(({ priority }) => priority));
  return matches.filter(({ priority }) => priority === bestPriority).map(({ teacher }) => teacher);
}

const cohortKey = ({ grade, stream }) => JSON.stringify([grade, stream || ""]);
const doubleBlocksFor = ({ count, double }, dayCount) => double ? Math.max(1, count - dayCount) : 0;

export function loadTimetablePlans(subjects, cohorts, {
  plan: savedPlan, levelPlans: savedLevelPlans, cohortPlans = [], slots = [],
} = {}) {
  const savedOverrides = new Map(cohortPlans.map((item) => [cohortKey(item), item.plan]));
  const scheduledGrades = new Set(slots.filter(({ isFree, isActivity }) => !isFree && !isActivity).map(({ grade }) => grade));
  const scheduled = cohorts.filter(({ grade }) => scheduledGrades.has(grade));
  const reference = scheduled.find((cohort) => !savedOverrides.has(cohortKey(cohort))) || scheduled[0];
  const suggestions = suggestedTimetablePlans(subjects, cohorts, savedPlan ? reference?.grade : undefined);
  const plan = mergeTimetablePlan(savedPlan, suggestions.plan);
  const scheduledStages = new Set(scheduled.map(({ grade }) => stageForGrade(grade)));
  const levelPlans = (savedLevelPlans ?? suggestions.levelPlans.filter(({ stage }) => !savedPlan || (
    scheduledStages.size > 0 && !scheduledStages.has(stage) &&
    subjects.some((subject) => subject.curriculumStages?.includes(stage))
  ))).map(({ stage, plan: saved }) => ({ stage, plan: mergeTimetablePlan(saved, plan) }));
  const planByLevel = new Map(levelPlans.map(({ stage, plan }) => [stage, plan]));
  const overrides = cohorts.flatMap((cohort) => {
    const saved = savedOverrides.get(cohortKey(cohort));
    const parent = planByLevel.get(stageForGrade(cohort.grade)) || plan;
    return saved ? [{ ...cohort, plan: mergeTimetablePlan(saved, parent) }] : [];
  });
  return { plan, levelPlans, cohortPlans: overrides, suggestions };
}

function createAttempt({ cohorts, teaching, days, bells, overlaps, demands, lockedSlots, fillStudy, useNamedRooms }) {
  const classStates = new Map(cohorts.map((cohort) => [cohortKey(cohort), {
    busy: new Map(), remaining: bells.get(cohort.grade).byDay.map(({ indices }) => indices.length),
    bySubject: new Map(), pendingDoubles: 0,
  }]));
  for (const { cohort, doubleBlocks } of demands) {
    classStates.get(cohortKey(cohort)).pendingDoubles += doubleBlocks;
  }
  const staff = new Map();
  const rooms = new Map();
  const slots = [];
  const unstaffedSingles = [];
  let filled = 0;
  let staffed = 0;
  let doubles = 0;
  let repeats = 0;

  function teacherState(id) {
    if (!staff.has(id)) staff.set(id, { busy: new Set(), daily: new Array(days.length).fill(0), total: 0 });
    return staff.get(id);
  }

  function roomState(name) {
    if (!rooms.has(name)) rooms.set(name, new Set());
    return rooms.get(name);
  }

  function subjectState(state, code) {
    if (!state.bySubject.has(code)) state.bySubject.set(code, { days: new Set(), periods: new Map() });
    return state.bySubject.get(code);
  }

  function book(slot, day, period, state, subject) {
    const time = day * teaching.length + period;
    state.busy.set(time, slot);
    state.remaining[day]--;
    slots.push(slot);
    if (slot.isFree) return;
    subject.days.add(day);
    const uses = subject.periods.get(period) || 0;
    subject.periods.set(period, uses + 1);
    if (uses) repeats++;
    if (slot.teacherId) {
      const teacher = teacherState(slot.teacherId);
      teacher.busy.add(time);
      teacher.daily[day]++;
      teacher.total++;
    }
    const room = useNamedRooms ? roomBookingKey(slot.room) : "";
    if (room) roomState(room).add(time);
  }

  for (const slot of lockedSlots) {
    const day = days.indexOf(slot.day);
    const period = teaching.findIndex((p) => p.id === slot.periodId);
    const state = classStates.get(cohortKey(slot));
    book(slot, day, period, state, subjectState(state, slot.subjectCode));
  }

  // Count disjoint free pairs in bell order. One single can consume at most
  // one such block, so only inspect individual cells when all blocks matter.
  function protectedPairTimes(state, bell) {
    const protectedTimes = new Set();
    if (!state.pendingDoubles) return protectedTimes;
    function countPairs(day, exclude = -1) {
      const offset = day * teaching.length;
      let count = 0;
      let last = -1;
      for (const [first, second] of bell.byDay[day].pairs) {
        if (first === last || first === exclude || second === exclude ||
            state.busy.has(offset + first) || state.busy.has(offset + second)) continue;
        count++;
        last = second;
      }
      return count;
    }
    const counts = days.map((_, day) => countPairs(day));
    if (counts.reduce((sum, n) => sum + n, 0) > state.pendingDoubles) return protectedTimes;
    counts.forEach((count, day) => {
      if (!count) return;
      for (const index of bell.byDay[day].indices) {
        if (countPairs(day, index) < count) protectedTimes.add(day * teaching.length + index);
      }
    });
    return protectedTimes;
  }

  function busyAt(bookings, day, period) {
    return !!bookings && overlaps[period].some((other) => bookings.has(day * teaching.length + other));
  }

  function place(demand, width, teacherOptions) {
    const { cohort, item } = demand;
    const classState = classStates.get(cohortKey(cohort));
    const bell = bells.get(cohort.grade);
    const protectedTimes = width === 1 ? protectedPairTimes(classState, bell) : null;
    const subject = subjectState(classState, item.code);
    const roomKey = demand.room;
    const room = roomKey ? roomState(roomKey) : null;
    let best = null;
    for (const teacher of teacherOptions) {
      const workload = teacher ? teacherState(teacher.id) : null;
      if (workload && workload.total + width > MAX_TEACHER_WEEKLY_LESSONS) continue;
      for (let day = 0; day < days.length; day++) {
        if (subject.days.has(day)) continue;
        if (workload && workload.daily[day] + width > MAX_TEACHER_DAILY_LESSONS) continue;
        const { indices, morning, pairs } = bell.byDay[day];
        const starts = width === 2 ? pairs.keys() : demand.math ? morning : indices;
        for (const period of starts) {
          const time = day * teaching.length + period;
          if (classState.busy.has(time) || busyAt(room, day, period) || busyAt(workload?.busy, day, period)) continue;
          const second = width === 2 ? pairs.get(period) : null;
          const secondTime = day * teaching.length + second;
          if (width === 2 && (classState.busy.has(secondTime) || busyAt(room, day, second) || busyAt(workload?.busy, day, second))) continue;
          const uses = (subject.periods.get(period) || 0) + (subject.periods.get(second) || 0);
          const score = Math.random() * 3 - uses * 8 + classState.remaining[day] * 1.2 -
            (workload?.daily[day] || 0) * 1.5 - (workload?.total || 0) * 0.15;
          const consumesPair = protectedTimes?.has(time) || false;
          if (!best || Number(consumesPair) < Number(best.consumesPair) ||
              (consumesPair === best.consumesPair && score > best.score)) {
            best = { day, period, second, teacher, score, consumesPair };
          }
        }
      }
    }
    if (!best) return false;
    for (const index of width === 2 ? [best.period, best.second] : [best.period]) {
      const slot = {
        ...cohort, day: days[best.day], periodId: teaching[index].id,
        subjectCode: item.code, subjectName: demand.name,
        teacherId: best.teacher?.id || "", teacherName: best.teacher?.fullName || best.teacher?.name || "",
        room: item.room, isDouble: width === 2,
      };
      book(slot, best.day, index, classState, subject);
      if (!best.teacher && width === 1 && demand.candidates.length) {
        unstaffedSingles.push({ slot, demand, day: best.day });
      }
    }
    filled += width;
    if (best.teacher) staffed += width;
    if (width === 2) doubles++;
    return true;
  }

  const pending = [];
  const ordered = demands.map((demand) => ({ ...demand, score: demand.priority + Math.random() * 14 }))
    .sort((a, b) => b.score - a.score);
  for (const demand of ordered) {
    const { item, candidates, doubleBlocks } = demand;
    let singles = item.count;
    for (let i = 0; i < doubleBlocks; i++) {
      if (place(demand, 2, candidates) || place(demand, 2, [null])) singles -= 2;
      classStates.get(cohortKey(demand.cohort)).pendingDoubles--;
    }
    for (let i = 0; i < singles; i++) {
      if (!place(demand, 1, candidates)) {
        if (demand.math) place(demand, 1, [null]);
        else pending.push(demand);
      }
    }
  }
  for (const demand of pending) place(demand, 1, [null]);

  // A subject placed late in a full week can still get its teacher by trading
  // times with another single in the same class on the same day.
  const locked = new Set(lockedSlots);
  const indexById = new Map(teaching.map((p, index) => [p.id, index]));
  for (const { slot, demand, day } of unstaffedSingles) {
    if (demand.room) continue;
    const state = classStates.get(cohortKey(slot));
    const from = indexById.get(slot.periodId);
    const offset = day * teaching.length;
    const { indices, morning } = bells.get(slot.grade).byDay[day];
    for (const teacher of demand.candidates) {
      const staff = teacherState(teacher.id);
      if (staff.total >= MAX_TEACHER_WEEKLY_LESSONS || staff.daily[day] >= MAX_TEACHER_DAILY_LESSONS) continue;
      const to = (demand.math ? morning : indices).find((index) => {
        if (busyAt(staff.busy, day, index)) return false;
        const other = state.busy.get(offset + index);
        if (!other || other === slot) return true;
        if (locked.has(other) || other.isDouble || (useNamedRooms && roomBookingKey(other.room))) return false;
        if (isMathematics(other.subjectCode, other.subjectName) && !morning.includes(from)) return false;
        return !other.teacherId || !busyAt(teacherState(other.teacherId).busy, day, from);
      });
      if (to === undefined) continue;
      const other = state.busy.get(offset + to);
      if (to !== from) {
        state.busy.delete(offset + from);
        if (other) {
          if (other.teacherId) {
            const occupied = teacherState(other.teacherId).busy;
            occupied.delete(offset + to);
            occupied.add(offset + from);
          }
          other.periodId = teaching[from].id;
          state.busy.set(offset + from, other);
        }
        slot.periodId = teaching[to].id;
        state.busy.set(offset + to, slot);
      }
      slot.teacherId = teacher.id;
      slot.teacherName = teacher.fullName || teacher.name || "";
      staff.busy.add(offset + to);
      staff.daily[day]++;
      staff.total++;
      staffed++;
      break;
    }
  }
  if (unstaffedSingles.length) {
    const seen = new Set();
    repeats = 0;
    for (const slot of slots) {
      if (slot.isFree) continue;
      const key = JSON.stringify([slot.grade, slot.stream, slot.subjectCode, slot.periodId]);
      if (seen.has(key)) repeats++;
      seen.add(key);
    }
  }

  if (fillStudy) {
    for (const cohort of cohorts) {
      const state = classStates.get(cohortKey(cohort));
      for (const [dayIndex, day] of days.entries()) {
        for (const index of bells.get(cohort.grade).byDay[dayIndex].indices) {
          const period = teaching[index];
          if (state.busy.has(dayIndex * teaching.length + index)) continue;
          slots.push({
            ...cohort, day, periodId: period.id, subjectCode: "STUDY",
            subjectName: "Private Study", teacherId: "", teacherName: "", room: "",
          });
        }
      }
    }
  }
  return { slots, filled, staffed, doubles, repeats };
}

export function createTimetableDraft({
  cohorts, instructionalPeriods, periods = instructionalPeriods, days = DAYS,
  subjects = [], teachers = [], plan, levelPlans = [], cohortPlans = [], lockedSlots = [], useNamedRooms = true, attempts = 48,
  fillStudy = false,
}) {
  if (!cohorts?.length) throw new Error("Add at least one class in Academics.");
  if (!days.length || days.some((day) => !DAYS.includes(day)) || new Set(days).size !== days.length) {
    throw new Error("Choose distinct school weekdays.");
  }
  if (!Number.isSafeInteger(attempts) || attempts < 1) throw new Error("Choose a positive number of scheduling attempts.");
  const bellById = new Map((periods || []).map((p) => [p.id, p]));
  const selected = (instructionalPeriods || []).map((p) => bellById.get(p.id));
  if (selected.some((p) => !p)) throw new Error("A selected teaching period is missing from the bell schedule.");
  const teaching = selected.filter((p) => !isBreakPeriod(p))
    .sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
  if (!teaching.length) throw new Error("Add at least one teaching period in Period Configuration.");
  validateBellSchedule(periods);
  const indexById = new Map(teaching.map(({ id }, index) => [id, index]));
  const bells = new Map();
  for (const grade of new Set(cohorts.map(({ grade }) => grade))) {
    const bell = periodsForGrade(periods, grade);
    const ids = new Set(bell.map(({ id }) => id).filter((id) => indexById.has(id)));
    const cutoff = morningEnd(bell);
    const byDay = days.map((day) => {
      const indices = teaching.flatMap((p, i) => ids.has(p.id) && (!p.weekday || p.weekday === day) ? [i] : []);
      const pairs = new Map(indices.flatMap((i, pos) => {
        const next = indices[pos + 1];
        return areAdjacentTeachingPeriods(teaching[i], teaching[next]) ? [[i, next]] : [];
      }));
      return { indices, pairs, morning: indices.filter((i) => isMorningPeriod(teaching[i], cutoff)) };
    });
    const capacity = byDay.reduce((sum, { indices }) => sum + indices.length, 0);
    if (!capacity) throw new Error(`Add a teaching period for ${grade} in Period Configuration.`);
    bells.set(grade, { ids, cutoff, byDay, capacity, canDouble: byDay.some(({ pairs }) => pairs.size) });
  }
  const overlapIndices = teaching.map((period) =>
    teaching.flatMap((other, index) => periodsOverlap(period, other) ? [index] : []));
  const activeIds = new Set([...bells.values()].flatMap(({ ids }) => [...ids]));
  const byEndTime = teaching.filter(({ id }) => activeIds.has(id))
    .sort((a, b) => timeToMinutes(a.endTime) - timeToMinutes(b.endTime));
  // Count how often a single room can be booked across the combined bells.
  let roomCapacity = 0;
  for (const day of days) {
    let end = 0;
    for (const period of byEndTime) {
      if ((period.weekday && period.weekday !== day) || timeToMinutes(period.startTime) < end) continue;
      end = timeToMinutes(period.endTime);
      roomCapacity++;
    }
  }
  let lessonPlan = plan;
  const explicitLevels = new Set(levelPlans.map(({ stage }) => stage));
  if (!lessonPlan) {
    const suggested = suggestedTimetablePlans(subjects, cohorts);
    levelPlans = [...levelPlans, ...suggested.levelPlans.filter(({ stage }) => !explicitLevels.has(stage))];
    lessonPlan = suggested.plan;
  }
  const byCode = new Map(subjects.map((subject) => [subject.code, subject]));
  function normalizePlan(entries) {
    if (new Set(entries.map(({ code }) => code)).size !== entries.length) {
      throw new Error("Enter each subject once in the weekly lesson plan.");
    }
    return entries.map((rule) => {
      const subject = byCode.get(rule.code);
      const count = typeof rule.count === "number" || (typeof rule.count === "string" && rule.count.trim())
        ? Number(rule.count) : NaN;
      const double = rule.double === true && count >= 2;
      if (!subject || !Number.isInteger(count) || count < 0 || count > days.length * (double ? 2 : 1)) {
        throw new Error(`Check the weekly lesson count for ${subject?.name || rule.code}.`);
      }
      if (double && (!isDoubleEligibleSubject(rule.code, subject.name) || isMathematics(rule.code, subject.name))) {
        throw new Error(`${subject.name} is set up for single periods only.`);
      }
      return { code: rule.code, count, double, room: String(rule.room || "").trim() };
    });
  }
  const rules = normalizePlan(lessonPlan);
  const allowedCohorts = new Set(cohorts.map(cohortKey));
  if (allowedCohorts.size !== cohorts.length) throw new Error("Each class or stream must appear once.");
  const levels = levelPlans.map(({ stage, plan: entries }) => {
    if (!Object.hasOwn(CURRICULUM_STAGES, stage)) throw new Error("Choose a curriculum level.");
    return { stage, plan: normalizePlan(entries) };
  });
  const rulesByLevel = new Map(levels.map(({ stage, plan }) => [stage, plan]));
  if (rulesByLevel.size !== levels.length) throw new Error("Enter one weekly plan per curriculum level.");
  const applies = (item, grade) => !byCode.has(item.code) || timetableSubjectAppliesToGrade(byCode.get(item.code), grade);
  const overrides = cohortPlans.filter((item) => allowedCohorts.has(cohortKey(item)))
    .map(({ grade, stream = "", plan: entries }) => ({
      grade, stream, plan: normalizePlan(entries.filter((item) => applies(item, grade))),
    }));
  const rulesByCohort = new Map(overrides.map((item) => [cohortKey(item), item.plan]));
  const periodById = new Map(teaching.map((p) => [p.id, p]));
  if (periodById.size !== teaching.length || teaching.some((p) => !p.id)) {
    throw new Error("Each teaching period needs its own identifier.");
  }
  lockedSlots = lockedSlots.filter((slot) =>
    allowedCohorts.has(cohortKey(slot)) && days.includes(slot.day) && bells.get(slot.grade).ids.has(slot.periodId));
  const booked = new Map();
  validateTeacherLoads(lockedSlots);
  for (const slot of lockedSlots) {
    checkLessonPeriod(slot, periodById.get(slot.periodId), bells.get(slot.grade).cutoff);
    const room = useNamedRooms && roomBookingKey(slot.room);
    for (const [resource, id] of [["class", cohortKey(slot)], ["teacher", slot.teacherId], ["room", room]]) {
      if (!id) continue;
      const key = JSON.stringify([resource, id, slot.day]);
      const index = indexById.get(slot.periodId);
      const prior = booked.get(key) || new Set();
      if (overlapIndices[index].some((other) => prior.has(other))) {
        throw new Error(`Two reserved periods book the same ${resource} on ${slot.day}.`);
      }
      prior.add(index);
      booked.set(key, prior);
    }
  }
  const demands = [];
  const teacherPressure = new Map();
  const roomPressure = new Map();
  for (const cohort of cohorts) {
    const key = cohortKey(cohort);
    const stage = stageForGrade(cohort.grade);
    const classPlan = rulesByCohort.get(key) || rulesByLevel.get(stage) || rules;
    const { capacity, canDouble } = bells.get(cohort.grade);
    const reservations = lockedSlots.filter((slot) => cohortKey(slot) === key);
    const reserved = reservations.length;
    const available = Math.max(0, capacity - reserved);
    const savedPpi = reservations.filter((slot) => slot.isActivity && slot.subjectCode === "PPI").length;
    const effectiveRules = classPlan.filter((item) => applies(item, cohort.grade))
      .map((item) => item.code === "PPI" && savedPpi
        ? { ...item, count: Math.max(0, item.count - savedPpi) } : item);
    const expected = effectiveRules.reduce((sum, item) => sum + item.count, 0);
    if (expected > available) {
      const label = [cohort.grade, cohort.stream].filter(Boolean).join(" ");
      throw new Error(`${label} has ${expected} lessons planned for ${available} available periods. Check the subject counts against your school’s weekly plan.`);
    }
    for (const item of effectiveRules.filter(({ count }) => count)) {
      const name = timetableSubjectName(byCode.get(item.code));
      if (item.double && !canDouble && (plan || explicitLevels.has(stage) || rulesByCohort.has(key) || item.count > days.length)) {
        throw new Error(`${name} needs two consecutive teaching periods with no gap or break in ${cohort.grade}.`);
      }
      const candidates = teacherCandidates(teachers, cohort, item.code);
      const room = useNamedRooms ? roomBookingKey(item.room) : "";
      for (const { id } of candidates) {
        teacherPressure.set(id, (teacherPressure.get(id) || 0) + item.count / candidates.length);
      }
      if (room) roomPressure.set(room, (roomPressure.get(room) || 0) + item.count);
      demands.push({
        cohort, item, candidates, room, name, math: isMathematics(item.code, name),
        doubleBlocks: doubleBlocksFor({ ...item, double: canDouble && item.double && item.count >= 2 }, days.length),
      });
    }
  }
  for (const demand of demands) {
    const pressure = Math.max(0, ...demand.candidates.map(({ id }) => teacherPressure.get(id)));
    demand.priority = Number(demand.math) * 200 + Number(demand.item.double) * 36 + demand.item.count * 13 +
      Math.min(25, pressure) + Math.min(25, roomPressure.get(demand.room) || 0) +
      (demand.candidates.length ? 12 / demand.candidates.length : 0);
  }

  const target = demands.reduce((sum, { item }) => sum + item.count, 0);
  let best = null;
  const requestedDoubles = demands.reduce((sum, { doubleBlocks }) => sum + doubleBlocks, 0);
  for (let i = 0; i < attempts; i++) {
    const draft = createAttempt({ cohorts, teaching, days, bells, overlaps: overlapIndices, demands, lockedSlots, fillStudy, useNamedRooms });
    const improvement = best && (draft.filled - best.filled || draft.doubles - best.doubles ||
      draft.staffed - best.staffed || best.repeats - draft.repeats);
    if (!best || improvement > 0) best = draft;
    if (draft.filled === target && draft.staffed === target && draft.doubles === requestedDoubles && draft.repeats === 0) break;
  }

  const actual = new Map();
  for (const slot of best.slots) {
    const key = JSON.stringify([cohortKey(slot), slot.subjectCode]);
    if (!actual.has(key)) actual.set(key, []);
    if (!slot.isFree && !slot.isActivity) actual.get(key).push(slot);
  }
  const issues = demands.flatMap(({ cohort, item, candidates, name, room, math, doubleBlocks }) => {
    const lessons = actual.get(JSON.stringify([cohortKey(cohort), item.code])) || [];
    const unscheduled = Math.max(0, item.count - lessons.length);
    const unassigned = lessons.filter((slot) => !slot.teacherId).length;
    const missingDouble = lessons.filter((slot) => slot.isDouble).length < doubleBlocks * 2;
    if (!unscheduled && !unassigned && !missingDouble) return [];
    const roomOverCapacity = room && roomPressure.get(room) > roomCapacity ? item.room : "";
    return [{ ...cohort, subject: name, unscheduled, unassigned, morningOnly: math, missingDouble, roomOverCapacity, hasTeacher: candidates.length > 0 }];
  });
  const keptFreePeriods = lockedSlots.filter((slot) => slot.isFree).length;
  return {
    slots: best.slots, issues, target, plan: rules, levelPlans: levels, cohortPlans: overrides,
    planLevels: [...new Set(cohorts.map(({ grade }) => stageForGrade(grade)))],
    staffed: best.staffed, scheduled: best.filled,
    doubles: best.doubles, keptFreePeriods, keptActivities: lockedSlots.length - keptFreePeriods,
  };
}
