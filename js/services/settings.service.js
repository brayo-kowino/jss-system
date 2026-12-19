// School settings: one document per school at schools/{schoolId}. This
// same collection is also the schools *registry* the super_admin manages
// from school.service.js - this file only ever touches the logged-in
// user's own school (via getCurrentSchoolId()).
import {
  doc,
  getDoc,
  setDoc,
  runTransaction, writeBatch,
  serverTimestamp,
} from "./firestore.js";
import { db } from "../firebase-config.js";
import { logAction } from "./audit.service.js";
import { getCurrentSchoolId, getCurrentSchool } from "./auth.service.js";
import { uploadToCloudinary } from "./cloudinary.service.js";
import { disconnected, offlineState } from "./offline-store.js";
import { cached, invalidate } from "./query-cache.js";
import { clearOwnershipRequest } from "./ownership-invitation.service.js";
import { normalizePublicOfficeEmail, normalizePublicOfficePhone } from "./public-office-contact.js";

export const DEFAULT_GRADING_SCALE = [
  { min: 63, max: 72, grade: "EE1", points: 8, remark: "Excellent" },
  { min: 54, max: 62, grade: "EE2", points: 7, remark: "Very Good" },
  { min: 45, max: 53, grade: "ME1", points: 6, remark: "Good" },
  { min: 36, max: 44, grade: "ME2", points: 5, remark: "Fair" },
  { min: 27, max: 35, grade: "AE1", points: 4, remark: "Average" },
  { min: 18, max: 26, grade: "AE2", points: 3, remark: "Weak" },
  { min: 9, max: 17, grade: "BE1", points: 2, remark: "Poor" },
  { min: 1, max: 8, grade: "BE2", points: 1, remark: "Poor" },
];

export const DEFAULT_SETTINGS = {
  schoolName: "",
  motto: "",
  address: "",
  phone: "",
  email: "",
  publicOfficeEmail: "",
  publicOfficePhone: "",
  logoUrl: "",
  // Public login code (e.g. "greenhill") - lets this school's users reach a
  // pre-branded login screen via a direct link before anyone signs in. Empty until
  // the admin sets one (or one is auto-generated at school creation).
  slug: "",
  // Branding/customization - used to theme this school's shell (sidebar,
  // buttons, report card letterhead) once it's set from School Settings.
  themeColor: "#14538A",
  secondaryColor: "#C9A227",
  // Which preset from js/theme-presets.js is active ("custom" if the
  // colors above were hand-picked rather than installed as a preset).
  themeId: "navy-gold",
  // Leadership - surfaces on newsletters, notices and report card
  // signatures (e.g. "[Principal's Name]" in views/notifications.js).
  principalName: "",
  principalTitle: "Principal",
  principalSignatureUrl: "",
  teacherSignatureUrl: "",
  deputyPrincipalName: "",
  deputyPrincipalTitle: "Deputy Principal",
  currentAcademicYear: new Date().getFullYear().toString(),
  terms: ["Term 1", "Term 2", "Term 3"],
  currentTerm: "Term 1",
  closingDate: "",
  openingDate: "",
  gradingScale: DEFAULT_GRADING_SCALE,
  // Device approval policy. When true (the default), admin/super_admin logins
  // from unrecognized browsers are held in a "waiting for approval" gate until
  // an existing trusted device approves them. Set to false to allow any browser
  // that can supply the correct password to enter immediately (useful for demo
  // accounts). The backend edge function (device-register.ts) reads this from
  // Firestore server-side and enforces it independently — the client cannot
  // bypass the gate by tampering with this cached value.
  requireDeviceApproval: true,
  status: "active",
  // Subscription fields live on this same doc but are never set here or by
  // any client write - only subscription-issue.ts/subscription-activate.ts
  // (via their service-account credential) ever set them for real. This
  // default just means a school that's never been activated reads back an
  // explicit "inactive" rather than undefined everywhere that checks it.
  subscriptionStatus: "inactive",
  trialStartedAt: null,
  trialExpiresAt: null,
  trialExtensions: [],
  trialEndedAt: null,
  trialEndReason: null,
  // Settings for external notification APIs
  notificationProviders: {
    gmail: { address: "", configured: false },
    africasTalking: { username: "", configured: false, senderId: "" }
  }
};

