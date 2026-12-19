// ==========================================================================
// Global error handling & resilience layer.
//
// Goal: the app should never show a blank screen, a browser's default error
// page, or a raw stack trace. Any uncaught exception, rejected promise,
// failed resource load, or broken/invalid link is caught here and turned
// into a calm, on-brand "something went wrong" message with a short
// reference code - never a silent crash.
//
// Three ways this shows up to the user, smallest to largest:
//   - errorToast(err)        small "heads up" toast for a recoverable slip
//   - renderInlineError(...) a card inside the current page (view failed to
//                            load, but the shell/nav is still usable)
//   - showFatalError(err)    full-screen takeover (the app itself couldn't
//                            start or the shell broke)
// ==========================================================================
import { el, icon, toast } from "./utils.js";
import { startConnectivityMonitor } from "./services/connectivity.js";
export { confirmOnline } from "./services/connectivity.js";

const STORAGE_KEY = "jss_error_log";
const PENDING_KEY = "jss_error_pending";
const PENDING_NOTES_KEY = "jss_error_notes_pending";
const MAX_STORED_ERRORS = 20;
const MAX_PENDING_ERRORS = 100;

// ---------------------------------------------------------------------------
// Error codes - short, shareable, not a security token. Just something a
// user can read out over the phone or paste into a message to their admin.
// ---------------------------------------------------------------------------
function generateErrorCode() {
  const time = Date.now().toString(36).toUpperCase().slice(-5);
  const rand = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3).padEnd(3, "X");
  return `EKA-${time}-${rand}`;
}

// ---------------------------------------------------------------------------
// Classification - turns any thrown value (Error, DOMException, Firebase
// error object, plain string, undefined...) into a stable, human-friendly
// shape. Never echoes raw messages/stacks back to the user.
// ---------------------------------------------------------------------------
function isRecaptchaTimeout(error) {
  const message = typeof error === "string" ? error : error?.message;
  return typeof message === "string" && /^reCAPTCHA Timeout(?: \(\d+\))?$/i.test(message.trim());
}

export function classifyError(err) {
  const raw = err instanceof Error ? err : new Error(typeof err === "string" ? err : "Unknown error");
  const code = String(raw.code || "");
  const msg = String(raw.message || "");

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { kind: "offline", icon: "wifi_off", title: "You're offline", message: "No internet connection right now. Some things may not save until you're back online." };
  }
  if (isRecaptchaTimeout(err)) {
    return { kind: "timeout", icon: "hourglass_disabled", title: "App verification timed out", message: "Check your connection and try again." };
  }
  if (/network|fetch|failed to fetch|err_internet|err_connection/i.test(msg) || code.includes("unavailable")) {
    return { kind: "network", icon: "wifi_off", title: "Connection problem", message: "We couldn't reach the server. Check your internet connection and try again." };
  }
  if (code.includes("permission-denied") || code.includes("insufficient-permission")) {
    return { kind: "permission", icon: "lock", title: "You don't have access to that", message: "Your account isn't permitted to view or change this. If that seems wrong, contact your school admin." };
  }
  if (code.includes("not-found")) {
    return { kind: "not-found", icon: "search_off", title: "We couldn't find that", message: "That record may have been moved or deleted." };
  }
  if (code.includes("deadline-exceeded") || code.includes("cancelled")) {
    return { kind: "timeout", icon: "hourglass_disabled", title: "That took too long", message: "The server didn't respond in time. This usually clears up on its own - please try again." };
  }
  if (code.startsWith("auth/")) {
    return { kind: "auth", icon: "no_accounts", title: "Sign-in problem", message: authMessage(code) };
  }
  if (/loading chunk|dynamic import|failed to fetch dynamically imported module|mime type/i.test(msg)) {
    return { kind: "load", icon: "sync_problem", title: "Couldn't load part of the app", message: "A file failed to load, often after an update. Refreshing usually fixes this." };
  }
  if (raw instanceof RangeError || raw instanceof TypeError || raw instanceof ReferenceError) {
    return { kind: "script", icon: "bug_report", title: "Something went wrong", message: "" };
  }
  return { kind: "generic", icon: "error", title: "Something went wrong", message: "That action may not have completed. Check the page and try again if needed." };
}

