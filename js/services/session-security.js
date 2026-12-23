import { signInWithCustomToken, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { auth } from "../firebase-config.js";
import { clearWorkspaceAssetSession } from "./workspace-asset-session.js";

let sessionGeneration = 0;
let signOutRequest = null;
const sessionExchanges = new Set();

export function requiresSessionSignIn(error) {
  return [
    "REAUTH_REQUIRED", "SESSION_EXPIRED", "auth/user-token-expired", "auth/invalid-user-token", "auth/user-disabled",
  ].includes(error?.code);
}

const reauthRequired = () => Object.assign(new Error("Sign in again."), { code: "REAUTH_REQUIRED" });

export function signOutSecuritySession(cleanup) {
  if (!signOutRequest) {
    sessionGeneration += 1;
    signOutRequest = Promise.allSettled([...sessionExchanges, cleanup])
      .then(clearWorkspaceAssetSession)
      .then(() => signOut(auth))
      .finally(() => { signOutRequest = null; });
  }
  return signOutRequest;
}

function deviceProof(uid) {
  const key = "eeskia_device_proof_" + uid;
  let proof = localStorage.getItem(key);
  if (!proof) {
    proof = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(key, proof);
  }
  return proof;
}

export async function securityRequest(path, payload) {
  const user = auth.currentUser;
  const generation = sessionGeneration;
  function ensureCurrentSession() {
    if (!user || signOutRequest || generation !== sessionGeneration || auth.currentUser !== user) throw reauthRequired();
  }
  ensureCurrentSession();
  const body = JSON.stringify({ ...payload, action: path.slice(1), deviceProof: deviceProof(user.uid) });
  async function post(forceRefresh) {
    const token = await user.getIdToken(forceRefresh);
    ensureCurrentSession();
    const response = await fetch("/.netlify/functions/session-security", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body,
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  }

  let { response, data } = await post(false);
  // The server rejects expired tokens before performing the requested action.
  if (response.status === 401 && data.code === "SESSION_EXPIRED") {
    ensureCurrentSession();
    ({ response, data } = await post(true));
  }
  ensureCurrentSession();
  if (!response.ok) {
    const code = data.code || (response.status === 401 && data.error === "Sign in again." ? "REAUTH_REQUIRED" : undefined);
    throw Object.assign(new Error(data.error || "Verification failed."), { status: response.status, code });
  }
  if (data.sessionToken) {
    const exchange = signInWithCustomToken(auth, data.sessionToken);
    sessionExchanges.add(exchange);
    try {
      await exchange;
    } finally {
      sessionExchanges.delete(exchange);
    }
    if (generation !== sessionGeneration) throw reauthRequired();
  }
  return data;
}
