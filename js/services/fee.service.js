// Fee Management.
//
// fees/{schoolId__grade_academicYear_term}: { schoolId, grade, academicYear,
//   term, amount, updatedAt } - one fee structure per grade per term;
//   deterministic ID doubles as an upsert key.
// fee_payments/{autoId}: { schoolId, studentId, studentName, grade, stream,
//   academicYear, term, amount, method, reference, date, recordedBy, createdAt }
import {
  and,
  or,
  collection,
  doc,
  setDoc,
  getDoc,
  getDocsFromServer,
  getAggregateFromServer,
  runTransaction,
  sum,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
} from "./firestore.js";
import { db } from "../firebase-config.js";
import { slugify } from "./academic.service.js";
import { logAction } from "./audit.service.js";
import { canReadReceipts } from "./school-permissions.js";
import { getCurrentProfile, getCurrentSchoolId } from "./auth.service.js";
import { scopedId } from "../utils.js";
import { listStudents } from "./student.service.js";
import { loadGraduationRecord } from "./alumni.service.js";
import { buildGraduateFeeHistory } from "./graduate-fees.js";
import { listResultsForStudent } from "./grading.service.js";
import { confirmedRows, confirmedRead, currentRows, readIdentity, releaseReads } from "./navigation-reads.js";
import { cachedWithFallback, invalidatePrefix } from "./query-cache.js";
import { DEFAULT_SETTINGS } from "./settings.service.js";

export const PAYMENT_METHODS = ["Cash", "M-Pesa", "Bank Transfer", "Cheque"];

function structureId(schoolId, grade, academicYear, term) {
  return scopedId(schoolId, slugify(grade), slugify(academicYear), slugify(term));
}

// student_fee_status/{schoolId__studentId_academicYear_term}: { schoolId,
//   studentId, grade, academicYear, term, expected, paid, balance,
//   updatedAt } - one summary doc per student per term, kept in sync from
//   recordPayment() (single student) and saveFeeStructures() (bulk-resynced
//   for every student in the affected grade). Retains recorded charges for
//   graduate profiles and saves per-student reads on the dashboard.
function feeStatusId(schoolId, studentId, academicYear, term) {
  return scopedId(schoolId, studentId, slugify(academicYear), slugify(term));
}

function resetBalances() {
  releaseReads("fee-status");
  invalidatePrefix("fees:active-balances-count:");
}

function resetPayments() {
  releaseReads("receipts");
  invalidatePrefix("fees:term-total:");
  invalidatePrefix("fees:monthly-total:");
  resetBalances();
}

export async function listFeeStructures(forceRefresh = false) {
  const ref = query(collection(db, "fees"), where("schoolId", "==", getCurrentSchoolId()));
  const rows = await confirmedRows("structures", [], ref, { refresh: forceRefresh });
  return rows.sort((a, b) => (a.academicYear + a.term + a.grade).localeCompare(b.academicYear + b.term + b.grade));
}

