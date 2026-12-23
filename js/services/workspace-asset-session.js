import { auth } from "../firebase-config.js";
import { disconnected } from "./offline-store.js";
import { bounded, connectivityFailure } from "./query-cache.js";

const path = "/_workspace-session";
const verificationTimeout = 15_000;
let postedToken;
let exchange;
let refreshTimer;
let ending = false;

function signInRequired() {
  return Object.assign(new Error("Sign in again to open Eeskia."), { code: "auth/requires-recent-login" });
}

async function postWorkspaceToken(token) {
  let response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(verificationTimeout),
    });
  } catch (cause) {
    throw Object.assign(new Error("Could not reach workspace verification.", { cause }), {
      code: cause?.name === "TimeoutError" ? "deadline-exceeded" : "unavailable",
    });
  }
  if (response.status === 204) return;
  if (response.status === 401) throw signInRequired();
  throw Object.assign(new Error(`Workspace verification returned HTTP ${response.status}.`), {
    code: response.status === 429 || response.status >= 500 ? "unavailable" : "permission-denied",
    status: response.status,
  });
}

export async function ensureWorkspaceAssetSession() {
  if (!import.meta.env.PROD || disconnected()) return;
  const user = auth.currentUser;
  if (!user || ending) throw signInRequired();
  const token = await bounded(user.getIdToken(), verificationTimeout);
  if (user !== auth.currentUser || ending) throw signInRequired();
  if (token === postedToken) return;
  if (exchange) {
    if (exchange.user === user && exchange.token === token) return exchange.promise;
    await exchange.promise.catch(() => {});
    return ensureWorkspaceAssetSession();
  }

  const promise = (async () => {
    try {
      await postWorkspaceToken(token);
    } catch (error) {
      if (!connectivityFailure(error) || error.status === 429 || disconnected()) throw error;
      await new Promise(resolve => setTimeout(resolve, 750));
      if (user !== auth.currentUser || ending) throw signInRequired();
      if (disconnected()) throw error;
      await postWorkspaceToken(token);
    }
    if (user !== auth.currentUser || ending) throw signInRequired();
    postedToken = token;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refreshWorkspaceAssetSession, 4 * 60_000);
  })().finally(() => { exchange = null; });
  exchange = { user, token, promise };
  return promise;
}

function refreshWorkspaceAssetSession() {
  if (!postedToken || !auth.currentUser || ending) return;
  // Check for a renewed Firebase token while a tab remains open on one route.
  refreshTimer = setTimeout(refreshWorkspaceAssetSession, 4 * 60_000);
  ensureWorkspaceAssetSession().catch(() => {});
}

if (import.meta.env.PROD) {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && postedToken) {
      clearTimeout(refreshTimer);
      refreshWorkspaceAssetSession();
    }
  });
}

export async function clearWorkspaceAssetSession() {
  if (!import.meta.env.PROD) return;
  ending = true;
  clearTimeout(refreshTimer);
  try {
    await exchange?.promise.catch(() => {});
    postedToken = undefined;
    await fetch(path, { method: "DELETE", keepalive: true, signal: AbortSignal.timeout(2000) });
  } catch {
    // An offline sign-out still clears Firebase and the local workspace lease.
  } finally {
    ending = false;
  }
}
