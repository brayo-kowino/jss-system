// Only the explicitly trusted Firebase session may reopen a school workspace.
// The non-exportable browser key protects stored values against casual inspection.
// The server always authorizes writes. A compromised browser is not a trust boundary.
import { openDB } from "idb";
import { connectionQuality } from "./connectivity.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const allowed = /^(students|classes|subjects|assessments|marks|marks_by_assessment|attendance|school_settings|my_teacher|teachers|periods|timetable_master|timetable_room_mode):/;
let database, active, generation = 0;
let pending = new Map();
let problem = "";
let deadline;
let suspended = false;
const pick = (data, fields) => Object.fromEntries(fields.filter(field => field in data).map(field => [field, data[field]]));
const schoolFields = ["id", "schoolName", "motto", "logoUrl", "themeColor", "secondaryColor", "themeId", "status", "subscriptionStatus",
  "subscriptionExpiresAt", "subscriptionPlan", "trialExpiresAt", "currentAcademicYear", "currentTerm", "terms",
  "gradingScale", "curriculumMode", "canComputeOrGenerate", "termBegins", "closingDate", "openingDate"];
function forStorage(key, value) {
  if (key.startsWith("students:")) return value.map(student =>
    pick(student, ["id", "fullName", "grade", "stream", "status", "admissionNumber"]));
  if (key.startsWith("school_settings:")) return pick(value, schoolFields);
  const teacher = data => pick(data, ["id", "userId", "fullName", "status", "teachingAssignments", "homeroom", "grade", "stream"]);
  if (key.startsWith("teachers:")) return value.map(teacher);
  if (key.startsWith("my_teacher:") && value) return teacher(value);
  return value;
}

export function disconnected() {
  return globalThis.navigator?.onLine === false || ["offline", "reconnecting"].includes(connectionQuality());
}

export function requireOnline() {
  if (disconnected() || globalThis.window?.__eeskiaEmergencyLockdown || suspended) {
    throw Object.assign(new Error("Reconnect and verify your session before saving."), { code: "unavailable" });
  }
}

function storage() {
  return database ||= openDB("eeskia-private-v1", 1, {
    upgrade(db) { db.createObjectStore("data"); },
  }).catch(error => { database = null; throw error; });
}

function signal() {
  globalThis.window?.dispatchEvent(new Event("workspace-change"));
}

export function offlineState() {
  return { trusted: !!active && active.until > Date.now(), pending: pending.size, problem, suspended };
}

export function pauseWorkspace() {
  suspended = true;
  signal();
}

export function resumeWorkspace() {
  suspended = false;
  signal();
}

function identity(user) {
  if (!user?.uid || !user.metadata?.lastSignInTime) return null;
  return JSON.stringify([user.uid, user.metadata.lastSignInTime]);
}

export function scopeOf(profile) {
  return JSON.stringify([profile.uid, profile.schoolId, profile.role, profile.securityGeneration || 0, !!profile.twoFactorEnabled]);
}

function valid(owner) {
  return owner && owner === active && owner.until > Date.now() && owner.start <= Date.now()
    && !globalThis.window?.__eeskiaEmergencyLockdown;
}

function parameters(owner, name, iv) {
  // An idle lock may preserve drafts for the same freshly verified account.
  // Read snapshots and the access grant always belong to one login only.
  const binding = name.startsWith("draft:") ? owner.draftId : owner.id;
  return { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify([binding, owner.scope, name])) };
}

async function seal(owner, name, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const json = JSON.stringify(value, (_, v) => v?.toMillis ? { seconds: v.seconds, nanoseconds: v.nanoseconds } : v);
  const data = await crypto.subtle.encrypt(parameters(owner, name, iv), owner.key, encoder.encode(json));
  return { iv, data, revision: crypto.randomUUID() };
}

async function unseal(owner, name, row) {
  const data = await crypto.subtle.decrypt(parameters(owner, name, row.iv), owner.key, row.data);
  return JSON.parse(decoder.decode(data), (_, value) => {
    if (typeof value?.seconds === "number" && typeof value.nanoseconds === "number") {
      const ms = value.seconds * 1000 + value.nanoseconds / 1e6;
      return { ...value, toDate: () => new Date(ms), toMillis: () => ms };
    }
    return value;
  });
}

function reset() {
  generation++;
  active = null;
  clearTimeout(deadline);
  pending = new Map();
  problem = "";
  signal();
}