export async function saveFeeStructures(userId, entries) {
  const schoolId = getCurrentSchoolId();
  const owner = readIdentity();
  const ids = new Set();
  const rows = entries.map(({ grade, academicYear, term, amount, previousAmount = null }) => {
    if (!grade || !academicYear || !term) throw new Error("Select the grades, academic year and terms.");
    if (amount == null || String(amount).trim() === "" || !Number.isFinite(Number(amount)) || Number(amount) < 0) {
      throw new Error("Enter a valid fee amount.");
    }
    const id = structureId(schoolId, grade, academicYear, term);
    if (ids.has(id)) throw new Error("A grade and term can only appear once in a fee change.");
    ids.add(id);
    return { id, previousAmount, grade, academicYear, term, amount: Number(amount) };
  });
  if (!rows.length) throw new Error("Choose at least one grade and term.");
  const refs = rows.map(({ id }) => doc(db, "fees", id));
  const updated = await runTransaction(db, async (transaction) => {
    const snapshots = await Promise.all(refs.map((ref) => transaction.get(ref)));
    if (readIdentity() !== owner) throw new Error("Account changed while saving fee structures.");
    const changed = [];
    rows.forEach(({ id, previousAmount, ...row }, index) => {
      const current = snapshots[index].data();
      if (current?.amount === row.amount) return;
      if ((current?.amount ?? null) !== previousAmount) {
        throw Object.assign(new Error(`The fee for ${row.grade}, ${row.term} ${row.academicYear} changed. Refresh Fee Structures and try again.`),
          { code: "fee-structure-conflict" });
      }
      transaction.set(refs[index], { ...row, schoolId, updatedAt: serverTimestamp() }, { merge: true });
      changed.push(id);
    });
    return changed;
  });
  releaseReads("structures");
  resetBalances();
  await Promise.all(updated.map((id) => logAction(userId, "set_fee_structure", "fees", id)));
  return { rows: rows.map(({ previousAmount, ...row }) => row), stalePeriods: await refreshFeeStructureBalances(rows, owner) };
}

export async function deleteFeeStructure(userId, id) {
  const owner = readIdentity();
  const ref = doc(db, "fees", id);
  const removed = await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists()) return null;
    const data = snapshot.data();
    if (data.schoolId !== getCurrentSchoolId()) throw new Error("School changed.");
    transaction.delete(ref);
    return data;
  });
  releaseReads("structures");
  resetBalances();
  await logAction(userId, "delete_fee_structure", "fees", id);
  return { stalePeriods: removed ? await refreshFeeStructureBalances([removed], owner) : [] };
}

// -------------------------------------------------------------- Payments --

export async function recordPayment(userId, { studentId, studentName, grade, stream, academicYear, term, amount, method, reference, date, pastCharge = false }) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) throw new Error("Enter a valid payment amount.");
  const schoolId = getCurrentSchoolId();
  const paymentRef = doc(collection(db, "fee_payments"));
  const isGraduate = await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(doc(db, "students", studentId));
    const student = snapshot.data();
    if (!student || student.schoolId !== schoolId) throw new Error("The learner record could not be found.");
    const graduated = student.status === "graduated";
    let placement = { studentName: student.fullName || studentName, grade, stream };
    if (graduated) {
      if (!pastCharge) throw new Error("Open the graduate’s Fees History and select a recorded past charge.");
      const learner = { ...student, id: studentId };
      const [graduation, reports, settings] = await Promise.all([
        loadGraduationRecord(learner, { fresh: true }), listResultsForStudent(studentId, { fresh: true }),
        transaction.get(doc(db, "schools", schoolId)).then(snap => snap.data() || {}),
      ]);
      const { rows } = await getGraduateFeeHistory(studentId, graduation, reports, settings.terms || [], { fresh: true });
      const charge = rows.find((row) => String(row.academicYear) === String(academicYear) &&
        row.term === term && !row.needsReview && row.balance > 0);
      if (!charge) throw new Error("This period has no confirmed past balance. Refresh Fees History and try again.");
      placement = { studentName: student.fullName, grade: charge.grade, stream: charge.stream ??
        (charge.grade === graduation.grade ? graduation.stream : "") };
    } else if (pastCharge) {
      throw new Error("The learner’s enrollment status changed. Reopen the profile before recording payment.");
    } else if (student.status !== "active" || student.grade !== grade || (student.stream || "") !== (stream || "")) {
      throw new Error("The learner's placement changed. Reload the class before recording payment.");
    }
    transaction.set(paymentRef, {
      schoolId, studentId, studentName: placement.studentName || "", grade: placement.grade || "", stream: placement.stream || "",
      academicYear, term, amount: n, method: method || "Cash", reference: reference || "",
      date: date || new Date().toISOString().slice(0, 10), recordedBy: userId, createdAt: serverTimestamp(),
    });
    return graduated;
  });
  resetPayments();
  await logAction(userId, "record_payment", "fee_payments", paymentRef.id);
  // Keep the balances summary current for this one student - the cheap,
  // common-case path (a single payment) vs. the grade-wide resync below.
  // A graduate's saved expected amount is historical. The ledger adds the
  // new receipt without recalculating the old charge from today's schedule.
  if (!isGraduate) {
    try {
      await syncStudentFeeStatus({ studentId, grade: grade || "", academicYear, term });
    } catch (syncErr) {
      console.warn("Derived fee status sync skipped:", syncErr);
    }
  }
  return paymentRef.id;
}

