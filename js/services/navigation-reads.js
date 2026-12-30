// Reuse confirmed results across short trips between screens. Only keep a
// subscription while it is useful. Never substitute a disk result for a
// denied, unconfirmed or offline query. Transactional checks bypass this pool.
import { onSnapshot } from "./firestore.js";
import { getCurrentProfile, getCurrentSchoolId } from "./auth.service.js";
import { requireOnline } from "./offline-store.js";
import { offlineError } from "./connection-wait.js";
import { watchSlowOperation } from "../components/slow-operation.js";

const pool = new Map();
const RETAIN_MS = 45000;
const MAX_IDLE = 32;
const cancelled = () => Object.assign(new Error("The request is no longer current."), { code: "cancelled" });

export function readIdentity() {
  const p = getCurrentProfile();
  const school = getCurrentSchoolId();
  if (!school || !p?.uid || p.schoolId !== school || p.mustChangePassword || (p.status && p.status !== "active")) {
    throw Object.assign(new Error("Verify your school account first."), { code: "unauthenticated" });
  }
  return JSON.stringify([school, p.uid, p.role, p.securityGeneration, p.twoFactorEnabled]);
}

function close(entry, error = cancelled()) {
  if (pool.get(entry.key) !== entry) return;
  pool.delete(entry.key);
  clearTimeout(entry.timer);
  entry.stop?.();
  entry.reject?.(error);
}

export function releaseReads(group, error) {
  for (const entry of pool.values()) {
    if (!group || group === entry.group) close(entry, error);
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("offline", () => releaseReads(undefined, offlineError()));
  for (const event of ["read-cache-reset", "eeskia-platform-lockdown", "workspace-expired"]) {
    window.addEventListener(event, () => releaseReads());
  }
  window.addEventListener("workspace-change", () => {
    try { requireOnline(); } catch (error) { releaseReads(undefined, error); }
  });
}

function pending(entry) {
  entry.snapshot = null;
  entry.ready = new Promise((resolve, reject) => { entry.resolve = resolve; entry.reject = reject; });
  // An idle listener can lose confirmation without anyone currently waiting.
  entry.ready.catch(() => {});
}

function retain(entry) {
  clearTimeout(entry.timer);
  if (entry.waiters) return;
  entry.timer = setTimeout(() => close(entry), RETAIN_MS);
  entry.timer.unref?.();
}

export async function confirmedRead(group, parts, reference, { refresh = false } = {}) {
  requireOnline();
  const owner = readIdentity();
  const key = JSON.stringify([owner, group, ...parts]);
  let entry = pool.get(key);
  if (refresh && entry?.snapshot) {
    close(entry);
    entry = null;
  }
  if (!entry) {
    entry = { group, key, owner, parts };
    pool.set(key, entry);
    pending(entry);
    try {
      entry.stop = onSnapshot(reference, { includeMetadataChanges: true }, snap => {
        if (pool.get(key) !== entry) return;
        if (snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) {
          if (entry.snapshot) { pending(entry); retain(entry); }
          return;
        }
        const initial = !entry.snapshot;
        entry.snapshot = snap;
        entry.resolve?.();
        entry.resolve = entry.reject = null;
        if (initial) retain(entry);
      }, error => close(entry, error));
    } catch (error) { close(entry, error); throw error; }
  }
  if (pool.get(key) !== entry) { entry.stop?.(); await entry.ready; throw cancelled(); }
  entry.waiters = (entry.waiters || 0) + 1;
  clearTimeout(entry.timer);
  const finishWaiting = entry.snapshot ? null : watchSlowOperation();
  try {
    while (!entry.snapshot && pool.get(key) === entry) await entry.ready;
    requireOnline();
    if (pool.get(key) !== entry || owner !== readIdentity()) throw cancelled();
    pool.delete(key);
    pool.set(key, entry);
    return entry.snapshot;
  } finally {
    finishWaiting?.();
    entry.waiters--;
    if (!entry.waiters && pool.get(key) === entry) retain(entry);
    for (const item of pool.values()) {
      if (pool.size <= MAX_IDLE) break;
      if (!item.waiters && item.snapshot) close(item);
    }
  }
}

// A narrower view may use an already active, server-confirmed superset.
// Return undefined for a miss, keeping an empty confirmed query distinct.
export function currentRows(group, parts) {
  requireOnline();
  const owner = readIdentity();
  const entry = typeof parts === "function"
    ? [...pool.values()].find(item => item.owner === owner && item.group === group && item.snapshot && parts(item.parts))
    : pool.get(JSON.stringify([owner, group, ...parts]));
  if (!entry?.snapshot) return undefined;
  retain(entry);
  return entry.snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
}

export async function confirmedRows(group, parts, reference, options) {
  const snap = await confirmedRead(group, parts, reference, options);
  return snap.docs.map(doc => ({ ...doc.data(), id: doc.id }));
}
