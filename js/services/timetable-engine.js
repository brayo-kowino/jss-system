import {
  DAYS, MAX_TEACHER_DAILY_LESSONS, MAX_TEACHER_WEEKLY_LESSONS,
  areAdjacentTeachingPeriods, isBreakPeriod, isDoubleEligibleSubject, isMathematics, isMorningPeriod, morningEnd,
  checkLessonPeriod, roomBookingKey, timeToMinutes, validateBellSchedule, validateTeacherLoads, weeklyTeachingCapacity,
} from "./timetable-rules.js";

const DEFAULT_WEEKLY = {
  ENG: 5, KIS: 4, KSL: 4, SCI: 5, AGR: 4, PTS: 4,
  SST: 4, CRE: 4, IRE: 4, HRE: 4, RE: 4, CRA: 5, PPI: 1,
};
const UPPER_PRIMARY_WEEKLY = {
  ENG: 5, KIS: 4, KSL: 4, RE: 3, CRE: 3, IRE: 3, HRE: 3,
  SCT: 4, AGR: 4, SST: 3, CRA: 6, PPI: 1,
};

const AREA_CODES = new Map([
  ["english", "ENG"], ["integrated science", "SCI"], ["creative arts and sports", "CRA"],
  ["kiswahili", "KIS"], ["kenya sign language", "KSL"], ["religious education", "RE"],
  ["christian religious education", "CRE"], ["islamic religious education", "IRE"], ["hindu religious education", "HRE"],
  ["social studies", "SST"], ["pre technical studies", "PTS"], ["agriculture and nutrition", "AGR"],
  ["science and technology", "SCT"], ["creative arts", "CRA"],
]);

export function isUpperPrimary(grade) {
  return /^(?:grade\s*)?[456]$/i.test(String(grade || "").trim());
}

export function defaultTimetablePlan(subjects, grade) {
  const upperPrimary = isUpperPrimary(grade);
  const weekly = upperPrimary ? UPPER_PRIMARY_WEEKLY : DEFAULT_WEEKLY;
  const codes = subjects.map(({ code, name }) => {
    const key = code.trim().toUpperCase();
    const area = (name || "").toLowerCase().replace(/&/g, "and").replace(/[-_]/g, " ").trim();
    return AREA_CODES.get(area) || key;
  });
  const alternatives = [["KIS", "KSL"], ["RE", "CRE", "IRE", "HRE"]]
    .filter((group) => codes.filter((code) => group.includes(code)).length > 1).flat();
  return subjects.map(({ code, name }, index) => {
    const key = codes[index];
    const count = isMathematics(code, name) ? 5 : (Object.hasOwn(weekly, key) ? weekly[key] : 0);
    const double = upperPrimary ? key === "CRA" : key === "SCI";
    return { code, count: alternatives.includes(key) ? 0 : count, double: double && isDoubleEligibleSubject(code, name), room: "" };
  });
}