function authMessage(code) {
  if (code.includes("user-not-found") || code.includes("wrong-password") || code.includes("invalid-credential")) return "Incorrect email or password.";
  if (code.includes("too-many-requests")) return "Too many attempts. Please wait a moment and try again.";
  if (code.includes("user-disabled")) return "This account has been disabled. Contact your school admin.";
  if (code.includes("network-request-failed")) return "Couldn't reach the sign-in server. Check your connection.";
  return "We couldn't sign you in. Please try again.";
}

export function friendlyMessage(err) {
  return classifyError(err).message;
}

// ---------------------------------------------------------------------------
// Logging - always local (localStorage ring buffer), best-effort remote
// (Firestore) so admins can see what's failing for real users. Logging must
// never itself throw or block the UI response to the error.
// ---------------------------------------------------------------------------
function readLog() {
  try { const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]"); return Array.isArray(value) ? value : [];
    
  } catch { return []; }
}
function writeLog(list) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(-MAX_STORED_ERRORS)));

   } catch { /* storage full or blocked - fine, console still has it */ }
}

function readPending() {
  try {
    const value = JSON.parse(localStorage.getItem(PENDING_KEY) || "[]");
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

function writePending(entries) {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(entries.slice(-MAX_PENDING_ERRORS))); }
  catch { /* Local storage may be disabled. Console still receives the report. */ }
}

function readPendingNotes() {
  try {
    const value = JSON.parse(localStorage.getItem(PENDING_NOTES_KEY) || "[]");
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

function writePendingNotes(entries) {
  try { localStorage.setItem(PENDING_NOTES_KEY, JSON.stringify(entries)); return true; }
  catch { return false; }
}

let flushing = null;
export function flushPendingErrors() {
  if (flushing) return flushing;
  flushing = (async () => {
    for (const entry of readPending()) {
      try {
        await persistRemote(entry);
        writePending(readPending().filter((item) => item.code !== entry.code));
      } catch (error) {
        // Authentication and connectivity can recover later. Keep the report.
        if ((typeof navigator !== "undefined" && navigator.onLine === false) || ["permission-denied", "not-authenticated"].includes(error?.code)) break;
      }
    }
    for (const item of readPendingNotes()) {
      try {
        await persistNote(item);
        writePendingNotes(readPendingNotes().filter((note) => note.code !== item.code));
      } catch { break; }
    }
  })().finally(() => { flushing = null; });
  return flushing;
}

export function getStoredErrors() {
  return readLog();
}

/**
 * Records an error (console + local log + best-effort remote log) and
 * returns a short reference code the caller can show the user.
 * @param {*} err
 * @param {object} context - free-form extra info (e.g. { where: "marks.save" })
 */
export function reportError(err, context = {}) {
  const code = generateErrorCode();
  const info = classifyError(err);
  const safeContext = {};
  for (const [key, value] of Object.entries(context || {}).slice(0, 20)) {
    safeContext[key.slice(0, 80)] = typeof value === "string" ? value.slice(0, 300) :
      typeof value === "number" || typeof value === "boolean" ? value : String(value?.message || value).slice(0, 300);
  }
  const entry = {
    code,
    kind: info.kind,
    message: String((err && err.message) || err || "Unknown error").slice(0, 8192),
    stack: err && err.stack ? String(err.stack).slice(0, 2000) : null,
    path: String((typeof location !== "undefined" && location.hash) || "/").slice(0, 500),
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 500) : "",
    time: new Date().toISOString(),
    context: safeContext,
    severity: context.severity === "warning" ? "warning" : context.severity === "fatal" ? "critical" : "error",
  };
  console.error(`[${code}]`, err, context);
  writeLog([...readLog(), entry]);
  writePending([...readPending(), entry]);
  void flushPendingErrors();
  return code;
}

// Best-effort Firestore write. Imports are dynamic so that a broken/missing
// Firebase config can never prevent the local error UI from showing.
async function persistRemote(entry) {
  const [{ collection, addDoc, serverTimestamp }, cfg, authSvc] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js"),
    import("./firebase-config.js"),
    import("./services/auth.service.js").catch(() => null),
  ]);
  const profile = authSvc?.getCurrentProfile?.();
  if (!profile?.uid) throw Object.assign(new Error("Waiting for sign-in"), { code: "not-authenticated" });
  let context = "{}";
  try { context = JSON.stringify(entry.context || {}).slice(0, 1000); } catch { context = "{\"unavailable\":true}"; }
  await addDoc(collection(cfg.db, "error_logs"), {
    code: entry.code,
    kind: entry.kind,
    message: entry.message.slice(0, 8192),
    stack: entry.stack,
    path: entry.path,
    userAgent: entry.userAgent,
    userId: profile.uid,
    schoolId: authSvc?.getCurrentSchoolId?.() || null,
    severity: entry.severity || "error",
    context,
    createdAt: serverTimestamp(),
  });
}