function assertReceipts() {
  if (!canReadReceipts(getCurrentProfile()?.role)) {
    throw Object.assign(new Error("You cannot access payment receipts."), { code: "permission-denied" });
  }
}

const newestFirst = (a, b) => (b.date || "").localeCompare(a.date || "");
async function serverRows(ref) {
  const owner = readIdentity();
  const snap = await getDocsFromServer(ref);
  if (owner !== readIdentity() || snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) {
    throw new Error("Could not confirm current records. Refresh and retry.");
  }
  return snap.docs.map(item => ({ ...item.data(), id: item.id }));
}

export async function listPaymentsForStudent(studentId, { fresh = false } = {}) {
  assertReceipts();
  const ref = query(collection(db, "fee_payments"), where("schoolId", "==", getCurrentSchoolId()), where("studentId", "==", studentId));
  const rows = fresh ? await serverRows(ref) : await confirmedRows("receipts", ["student", studentId], ref);
  return rows.sort(newestFirst);
}

export async function getGraduateFeeHistory(studentId, graduation, reports, terms, { fresh = false } = {}) {
  assertReceipts();
  const ref = query(collection(db, "student_fee_status"), where("schoolId", "==", getCurrentSchoolId()), where("studentId", "==", studentId));
  const [summaries, payments] = await Promise.all([
    fresh ? serverRows(ref) : confirmedRows("fee-status", ["graduate", studentId], ref),
    listPaymentsForStudent(studentId, { fresh }),
  ]);
  return buildGraduateFeeHistory({ graduation, reports, terms, payments, summaries });
}

function periodFilters(schoolId, academicYear, term) {
  return [where("schoolId", "==", schoolId), where("academicYear", "==", academicYear), where("term", "==", term)];
}

function totalsByStudent(payments) {
  const sums = new Map();
  for (const payment of payments) {
    sums.set(payment.studentId, (sums.get(payment.studentId) || 0) + (Number(payment.amount) || 0));
  }
  return sums;
}

function balanceOf(expected, paid) {
  return { expected, paid, balance: Math.max(expected - paid, 0) };
}

// Balances follow the learner. Receipt history follows the class on the
// payment. Partition that class by learner ID so each receipt belongs to
// exactly one query, including payments for pupils who have since left.
let rangeIndexAvailable = true;
async function ledgerPayments(students, { grade, stream, academicYear, term }, refresh) {
  assertReceipts();
  const owner = readIdentity();
  const filters = periodFilters(getCurrentSchoolId(), academicYear, term);
  const ids = [...new Set(students.map(s => s.id))].sort();
  const size = 20; // Leave room for the class branch in the expanded filters.
  async function readBatches(partition) {
    const batches = [];
    for (let i = 0; i < Math.max(ids.length, 1); i += size) {
      const batch = ids.slice(i, i + size);
      const lower = partition && i > 0 ? ids[i] : null;
      const upper = partition ? ids[i + size] ?? null : null;
      const classroom = and(where("grade", "==", grade), where("stream", "==", stream),
        ...(lower ? [where("studentId", ">=", lower)] : []),
        ...(upper ? [where("studentId", "<", upper)] : []));
      const learners = batch.length ? where("studentId", "in", batch) : null;
      const scope = !learners ? classroom : i && !partition ? learners : or(classroom, learners);
      const ref = query(collection(db, "fee_payments"), and(...filters, scope));
      const key = ["ledger", grade, stream, academicYear, term, i, batch, lower, upper];
      batches.push(confirmedRows("receipts", key, ref, { refresh }));
    }
    const payments = new Map();
    for (const row of (await Promise.all(batches)).flat()) payments.set(row.id, row);
    return [...payments.values()];
  }

  if (ids.length <= size || !rangeIndexAvailable) return readBatches(false);
  try {
    return await readBatches(true);
  } catch (error) {
    // During an index rollout the first query can cover the entire class.
    // Deduplicate overlapping payments and never mask an authorization error.
    if (error.code !== "failed-precondition" || !/index/i.test(error.message) || owner !== readIdentity()) throw error;
    rangeIndexAvailable = false;
    return readBatches(false);
  }
}

