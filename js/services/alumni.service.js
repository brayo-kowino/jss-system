import {
  collection, doc, getDocFromServer, getDocs, query, runTransaction, serverTimestamp, where,
} from "./firestore.js";
import { confirmedRows, confirmedRead, currentRows, releaseReads } from "./navigation-reads.js";
import { db } from "../firebase-config.js";
import { getCurrentProfile, getCurrentSchoolId } from "./auth.service.js";
import { toDate } from "../utils.js";

export const ALUMNI_ROLES = ["admin", "principal", "deputy_principal", "registrar"];
export const CERTIFICATE_TYPES = {
  leaving: "School Leaving Certificate",
  graduation: "Graduation Certificate",
};

export function learnerIdentifier(learner) {
  const assessment = learner.kcpeNumber ?? "";
  return assessment === "" ? learner.upi ?? "" : assessment;
}

function officeSchool() {
  const schoolId = getCurrentSchoolId();
  if (!schoolId || !ALUMNI_ROLES.includes(getCurrentProfile()?.role)) {
    throw new Error("Alumni records are available to the school office.");
  }
  return schoolId;
}

function certificateRef(schoolId, studentId, type) {
  return doc(db, "schools", schoolId, "alumni_certificates", studentId + "_" + type);
}

export function mergeGraduateRecords(alumni, graduates) {
  const records = new Map(graduates.map(({ id, ...record }) => [id, {
    ...record, studentId: id, alumniId: "",
  }]));
  const ordered = [...alumni].sort((a, b) =>
    String(b.graduationYear || "").localeCompare(String(a.graduationYear || ""), undefined, { numeric: true }) ||
    (toDate(b.graduatedAt)?.valueOf() || 0) - (toDate(a.graduatedAt)?.valueOf() || 0));
  const archived = new Set();
  for (const { id, originalStudentId, ...record } of ordered) {
    if (!originalStudentId || archived.has(originalStudentId)) continue;
    archived.add(originalStudentId);
    records.set(originalStudentId, { ...record, studentId: originalStudentId, alumniId: id });
  }
  return [...records.values()].sort((a, b) => (a.fullName || "").localeCompare(b.fullName || ""));
}

export async function listAlumni() {
  const schoolId = officeSchool();
  const bySchool = where("schoolId", "==", schoolId);
  const [archive, roster] = await Promise.all([
    confirmedRows("alumni", ["archive"], query(collection(db, "alumni"), bySchool)),
    confirmedRows("alumni", ["graduates"], query(collection(db, "students"), bySchool, where("status", "==", "graduated"))),
  ]);
  return mergeGraduateRecords(archive, roster);
}

export async function loadGraduationRecord(student, { fresh = false } = {}) {
  const history = [...(student.statusHistory || [])].reverse().find(({ status }) => status === "graduated");
  let archive;
  if (!student.graduationYear || !student.graduationTerm) {
    const ref = query(collection(db, "alumni"),
      where("schoolId", "==", getCurrentSchoolId()), where("originalStudentId", "==", student.id));
    const all = fresh ? null : currentRows("alumni", ["archive"]);
    const rows = all ? all.filter(row => row.originalStudentId === student.id)
      : fresh ? (await getDocs(ref)).docs.map(item => ({ ...item.data(), id: item.id }))
      : await confirmedRows("alumni", ["record", student.id], ref);
    archive = mergeGraduateRecords(rows, [])[0];
  }
  const previousYear = history?.reason?.match(/\b(?:academic year\s+(\d{4})|(\d{4})\s+academic year)\b/i);
  return {
    year: String(student.graduationYear || archive?.graduationYear || previousYear?.[1] || previousYear?.[2] || ""),
    term: student.graduationTerm || archive?.graduationTerm || "",
    date: toDate(student.graduatedAt || archive?.graduatedAt || history?.at),
    grade: archive?.grade || student.grade || "",
    stream: archive?.stream ?? student.stream ?? "",
    feeExpected: student.graduationFeeExpected ?? archive?.graduationFeeExpected ?? null,
  };
}