function schoolDocRef(schoolId) {
  const id = schoolId || getCurrentSchoolId();
  if (!id) throw new Error("No school selected for this account. Contact your administrator.");
  return doc(db, "schools", id);
}

export async function getSchoolSettings(schoolId, forceRefresh = false) {
  const id = schoolId || getCurrentSchoolId();
  // Read on almost every view (theming, letterhead, grading scale) but
  // changes only from the School Settings page - cache for a few minutes
  // rather than re-fetching it on every navigation. forceRefresh lets a
  // caller that just saved settings skip past a still-fresh cache entry.
  if (!forceRefresh && (disconnected() || offlineState().suspended) && getCurrentSchool()?.id === id) {
    return { ...DEFAULT_SETTINGS, ...getCurrentSchool() };
  }
  if (forceRefresh) invalidate(`school_settings:${id}`);
  return cached(`school_settings:${id}`, 5 * 60_000, async () => {
    const school = !forceRefresh && getCurrentSchool();
    if (school?.id === id) return { ...DEFAULT_SETTINGS, ...school };
    const snap = await getDoc(schoolDocRef(id));
    // Merge over the defaults so any field never actually saved to Firestore
    // still comes back populated, instead of silently returning as undefined.
    if (!snap.exists()) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...snap.data() };
  });
}

export async function saveSchoolSettings(userId, data) {
  const schoolId = getCurrentSchoolId();
  await setDoc(schoolDocRef(schoolId), { ...data, updatedAt: serverTimestamp() }, { merge: true });
  invalidate(`school_settings:${schoolId}`);
  await logAction(userId, "update_settings", "schools", schoolId);
}

export async function saveSchoolBrandingSettings(userId, changes) {
  const school = schoolDocRef();
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(school);
    const previous = { ...DEFAULT_SETTINGS, ...snapshot.data() };
    const next = { ...previous, ...changes };
    const oldCode = slugify(previous.slug);
    const newCode = slugify(next.slug);
    const oldBrand = oldCode && oldCode !== newCode
      ? await transaction.get(doc(db, "school_public", oldCode))
      : null;

    transaction.update(school, { ...changes, slug: newCode, updatedAt: serverTimestamp() });
    if (newCode) transaction.set(doc(db, "school_public", newCode), publicBranding(school.id, next));
    if (oldBrand?.data()?.schoolId === school.id) transaction.delete(oldBrand.ref);
  });
  invalidate(`school_settings:${school.id}`);
  await logAction(userId, "update_settings", "schools", school.id);
}

export async function saveNotificationProviders(userId, providers, previous) {
  const school = schoolDocRef(getCurrentSchoolId());
  const { appPassword, ...gmail } = providers.gmail;
  const { apiKey, ...africasTalking } = providers.africasTalking;
  const metadata = {
    gmail: { ...gmail, configured: Boolean(gmail.address && (appPassword || previous?.gmail?.configured)) },
    africasTalking: { ...africasTalking, configured: Boolean(africasTalking.username && (apiKey || previous?.africasTalking?.configured)) },
  };
  const batch = writeBatch(db);
  const secrets = {};
  if (appPassword || !gmail.address) secrets.appPassword = appPassword;
  if (apiKey || !africasTalking.username) secrets.apiKey = apiKey;
  if (Object.keys(secrets).length) batch.set(doc(school, "private", "providers"), secrets, { merge: true });
  batch.update(school, { notificationProviders: metadata, updatedAt: serverTimestamp() });
  await batch.commit();
  invalidate("school_settings:" + school.id);
  await logAction(userId, "update_notification_providers", "schools", school.id);
  return metadata;
}

