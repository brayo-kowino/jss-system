import { signInWithCustomToken } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { auth } from "../firebase-config.js";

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
  if (!user) throw new Error("Sign in again.");
  const res = await fetch("/.netlify/functions/session-security", {
    method: "POST",
    headers: { Authorization: "Bearer " + await user.getIdToken(), "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, action: path.slice(1), deviceProof: deviceProof(user.uid) }),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || "Verification failed."), { status: res.status });
  if (auth.currentUser?.uid !== user.uid) throw new Error("The signed-in account changed.");
  if (data.sessionToken) await signInWithCustomToken(auth, data.sessionToken);
  return data;
}