export async function listAlumniCertificates(studentId) {
  const schoolId = officeSchool();
  const certificates = await Promise.all(Object.keys(CERTIFICATE_TYPES).map((type) =>
    confirmedRead("certificates", [studentId, type], certificateRef(schoolId, studentId, type))));
  return certificates.filter((snapshot) => snapshot.exists()).map((snapshot) => snapshot.data());
}

export async function issueAlumniCertificate(graduate, type, { conduct = "", remarks = "" } = {}) {
  const schoolId = officeSchool();
  const issuer = getCurrentProfile();
  if (!Object.hasOwn(CERTIFICATE_TYPES, type)) throw new Error("Choose a certificate type.");
  const { studentId, alumniId } = graduate;
  const reference = certificateRef(schoolId, studentId, type);
  const auditRef = doc(collection(db, "audit_logs"));
  await runTransaction(db, async (transaction) => {
    const existing = await transaction.get(reference);
    if (existing.exists()) return;
    const [sourceSnapshot, schoolSnapshot] = await Promise.all([
      transaction.get(alumniId ? doc(db, "alumni", alumniId) : doc(db, "students", studentId)),
      transaction.get(doc(db, "schools", schoolId)),
    ]);
    const source = sourceSnapshot.data();
    const school = schoolSnapshot.data() || {};
    if (!source || source.schoolId !== schoolId || source.status !== "graduated" ||
        (alumniId && source.originalStudentId !== studentId)) {
      throw new Error("This graduate record is no longer available. Refresh Alumni and try again.");
    }
    if (!source.fullName) throw new Error("Add the learner’s full name before issuing a certificate.");
    const identifier = learnerIdentifier(source);
    if (source.fullName !== graduate.fullName || (source.admissionNumber ?? "") !== (graduate.admissionNumber ?? "") ||
        identifier !== learnerIdentifier(graduate) ||
        toDate(source.admissionDate)?.valueOf() !== toDate(graduate.admissionDate)?.valueOf() ||
        (source.grade ?? "") !== (graduate.grade ?? "") || (source.stream ?? "") !== (graduate.stream ?? "") ||
        (source.graduationYear ?? "") !== (graduate.graduationYear ?? "")) {
      throw new Error("The learner’s details changed after you opened the certificate. Refresh Alumni and review them again.");
    }
    const schoolName = school.schoolName || school.name || "";
    if (!schoolName) throw new Error("Set the school name in School Settings before issuing a certificate.");
    const graduation = [...(source.statusHistory || [])].reverse().find(({ status }) => status === "graduated");
    transaction.set(reference, {
      studentId, alumniId: alumniId || "", type, schoolName,
      fullName: source.fullName, admissionNumber: source.admissionNumber ?? "", learnerIdentifier: identifier,
      grade: source.grade ?? "", stream: source.stream ?? "", graduationYear: source.graduationYear ?? "",
      logoUrl: school.logoUrl || school.logo || "",
      address: school.address || "",
      motto: school.motto || "",
      principalName: school.principalName || "",
      principalTitle: school.principalTitle || "Principal",
      admissionDate: source.admissionDate || null,
      leavingDate: source.graduatedAt || graduation?.at || null,
      conduct: String(conduct).trim().slice(0, 40),
      remarks: String(remarks).trim().slice(0, 180),
      number: (type === "leaving" ? "LC-" : "GC-") + auditRef.id.toUpperCase(),
      issuedBy: issuer.uid, issuedAt: serverTimestamp(),
    });
    transaction.set(auditRef, {
      schoolId, userId: issuer.uid, action: "issue_alumni_certificate",
      entity: "students", entityId: studentId, timestamp: serverTimestamp(),
    });
  });
  releaseReads("certificates");
  releaseReads("audit-feed");
  releaseReads(JSON.stringify(["activity", "students", studentId]));
  return (await getDocFromServer(reference)).data();
}