export async function forgetWorkspace({ keepLocked = false } = {}) {
  reset();
  if (typeof indexedDB === "undefined") return;
  const db = await storage();
  const tx = db.transaction("data", "readwrite");
  if (!keepLocked || !(await tx.store.get("session"))?.locked) await tx.store.clear();
  await tx.done;
}

// The idle timer must sign out without a blocking prompt. Keep only pending
// drafts and a non-exportable key. There is no offline grant after locking.
export async function lockWorkspace() {
  const owner = active;
  if (!owner || !pending.size) return forgetWorkspace();
  reset();
  const db = await storage();
  const tx = db.transaction("data", "readwrite");
  const session = await tx.store.get("session");
  if (session?.id !== owner.id || session.scope !== owner.scope) return;
  await tx.store.delete(IDBKeyRange.bound("read:", "read;"));
  await tx.store.put({ locked: true, scope: owner.scope, draftId: owner.draftId, key: owner.key, until: owner.until }, "session");
  await tx.done;
}

async function load(owner, token) {
  const db = await storage();
  const drafts = new Map();
  if (active?.id === owner.id && active.scope === owner.scope && token === generation) {
    // Keep an ongoing upload bound to the same account through revalidation.
    Object.assign(active, owner);
    owner = active;
  }
  const names = await db.getAllKeys("data", IDBKeyRange.bound("draft:", "draft;"));
  for (const name of names) {
    const row = await db.get("data", name);
    if (row) drafts.set(name, { value: await unseal(owner, name, row), revision: row.revision });
  }
  if (token !== generation || owner.until <= Date.now()) return false;
  active = owner;
  pending = drafts;
  clearTimeout(deadline);
  deadline = setTimeout(() => {
    if (active === owner) {
      pauseWorkspace();
      globalThis.window?.dispatchEvent(new Event("workspace-expired"));
    }
  }, Math.max(0, owner.until - Date.now()));
  signal();
  return true;
}

export async function rememberWorkspace(user, profile, school, until, consent = false) {
  const id = identity(user);
  if (!id || !globalThis.indexedDB || !crypto.subtle || !(until > Date.now())) return false;
  const token = generation;
  const db = await storage();
  const old = await db.get("data", "session");
  const scope = scopeOf(profile);
  const same = old?.id === id && old.scope === scope;
  const recover = old?.locked && old.scope === scope && old.until > Date.now();
  if (!same && !recover && !consent) {
    if (old && token === generation) await forgetWorkspace();
    return false;
  }
  const key = same || recover ? old.key : await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const draftId = same || recover ? old.draftId : crypto.randomUUID();
  // A verified online sign-in can recover drafts from an existing grant.
  if (recover && !consent) until = Math.min(until, old.until);
  const owner = { id, scope, draftId, key, start: Date.now(), until };
  const lease = await seal(owner, "session", {
    profile: pick(profile, ["uid", "schoolId", "role", "fullName", "email", "status", "securityGeneration", "twoFactorEnabled", "mustChangePassword"]),
    school: pick(school, schoolFields), start: owner.start, until,
  });
  if (token !== generation) return false;
  const tx = db.transaction("data", "readwrite");
  if (!same && !recover) await tx.store.clear();
  await tx.store.put({ id, scope, draftId, key, lease }, "session");
  await tx.done;
  return load(owner, token);
}

export async function restoreWorkspace(user) {
  try { if (globalThis.localStorage?.getItem("eeskia_lockdown") === "1") return null; } catch { return null; }
  const token = generation;
  const id = identity(user);
  if (!id || !globalThis.indexedDB) return null;
  const owner = await (await storage()).get("data", "session");
  if (!owner || owner.locked || owner.id !== id) return null;
  const { profile, school, start, until } = await unseal(owner, "session", owner.lease);
  if (scopeOf(profile) !== owner.scope || profile.uid !== user.uid || !school?.id || profile.schoolId !== school.id
      || profile.status !== "active" || profile.mustChangePassword || profile.role === "super_admin"
      || !(start <= Date.now() && Date.now() < until)) return null;
  if (!await load({ ...owner, start, until }, token)) return null;
  pauseWorkspace();
  return { profile, school };
}

export function trustedFor(user, profile) {
  return !!valid(active) && active.id === identity(user) && active.scope === scopeOf(profile);
}

