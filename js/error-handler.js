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
  const code = String(err?.code || "");
  const msg = typeof err === "string" ? err : String(err?.message || "");

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { kind: "offline", icon: "wifi_off", title: "You’re offline", message: "Reconnect to continue." };
  }
  if (isRecaptchaTimeout(err)) {
    return { kind: "timeout", icon: "hourglass_disabled", title: "App verification timed out", message: "Check your connection and try again." };
  }
  if (/loading chunk|dynamic import|importing a module script|mime type/i.test(msg)) {
    return { kind: "load", icon: "sync_problem", title: "A page file couldn’t load", message: "Reload the app to request a fresh copy." };
  }
  if (code.includes("permission-denied") || code.includes("insufficient-permission")) {
    return { kind: "permission", icon: "lock", title: "Access restricted", message: "Contact your administrator if your account needs access." };
  }
  if (code.includes("not-found")) {
    return { kind: "not-found", icon: "search_off", title: "Item unavailable", message: "Open the item again from its list. It may have been moved or removed." };
  }
  if (code.includes("deadline-exceeded")) {
    return { kind: "timeout", icon: "hourglass_disabled", title: "The server took too long to respond", message: "Try again when your connection is stable." };
  }
  if (/network|failed to fetch|err_internet|err_connection/i.test(msg) || code.includes("unavailable") || code === "auth/network-request-failed") {
    return { kind: "network", icon: "wifi_off", title: "Couldn’t reach Eeskia", message: "Check your connection and try again." };
  }
  if (code.startsWith("auth/")) {
    return { kind: "auth", icon: "no_accounts", title: "Sign-in problem", message: authMessage(code) };
  }
  const kind = err instanceof RangeError || err instanceof TypeError || err instanceof ReferenceError ? "script" : "generic";
  return { kind, icon: "error", title: "Couldn’t confirm the result", message: "Check for the change before trying again." };
}

function authMessage(code) {
  if (code.includes("user-not-found") || code.includes("wrong-password") || code.includes("invalid-credential")) return "Incorrect email or password.";
  if (code.includes("too-many-requests")) return "Too many attempts. Please wait a moment and try again.";
  if (code.includes("user-disabled")) return "This account is disabled. Contact your administrator.";
  return "We couldn't sign you in. Please try again.";
}