// Attaches an optional user-supplied note to an already-reported error, and
// tries to sync it up. Used by the "Report this" modal.
async function attachNote(code, note) {
  const list = readLog().map((e) => (e.code === code ? { ...e, note } : e));
  writeLog(list);
  const saved = writePendingNotes([...readPendingNotes().filter((item) => item.code !== code), { code, note }]);
  if (!saved) return false;
  await flushPendingErrors();
  return !readPendingNotes().some((item) => item.code === code);
}

async function persistNote({ code, note }) {
  const [{ collection, addDoc, serverTimestamp }, cfg, authSvc] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js"),
    import("./firebase-config.js"),
    import("./services/auth.service.js").catch(() => null),
  ]);
  if (!authSvc?.getCurrentProfile?.()?.uid) throw new Error("Waiting for sign-in");
  await addDoc(collection(cfg.db, "error_reports"), { code, note, createdAt: serverTimestamp() });
}

// ---------------------------------------------------------------------------
// UI building blocks
// ---------------------------------------------------------------------------
function copyCodeButton(code) {
  const btn = el("button", { type: "button", class: "btn btn--ghost btn--sm error-code__copy" }, [icon("content_copy"), "Copy code"]);
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code);
      btn.innerHTML = "";
      btn.append(icon("check"), "Copied");
      setTimeout(() => { btn.innerHTML = ""; btn.append(icon("content_copy"), "Copy code"); }, 1800);
    } catch {
      toast(`Reference code: ${code}`, "info", 6000);
    }
  });
  return btn;
}

function openReportModal(code, info) {
  // Lazily import to avoid a hard dependency cycle at module load time.
  import("./components/modal.js").then(({ openModal }) => {
    const note = el("textarea", {
      rows: "3",
      placeholder: "Optional - what were you doing when this happened?",
      style: "width:100%;font-family:inherit;font-size:var(--fs-sm);padding:var(--sp-3);border:1px solid var(--color-line);border-radius:var(--radius-md);resize:vertical;",
    });
    const sendBtn = el("button", { type: "button", class: "btn btn--primary" }, "Send report");
    const body = el("div", { style: "display:flex;flex-direction:column;gap:var(--sp-3);" }, [
      el("p", { class: "text-muted" }, `Reference ${code} has already been logged automatically. Add a note if it helps explain what happened.`),
      note,
      el("div", { style: "display:flex;justify-content:flex-end;" }, [sendBtn]),
    ]);
    const close = openModal("Report this issue", body);
    sendBtn.addEventListener("click", async () => {
      sendBtn.disabled = true;
      sendBtn.textContent = "Sending…";
      const sent = await attachNote(code, note.value.trim().slice(0, 1000));
      close();
      toast(sent ? "Thanks - your report was sent." : "Report saved on this device. We’ll send it when connected.", sent ? "success" : "info");
    });
  });
}