export async function getClassLedger(students, selection, { refresh = false } = {}) {
  const { grade, stream, academicYear, term } = selection;
  const schoolId = getCurrentSchoolId();
  if (!canReadReceipts(getCurrentProfile()?.role)) {
    const statuses = await listFeeStatusesForPeriod({ academicYear, term, grade }, { refresh });
    const byId = new Map(statuses.map(row => [row.studentId, row]));
    const rows = students.map(student => {
      const status = byId.get(student.id);
      if (!status) throw new Error("Some balances are unconfirmed. Ask the bursar to refresh fee summaries.");
      const { expected, paid, balance } = status;
      return { student, expected, paid, balance };
    });
    return { rows, payments: [] };
  }
  const [structures, payments] = await Promise.all([
    listFeeStructures(refresh), ledgerPayments(students, selection, refresh),
  ]);
  const id = structureId(schoolId, grade, academicYear, term);
  const expected = Number(structures.find(row => row.id === id)?.amount) || 0;
  const totals = totalsByStudent(payments);
  return {
    rows: students.map(student => ({ student, ...balanceOf(expected, totals.get(student.id) || 0) })),
    payments: payments.filter(row => row.grade === grade && row.stream === stream).sort(newestFirst),
  };
}

export async function getPayment(id) {
  assertReceipts();
  const snap = await getDoc(doc(db, "fee_payments", id));
  return snap.exists() ? { id, ...snap.data() } : null;
}

export async function listRecentPayments(count = 4) {
  assertReceipts();
  const ref = query(collection(db, "fee_payments"), where("schoolId", "==", getCurrentSchoolId()),
    orderBy("date", "desc"), limit(count));
  return confirmedRows("receipts", ["recent", count], ref);
}

/** For the dashboard's "Fees Collected (Term)" stat - a single server-side
 * sum aggregate instead of downloading every payment doc for the term.
 * getAggregateFromServer has no offline cache of its own to fall back to
 * (it's server-only), so a failed fetch (e.g. no connection) returns the
 * last total that *did* load this session, tagged stale, rather than
 * silently reporting 0 as if the school had collected nothing. */
export async function getTermCollectionTotal(academicYear, term) {
  const key = `fees:term-total:${scopedId(getCurrentSchoolId(), academicYear, term)}`;
  const { value, stale } = await cachedWithFallback(key, async () => {
    const snap = await getAggregateFromServer(
      query(
        collection(db, "fee_payments"),
        where("schoolId", "==", getCurrentSchoolId()),
        where("academicYear", "==", academicYear),
        where("term", "==", term)
      ),
      { total: sum("amount") }
    );
    return snap.data().total || 0;
  }, null, 4000, 60000);
  return { value, stale };
}

/** Last `months` months of revenue for the dashboard's trend chart, as
 * [{ label, total }] oldest-first. Each month is one server-side sum
 * aggregate (bounded by the `date` string field, which sorts the same as
 * chronological order since dates are stored "YYYY-MM-DD") - no payment
 * docs are downloaded at all, however many terms of history exist.
 * Same offline-fallback reasoning as getTermCollectionTotal(): each
 * month's aggregate that fails to load falls back to its own last
 * successful total (stale) rather than 0, so a dropped connection doesn't
 * make the trend chart look like revenue fell off a cliff. */
