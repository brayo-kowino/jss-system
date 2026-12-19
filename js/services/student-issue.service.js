// Student Issues: a lightweight front-desk ticket log for problems raised
// in person or by phone about a specific student - a wrong/inaccurate
// score, a report card error, incorrect admission details, a fee
// discrepancy, etc - so nothing raised gets lost and every student's
// profile shows what's still open against them.
//
// student_issues/{autoId}: { schoolId, studentId, studentName,
//   admissionNumber, category, description,
//   context: { academicYear, term, subjectCode } | null,
//   status: "open" | "resolved", raisedBy, raisedAt,
//   resolvedBy, resolvedAt, resolutionNote }
import {
  collection,
  doc,
  addDoc,
  updateDoc,
  query,
  where,
  serverTimestamp,
} from "./firestore.js";
import { confirmedRows, currentRows, releaseReads } from "./navigation-reads.js";
import { db } from "../firebase-config.js";
import { logAction } from "./audit.service.js";
import { getCurrentSchoolId } from "./auth.service.js";

export const ISSUE_CATEGORIES = [
  { value: "score_dispute", label: "Wrong / inaccurate score" },
  { value: "report_error", label: "Report card error" },
  { value: "admission_error", label: "Wrong admission details" },
  { value: "fee_discrepancy", label: "Fee / payment discrepancy" },
  { value: "attendance_dispute", label: "Attendance dispute" },
  { value: "other", label: "Other" },
];

export function issueCategoryLabel(value) {
  return ISSUE_CATEGORIES.find((c) => c.value === value)?.label || value || "Other";
}

export async function raiseIssue(userId, { studentId, studentName, admissionNumber, category, description, context }) {
  if (!studentId) throw new Error("Student is required.");
  if (!category) throw new Error("Choose a category for this issue.");
  const desc = (description || "").trim();
  if (!desc) throw new Error("Describe the issue.");
  const ref_ = await addDoc(collection(db, "student_issues"), {
    schoolId: getCurrentSchoolId(),
    studentId,
    studentName: studentName || "",
    admissionNumber: admissionNumber || "",
    category,
    description: desc,
    context: context || null,
    status: "open",
    raisedBy: userId,
    raisedAt: serverTimestamp(),
  });
  releaseReads("issues");
  await logAction(userId, "raise_student_issue", "student_issues", ref_.id);
  return ref_.id;
}

async function issues(filter, value) {
  const schoolId = getCurrentSchoolId();
  const filters = [where("schoolId", "==", schoolId)];
  if (filter) filters.push(where(filter, "==", value));
  const all = filter && currentRows("issues", [null, null]);
  const rows = all ? all.filter(row => row[filter] === value) : await confirmedRows("issues", [filter, value], query(collection(db, "student_issues"), ...filters));
  return rows.sort((a, b) => {
    if (!filter && a.status !== b.status) return a.status === "open" ? -1 : 1;
    return (b.raisedAt?.seconds || 0) - (a.raisedAt?.seconds || 0);
  });
}

export const listIssuesForStudent = studentId => issues("studentId", studentId);
export const listOpenIssues = () => issues("status", "open");
export const listAllIssuesForSchool = () => issues();

export async function resolveIssue(userId, id, resolutionNote) {
  await updateDoc(doc(db, "student_issues", id), {
    status: "resolved",
    resolutionNote: (resolutionNote || "").trim(),
    resolvedBy: userId,
    resolvedAt: serverTimestamp(),
  });
  releaseReads("issues");
  await logAction(userId, "resolve_student_issue", "student_issues", id);
}

export async function reopenIssue(userId, id) {
  await updateDoc(doc(db, "student_issues", id), {
    status: "open",
    resolvedBy: null,
    resolvedAt: null,
    resolutionNote: "",
  });
  releaseReads("issues");
  await logAction(userId, "reopen_student_issue", "student_issues", id);
}
