import { toast } from "../utils.js";

let session = 0;
const store = new Map(); // key -> { data, expiresAt }

function connectivityFailure(error) {
  if (["permission-denied", "unauthenticated"].includes(error?.code)) return false;
  return ["unavailable", "deadline-exceeded"].includes(error?.code)
    || (!error?.code && typeof navigator !== "undefined" && !navigator.onLine);
}

/**
 * Returns the cached value for `key` if it hasn't expired yet; otherwise
 * calls `fetchFn`, caches the result for `ttlMs`, and returns it.
 * If fetchFn fails (or returns empty while offline), falls back to the
 * last successful value in this session when the network is unavailable.
 */
export async function cached(key, ttlMs, fetchFn) {
  const owner = session;
  const hit = store.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.data;
  try {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("offline_no_cache")), 4000);
    });
    const fetchPromise = Promise.resolve().then(fetchFn);
    const data = await Promise.race([fetchPromise, timeoutPromise]).finally(() => clearTimeout(timer));
    
    if (owner !== session) throw new Error("The signed-in account changed.");
    const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
    const isEmptyArray = Array.isArray(data) && data.length === 0;
    const isNull = data === null;
    if (isOffline && (isEmptyArray || isNull) && lastKnown.has(key)) {
      const fallback = lastKnown.get(key);
      store.set(key, { data: fallback, expiresAt: Date.now() + ttlMs });
      return fallback;
    }
    if ((isOffline && (isEmptyArray || isNull)) && !lastKnown.has(key)) {
       throw new Error("offline_no_cache");
    }
    store.set(key, { data, expiresAt: Date.now() + ttlMs });
    if (data !== undefined && data !== null) {
      if (!Array.isArray(data) || data.length > 0 || !lastKnown.has(key)) {
        setLastKnown(key, data);
      }
    }
    return data;
  } catch (err) {
    if (owner === session && connectivityFailure(err) && lastKnown.has(key)) {
      const fallback = lastKnown.get(key);
      store.set(key, { data: fallback, expiresAt: Date.now() + ttlMs });
      return fallback;
    }
    if (owner === session && !connectivityFailure(err)) invalidate(key);
    if (err.message === "offline_no_cache" || (typeof navigator !== "undefined" && !navigator.onLine)) {
      toast("We genuinely need an internet connection for this.", "error");
      throw new Error("We genuinely need an internet connection to load this data.");
    }
    throw err;
  }
}

// Separate from the TTL cache above, and never consulted to skip a fetch -
// this only remembers the last value each key resolved to, for as long as
// the tab's been open, purely as a fallback when a fetch fails outright
// (e.g. offline, or a server-only aggregate query like getCountFromServer/
// getAggregateFromServer that has no cache of its own to fall back to).
//
// Discard legacy disk snapshots on upgrade. Records belong to the current session.
try { localStorage.removeItem("jss_last_known_aggregates"); } catch {}
const lastKnown = new Map();

/**
 * Calls `fetchFn`. On success, remembers the result under `key` (for future
 * failures) and returns { value, stale: false }. On failure, returns the
 * last value that ever succeeded for `key`, tagged { value, stale: true },
 * instead of propagating the error or silently substituting a number like
 * 0 that looks like real data. If nothing has ever succeeded for `key`
 * either, returns { value: fallback, stale: false } - there's nothing
 * stale to show, so this isn't mislabeled as "stale."
 */
export async function cachedWithFallback(key, fetchFn, fallback, timeoutMs = 4000) {
  const owner = session;
  try {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Query timeout - using fallback")), timeoutMs);
    });
    const fetchPromise = Promise.resolve().then(fetchFn);
    const data = await Promise.race([fetchPromise, timeoutPromise]).finally(() => clearTimeout(timer));
    if (owner !== session) return { value: fallback, stale: true };
    lastKnown.set(key, data);
    return { value: data, stale: false };
  } catch (err) {
    if (owner !== session) return { value: fallback, stale: true };
    if (!connectivityFailure(err)) {
      invalidate(key);
      throw err;
    }
    if (lastKnown.has(key)) return { value: lastKnown.get(key), stale: true };
    return { value: fallback, stale: false };
  }
}

/** Drop one cached entry (call after any write that changes it). */
export function invalidate(key) {
  store.delete(key);
  lastKnown.delete(key);
}

/** Drop every cached entry whose key starts with `prefix`. */
export function invalidatePrefix(prefix) {
  for (const key of new Set([...store.keys(), ...lastKnown.keys()])) {
    if (key.startsWith(prefix)) invalidate(key);
  }
}

/** Wipe the whole cache - call on logout/school switch. */
export function clearAll() {
  session++;
  store.clear();
  lastKnown.clear();
}

export function getLastKnown(key) {
  return lastKnown.get(key);
}

export function setLastKnown(key, data) {
  lastKnown.set(key, data);
}
