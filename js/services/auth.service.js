// ==========================================================================
// Auth Service
// Wraps Firebase Auth + the `users` Firestore collection, which stores the
// role and profile info Firebase Auth itself doesn't hold.
//
// Firestore doc shape - collection "users", doc id == auth uid:
// {
//   fullName, email, role: "super_admin"|"admin"|"principal"|
//     "deputy_principal"|"academic_master"|"class_teacher"|
//     "subject_teacher"|"bursar"|"registrar"|"parent"|"student",
//   schoolId: string|null, // null only for "super_admin" - every other
//     role belongs to exactly one school and every query in the app is
//     scoped to it (see getCurrentSchoolId() below).
//   status: "active"|"suspended",
//   createdAt, linkedStudentIds: [] // for parent role
// }
// ==========================================================================
import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  updatePassword,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
  collection,
  query,
  where,
  getDocs,
  onSnapshot,
} from "./firestore.js";
import { auth, db, firebaseApp, attachAppCheck } from "../firebase-config.js";
import { connectivityFailure, expireReads } from "./query-cache.js";
import { waitForConnection } from "./connection-wait.js";
import { disconnected, forgetWorkspace, lockWorkspace, pauseWorkspace, rememberWorkspace, restoreWorkspace,
  resumeWorkspace, scopeOf, trustedFor, offlineState } from "./offline-store.js";
import { getSubscriptionState } from "./subscription.service.js";
import { logAction } from "./audit.service.js";
import { cached, invalidate, clearAll as clearReadCache } from "./query-cache.js";
import { generateDeviceFingerprint, getDeviceInfo, registerTrustedDevice, getPrimaryDevice } from "./device.service.js";
import { TRUSTED_DEVICE_LIMIT } from "./trusted-device-limit.js";
import { findOrCreatePendingApproval } from "./login-approval.service.js";
import { clearPostLoginRedirect } from "./deep-link.service.js";
import { requestOwnershipInvitation } from "./ownership-invitation.service.js";
import { requiresSessionSignIn, signOutSecuritySession } from "./session-security.js";
import { clear2FAVerification } from "./two-factor.service.js";

// ==========================================================================
// School-id cookie
// ==========================================================================
// A small, readable-by-JS (not HttpOnly - it's a routing hint, not a
// credential, and schoolId isn't sensitive - it's the same value visible
// in every Firestore doc path this session already reads) cookie carrying
// only the signed-in user's own schoolId. It exists for exactly one
// consumer: netlify/edge-functions/subscription-gate.ts, which uses it to
// look up that school's live status directly from Firestore (via the same
// service-account credential the subscription-issue/-activate edge
// functions already use) before deciding whether to serve the app shell
// at all.
//
// Earlier versions of this cookie carried the *computed* subscription
// status itself (active/suspended/locked), synced from getSubscriptionState()
// on every school snapshot change. That worked but had a real gap: the
// only code that could ever refresh that value ran *after* the app had
// loaded, so a stale "suspended" value had no way to self-correct once
// the edge function was the thing blocking that load. Carrying just the
// schoolId instead - a stable value that basically never changes for a
// signed-in user - and having the edge function ask Firestore directly
// removes that problem entirely: there's no computed status to go stale,
// so a reactivation takes effect on the school's very next request rather
// than waiting out a cookie TTL.
//
// Still purely a UI/perf optimization, never a security boundary - a
// stale, missing, or tampered schoolId can only ever cause the edge
// function to look up the wrong (or no) school, which falls through to
// serving the normal app shell (fail-open, see that file's header). The
// real enforcement stays exactly where it already was: firestore.rules'
// isSubscriptionActive(), live, server-side, and router.js's own lock
// gate, which still runs client-side on every render regardless of what
// this cookie says.
//
// Set once schoolId is known (sign-in) and cleared on sign-out - it
// doesn't need re-syncing on every school snapshot change like the old
// status cookie did, since the schoolId itself doesn't change while
// signed in. Kept for 30 days for the same reason - there's nothing
// time-sensitive being cached here anymore, just an identifier.
// ==========================================================================
const SCHOOL_ID_COOKIE = "jss_school_id";
const SCHOOL_ID_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

