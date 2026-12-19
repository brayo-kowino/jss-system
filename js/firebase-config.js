// ==========================================================================
// Firebase bootstrap
// Replace firebaseConfig below with the values from your Firebase project:
// Console → Project Settings → General → "Your apps" → SDK setup snippet
// ==========================================================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  initializeAppCheck,
  ReCaptchaV3Provider,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js";
import {
  getAuth,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  initializeFirestore,
  memoryLocalCache,
  enableNetwork,
  disableNetwork,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyCURCEhuxdsfVNqBLdHTLfzZ8mYn_yQsVQ",
  authDomain: "jss-management-system.firebaseapp.com",
  projectId: "jss-management-system",
  storageBucket: "jss-management-system.firebasestorage.app",
  messagingSenderId: "203154110445",
  appId: "1:203154110445:web:b66b659ce4f778a55d59e4",
  measurementId: "G-JC41066X2Y"
};

export const firebaseApp = initializeApp(firebaseConfig);
const isLocalDev = typeof location !== "undefined" && ["localhost", "127.0.0.1"].includes(location.hostname);
if (isLocalDev && typeof self !== "undefined") {
  self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
}

export const RECAPTCHA_SITE_KEY = "6LcEUX0tAAAAAA_U1HH-0ci7DiVoND7z-pzdEz4J";

let mainAppCheck = null;
const isTestEnvironment = typeof import.meta !== "undefined" && import.meta.env?.MODE === "test";

export function attachAppCheck(app) {
  if (typeof window === "undefined" || (typeof navigator !== "undefined" && !navigator.onLine)) {
    return null;
  }
  if (app === firebaseApp && mainAppCheck) {
    return mainAppCheck;
  }
  try {
    const instance = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(RECAPTCHA_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
    if (app === firebaseApp) {
      mainAppCheck = instance;
    }
    return instance;
  } catch (err) {
    return null;
  }
}

// We must attach App Check synchronously BEFORE getAuth(). If we delay it behind
// an async online-check, Firebase Auth's initial session-restore request (accounts:lookup)
// will fire without the App Check header. If App Check is enforced, the server rejects it
// with a 401 Unauthorized, causing Auth to incorrectly assume the session is invalid and
// log the user out on every refresh.
if (!isTestEnvironment) {
  attachAppCheck(firebaseApp);
}

export const auth = getAuth(firebaseApp);

export const db = initializeFirestore(firebaseApp, { localCache: memoryLocalCache() });
// The SDK cache is per tab. Trusted offline data is managed separately.
// Never erase an older SDK's unsent writes at startup.
if (typeof window !== "undefined") {
  const reconnect = () => {
    if (!isTestEnvironment) attachAppCheck(firebaseApp);
    if (!window.__eeskiaEmergencyLockdown && navigator.onLine) enableNetwork(db).catch(() => {});
  };
  const disconnect = () => disableNetwork(db).catch(() => {});
  window.addEventListener("actually-online", reconnect);
  window.addEventListener("offline", disconnect);
  if (!navigator.onLine) disconnect();
}