export async function getMonthlyRevenueTrend(months = 6) {
  const schoolId = getCurrentSchoolId();
  const now = new Date();

  const monthDefs = [];
  for (let i = months - 1; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const end = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
    monthDefs.push({
      label: start.toLocaleString("en-GB", { month: "short", year: "numeric" }),
      startStr: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-01`,
      endStr: `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-01`,
    });
  }

  const results = await Promise.all(
    monthDefs.map(async ({ label, startStr, endStr }) => {
      const key = `fees:monthly-total:${scopedId(schoolId, startStr, endStr)}`;
      const { value, stale } = await cachedWithFallback(key, async () => {
        const snap = await getAggregateFromServer(
          query(
            collection(db, "fee_payments"),
            where("schoolId", "==", schoolId),
            where("date", ">=", startStr),
            where("date", "<", endStr)
          ),
          { total: sum("amount") }
        );
        return snap.data().total || 0;
      }, null, 4000, 60000);
      return { label, total: value, stale };
    })
  );
  return { months: results, stale: results.some((m) => m.stale) };
}

/** Join recorded balances to the active roster so a historical summary
 * stops contributing to the dashboard as soon as a learner graduates. */
export async function getStudentsWithBalancesCount(academicYear, term, roster = listStudents()) {
  const key = `fees:active-balances-count:${scopedId(getCurrentSchoolId(), academicYear, term)}`;
  const { value, stale } = await cachedWithFallback(key, async () => {
    const balances = getDocsFromServer(
      query(
        collection(db, "student_fee_status"),
        where("schoolId", "==", getCurrentSchoolId()),
        where("academicYear", "==", academicYear),
        where("term", "==", term),
        where("balance", ">", 0)
      )
    );
    const [snap, students] = await Promise.all([balances, roster]);
    const active = new Set(students.filter(({ status }) => status === "active").map(({ id }) => id));
    return new Set(snap.docs.map((item) => item.data().studentId).filter((id) => active.has(id))).size;
  }, null, 4000, 60000);
  return { value, stale };
}

/** For the Analytics "Fee Defaulters & Balances" report - a single query
 * against the student_fee_status summary collection instead of an N+1
 * getFeeSummary() call per active student (the pattern already replaced on
 * the dashboard by getStudentsWithBalancesCount() above). Returns the raw
 * per-student summary docs for the period (optionally narrowed to one
 * grade); callers join against listStudents() for name/admission
 * number/status since student_fee_status doesn't carry those. Same
 * freshness caveat as getStudentsWithBalancesCount(): only as current as
 * the last payment or fee-structure change that synced it. */
export async function listFeeStatusesForPeriod({ grade, academicYear, term }, { refresh = false } = {}) {
  const schoolId = getCurrentSchoolId();
  const all = !refresh && grade && currentRows("fee-status", ["period", academicYear, term, ""]);
  if (all) return all.filter(row => row.grade === grade);
  const constraints = [
    where("schoolId", "==", schoolId),
    where("academicYear", "==", academicYear),
    where("term", "==", term),
  ];
  if (grade) constraints.push(where("grade", "==", grade));
  const ref = query(collection(db, "student_fee_status"), ...constraints);
  return confirmedRows("fee-status", ["period", academicYear, term, grade || ""], ref, { refresh });
}

export async function getFeeSummary({ studentId, grade, academicYear, term }, { fresh = false } = {}) {
  const schoolId = getCurrentSchoolId();
  if (!canReadReceipts(getCurrentProfile()?.role)) {
    const id = feeStatusId(schoolId, studentId, academicYear, term);
    const ref = doc(db, "student_fee_status", id);
    const summary = fresh ? await getDoc(ref) : await confirmedRead("fee-status", ["one", id], ref);
    if (!summary.exists()) throw new Error("The fee balance has not been confirmed for this term.");
    const { expected, paid, balance } = summary.data();
    return { expected, paid, balance };
  }
  const structDocId = structureId(schoolId, grade, academicYear, term);
  const structure = doc(db, "fees", structDocId);
  const receipts = query(collection(db, "fee_payments"), ...periodFilters(schoolId, academicYear, term),
    where("studentId", "==", studentId));
  const structures = fresh ? null : currentRows("structures", []);
  // Each ledger batch includes every payment for its selected students,
  // even if those payments were made in another stream.
  const history = fresh ? null : currentRows("receipts", ["student", studentId]) ??
    currentRows("receipts", ([kind, , , year, period, , ids]) =>
      kind === "ledger" && year === academicYear && period === term && ids.includes(studentId));
  const [charge, payments] = await Promise.all([
    structures ? structures.find(row => row.id === structDocId) :
      (fresh ? getDoc(structure) : confirmedRead("structures", [structDocId], structure)).then(snap => snap.data()),
    history ? history.filter(row => row.studentId === studentId && row.academicYear === academicYear && row.term === term) :
      fresh ? serverRows(receipts) : confirmedRows("receipts", ["one", studentId, academicYear, term], receipts),
  ]);
  const expected = Number(charge?.amount) || 0;
  return balanceOf(expected, totalsByStudent(payments).get(studentId) || 0);
}

// One server pass for an entire period, used for an explicit backfill or
// reminder audience. Never infer a cleared balance from a failed lookup.
export async function calculateBalances(students, academicYear, term, { grade } = {}) {
  const schoolId = getCurrentSchoolId();
  const filters = periodFilters(schoolId, academicYear, term);
  if (!canReadReceipts(getCurrentProfile()?.role)) {
    const status = await serverRows(query(collection(db, "student_fee_status"), ...filters));
    return new Map(status.map(row => [row.studentId, row]));
  }
  const eligible = students.filter(s => s.status === "active" && s.grade && (!grade || s.grade === grade));
  if (!eligible.length) return new Map();
  const chargeRef = query(collection(db, "fees"), ...filters, ...(grade ? [where("grade", "==", grade)] : []));
  const paymentRef = collection(db, "fee_payments");
  const jobs = [];
  if (grade) {
    for (let i = 0; i < eligible.length; i += 20) {
      const batch = eligible.slice(i, i + 20).map(s => s.id);
      jobs.push(serverRows(query(paymentRef, ...filters, where("studentId", "in", batch))));
    }
  } else jobs.push(serverRows(query(paymentRef, ...filters)));
  const [charges, ...payments] = await Promise.all([serverRows(chargeRef), ...jobs]);
  const expected = new Map(charges.map(row => [row.id, Number(row.amount) || 0]));
  const paid = totalsByStudent(payments.flat());
  return new Map(eligible.map(s => [s.id, balanceOf(expected.get(structureId(schoolId, s.grade, academicYear, term)) || 0, paid.get(s.id) || 0)]));
}

// ---------------------------------------------------- student_fee_status --

/** Recomputes and upserts one student's balance summary. Called after every
 * payment - cheap (one getFeeSummary() read/write pair), so it's fine to run
 * on the hot path. Silently skipped if the student has no grade yet (mirrors
 * the dashboard's own "skip - no fee structure yet" behavior).
 *
 * Pass `summary` ({ expected, paid, balance }) when the caller already has
 * it (e.g. the Fees page just ran getFeeSummary() for the same student) to
 * skip the redundant read - otherwise it's fetched here. */
export async function syncStudentFeeStatus({ studentId, grade, academicYear, term, summary }) {
  if (!studentId || !grade || !academicYear || !term) return;
  const schoolId = getCurrentSchoolId();
  assertReceipts();
  const owner = readIdentity();
  const { expected, paid, balance } = summary || (await getFeeSummary({ studentId, grade, academicYear, term }, { fresh: true }));
  if (readIdentity() !== owner) throw new Error("Account changed during balance refresh.");
  await setDoc(
    doc(db, "student_fee_status", feeStatusId(schoolId, studentId, academicYear, term)),
    {
      schoolId,
      studentId,
      grade,
      academicYear,
      term,
      expected,
      paid,
      balance,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  resetBalances();
}

async function feeRoster() {
  assertReceipts();
  const schoolId = getCurrentSchoolId();
  const [school, students] = await Promise.all([
    getDoc(doc(db, "schools", schoolId)),
    serverRows(query(collection(db, "students"), where("schoolId", "==", schoolId), where("status", "==", "active"))),
  ]);
  return { school: { ...DEFAULT_SETTINGS, ...school.data() }, students };
}

async function syncFeePeriod({ school, students }, academicYear, term, grades) {
  const isCurrent = String(school.currentAcademicYear) === String(academicYear) && school.currentTerm === term;
  let roster = students;
  if (!isCurrent) {
    const activeIds = new Set(students.map(({ id }) => id));
    const saved = await serverRows(query(collection(db, "student_fee_status"),
      ...periodFilters(getCurrentSchoolId(), academicYear, term)));
    // Historical periods follow the grade already recorded for that learner.
    // Graduates retain their saved charges.
    roster = saved.filter(({ studentId }) => activeIds.has(studentId))
      .map(({ studentId, grade }) => ({ id: studentId, grade, status: "active" }));
  }
  const eligible = roster.filter(({ grade }) => grade && (!grades || grades.has(grade)));
  const [onlyGrade] = grades?.size === 1 ? grades : [];
  await syncRoster(eligible, academicYear, term, onlyGrade);
  return eligible.length;
}

async function refreshFeeStructureBalances(rows, owner) {
  const periods = new Map();
  for (const { academicYear, term, grade } of rows) {
    const label = `${term} ${academicYear}`;
    if (!periods.has(label)) periods.set(label, { academicYear, term, grades: new Set() });
    periods.get(label).grades.add(grade);
  }
  const stalePeriods = [];
  try {
    if (readIdentity() !== owner) return [...periods.keys()];
    const roster = await feeRoster();
    for (const [label, { academicYear, term, grades }] of periods) {
      try {
        if (readIdentity() !== owner) throw new Error("Account changed during balance refresh.");
        await syncFeePeriod(roster, academicYear, term, grades);
      } catch (error) {
        console.warn("Fee structures saved but balance refresh failed:", error);
        stalePeriods.push(label);
      }
    }
  } catch (error) {
    console.warn("Fee structures saved but the balance roster could not be loaded:", error);
    return [...periods.keys()];
  }
  return stalePeriods;
}

async function syncRoster(students, academicYear, term, grade) {
  const owner = readIdentity();
  assertReceipts();
  const summaries = await calculateBalances(students, academicYear, term, { grade });
  for (let i = 0; i < students.length; i += 20) {
    if (readIdentity() !== owner) throw new Error("Account changed during balance refresh.");
    await Promise.all(students.slice(i, i + 20).map(s => syncStudentFeeStatus({
      studentId: s.id, grade: s.grade, academicYear, term, summary: summaries.get(s.id),
    })));
  }
}

/** One-time (or run-whenever-you-like) backfill: syncs student_fee_status
 * for every active, graded student for one academic year + term. Needed
 * because syncStudentFeeStatus() only fires going forward, as a side effect
 * of recordPayment()/saveFeeStructures() - a student whose balance was set
 * before this collection existed, and who hasn't had a new payment or
 * fee-structure resave since, has no doc yet and won't show up in
 * getStudentsWithBalancesCount() until this runs once for their period.
 * Returns how many students were synced. */
export async function backfillAllFeeStatuses(academicYear, term) {
  if (!academicYear || !term) throw new Error("Academic year and term are required.");
  return syncFeePeriod(await feeRoster(), academicYear, term);
}

export function formatKES(amount) {
  return `KES ${Number(amount || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