export async function requestOwnershipTransfer(userId, { fullName, email }) {
  const schoolId = getCurrentSchoolId();
  const pendingTransfer = {
    newAdmin: { fullName, email },
    requestedBy: userId,
    requestedAt: serverTimestamp(),
    invitationId: crypto.randomUUID(),
    status: "pending"
  };
  await setDoc(schoolDocRef(schoolId), { pendingTransfer, updatedAt: serverTimestamp() }, { merge: true });
  invalidate(`school_settings:${schoolId}`);
  await logAction(userId, "request_ownership_transfer", "schools", schoolId);
}

export async function cancelOwnershipTransfer(userId, invitationId) {
  const schoolId = getCurrentSchoolId();
  await clearOwnershipRequest({ schoolId, invitationId, userId, platform: false });
  invalidate(`school_settings:${schoolId}`);
}

export async function uploadSchoolLogo(file) {
  return uploadToCloudinary(file, `schools/${getCurrentSchoolId()}/logo`);
}

// ===========================================================================
// Public login branding
// A school's full settings doc (schools/{id}) requires being signed in as
// its own staff to read - correct for the operational data it also holds
// (grading scale, calendar, etc.), but that means the login screen has no
// way to know which school a visitor belongs to before they've signed in.
// school_public/{slug} is keyed by the school's human-friendly login code.
// The school-code endpoint returns the branding and designated public office
// contact for the sign-in page before the visitor authenticates.
// ===========================================================================

// Every school's login code is prefixed with this so links are
// recognizable as belonging to our system at a glance (e.g.
// "ees-greenhill-jss"). Single source of truth - both the School Settings
// slug editor and the login screen's manual code entry need to agree on
// it, since a code typed without the prefix will never match a stored
// school_public/{slug} doc.
export const SLUG_PREFIX = "ees";

// Normalizes any input into a URL/doc-ID-safe code: lowercase letters,
// digits and single hyphens only, capped at 40 chars.
export function slugify(str = "") {
  return String(str)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-$/, "");
}

// A slug is available if no school_public doc uses it yet, or if the only
// doc using it already belongs to excludeSchoolId (so a school checking
// its own current code doesn't get told it's taken).
export async function isSlugAvailable(slug, excludeSchoolId) {
  const clean = slugify(slug);
  if (!clean) return false;
  const snap = await getDoc(doc(db, "school_public", clean));
  if (!snap.exists()) return true;
  return excludeSchoolId ? snap.data().schoolId === excludeSchoolId : false;
}

// Public, unauthenticated lookup used by the login screen. Returns null for
// an unknown code or a school that isn't currently active, so a suspended
// school's page doesn't reveal itself to anonymous visitors.
export async function getSchoolBySlug(slug) {
  const clean = slugify(slug);
  if (!clean) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    return await fetchSchoolBranding(clean, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSchoolBranding(clean, signal) {
  const response = await fetch(`/api/school-code?${new URLSearchParams({ code: clean })}`, { cache: "no-store", signal });
  if (!response.ok) {
    throw Object.assign(new Error("School code lookup failed."), {
      status: response.status,
      retryAfterSeconds: Number(response.headers.get("Retry-After")),
    });
  }
  return (await response.json()).school;
}

function publicBranding(schoolId, settings) {
  const { schoolName, motto, logoUrl, themeColor, secondaryColor, status } = settings;
  const publicOfficeEmail = normalizePublicOfficeEmail(settings.publicOfficeEmail);
  const publicOfficePhone = normalizePublicOfficePhone(settings.publicOfficePhone);
  return {
    schoolId,
    schoolName: schoolName || "",
    motto: motto || "",
    logoUrl: logoUrl || "",
    themeColor: themeColor || "#14538A",
    secondaryColor: secondaryColor || "#C9A227",
    status: status || "active",
    ...(publicOfficeEmail && { publicOfficeEmail }),
    ...(publicOfficePhone && { publicOfficePhone }),
    updatedAt: serverTimestamp(),
  };
}

// Publish the login branding when a newly created school is ready for sign-in.
export async function publishSchoolBranding(schoolId, settings) {
  const code = slugify(settings.slug);
  if (code) await setDoc(doc(db, "school_public", code), publicBranding(schoolId, settings));
}