function screenCopy(info, { where, pageTitle, inline = false } = {}) {
  if (["router.workspaceAssetSession", "admin.workspaceAssetSession"].includes(where)
      && ["offline", "network", "timeout"].includes(info.kind)) {
    return { ...info, title: "Couldn’t verify your workspace", message: "Check your connection and try again." };
  }
  if (info.kind === "offline") return {
    ...info,
    title: inline ? `${pageTitle || "This page"} needs a connection` : "Waiting for a connection",
    message: inline ? "Reconnect, then try opening this page again." : "Eeskia will retry when it can reach the server.",
  };
  if (info.kind === "permission" && pageTitle) return { ...info, title: `Access to ${pageTitle} is restricted` };
  if (info.kind === "network" && pageTitle) return { ...info, title: `Couldn’t load ${pageTitle}`, message: "Eeskia couldn’t reach the server." };
  if (!["generic", "script"].includes(info.kind)) return info;
  if (inline || pageTitle) return {
    ...info,
    title: `Couldn’t open ${pageTitle || "this page"}`,
    message: inline ? "Try again or choose another page from the menu." : "The workspace stopped while loading this page.",
  };
  switch (where) {
    case "app.boot":
    case "admin.boot":
      return { ...info, title: "Eeskia couldn’t start", message: "A problem interrupted startup before the workspace was ready." };
    case "router.getAuthGateStatus":
    case "session.recovery":
    case "admin.session":
      return { ...info, title: "Couldn’t verify your session", message: "The workspace needs to confirm your sign-in before it can open." };
    case "resource-load":
      return { ...info, title: "A required file couldn’t load", message: "Check your connection before reloading the app." };
    default:
      return { ...info, title: "This screen stopped working", message: "Eeskia couldn’t display this page." };
  }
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

// Queue the note immediately so the dialog doesn't wait for a server response.
function attachNote(code, note) {
  if (!writePendingNotes([...readPendingNotes().filter((item) => item.code !== code), { code, note }])) return false;
  const list = readLog().map((e) => (e.code === code ? { ...e, note } : e));
  writeLog(list);
  if (navigator.onLine) void flushPendingErrors();
  return true;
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

async function openReportModal(code) {
  // Lazily import to avoid a hard dependency cycle at module load time.
  try {
    const { openModal } = await import("./components/modal.js");
    const note = el("textarea", {
      id: "support-error-note", rows: "3", maxlength: "1000", class: "input",
    });
    const status = el("p", { class: "text-danger text-sm", role: "alert", hidden: "" });
    const save = el("button", { type: "button", class: "btn btn--primary", disabled: "" }, "Save note");
    const body = el("div", { class: "error-report" }, [
      el("div", { class: "field" }, [
        el("label", { for: note.id }, "What were you doing when the error appeared?"),
        note,
      ]),
      status,
      el("div", { class: "error-report__actions" }, save),
    ]);
    const close = openModal("Add a support note", body);
    note.addEventListener("input", () => {
      save.disabled = !note.value.trim();
      status.hidden = true;
    });
    save.addEventListener("click", () => {
      const summary = note.value.trim();
      if (!summary) return;
      if (!attachNote(code, summary)) {
        status.textContent = `Couldn’t save the note on this device. Share it with support using reference ${code}.`;
        status.hidden = false;
        return;
      }
      close();
      toast(navigator.onLine ? "Support note saved." : "Support note saved on this device. It can sync when you reconnect.", "success");
    });
  } catch {
    toast(`Couldn’t open the note. Share reference ${code} with support.`, "warning");
  }
}

function reportButton(code, size = "") {
  return el("button", { type: "button", class: `btn btn--ghost ${size}`, onClick: () => openReportModal(code) }, [icon("edit_note"), "Add support note"]);
}

function codeRow(code) {
  return el("div", { class: "error-card__code-row" }, [
    el("span", { class: "error-card__code-label" }, "Support reference"),
    el("span", { class: "error-card__code" }, code),
    copyCodeButton(code),
  ]);
}

function errorCard(info, { actions, code, inline = false }) {
  return el("div", { class: `error-card error-card--${inline ? "inline" : "fatal"}` }, [
    el("div", { class: `error-card__icon-wrap${inline ? " error-card__icon-wrap--sm" : ""}`, "aria-hidden": "true" }, icon(info.icon, "error-card__icon")),
    el("div", { role: "alert" }, [
      el(inline ? "h3" : "h2", { class: "error-card__title" }, info.title),
      el("p", { class: "error-card__message" }, info.message),
    ]),
    actions.length ? el("div", { class: "error-card__actions" }, actions) : null,
    code ? codeRow(code) : null,
  ]);
}

/**
 * Full-page takeover for errors severe enough that the app shell itself
 * can't be trusted (failed boot, router/shell crash). Replaces #app.
 */
export function showFatalError(err, context = {}) {
  // Settle the startup watchdog so it can't replace this recovery screen.
  window.__jssBootOk?.();
  window.__jssHideSplash?.();

  const info = screenCopy(classifyError(err), context);
  const offline = info.kind === "offline";
  const reference = reportError(err, { ...context, severity: offline ? "fatal-offline-suppressed" : "fatal" });
  const root = document.getElementById("app") || document.body;
  const reload = el("button", { type: "button", class: "btn btn--primary", onClick: () => location.reload() },
    [icon("refresh"), offline || ["network", "timeout"].includes(info.kind) ? "Try again" : "Reload app"]);
  const card = errorCard(info, {
    actions: offline ? [reload] : [reload, reportButton(reference)],
    code: offline ? null : reference,
  });
  root.replaceChildren(el("div", { class: "error-screen" }, card));
  if (offline) {
    window.addEventListener("actually-online", () => { if (card.isConnected) location.reload(); }, { once: true });
  }
}

/**
 * Renders an error card inside a given container (e.g. a view that failed
 * to render/init) while leaving the surrounding shell/nav intact, so the
 * user isn't fully locked out - they can navigate elsewhere.
 */
export function renderInlineError(container, err, options = {}) {
  const { onRetry, context = {}, offline = globalThis.navigator?.onLine === false, pageTitle,
    homePath = "/dashboard", homeLabel = "Go to dashboard" } = options;
  const classified = classifyError(err);
  const needsConnection = classified.kind === "offline" || (offline && ["network", "timeout"].includes(classified.kind));
  const info = screenCopy(needsConnection ? { kind: "offline", icon: "wifi_off" } : classified, { ...context, pageTitle, inline: true });
  const code = reportError(err, { ...context, severity: needsConnection ? "inline-offline-suppressed" : "inline" });
  const actions = [];
  if (info.kind === "load") {
    actions.push(el("button", { type: "button", class: "btn btn--primary btn--sm", onClick: () => location.reload() }, [icon("refresh"), "Reload app"]));
  } else if (onRetry && !["permission", "not-found", "auth"].includes(info.kind)) {
    actions.push(el("button", { type: "button", class: "btn btn--primary btn--sm", onClick: async () => {
      container.replaceChildren(loadingRetryNode());
      try { await onRetry(); }
      catch (retryErr) { if (container.isConnected) renderInlineError(container, retryErr, options); }
    } }, [icon("refresh"), "Try again"]));
  }
  if (homePath && location.hash.split("?")[0] !== `#${homePath}`) {
    actions.push(el("a", { class: `btn ${actions.length ? "btn--ghost" : "btn--primary"} btn--sm`, href: `#${homePath}` }, [icon("home"), homeLabel]));
  }
  if (!needsConnection) actions.push(reportButton(code, "btn--sm"));
  container.replaceChildren(errorCard(info, { actions, code: needsConnection ? null : code, inline: true }));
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
const hasMountedScreen = () => Boolean(document.querySelector("#app :is(.shell, .admin-console, .auth-screen, .admin-login)"));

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
      const error = new Error(`Failed to load ${target.tagName.toLowerCase()}: ${src || "unknown resource"}`);
      // A lazy stylesheet failure also rejects the route import. Its
      // route-level handler owns recovery once a screen is mounted.
      if (hasMountedScreen() || src.includes("recaptcha") || src.includes("google.com") || isOffline) {
        reportError(error, { where: "resource-load", severity: "warning" });
        return;
      }
      showFatalError(error, { where: "resource-load" });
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
  if (hasMountedScreen()) errorToast(err, context);
  else showFatalError(err, context);
}