function syncSchoolIdCookie(schoolId) {
  if (typeof document === "undefined") return; // defensive - no-op outside a browser
  if (!schoolId) {
    // Signed out, or a super_admin (no schoolId) - nothing to gate on, so
    // make sure no stale value lingers from a previous session in the
    // same browser.
    document.cookie = `${SCHOOL_ID_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
    return;
  }
  document.cookie = `${SCHOOL_ID_COOKIE}=${schoolId}; Path=/; Max-Age=${SCHOOL_ID_MAX_AGE_SECONDS}; SameSite=Lax`;
}

const PROFILE_STORAGE_KEY = "jss_cached_profile";
const SCHOOL_STORAGE_KEY = "jss_cached_school";

for (const key of [PROFILE_STORAGE_KEY, SCHOOL_STORAGE_KEY]) {
  try { localStorage.removeItem(key); } catch {}
}
let currentProfile = null;
let currentSchool = null;

// Live listener on the signed-in user's own schools/{id} doc, so a
// platform admin hitting Suspend (or issuing/expiring a subscription) locks
// out an already-open session within moments, instead of only taking
// effect on that tab's next full sign-in or the next "online" reconnect.
// Firestore rules still allow this read while suspended/expired (see
// firestore.rules' schools/{schoolId} rule - it deliberately isn't gated
// by isSubscriptionActive() itself, or the app could never learn *why* it
// got locked out). Torn down on sign-out/account switch so it never leaks
// a listener onto the next session in the same tab.
let unsubscribeSchoolListener = null;
let unsubscribeProfileListener = null;

let authCallback, attempt = 0, retryTimer, pendingConsent = false;
let liveSession = null;
let verifiedSession = null;
let loading;

function canReadInThisTab(user, profile) {
  return !!user && profile.role !== "super_admin" && !globalThis.window?.__eeskiaEmergencyLockdown &&
    verifiedSession?.user === user && verifiedSession.scope === scopeOf(profile) && verifiedSession.until > Date.now();
}

function canReadOffline(user, profile) {
  return trustedFor(user, profile) || canReadInThisTab(user, profile);
}

export function hasVerifiedWorkspace() {
  return !!currentProfile?.schoolId && !disconnected() && !offlineState().suspended && canReadInThisTab(auth.currentUser, currentProfile);
}

function stopWatching() {
  unsubscribeProfileListener?.();
  unsubscribeSchoolListener?.();
  unsubscribeProfileListener = unsubscribeSchoolListener = null;
  clearTimeout(retryTimer);
}

function resetSession() {
  stopWatching();
  currentProfile = currentSchool = liveSession = null;
  verifiedSession = null;
  syncSchoolIdCookie(null);
  clearReadCache();
}

async function revoke() {
  const token = ++attempt;
  const user = auth.currentUser;
  pendingConsent = false;
  resetSession();
  await forgetWorkspace().catch(() => {});
  if (attempt !== token || user !== auth.currentUser) return;
  authCallback?.(null);
  await signOutSecuritySession();
}

function watchCurrentUser(uid) {
  unsubscribeProfileListener?.();
  unsubscribeProfileListener = onSnapshot(doc(db, "users", uid), { includeMetadataChanges: true }, (snap) => {
    if (uid !== currentProfile?.uid || snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) return;
    const data = snap.data();
    if (!snap.exists() || ["suspended", "inactive"].includes(data.status)) return void revoke();
    const profile = { ...data, uid };
    if (scopeOf(profile) !== scopeOf(currentProfile) || !!profile.mustChangePassword !== !!currentProfile.mustChangePassword) {
      resetSession();
      void forgetWorkspace().catch(() => {});
      authCallback?.(null);
      void refreshSession();
      return;
    }
    Object.assign(currentProfile, profile);
  }, error => {
    if (uid === currentProfile?.uid && !connectivityFailure(error)) void revoke();
  });
}

function updateCurrentSchool(school) {
  if (JSON.stringify(currentSchool) === JSON.stringify(school)) return;
  currentSchool = school;
  invalidate("school_settings:" + school.id);
  window.dispatchEvent(new Event("school-changed"));
  if (!getSubscriptionState(school).active) void forgetWorkspace().catch(() => {});
  else if (liveSession) void updateLease(liveSession, currentProfile);
}

function watchCurrentSchool(schoolId, onChange) {
  unsubscribeSchoolListener?.();
  let prevLockState = null;

  const getLockState = (data) => {
    if (!data) return null;
    return JSON.stringify({
      status: data.status,
      subStatus: data.subscriptionStatus,
      subPlan: data.subscriptionPlan,
      subExp: data.subscriptionExpiresAt?.seconds ?? data.subscriptionExpiresAt,
      trialExp: data.trialExpiresAt?.seconds ?? data.trialExpiresAt,
      canComputeOrGenerate: data.canComputeOrGenerate,
      amountOwed: data.amountOwed,
    });
  };

  if (currentSchool) {
    prevLockState = getLockState(currentSchool);
  }

  let expiryTimer;
  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    const school = currentSchool;
    if (!school || !["active", "trial"].includes(school.subscriptionStatus)) return;
    const expiry = school.subscriptionStatus === "trial" ? school.trialExpiresAt : school.subscriptionExpiresAt;
    const remaining = (expiry?.toMillis?.() ?? Date.parse(expiry)) - Date.now();
    if (!(remaining > 0)) return;
    expiryTimer = setTimeout(() => {
      if (remaining > 2147483647) scheduleExpiry();
      else { clearReadCache(); onChange(); }
    }, Math.min(remaining, 2147483647));
  }
  scheduleExpiry();
  const stopWatching = onSnapshot(
    doc(db, "schools", schoolId),
    { includeMetadataChanges: true },
    (snap) => {
      if (currentProfile?.schoolId !== schoolId || snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) return;
      if (snap.exists()) {
        const newData = snap.data();
        updateCurrentSchool({ ...newData, id: schoolId });

        scheduleExpiry();
        const newLockState = getLockState(newData);
        if (newLockState !== prevLockState) {
          clearReadCache();
          prevLockState = newLockState;
          onChange();
        } else {
          prevLockState = newLockState;
        }
      } else {
        currentSchool = null;
        void forgetWorkspace().catch(() => {});
        clearReadCache();
        onChange();
      }
    },
    error => {
      if (error.code === "permission-denied" || error.code === "unauthenticated") {
        currentSchool = null;
        void forgetWorkspace().catch(() => {});
        clearReadCache();
        onChange();
      }
    }
  );
  unsubscribeSchoolListener = () => { clearTimeout(expiryTimer); stopWatching(); };
}

function loadSession(user) {
  if (loading?.user === user) return loading.promise;
  const promise = waitForConnection(async () => {
    const profile = await fetchSignInProfile(user);
    const school = profile?.schoolId ? await fetchSchool(profile.schoolId) : null;
    return { profile, school };
  }).finally(() => { if (loading?.promise === promise) loading = null; });
  loading = { user, promise };
  return promise;
}

function retryLater() {
  clearTimeout(retryTimer);
  if (!disconnected()) retryTimer = setTimeout(() => refreshSession(), 15000);
}

async function resolveSession(user, reconnect = false) {
  const token = ++attempt;
  const current = () => token === attempt && auth.currentUser === user;
  const previous = currentProfile;
  stopWatching();
  liveSession = null;
  if (!user || user.uid !== previous?.uid) resetSession();
  if (reconnect) pauseWorkspace();
  if (user && previous && user.uid !== previous.uid) {
    authCallback(null);
    await forgetWorkspace().catch(() => {});
    if (!current()) return;
  }
  if (!user) {
    pendingConsent = false;
    if (previous || offlineState().trusted) await forgetWorkspace({ keepLocked: true }).catch(() => {});
    resumeWorkspace();
    if (current()) authCallback(null);
    return;
  }

  let session;
  try {
    if (disconnected()) throw Object.assign(new Error("Offline"), { code: "unavailable" });
    session = await loadSession(user);
    if (!current()) return;
    if (!session.profile || ["inactive", "suspended"].includes(session.profile.status)) return revoke();
    liveSession = user;
  } catch (error) {
    if (!current()) return;
    if (!connectivityFailure(error)) return revoke();
    session = await restoreWorkspace(user).catch(() => null);
    if (!current()) return;
    if (!session && reconnect && previous && canReadInThisTab(user, previous) && getSubscriptionState(currentSchool).active) {
      retryLater();
      return;
    }
    if (!session || !getSubscriptionState(session.school).active) {
      resetSession();
      retryLater();
      authCallback(null);
      return;
    }
    retryLater();
  }
  if (!current()) return;
  const unchanged = previous && scopeOf(previous) === scopeOf(session.profile) &&
    previous.mustChangePassword === session.profile.mustChangePassword;
  if (previous && !unchanged) {
    verifiedSession = null;
    clearReadCache();
    await forgetWorkspace().catch(() => {});
    if (!current()) return;
  }
  const schoolChanged = unchanged && JSON.stringify(currentSchool) !== JSON.stringify(session.school);
  currentProfile = session.profile;
  currentSchool = session.school;
  syncSchoolIdCookie(currentProfile.schoolId);
  if (!liveSession && reconnect && unchanged && globalThis.document?.querySelector(".shell")) return;
  if (liveSession) {
    if (reconnect) expireReads();
    watchCurrentUser(user.uid);
    if (currentProfile.schoolId) watchCurrentSchool(currentProfile.schoolId, () => authCallback(currentProfile));
    if (reconnect) {
      const gate = await getAuthGateStatus(currentProfile);
      if (!current()) return;
      if (!gate && unchanged && !currentProfile.mustChangePassword && getSubscriptionState(currentSchool).active
          && ["/marks", "/attendance"].includes(location.hash.slice(1).split("?")[0]) && document.querySelector(".shell")
          && !document.querySelector(".shell .empty-state, .shell .error-card, .shell [data-offline-page]")) {
        if (schoolChanged) window.dispatchEvent(new Event("school-changed"));
        return;
      }
    }
  }
  authCallback(currentProfile);
}

export function refreshSession() {
  if (authCallback && auth.currentUser) return resolveSession(auth.currentUser, true);
}

export function onAuthChange(callback) {
  authCallback = callback;
  const off = onAuthStateChanged(auth, user => resolveSession(user));
  return () => { attempt++; stopWatching(); off(); authCallback = null; };
}

let leaseUpdate = Promise.resolve();
function updateLease(user, profile) {
  const update = leaseUpdate.then(() => writeLease(user, profile));
  leaseUpdate = update.catch(() => {});
  return update;
}

async function writeLease(user, profile) {
  const current = () => user === auth.currentUser && user === liveSession
    && currentProfile && scopeOf(profile) === scopeOf(currentProfile);
  if (!current()) return;
  if (profile.mustChangePassword || !getSubscriptionState(currentSchool).active || profile.status !== "active"
      || profile.role === "super_admin" || !profile.schoolId || profile.schoolId !== currentSchool?.id) {
    await forgetWorkspace().catch(() => {});
    return;
  }
  if (!pendingConsent && !offlineState().suspended && currentSchool === savedSchool && user === savedUser) return;
  try {
    const { claims } = await waitForConnection(() => user.getIdTokenResult());
    if (!current() || !getSubscriptionState(currentSchool).active) return;
    const school = currentSchool;
    const expiry = school.subscriptionStatus === "trial" ? school.trialExpiresAt : school.subscriptionExpiresAt;
    let until = Math.min(Date.now() + 86400000, expiry?.toMillis?.() ?? Date.parse(expiry));
    if (profile.role === "admin" || profile.twoFactorEnabled) {
      if (claims.firebase?.sign_in_provider !== "custom" || claims.sessionVersion !== 2 ||
          claims.securityGeneration !== (profile.securityGeneration || 0)) return;
      if (profile.role === "admin") until = Math.min(until, claims.deviceApprovedUntilMs || 0);
      if (profile.twoFactorEnabled) until = Math.min(until, claims.twoFactorVerifiedUntilMs || 0);
    }
    const stored = await rememberWorkspace(user, profile, school, until, pendingConsent);
    if (!current()) return;
    savedSchool = school;
    savedUser = user;
    if (!stored && pendingConsent) window.dispatchEvent(new Event("offline-storage-failed"));
    pendingConsent = false;
  } catch {
    window.dispatchEvent(new Event("offline-storage-failed"));
  }
}
let savedSchool, savedUser;

async function fetchProfile(uid) {
  const snap = await getDoc(doc(db, "users", uid));
  if (!snap.exists()) return null;
  return { ...snap.data(), uid };
}

let ownershipAcceptance;

async function fetchSignInProfile(user) {
  const profile = await fetchProfile(user.uid);
  if (profile || !user.uid.startsWith("invite-")) return profile;
  if (ownershipAcceptance?.uid === user.uid) return ownershipAcceptance.promise;

  const promise = requestOwnershipInvitation(user, { action: "accept" })
    .then(() => fetchProfile(user.uid))
    .finally(() => {
      if (ownershipAcceptance?.promise === promise) ownershipAcceptance = null;
    });
  ownershipAcceptance = { uid: user.uid, promise };
  return promise;
}

async function fetchSchool(schoolId) {
  const snap = await getDoc(doc(db, "schools", schoolId));
  if (!snap.exists()) return null;
  return { ...snap.data(), id: schoolId };
}

export function getCurrentProfile() {
  return currentProfile;
}

// The logged-in user's own school doc, including its subscription fields
// - read by router.js's lock gate. Not cached via query-cache.js like most
// other reads, on purpose: the whole point is this can't go stale for
// 'longer than a page render, since it's the thing deciding whether the
// app is locked.
export function getCurrentSchool() {
  return currentSchool;
}

// And on explicit sign-in/switch: refresh currentSchool if we have one.
// Called right after fetchProfile() inside login() below and after any
export async function refreshCurrentSchool() {
  if (!currentProfile?.schoolId) return null;
  try {
    const owner = currentProfile;
    const previous = currentSchool;
    const school = await waitForConnection(() => fetchSchool(owner.schoolId));
    if (owner !== currentProfile) return null;
    if (previous !== currentSchool) return currentSchool;
    if (school) updateCurrentSchool(school);
    else currentSchool = null;
    if (currentSchool) {
      if (!unsubscribeSchoolListener && typeof navigator !== "undefined" && navigator.onLine) {
        watchCurrentSchool(currentProfile.schoolId, () => {
          import("../router.js").then(({ renderRoute }) => renderRoute()).catch(() => {});
        });
      }
    }
  } catch (err) {
    console.error("auth.service: refreshCurrentSchool failed:", err);
  }
  return currentSchool;
}

// The school the logged-in user belongs to (null for super_admin, who
// isn't scoped to any single school). Every service that reads/writes
// school data calls this rather than taking a schoolId as a parameter,
// so views don't need to thread it through everywhere.
export function getCurrentSchoolId() {
  return currentProfile?.schoolId || null;
}

export function isSuperAdmin() {
  return currentProfile?.role === "super_admin";
}

export async function login(email, password, trustDevice = false) {
  if (disconnected()) throw new Error("Reconnect to the internet to sign in.");
  pendingConsent = trustDevice;
  let cred;
  try {
    cred = await signInWithEmailAndPassword(auth, email, password);
  } catch (error) {
    pendingConsent = false;
    throw error;
  }
  let profile, school;
  try {
    ({ profile, school } = await loadSession(cred.user));
  } catch (err) {
    await signOutSecuritySession();
    throw err;
  }
  if (!profile) {
    await signOutSecuritySession();
    throw new Error("Account has no role profile. Contact the administrator.");
  }
  if (["suspended", "inactive"].includes(profile.status)) {
    await signOutSecuritySession();
    throw new Error(profile.status === "suspended" ? "This account has been suspended." : "This account is inactive.");
  }
  if (auth.currentUser !== cred.user) throw new Error("Sign-in changed. Please try again.");
  currentProfile = profile;
  currentSchool = school;
  liveSession = cred.user;
  void logAction(profile.uid, "login", "auth", null);

  // Admin/super_admin device-trust + 2FA gating is now entirely decided by
  // getAuthGateStatus() below, which router.js also calls on every
  // subsequent navigation/refresh - see that function's header for why
  // having a single source of truth (rather than login() and the router
  // each keeping their own copy of this logic) matters here specifically.
  const gate = await getAuthGateStatus(profile);
  if (gate?.type === "approval") return { ...profile, needsApproval: true, ...gate };
  if (gate?.type === "2fa") return { ...profile, needs2FA: true, ...gate };
  if (gate?.type === "device_limit") return { ...profile, needsDeviceLimit: true, ...gate };
  if (gate?.type === "registration_error") return { ...profile, needsRegistrationError: true, ...gate };
  return profile;
}

// ==========================================================================
// Single source of truth for "is this signed-in session actually allowed
// past the login screen." Called by login() (once, at sign-in) AND by
// router.js (on every render of every protected route).
//
// The reason both call this same function rather than each keeping their
// own copy: Firebase Auth's own session is fully live the instant
// signInWithEmailAndPassword resolves, regardless of any app-level
// device-trust/2FA concept - onAuthStateChanged fires globally and the
// router will try to render *something* independent of whatever login()
// returned. Before this, only login()'s one-time return value gated the
// UI, so a page refresh, a slow tab, or the router's own render cycle could
// reach the full app shell on an unapproved device with nothing rechecking
// on the way in. Now both call sites ask the same question, so the answer
// can't drift between them.
//
// Returns null when nothing is blocking (either the role isn't gated, or
// the device is trusted and 2FA - if enabled - was already verified this
// session). Otherwise returns { type: 'approval', uid, approvalId,
// fingerprint, deviceInfo } or { type: '2fa', uid }.
// ==========================================================================
let gateRequest = null;

function transientVerificationFailure(error) {
  return connectivityFailure(error) || [502, 503, 504].includes(error?.status) ||
    (error instanceof TypeError && /failed to fetch|networkerror|load failed/i.test(error.message));
}

export function getAuthGateStatus(profile) {
  if (!profile || profile.mustChangePassword) return null;
  const user = auth.currentUser;
  if (disconnected() || !liveSession && offlineState().suspended) {
    return canReadOffline(user, profile) ? null : { type: "registration_error", uid: profile.uid, needsSignIn: true };
  }
  if (gateRequest?.scope === scopeOf(profile) && gateRequest.user === user) return gateRequest.promise;
  const promise = checkSession(profile).finally(() => {
    if (gateRequest?.promise === promise) gateRequest = null;
  });
  gateRequest = { scope: scopeOf(profile), user, promise };
  return promise;
}

async function checkSession(profile, exchanged = false) {
  const user = auth.currentUser;
  const scope = scopeOf(profile);
  const hadProfile = Boolean(currentProfile);
  let active = true;
  let claims;
  const sameSession = () => user === auth.currentUser &&
    (currentProfile ? scopeOf(currentProfile) === scope : !hadProfile);
  const signInGate = { type: "registration_error", uid: profile.uid, needsSignIn: true };
  async function verify() {
    if (!user || user.uid !== profile.uid || !sameSession()) return signInGate;
    ({ claims } = await user.getIdTokenResult());
    if (!active || !sameSession()) return signInGate;
    return verifySessionGate(profile, claims);
  }

  try {
    const gate = await waitForConnection(async () => {
      try {
        return await verify();
      } catch (error) {
        if (!transientVerificationFailure(error) || requiresSessionSignIn(error) || disconnected() || !sameSession()) {
          throw error;
        }
        // Keep all callers on the shared gate while the service recovers.
        await new Promise(resolve => setTimeout(resolve, 1500));
        if (!active || !sameSession()) return signInGate;
        if (disconnected()) throw error;
        return verify();
      }
    }).finally(() => { active = false; });
    // Device approval and 2FA exchange the credential for the same UID.
    // Firebase can replace currentUser without a UID change notification.
    if (!exchanged && user !== auth.currentUser && auth.currentUser?.uid === profile.uid) {
      if (liveSession === user) liveSession = auth.currentUser;
      return checkSession(profile, true);
    }
    if (!sameSession()) return signInGate;
    if (!gate && user && liveSession?.uid === user.uid && liveSession !== user) liveSession = user;
    if (!gate && liveSession === user && currentProfile && scopeOf(profile) === scopeOf(currentProfile)) {
      await updateLease(user, profile).catch(() => window.dispatchEvent(new Event("offline-storage-failed")));
      if (user === auth.currentUser && user === liveSession && currentProfile && scopeOf(profile) === scopeOf(currentProfile)
          && !disconnected() && (profile.role === "super_admin" || getSubscriptionState(currentSchool).active)) {
        verifiedSession = { user, scope: scopeOf(profile), until: Math.min(
          Date.now() + 86400000,
          profile.role === "admin" ? claims.deviceApprovedUntilMs : Infinity,
          profile.twoFactorEnabled ? claims.twoFactorVerifiedUntilMs : Infinity,
        ) };
        resumeWorkspace();
        window.dispatchEvent(new Event("workspace-verified"));
      }
    } else if (gate) {
      verifiedSession = null;
      await forgetWorkspace({ keepLocked: true }).catch(() => {});
    }
    return gate;
  } catch (error) {
    if (!sameSession()) return signInGate;
    if (connectivityFailure(error)) {
      pauseWorkspace();
      liveSession = null;
      retryLater();
      if (canReadOffline(auth.currentUser, profile)) return null;
    } else {
      verifiedSession = null;
      if (requiresSessionSignIn(error)) await forgetWorkspace().catch(() => {});
    }
    return { type: "registration_error", uid: profile.uid, needsSignIn: requiresSessionSignIn(error) };
  }
}

async function verifySessionGate(profile, claims) {
  const verified = claims.firebase?.sign_in_provider === "custom" && claims.sessionVersion === 2
    && claims.securityGeneration === (profile.securityGeneration || 0);
  if (["admin", "super_admin"].includes(profile.role) && !(verified && claims.deviceApprovedUntilMs > Date.now())) {
    const fingerprint = generateDeviceFingerprint();
    const deviceInfo = getDeviceInfo();
    try {
      await registerTrustedDevice(profile.uid, fingerprint, deviceInfo);
    } catch (err) {
      if (err.code === "DEVICE_LIMIT" || (err.status === 403 && !err.code && err.message === "Trusted device limit reached.")) {
        return { type: "device_limit", uid: profile.uid, limit: TRUSTED_DEVICE_LIMIT };
      }
      if (err.code === "DEVICE_APPROVAL_REQUIRED" || (err.status === 403 && !err.code && err.message === "Approval from a trusted device is required.")) {
        const approvalId = await findOrCreatePendingApproval(profile.uid, fingerprint, deviceInfo);
        return { type: "approval", uid: profile.uid, approvalId, fingerprint, deviceInfo };
      }
      throw err;
    }
  }
  if (profile.twoFactorEnabled && !(verified && claims.twoFactorVerifiedUntilMs > Date.now())) {
    return { type: "2fa", uid: profile.uid };
  }
  return null;
}

export async function logout({ idle = false } = {}) {
  const uid = auth.currentUser?.uid || currentProfile?.uid;
  pendingConsent = false;
  verifiedSession = null;
  const cleanup = currentProfile ? [logAction(currentProfile.uid, "logout", "auth", null)] : [];
  try {
    const token = localStorage.getItem("eeskia_fcm_registration");
    if (token) {
      localStorage.removeItem("eeskia_fcm_registration");
      cleanup.push(import("./fcm.service.js").then(({ unregisterFCMToken }) => unregisterFCMToken(token)));
    }
  } catch {
    // Local storage can be unavailable. Firebase still needs to sign out.
  }
  // Audit and push cleanup must not block local sign-out if the session is already unusable.
  const finishCleanup = cleanup.length && Promise.race([
    Promise.allSettled(cleanup),
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ]);
  attempt++;
  stopWatching();
  if (idle && offlineState().pending) {
    await lockWorkspace().catch(() => forgetWorkspace().catch(() => {}));
    resetSession();
    authCallback?.(null);
  } else {
    await forgetWorkspace().catch(() => {});
  }
  await signOutSecuritySession(finishCleanup);
  currentProfile = null;
  currentSchool = null;
  if (uid) clear2FAVerification(uid);
  syncSchoolIdCookie(null);
  clearPostLoginRedirect();
  clearReadCache();
}

export function requestPasswordReset(email) {
  return sendPasswordResetEmail(auth, email);
}

export async function changeOwnPassword(currentPassword, newPassword) {
  if (!auth.currentUser || !currentProfile) throw new Error("Not signed in.");

  // If a current password is provided, re-authenticate to satisfy Firebase's
  // requires-recent-login security requirement without needing to log out.
  if (currentPassword && auth.currentUser.email) {
    const cred = EmailAuthProvider.credential(auth.currentUser.email, currentPassword);
    await reauthenticateWithCredential(auth.currentUser, cred);
  } else {
    await auth.currentUser.getIdToken(true);
  }

  await updatePassword(auth.currentUser, newPassword);

  if (currentProfile.mustChangePassword) {
    await setDoc(doc(db, "users", currentProfile.uid), { mustChangePassword: false }, { merge: true });
    currentProfile = { ...currentProfile, mustChangePassword: false };
  }

  // Register this device as trusted upon changing password
  try {
    const fingerprint = generateDeviceFingerprint();
    const deviceInfo = getDeviceInfo();
    const primaryDevice = await getPrimaryDevice(currentProfile.uid);
    const isPrimary = !primaryDevice || primaryDevice.id === fingerprint;
    await registerTrustedDevice(currentProfile.uid, fingerprint, deviceInfo, isPrimary);
    await triggerPasswordChangeAlert(deviceInfo);
  } catch (deviceErr) {
    console.error("Trusted device registration failed during password change:", deviceErr);
  }

  await logAction(currentProfile.uid, "change_password", "auth", null);
  return currentProfile;
}

async function triggerPasswordChangeAlert(deviceInfo) {
  try {
    const idToken = await auth.currentUser?.getIdToken(true);
    if (!idToken) return;
    const deviceSummary = `${deviceInfo?.browser || "Browser"} on ${deviceInfo?.os || "Device"}`;
    const origin = typeof window !== "undefined" ? window.location.origin : "https://eeskia.iskify360.tech";
    const response = await fetch("/.netlify/functions/notify-password-changed", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ deviceSummary, origin }),
    });
    if (!response.ok) {
      const details = await response.text().catch(() => "");
      console.warn(`Failed to dispatch password change alert: ${response.status}${details ? ` - ${details}` : ""}`);
    }
  } catch (err) {
    console.warn("Password change alert dispatch failed:", err);
  }
}

// Used by the forced "you must set a new password" screen every fresh
// account (created by an admin, or by createSchool for a school's first
// admin) lands on until this runs once. Rotates the temp/handed-out
// password for a real secret only the user knows, then clears the flag
// so future logins go straight through.
export async function completeForcedPasswordChange(newPassword) {
  if (!auth.currentUser || !currentProfile) throw new Error("Not signed in.");
  // Force a fresh ID token before this sensitive call. Firebase requires a
  // genuinely recent sign-in for password changes; on a single-page app the
  // in-memory token can otherwise sit unrefreshed across a lot of in-app
  // navigation (no full reload ever happens), which is what was causing
  // 400s here until the page was manually refreshed. Refreshing it
  // ourselves means people never have to figure that out.
  await auth.currentUser.getIdToken(true);
  await updatePassword(auth.currentUser, newPassword);
  await setDoc(doc(db, "users", currentProfile.uid), { mustChangePassword: false }, { merge: true }); 
  currentProfile = { ...currentProfile, mustChangePassword: false };
  
  // Register this device as the primary trusted device. This is the first
  // device to know the real password, so it's the natural choice for the
  // "primary" that approves future logins from unknown devices.
  try {
    const fingerprint = generateDeviceFingerprint();
    const deviceInfo = getDeviceInfo();
    await registerTrustedDevice(currentProfile.uid, fingerprint, deviceInfo, true);
    await triggerPasswordChangeAlert(deviceInfo);
  } catch (deviceErr) {
    // Non-fatal: if device registration fails (e.g. Firestore hiccup),
    // the user still gets in - they'll just be asked to approve their own
    // device on the next login, which self-heals the situation.
    console.error("Primary device registration failed:", deviceErr);
  }

  await logAction(currentProfile.uid, "forced_password_change", "auth", null);
  return currentProfile;
}

/**
 * Admin action: create a login for a staff/parent/student without ending the
 * admin's own session. Firebase's client SDK signs in as whoever it creates,
 * so we spin up a throwaway secondary app instance just for this call.
 * (For heavier volume, move this to a Cloud Function with the Admin SDK.)
 */
export async function createUserAccount({ fullName, email, role, tempPassword, schoolId }) {
  const secondary = initializeApp(firebaseApp.options, `secondary-${Date.now()}`);
  attachAppCheck(secondary);
  const secondaryAuth = getAuth(secondary);
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, email, tempPassword);
    await setDoc(doc(db, "users", cred.user.uid), {
      fullName,
      email,
      role,
      schoolId: schoolId || getCurrentSchoolId(),
      status: "active",
      mustChangePassword: true,
      createdAt: serverTimestamp(),
    });
    invalidate(schoolUsersCacheKey(schoolId || getCurrentSchoolId()));
    await logAction(currentProfile?.uid, "create_user", "users", cred.user.uid);
    return cred.user.uid;
  } finally {
    await signOut(secondaryAuth);
    await deleteApp(secondary);
  }
}

function schoolUsersCacheKey(schoolId) {
  return `school_users:${schoolId}`;
}

export async function listSchoolUsers(forceRefresh = false) {
  const schoolId = getCurrentSchoolId();
  if (!schoolId) return [];
  // Read by the Audit Trail (to label each log with who did it) and by User
  // Management on every render - same cache-with-forceRefresh pattern as
  // listClasses()/listSubjects() in academic.service.js. Cleared entirely on
  // logout via clearReadCache() above, same as every other cached list.
  if (forceRefresh) invalidate(schoolUsersCacheKey(schoolId));
  return cached(schoolUsersCacheKey(schoolId), 5 * 60_000, async () => {
    const snap = await getDocs(query(collection(db, "users"), where("schoolId", "==", schoolId)));
    return snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
  });
}

export async function setUserStatus(actingUserId, uid, status) {
  if (uid === actingUserId && status === "suspended") {
    throw new Error("You cannot suspend your own account.");
  }
  await setDoc(doc(db, "users", uid), { status }, { merge: true });
  invalidate(schoolUsersCacheKey(getCurrentSchoolId()));
  await logAction(actingUserId, `${status}_user`, "users", uid);
}

/**
 * Transfers complete administrative ownership to a new person.
 * Creates a new admin account, demotes the current one, and forces a logout.
 */
export async function transferSchoolOwnership(currentAdminUid, { fullName, email, tempPassword }) {
  const schoolId = getCurrentSchoolId();
  if (!schoolId) throw new Error("No active school context.");

  // 1. Create the new admin account
  const newAdminUid = await createUserAccount({
    fullName,
    email,
    role: "admin",
    tempPassword,
    schoolId
  });

  // 2. Demote the current admin
  await setDoc(doc(db, "users", currentAdminUid), { 
    role: "former_admin", 
    status: "inactive" 
  }, { merge: true });

  invalidate(schoolUsersCacheKey(schoolId));
  
  // 3. Log the action
  await logAction(currentAdminUid, "transfer_ownership", "schools", schoolId);

  // 4. Sign out the current admin
  await signOutSecuritySession();
}

export const ROLES = [
  { value: "admin", label: "School Administrator" },
  { value: "super_admin", label: "Platform Administrator"},
  { value: "principal", label: "Principal" },
  { value: "deputy_principal", label: "Deputy Principal" },
  { value: "academic_master", label: "Academic Master/Mistress" },
  { value: "class_teacher", label: "Class Teacher" },
  { value: "subject_teacher", label: "Subject Teacher" },
  { value: "bursar", label: "Bursar/Accountant" },
  { value: "registrar", label: "Registrar" },
  { value: "parent", label: "Parent" },
  { value: "student", label: "Student" },
];