function reassuranceLine() {
  return el("p", { class: "error-card__reassure" }, [
    icon("info", "text-gold"),
    "This action may not have completed. Check the page before trying again.",
  ]);
}

function codeRow(code) {
  return el("div", { class: "error-card__code-row" }, [
    el("span", { class: "error-card__code" }, code),
    copyCodeButton(code),
  ]);
}

/**
 * Full-page takeover for errors severe enough that the app shell itself
 * can't be trusted (failed boot, router/shell crash). Replaces #app.
 */
export function showFatalError(err, context = {}) {
  // A fatal error means boot is never going to complete normally, so
  // __jssBootOk will never fire to hide the splash on its own - do it
  // here, or this card renders invisibly underneath the splash overlay.
  window.__jssHideSplash?.();

  const info = classifyError(err);

  // Boot can't finish without ever reaching the network once (auth, initial
  // data) - so a first-ever offline visit hits this path too. Unlike
  // renderInlineError, this used to have no offline check at all, so a
  // plain "no signal" hiccup landed on the same "Connection problem /
  // Reload app / Report this" takeover as a real crash. Show a calm
  // "waiting for a connection" placeholder instead, and let it recover on
  // its own the moment real connectivity is confirmed.
  const genuinelyOffline = typeof navigator !== "undefined" && !navigator.onLine;
  if (genuinelyOffline && (info.kind === "offline" || info.kind === "network" || info.kind === "timeout")) {
    reportError(err, { ...context, severity: "fatal-offline-suppressed" });
    const root = document.getElementById("app") || document.body;
    const card = el("div", { class: "error-card error-card--fatal" }, [
      el("div", { class: "error-card__icon-wrap" }, [icon("wifi_off", "error-card__icon")]),
      el("h2", { class: "error-card__title" }, "You're offline"),
      el("p", { class: "error-card__message" }, "This app needs a connection the first time it opens on this device. It'll pick up automatically once you're back online, or tap below to try again."),
      el("div", { class: "error-card__actions" }, [
        el("button", { class: "btn btn--primary", onClick: () => location.reload() }, [icon("refresh"), "Try again"]),
      ]),
    ]);
    root.innerHTML = "";
    root.append(el("div", { class: "error-screen" }, [card]));
    window.addEventListener("actually-online", () => location.reload(), { once: true });
    return;
  }

  const code = reportError(err, { ...context, severity: "fatal" });
  const root = document.getElementById("app") || document.body;

  const card = el("div", { class: "error-card error-card--fatal" }, [
    el("div", { class: "error-card__icon-wrap" }, [icon(info.icon, "error-card__icon")]),
    el("h2", { class: "error-card__title" }, info.title),
    el("p", { class: "error-card__message" }, info.message),
    reassuranceLine(),
    codeRow(code),
    el("div", { class: "error-card__actions" }, [
      el("button", { class: "btn btn--primary", onClick: () => location.reload() }, [icon("refresh"), "Reload app"]),
      el("button", { class: "btn btn--ghost", onClick: () => openReportModal(code, info) }, [icon("flag"), "Report this"]),
    ]),
    el("p", { class: "error-card__hint" }, "If this keeps happening, share the reference code above with your school administrator or IT support."),
  ]);

  root.innerHTML = "";
  root.append(el("div", { class: "error-screen" }, [card]));
}

/**
 * Renders an error card inside a given container (e.g. a view that failed
 * to render/init) while leaving the surrounding shell/nav intact, so the
 * user isn't fully locked out - they can navigate elsewhere.
 */
