import { auth } from "../firebase-config.js";
import { disconnected } from "./offline-store.js";

const path = "/_workspace-session";
let postedToken;
let exchange;
let refreshTimer;
let ending = false;

export async function ensureWorkspaceAssetSession() {
  if (!import.meta.env.PROD || disconnected()) return;
  const user = auth.currentUser;
  if (!user || ending) throw new Error("Sign in to open Eeskia.");
  const token = await user.getIdToken();
  if (user !== auth.currentUser || ending) throw new Error("Sign in to open Eeskia.");
  if (token === postedToken) return;
  if (exchange) {
    await exchange;
    return ensureWorkspaceAssetSession();
  }

  exchange = (async () => {
    const response = await fetch(path, {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(8000),
    });
    if (response.status !== 204) throw new Error(
      response.status === 401 ? "Sign in again to open Eeskia." : "Could not verify your Eeskia session. Try again.",
    );
    postedToken = token;
  })().finally(() => { exchange = null; });
  await exchange;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshWorkspaceAssetSession, 4 * 60_000);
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
    await exchange?.catch(() => {});
    postedToken = undefined;
    await fetch(path, { method: "DELETE", keepalive: true, signal: AbortSignal.timeout(2000) });
  } catch {
    // An offline sign-out still clears Firebase and the local workspace lease.
  } finally {
    ending = false;
  }
}