async function change(owner, name, row, revision) {
  const db = await storage();
  if (!valid(owner)) throw new Error("Offline session expired. Reconnect to continue.");
  const tx = db.transaction("data", "readwrite");
  const session = await tx.store.get("session");
  if (session?.id !== owner.id || session.scope !== owner.scope || !valid(owner)) throw new Error("Account changed.");
  if (revision !== undefined && ((await tx.store.get(name))?.revision ?? null) !== revision) return false;
  if (row) await tx.store.put(row, name);
  else await tx.store.delete(name);
  await tx.done;
  return owner === active;
}

export async function saveSnapshot(key, value, current) {
  const owner = active;
  if (!valid(owner) || !allowed.test(key)) return;
  const name = "read:" + key;
  const row = await seal(owner, name, { saved: Date.now(), value: forStorage(key, value) });
  if (current()) await change(owner, name, row);
}

export async function readSnapshot(key) {
  return (await readSnapshotEntry(key))?.value;
}

// The offline home uses the original save time. Opening a cached copy
// never makes it appear to have been refreshed.
export async function readSnapshotEntry(key, profile) {
  const owner = active;
  if (profile && owner?.scope !== scopeOf(profile)) return;
  if (!valid(owner) || !allowed.test(key)) return;
  const name = "read:" + key;
  const row = await (await storage()).get("data", name);
  if (row && valid(owner)) {
    const data = await unseal(owner, name, row);
    if (valid(owner) && data.saved <= Date.now() && Date.now() - data.saved < 86400000) return data;
  }
}

export async function snapshotKeys(profile) {
  const owner = active;
  if (!valid(owner) || owner.scope !== scopeOf(profile)) return new Set();
  const db = await storage();
  const keys = await db.getAllKeys("data", IDBKeyRange.bound("read:", "read;"));
  return valid(owner) ? new Set(keys.map(key => key.slice(5)).filter(key => allowed.test(key))) : new Set();
}

export async function removeSnapshot(key) {
  if (valid(active) && allowed.test(key)) await change(active, "read:" + key, null);
}

export function draftFor(key) {
  if (valid(active)) return pending.get("draft:" + key)?.value;
}

export async function storeDraft(key, value) {
  const owner = active;
  if (!valid(owner) || JSON.parse(owner.scope)[0] !== value.uid || JSON.parse(owner.scope)[1] !== value.schoolId) {
    throw new Error("Reconnect to save. Offline storage requires a trusted device.");
  }
  const name = "draft:" + key;
  const previous = pending.get(name)?.revision ?? null;
  const row = await seal(owner, name, value);
  if (!await change(owner, name, row, previous)) throw new Error("This draft changed in another tab. Reopen the class before saving.");
  pending.set(name, { value, revision: row.revision });
  signal();
}

export function pendingDrafts() {
  return valid(active) ? [...pending.values()] : [];
}

export async function discardDraft(key, revision) {
  const name = "draft:" + key;
  if (flushing || pending.get(name)?.revision !== revision || !await change(active, name, null, revision)) {
    throw new Error("Draft changed or is syncing. Try again after it finishes.");
  }
  pending.delete(name);
  if (!pending.size) problem = "";
  signal();
}

let flushing;
export function flushDrafts(send) {
  if (flushing) return flushing;
  const owner = active;
  if (!valid(owner) || !pending.size) return Promise.resolve();
  const run = async () => {
    problem = "";
    for (const [name, entry] of pending) {
      if (!valid(owner) || disconnected() || suspended) break;
      try {
        const db = await storage();
        const row = await db.get("data", name);
        if (!valid(owner) || pending.get(name) !== entry) continue;
        if (row?.revision !== entry.revision) {
          if (!row && pending.get(name) === entry) pending.delete(name);
          continue;
        }
        requireOnline();
        await send(entry.value);
        if (await change(owner, name, null, entry.revision) && pending.get(name)?.revision === entry.revision) {
          pending.delete(name);
          globalThis.window?.dispatchEvent(new Event("classwork-synced"));
        }
      } catch (err) {
        if (owner !== active) break;
        problem = err.message || "Could not sync. Reconnect and retry.";
      }
    }
    signal();
  };
  flushing = (navigator.locks ? navigator.locks.request("eeskia-drafts", run) : run())
    .finally(() => { flushing = null; });
  return flushing;
}