export function renderInlineError(container, err, { onRetry, context = {}, offline = globalThis.navigator?.onLine === false,
  homePath = "/dashboard", homeLabel = "Go to dashboard" } = {}) {
  const info = classifyError(err);

  if (offline && ["offline", "network", "timeout"].includes(info.kind)) {
    reportError(err, { ...context, severity: "inline-offline-suppressed" });
    const actions = [];
    if (onRetry) {
      actions.push(el("button", { class: "btn btn--primary btn--sm", onClick: async () => {
        container.innerHTML = "";
        container.append(loadingRetryNode());
        try { await onRetry(); }
        catch (retryErr) { renderInlineError(container, retryErr, { onRetry, context, homePath, homeLabel }); }
      } }, [icon("refresh"), "Retry"]));
    }
    if (location.hash !== `#${homePath}`) {
      actions.push(el("button", { class: "btn btn--ghost btn--sm", onClick: () => { location.hash = homePath; } }, [icon("home"), homeLabel]));
    }
    container.innerHTML = "";
    container.append(el("div", { class: "empty-state" }, [
      icon("cloud_off", "empty-state__icon"),
      el("h3", {}, "This page needs a connection"),
      el("p", { class: "text-muted" }, "Reconnect and try again."),
      el("div", { class: "error-card__actions" }, actions),
    ]));
    return;
  }

  const code = reportError(err, { ...context, severity: "inline" });

  const actions = [];
  if (onRetry) {
    actions.push(el("button", { class: "btn btn--primary btn--sm", onClick: async () => {
      container.innerHTML = "";
      container.append(loadingRetryNode());
      try { await onRetry(); }
      catch (retryErr) { renderInlineError(container, retryErr, { onRetry, context, homePath, homeLabel }); }
    } }, [icon("refresh"), "Try again"]));
  }
  actions.push(el("button", { class: "btn btn--ghost btn--sm", onClick: () => { location.hash = homePath; } }, [icon("home"), homeLabel]));
  actions.push(el("button", { class: "btn btn--ghost btn--sm", onClick: () => openReportModal(code, info) }, [icon("flag"), "Report this"]));

  const card = el("div", { class: "error-card error-card--inline" }, [
    el("div", { class: "error-card__icon-wrap error-card__icon-wrap--sm" }, [icon(info.icon, "error-card__icon")]),
    el("h3", { class: "error-card__title" }, info.title),
    el("p", { class: "error-card__message" }, info.message),
    reassuranceLine(),
    codeRow(code),
    el("div", { class: "error-card__actions" }, actions),
  ]);

  container.innerHTML = "";
  container.append(card);
}

function loadingRetryNode() {
  return el("div", { class: "error-card error-card--inline" }, [el("span", { class: "spinner spinner--md spinner--dark" }), el("p", { class: "text-muted", style: "margin-top:var(--sp-3);" }, "Retrying…")]);
}

/**
 * Small, dismissable toast for recoverable errors (a failed save, a
 * background refresh that didn't work, etc.) - doesn't interrupt the page.
 */
export function errorToast(err, context = {}) {
  const code = reportError(err, { ...context, severity: "toast" });
  const info = classifyError(err);
  const root = document.getElementById("toast-root");
  if (!root) return code;
  const elToast = el("div", { class: "toast toast--error toast--rich" }, [
    icon(info.icon, "toast__icon"),
    el("div", { class: "toast__body" }, [
      el("div", { class: "toast__title" }, info.title),
      el("div", { class: "toast__message" }, info.message),
      el("button", { type: "button", class: "toast__code", title: "Click to copy" }, `Ref: ${code}`),
    ]),
  ]);
  elToast.querySelector(".toast__code").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(code); toast("Reference code copied", "success", 2000); } catch { /* ignore */ }
  });
  root.appendChild(elToast);
  setTimeout(() => elToast.remove(), 7000);
  return code;
}

// ---------------------------------------------------------------------------
// Global listeners - install once, as early as possible (see app.js).
// ---------------------------------------------------------------------------
let installed = false;