export function suggestedTimetablePlans(subjects, cohorts) {
  const primary = cohorts.filter(({ grade }) => isUpperPrimary(grade));
  const allPrimary = primary.length === cohorts.length;
  return {
    plan: defaultTimetablePlan(subjects, allPrimary ? primary[0]?.grade : undefined),
    cohortPlans: allPrimary ? [] : primary.map(({ grade, stream = "" }) => ({
      grade, stream, plan: defaultTimetablePlan(subjects, grade),
    })),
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

function createAttempt({ cohorts, teaching, days, pairs, demands, lockedSlots, fillStudy, useNamedRooms, morningPeriods }) {
  const dailyCapacity = days.map((day) => weeklyTeachingCapacity(teaching, [day]));
  const classStates = new Map(cohorts.map((cohort) => [cohortKey(cohort), {
    busy: new Map(), remaining: [...dailyCapacity], bySubject: new Map(), pendingDoubles: 0,
  }]));
  for (const { cohort, item } of demands) {
    if (item.double) classStates.get(cohortKey(cohort)).pendingDoubles++;
  }
  const staff = new Map();
  const rooms = new Map();
  const slots = [];
  const unstaffedSingles = [];
  const singlePeriods = teaching.map((_, index) => index);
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
  function protectedPairTimes(state) {
    const protectedTimes = new Set();
    if (!state.pendingDoubles) return protectedTimes;
    function countPairs(day, exclude = -1) {
      const offset = day * teaching.length;
      let count = 0;
      let last = -1;
      for (const [first, second] of pairs[day]) {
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
      for (const index of singlePeriods) {
        if (countPairs(day, index) < count) protectedTimes.add(day * teaching.length + index);
      }
    });
    return protectedTimes;
  }

  function place(demand, width, teacherOptions) {
    const { cohort, item } = demand;
    const classState = classStates.get(cohortKey(cohort));
    const protectedTimes = width === 1 ? protectedPairTimes(classState) : null;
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
        const starts = width === 2 ? pairs[day].keys() : demand.math ? morningPeriods : singlePeriods;
        for (const period of starts) {
          if (teaching[period].weekday && teaching[period].weekday !== days[day]) continue;
          const time = day * teaching.length + period;
          if (classState.busy.has(time) || room?.has(time) || workload?.busy.has(time)) continue;
          const second = width === 2 ? pairs[day].get(period) : null;
          const secondTime = day * teaching.length + second;
          if (width === 2 && (classState.busy.has(secondTime) || room?.has(secondTime) || workload?.busy.has(secondTime))) continue;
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
    const { item, candidates } = demand;
    let singles = item.count;
    if (item.double) {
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
    for (const teacher of demand.candidates) {
      const staff = teacherState(teacher.id);
      if (staff.total >= MAX_TEACHER_WEEKLY_LESSONS || staff.daily[day] >= MAX_TEACHER_DAILY_LESSONS) continue;
      const to = (demand.math ? morningPeriods : singlePeriods).find((index) => {
        if (teaching[index].weekday && teaching[index].weekday !== days[day]) return false;
        if (staff.busy.has(offset + index)) return false;
        const other = state.busy.get(offset + index);
        if (!other || other === slot) return true;
        if (locked.has(other) || other.isDouble || (useNamedRooms && roomBookingKey(other.room))) return false;
        if (isMathematics(other.subjectCode, other.subjectName) && !morningPeriods.includes(from)) return false;
        return !other.teacherId || !teacherState(other.teacherId).busy.has(offset + from);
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
        teaching.forEach((period, index) => {
          if (period.weekday && period.weekday !== day) return;
          if (state.busy.has(dayIndex * teaching.length + index)) return;
          slots.push({
            ...cohort, day, periodId: period.id, subjectCode: "STUDY",
            subjectName: "Private Study", teacherId: "", teacherName: "", room: "",
          });
        });
      }
    }
  }
  return { slots, filled, staffed, doubles, repeats };
}

export function createTimetableDraft({
  cohorts, instructionalPeriods, periods = instructionalPeriods, days = DAYS,
  subjects = [], teachers = [], plan, cohortPlans = [], lockedSlots = [], useNamedRooms = true, attempts = 48,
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
  const capacity = weeklyTeachingCapacity(teaching, days);
  const cutoff = morningEnd(periods);
  const morningPeriods = teaching.flatMap((p, i) => isMorningPeriod(p, cutoff) ? [i] : []);
  let lessonPlan = plan;
  if (!lessonPlan) {
    const suggested = suggestedTimetablePlans(subjects, cohorts);
    const configured = new Set(cohortPlans.map(cohortKey));
    cohortPlans = [...cohortPlans, ...suggested.cohortPlans.filter((item) => !configured.has(cohortKey(item)))];
    lessonPlan = suggested.plan;
  }
  const pairs = days.map((day) => {
    const indices = teaching.flatMap((p, i) => !p.weekday || p.weekday === day ? [i] : []);
    return new Map(indices.flatMap((i, pos) => {
      const next = indices[pos + 1];
      return areAdjacentTeachingPeriods(teaching[i], teaching[next]) ? [[i, next]] : [];
    }));
  });
  const canDouble = pairs.some((dayPairs) => dayPairs.size);
  const byCode = new Map(subjects.map((subject) => [subject.code, subject]));
  function normalizePlan(entries, explicit) {
    if (new Set(entries.map(({ code }) => code)).size !== entries.length) {
      throw new Error("Enter each subject once in the weekly lesson plan.");
    }
    return entries.map((rule) => {
      const subject = byCode.get(rule.code);
      const count = typeof rule.count === "number" || (typeof rule.count === "string" && rule.count.trim())
        ? Number(rule.count) : NaN;
      const double = rule.double === true && count >= 2;
      if (!subject || !Number.isInteger(count) || count < 0 || count > days.length + Number(double)) {
        throw new Error(`Check the weekly lesson count for ${subject?.name || rule.code}.`);
      }
      if (double && (!isDoubleEligibleSubject(rule.code, subject.name) || isMathematics(rule.code, subject.name))) {
        throw new Error(`${subject.name} is set up for single periods only.`);
      }
      if (double && !canDouble && (explicit || count > days.length)) {
        throw new Error(`${subject.name} needs two consecutive teaching periods with no gap or break.`);
      }
      return { code: rule.code, count, double: double && canDouble, room: String(rule.room || "").trim() };
    });
  }
  const rules = normalizePlan(lessonPlan, !!plan);
  const allowedCohorts = new Set(cohorts.map(cohortKey));
  if (allowedCohorts.size !== cohorts.length) throw new Error("Each class or stream must appear once.");
  const overrides = cohortPlans.filter((item) => allowedCohorts.has(cohortKey(item)))
    .map(({ grade, stream = "", plan: entries }) => ({ grade, stream, plan: normalizePlan(entries, true) }));
  const rulesByCohort = new Map(overrides.map((item) => [cohortKey(item), item.plan]));
  const periodById = new Map(teaching.map((p) => [p.id, p]));
  if (periodById.size !== teaching.length || teaching.some((p) => !p.id)) {
    throw new Error("Each teaching period needs its own identifier.");
  }
  lockedSlots = lockedSlots.filter((slot) =>
    allowedCohorts.has(cohortKey(slot)) && days.includes(slot.day) && periodById.has(slot.periodId));
  const booked = new Set();
  validateTeacherLoads(lockedSlots);
  for (const slot of lockedSlots) {
    checkLessonPeriod(slot, periodById.get(slot.periodId), cutoff);
    const room = useNamedRooms && roomBookingKey(slot.room);
    for (const [resource, id] of [["class", cohortKey(slot)], ["teacher", slot.teacherId], ["room", room]]) {
      if (!id) continue;
      const key = JSON.stringify([resource, id, slot.day, slot.periodId]);
      if (booked.has(key)) throw new Error(`Two reserved periods book the same ${resource} on ${slot.day}.`);
      booked.add(key);
    }
  }
  const demands = [];
  const teacherPressure = new Map();
  const roomPressure = new Map();
  for (const cohort of cohorts) {
    const key = cohortKey(cohort);
    const reservations = lockedSlots.filter((slot) => cohortKey(slot) === key);
    const reserved = reservations.length;
    const available = Math.max(0, capacity - reserved);
    const savedPpi = reservations.filter((slot) => slot.isActivity && slot.subjectCode === "PPI").length;
    const effectiveRules = (rulesByCohort.get(key) || rules).map((item) => item.code === "PPI" && savedPpi
      ? { ...item, count: Math.max(0, item.count - savedPpi) } : item);
    const expected = effectiveRules.reduce((sum, item) => sum + item.count, 0);
    if (expected > available) {
      const label = [cohort.grade, cohort.stream].filter(Boolean).join(" ");
      throw new Error(`${label} has ${expected} lessons planned for ${available} available periods. Check the subject counts against your school’s weekly plan.`);
    }
    for (const item of effectiveRules.filter(({ count }) => count)) {
      const candidates = teacherCandidates(teachers, cohort, item.code);
      const room = useNamedRooms ? roomBookingKey(item.room) : "";
      for (const { id } of candidates) {
        teacherPressure.set(id, (teacherPressure.get(id) || 0) + item.count / candidates.length);
      }
      if (room) roomPressure.set(room, (roomPressure.get(room) || 0) + item.count);
      const name = byCode.get(item.code).name || item.code;
      demands.push({ cohort, item, candidates, room, name, math: isMathematics(item.code, name) });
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
  const requestedDoubles = demands.filter(({ item }) => item.double).length;
  for (let i = 0; i < attempts; i++) {
    const draft = createAttempt({ cohorts, teaching, days, pairs, demands, lockedSlots, fillStudy, useNamedRooms, morningPeriods });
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
  const issues = demands.flatMap(({ cohort, item, candidates, name, room, math }) => {
    const lessons = actual.get(JSON.stringify([cohortKey(cohort), item.code])) || [];
    const unscheduled = Math.max(0, item.count - lessons.length);
    const unassigned = lessons.filter((slot) => !slot.teacherId).length;
    const missingDouble = item.double && !lessons.some((slot) => slot.isDouble);
    if (!unscheduled && !unassigned && !missingDouble) return [];
    const roomOverCapacity = room && roomPressure.get(room) > capacity ? item.room : "";
    return [{ ...cohort, subject: name, unscheduled, unassigned, morningOnly: math, missingDouble, roomOverCapacity, hasTeacher: candidates.length > 0 }];
  });
  const keptFreePeriods = lockedSlots.filter((slot) => slot.isFree).length;
  return {
    slots: best.slots, issues, target, plan: rules, cohortPlans: overrides, staffed: best.staffed, scheduled: best.filled,
    doubles: best.doubles, keptFreePeriods, keptActivities: lockedSlots.length - keptFreePeriods,
  };
}
