import { disconnected, offlineState, readSnapshot, removeSnapshot, saveSnapshot } from "./offline-store.js";

try { localStorage.removeItem("jss_last_known_aggregates"); } catch {}
const store = new Map();
const flights = new Map();
const versions = new Map();
const invalidated = new Set();
let session = 0;

export function connectivityFailure(error) {
  return ["unavailable", "deadline-exceeded", "auth/network-request-failed"].includes(error?.code);
}

export async function bounded(promise, timeoutMs = 8000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error("Connection timed out."), { code: "deadline-exceeded" })), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

function unavailable() {
  return Object.assign(new Error("Reconnect to load this data for the first time."), { code: "unavailable" });
}

function read(key, ttl, fetchFn, timeout) {
  const previous = store.get(key);
  const offline = disconnected() || offlineState().suspended;
  if (!offline && previous?.expiresAt > Date.now()) return Promise.resolve({ value: previous.value, stale: false });
  if (flights.has(key)) return flights.get(key);

  const owner = session;
  const version = versions.get(key) || 0;
  const current = () => owner === session && version === (versions.get(key) || 0);
  function check() {
    if (!current()) throw Object.assign(new Error("This request is out of date."), { code: "cancelled" });
  }

  const request = Promise.resolve().then(async () => {
    check();
    try {
      if (offline) throw unavailable();
      const value = await bounded(Promise.resolve().then(fetchFn), timeout);
      check();
      if (disconnected() || offlineState().suspended) throw unavailable();
      invalidated.delete(key);
      store.set(key, { value, expiresAt: Date.now() + ttl });
      await saveSnapshot(key, value, current).catch(() => {
        window.dispatchEvent(new Event("offline-storage-failed"));
      });
      check();
      return { value, stale: false };
    } catch (error) {
      check();
      if (!connectivityFailure(error)) {
        invalidate(key);
        throw error;
      }
      if (!offline) globalThis.window?.dispatchEvent(new Event("connection-suspect"));
      if (previous) return { value: previous.value, stale: true };
      if (invalidated.has(key)) throw error;
      const value = await bounded(readSnapshot(key), 3000).catch(() => undefined);
      check();
      if (value === undefined) throw error;
      store.set(key, { value, expiresAt: 0 });
      return { value, stale: true };
    }
  }).finally(() => {
    if (flights.get(key) === request) flights.delete(key);
  });
  flights.set(key, request);
  return request;
}

export async function cached(key, ttlMs, fetchFn) {
  return (await read(key, ttlMs, fetchFn, 6000)).value;
}

export async function cachedWithFallback(key, fetchFn, fallback, timeoutMs = 4000, ttlMs = 0) {
  try {
    return await read(key, ttlMs, fetchFn, timeoutMs);
  } catch (error) {
    if (!connectivityFailure(error)) throw error;
    return { value: fallback, stale: fallback === null };
  }
}

function fence(key) {
  versions.set(key, (versions.get(key) || 0) + 1);
  flights.delete(key);
}

export function invalidate(key) {
  fence(key);
  store.delete(key);
  invalidated.add(key);
  void removeSnapshot(key).catch(() => {});
}

export function invalidatePrefix(prefix) {
  for (const key of new Set([...store.keys(), ...flights.keys()])) {
    if (key.startsWith(prefix)) invalidate(key);
  }
}

export function expireReads() {
  session++;
  flights.clear();
  for (const entry of store.values()) entry.expiresAt = 0;
}

export function clearAll() {
  session++;
  store.clear();
  flights.clear();
  versions.clear();
  invalidated.clear();
  globalThis.window?.dispatchEvent(new Event("read-cache-reset"));
}

export function getLastKnown(key) { return store.get(key)?.value; }

export async function setLastKnown(key, value) {
  fence(key);
  invalidated.delete(key);
  store.set(key, { value, expiresAt: 0 });
  const version = versions.get(key);
  const owner = session;
  await saveSnapshot(key, value, () => owner === session && versions.get(key) === version).catch(() => {});
}