export function initErrorHandling() {
  if (installed) return;
  installed = true;
  // Capture diagnostics that a feature handles locally and only writes to
  // the console. The reportError console line is excluded to avoid recursion.
  for (const level of ["warn", "error"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      if (typeof args[0] === "string" && /^\[EKA-[A-Z0-9-]+\]$/.test(args[0])) return;
      if (flushing && typeof args[0] === "string" && /(?:@firebase|firestore)/i.test(args[0])) return;
      const source = args.find((arg) => arg instanceof Error);
      const message = typeof args[0] === "string" ? args[0] : source?.message || `Console ${level}`;
      reportError(source || new Error(message.slice(0, 8192)), { where: `console.${level}`, severity: level === "warn" ? "warning" : "error" });
    };
  }
  window.addEventListener("online", () => { void flushPendingErrors(); });
  window.setInterval(() => { if (readPending().length || readPendingNotes().length) void flushPendingErrors(); }, 60_000);
  void flushPendingErrors();

  window.addEventListener("error", (event) => {
    // Broken resource loads (script/img/link) surface here with no message.
    const target = event.target;
    if (target && target !== window && (target.tagName === "SCRIPT" || target.tagName === "LINK" || target.tagName === "IMG")) {
      if (target.tagName === "IMG") return; // a missing photo isn't app-breaking; let it show a broken-image icon quietly
      const src = target.src || target.href || "";
      const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
      // Third-party scripts (reCAPTCHA, CDNs) or non-essential assets failing offline must not crash the app
      if (src.includes("recaptcha") || src.includes("google.com") || isOffline) {
        reportError(new Error(`Failed to load ${target.tagName.toLowerCase()}: ${src || "unknown resource"}`), { where: "resource-load", severity: "suppressed-resource-load" });
        return;
      }
      showFatalError(new Error(`Failed to load ${target.tagName.toLowerCase()}: ${src || "unknown resource"}`), { where: "resource-load" });
      return;
    }
    if (event.error || event.message) {
      if (handleUncaught(event.error || new Error(event.message), { where: "window.onerror" })) event.preventDefault();
    }
  }, true);

  window.addEventListener("unhandledrejection", (event) => {
    if (handleUncaught(event.reason, { where: "unhandledrejection" })) event.preventDefault();
  });

  window.addEventListener("offline", () => toast("You're offline - some actions may not save until you're back online.", "error", 6000));
  
  startConnectivityMonitor(() => toast("Back online.", "success", 3000));
}


// A crashed render loop can throw the same error repeatedly; avoid spamming
// full-screen takeovers for the exact same message within a short window.
let lastSig = "";
let lastAt = 0;
function handleUncaught(err, context) {
  const verificationTimeout = isRecaptchaTimeout(err);
  const sig = (err && (err.stack || err.message)) || String(err);
  const now = Date.now();
  if (sig === lastSig && now - lastAt < 4000) return verificationTimeout;
  lastSig = sig;
  lastAt = now;

  // App Check can time out in the background while the auth gate is still
  // mounted. Keep that gate in control of verification and recovery.
  if (verificationTimeout) {
    reportError(err, { ...context, severity: "warning" });
    return true;
  }

  // Suppress offline/network noise entirely when the device is genuinely
  // offline — the shell's persistent offline pill already communicates
  // the state clearly; flooding the screen with toasts or fatal overlays
  // for expected network failures makes the app feel broken.
  const offlineNow = typeof navigator !== "undefined" && !navigator.onLine;
  if (offlineNow) {
    const kind = classifyError(err).kind;
    if (kind === "offline" || kind === "network" || kind === "timeout") {
      reportError(err, { ...context, severity: "suppressed-offline" });
      return;
    }
  }

  // If the app shell has mounted successfully, prefer a toast so a stray
  // error in a background task doesn't nuke the whole screen. Only take
  // over the full page if the shell itself never rendered.
  const appEl = document.getElementById("app");
  const shellMounted = !!appEl?.querySelector(".shell, .auth-screen");
  if (shellMounted) errorToast(err, context);
  else showFatalError(err, context);
}
