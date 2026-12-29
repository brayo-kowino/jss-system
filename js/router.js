// ==========================================================================
// Minimal hash router.
// Each route declares which roles may view it. `allRoles: true` = any
// authenticated user.
//
// Resilience notes:
//  - currentPath() never trusts location.hash as-is: it's decoded and
//    validated defensively before being used to look anything up, so a
//    malformed, oversized, or booby-trapped link can't do anything worse
//    than land on the "page not found" screen.
//  - Every view's render()/init() is wrapped so a bug in one page can't
//    blank the whole app - it falls back to a friendly in-shell error card
//    with a "try again" button, and the sidebar/nav stay usable.
// ==========================================================================
import { disconnected, offlineState } from "./services/offline-store.js";
import { getCurrentProfile, getCurrentSchool, refreshCurrentSchool, getAuthGateStatus } from "./services/auth.service.js";
import { ensureWorkspaceAssetSession } from "./services/workspace-asset-session.js";
import { connectivityFailure } from "./services/query-cache.js";
import { dismissWorkspaceLoading, showWorkspaceLoading } from "./components/workspace-loading.js";
import { renderApprovalGate, renderTwoFactorGate, renderDeviceLimitGate, renderRegistrationErrorGate } from "./components/auth-gate.js";
import { toast, skeletonPage, el, icon } from "./utils.js";
import { renderInlineError, reportError, showFatalError } from "./error-handler.js";
import { ADMIN_ENTRY, PLATFORM_PATHS } from "./services/portal-location.js";
import {
  parseDeepLink,
  renderAlienNotFound,
  buildDeepLink,
  savePostLoginRedirect,
  resolvePostLoginDestination,
  clearPostLoginRedirect,
} from "./services/deep-link.service.js";
import {
  isFormDirty,
  confirmNavigationIfDirty,
  clearDirtyTrackers,
} from "./services/unsaved-changes.service.js";

// These three are the only views that can be reached *before* we know a
// visitor is on an active subscription (login, forced password change, and
// the lock screen itself), so they're loaded eagerly like before - they're
// small, and lazy-loading them would just add a network round trip to a
// path everyone hits. Every other view below is loaded on demand (see
// loadView()) so a signed-in-but-locked visitor's browser never has to
// download reports.js/marks.js/fees.js/etc. just to be shown the lock
// screen - only the handful of modules the route they land on actually
// needs. This is also what makes the edge-side gating in
// netlify/edge-functions/subscription-gate.ts worth doing: without this
// split, one big eagerly-imported bundle would ship the whole app to a
// suspended/expired school regardless of what the edge function blocks.
import * as loginView from "../views/login.js";

// path -> () => import("../views/x.js"). Each entry is a *function*, not
// the module itself - calling it kicks off the dynamic import, which Vite
// splits into its own content-hashed chunk at build time (see
// vite.config.js / netlify.toml's build-step comment). loadView() below
// resolves and caches these on first visit to a route so navigating back
// to an already-visited page doesn't re-fetch its chunk.
export const routes = {
  "/login": { view: () => Promise.resolve(loginView), public: true },
  "/emergency-freeze": { view: () => import("../views/emergency-freeze.js"), public: true, allowAuthed: true, title: "Emergency Account Freeze" },
  "/shared-timetable": { view: () => import("../views/shared-timetable.js"), public: true, allowAuthed: true, title: "Official Timetable" },
  "/change-password": { view: () => import("../views/change-password.js"), allRoles: true, title: "Change Password",
    viewOptions: { onBack: returnToDashboard, onDone: returnToDashboard } },
  "/dashboard": { view: () => import("../views/dashboard.js"), roles: ["admin", "principal", "deputy_principal", "academic_master", "bursar", "registrar"], skeleton: { cards: 4, rows: 0, bigCards: 3 } },
  "/settings": { view: () => import("../views/school-settings.js"), roles: ["admin"], title: "School Settings", skeleton: { cards: 0, rows: 6 } },

  "/students": { view: () => import("../views/students.js"), roles: ["admin", "principal", "deputy_principal", "academic_master", "registrar", "class_teacher"], title: "Student Management", skeleton: { cards: 0, rows: 8 } },
  "/parents": { view: () => import("../views/parents.js"), roles: ["admin", "deputy_principal", "principal", "class_teacher", "registrar"], title: "Parent Module", skeleton: { cards: 0, rows: 8 } },
  "/teachers": { view: () => import("../views/teachers.js"), roles: ["admin", "principal", "deputy_principal"], title: "Teacher Module", skeleton: { cards: 0, rows: 8 } },

  "/academics": { view: () => import("../views/academics.js"), roles: ["admin", "deputy_principal", "principal", "academic_master"], title: "Classes & Streams", skeleton: { cards: 0, rows: 6 } },
  "/subjects": { view: () => import("../views/subjects.js"), roles: ["admin", "academic_master", "class_teacher", "subject_teacher", "principal", "deputy_principal"], title: "Subject Management", skeleton: { cards: 0, rows: 6 } },

  "/assessments": { view: () => import("../views/assessments.js"), roles: ["admin", "academic_master", "subject_teacher", "class_teacher", "principal", "deputy_principal"], title: "Assessment Management", skeleton: { cards: 0, rows: 8 } },
  "/marks": { view: () => import("../views/marks.js"), roles: ["subject_teacher", "class_teacher", "academic_master", "admin"], title: "Marks Entry", skeleton: { cards: 0, rows: 10 } },

  "/grading": { view: () => import("../views/grading.js"), roles: ["admin", "academic_master", "principal", "deputy_principal", "class_teacher"], title: "Grading & Positions", skeleton: { cards: 0, rows: 8 } },

  "/attendance": { view: () => import("../views/attendance.js"), roles: ["class_teacher", "admin", "deputy_principal", "principal"], title: "Attendance", skeleton: { cards: 0, rows: 10 } },
  "/reports": { view: () => import("../views/reports.js"), roles: ["admin", "principal", "deputy_principal", "academic_master", "class_teacher"], title: "Report Cards & Reports", skeleton: { cards: 0, rows: 8 } },
  "/release-results": { view: () => import("../views/release-results.js"), roles: ["admin", "academic_master"], title: "Release Results", skeleton: { cards: 0, rows: 6 } },
  "/fees": { view: () => import("../views/fees.js"), roles: ["admin", "deputy_principal", "principal", "bursar"], title: "Fee Management", skeleton: { cards: 4, rows: 6 } },

  "/timetable": { view: () => import("../views/timetable.js"), allRoles: true, title: "Timetable", skeleton: { cards: 0, rows: 8 } },
  "/student-issues": { view: () => import("../views/student-issues.js"), roles: ["admin", "principal", "deputy_principal", "registrar", "class_teacher"], title: "Student Issues", skeleton: { cards: 0, rows: 8 } },
  "/support": { view: () => import("../views/support.js"), roles: ["admin", "principal", "deputy_principal", "registrar", "bursar", "academic_master", "class_teacher"], title: "Contact Support", skeleton: { cards: 0, rows: 5 } },
  
  
  "/notifications": { view: () => import("../views/notifications.js"), roles: ["admin", "principal", "deputy_principal", "academic_master", "class_teacher", "bursar", "registrar"], title: "Notifications", skeleton: { cards: 0, rows: 8 } },
  "/audit": { view: () => import("../views/audit.js"), roles: ["admin"], title: "Audit Trail", skeleton: { cards: 0, rows: 8 } },
  "/analytics": { view: () => import("../views/analytics.js"), roles: ["admin", "principal", "deputy_principal", "academic_master"], title: "Analytics & Reports", skeleton: { cards: 4, rows: 0, bigCards: 2 } },
  "/promotions": { view: () => import("../views/promotions.js"), roles: ["admin", "principal", "deputy_principal", "academic_master"], title: "Promotions", skeleton: { cards: 0, rows: 8 } },
};

// Cache of resolved modules keyed by path, so revisiting a route already
// seen this session reuses the same module object instead of re-running
// the dynamic import() (which itself is cached by the browser/Vite runtime
// too, but skipping straight to the resolved module avoids even that
// microtask overhead on every navigation).
const resolvedViewCache = new Map();

async function loadView(path, route) {
  if (resolvedViewCache.has(path)) return resolvedViewCache.get(path);
  const mod = await route.view();
  resolvedViewCache.set(path, mod);
  return mod;
}

const MAX_PATH_LENGTH = 200;
// Route paths only ever contain letters, digits, dashes and slashes - so
// anything else in the hash (script fragments, encoded junk, stray quotes
// from a broken link, etc.) is treated as invalid rather than looked up.
const SAFE_PATH_RE = /^\/[a-z0-9/-]*$/i;

export function getDefaultRoute(profile) {
  if (!profile) return "/login";
  if (["subject_teacher", "class_teacher"].includes(profile.role)) return "/marks";
  return "/dashboard";
}

let lastParsedParams = {};

export function currentParams() {
  return { ...lastParsedParams };
}

// Reads location.hash and search query through the deep linking engine.
// Decodes safely, extracts structured query parameters, and validates the route path.
function currentRouteState(profile) {
  const parsed = parseDeepLink(location.hash);
  lastParsedParams = parsed.params;

  let raw = parsed.path;
  if (!raw || raw === "/") return { path: profile ? getDefaultRoute(profile) : "/dashboard", params: parsed.params, rawHash: parsed.raw };
  if (raw.length > MAX_PATH_LENGTH || !SAFE_PATH_RE.test(raw)) {
    return { path: "__invalid__", params: parsed.params, rawHash: parsed.raw };
  }
  return { path: raw, params: parsed.params, rawHash: parsed.raw };
}

let navigationRequest = 0;
const reconnectMessage = "Reconnect to open this page.";
const offlineMode = () => disconnected() || offlineState().suspended;

function checkOfflineNavigation(targetHash, main) {
  if (!main || !offlineMode()) return null;
  const profile = getCurrentProfile();
  if (!profile) return null;
  const { path } = parseDeepLink(targetHash);
  const route = routes[path];
  if (path === "/dashboard" || !(route?.allRoles || route?.roles?.includes(profile.role))) return null;
  return getOfflinePages(profile).then(pages => !offlineMode() || pages.has(path));
}

export function navigate(path) {
  const request = ++navigationRequest;
  const targetHash = path.startsWith("#") ? path : `#${path}`;
  const main = document.querySelector("#app .shell main");
  const availability = checkOfflineNavigation(targetHash, main);
  if (!availability) return openRoute(targetHash);

  const currentHash = location.hash;
  return availability.then(available => {
    if (request !== navigationRequest || !main.isConnected || location.hash !== currentHash) return;
    if (!available) {
      toast(reconnectMessage);
      return;
    }
    openRoute(targetHash);
  });
}

function openRoute(targetHash) {
  if (isFormDirty() && !confirmNavigationIfDirty()) {
    return;
  }
  clearDirtyTrackers();
  if (location.hash === targetHash) {
    renderRoute().catch((err) => showFatalError(err, { where: "router.navigate" }));
  } else {
    location.hash = targetHash;
  }
}

function returnToDashboard() {
  navigate("/dashboard");
}

export function navigateWithParams(path, params = {}) {
  const norm = path.startsWith("/") ? path : `/${path}`;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      qs.set(k, String(v).trim());
    }
  }
  const qPart = qs.toString() ? `?${qs.toString()}` : "";
  navigate(`${norm}${qPart}`);
}

function renderNotFound(app, { authed, badRoute, profile }) {
  if (authed && profile && workspaceShell) {
    try {
      const main = workspaceShell.renderShell(app, profile, "/dashboard");
      renderAlienNotFound(main, {
        badRoute,
        routes,
        authed: true,
        onNavigate: navigate,
      });
      return;
    } catch (e) {
      console.warn("Could not render in-shell 404, falling back to full container:", e);
    }
  }
  renderAlienNotFound(app, {
    badRoute,
    routes,
    authed: false,
    onNavigate: navigate,
  });
}

let workspaceShell;
let shellProfile;
const stopShellListeners = () => {
  shellProfile = null;
  workspaceShell?.stopShellListeners();
};

// Bumped on every renderRoute() call. Each call captures its own token and
// checks it against this counter before it touches the DOM after an
// `await`. Without this, hopping between pages quickly (e.g. Analytics ->
// Marks Entry -> back to Analytics before the Marks Entry render actually
// finishes loading its data) could let the slower, now-stale render win
// the final `main.innerHTML =`/`appendChild` and stomp on the page you're
// actually looking at - leaving it blank, half-built, or showing another
// page's content until you poked a control and something happened to
// trigger a fresh render.
let currentRenderToken = 0;

// A view's render() can hang rather than reject when the network drops
// mid-session - Firestore's own offline detection isn't instant (see
// firebase-config.js), and a server-only aggregate read has no cache to
// fall back to at all. Without a ceiling here, main.appendChild(skeletonPage())
// below would just sit on screen indefinitely with no way out. After
// RENDER_TIMEOUT_MS we give up waiting and fall through to the existing
// inline-error/retry path instead, classified as "offline"/"timeout" by
// error-handler.js's classifyError() so the person sees a real message and
// a "Try again" button rather than a frozen skeleton. This doesn't cancel
// the original render() call - if it resolves later in the background,
// its result is simply never used - so a real (just slow) connection that
// comes through after the timeout doesn't leave anything half-applied.
const RENDER_TIMEOUT_MS = 90_000;
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error("Timed out waiting for the server."), { code: "deadline-exceeded" }));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function getOfflinePages(profile) {
  const pages = import("./components/offline-workspace.js")
    .then(({ offlinePages }) => offlinePages(profile, getCurrentSchool(), routes));
  return withTimeout(pages, 3000).catch(() => new Set());
}

export async function renderRoute() {
  const app = document.getElementById("app");
  if (!app) return;

  const renderToken = ++currentRenderToken;
  const isStale = () => renderToken !== currentRenderToken;

  let profile;
  try {
    profile = getCurrentProfile();
  } catch (err) {
    showFatalError(err, { where: "router.getCurrentProfile" });
    return;
  }

  let path, params, rawHash;
  try {
    const routeState = currentRouteState(profile);
    path = routeState.path;
    params = routeState.params;
    rawHash = routeState.rawHash;
  } catch (err) {
    showFatalError(err, { where: "router.currentRouteState" });
    return;
  }

  // Forward old admin bookmarks before the school shell can mount.
  if (PLATFORM_PATHS.has(path) || (profile?.role === "super_admin" && !routes[path]?.allowAuthed)) {
    const destination = PLATFORM_PATHS.has(path) || path === "/change-password"
      ? new URL(buildDeepLink(path, params), location.href).hash : "";
    location.replace(ADMIN_ENTRY + destination);
    return;
  }

  if (path === "__invalid__" || !routes[path]) {
    renderNotFound(app, { authed: !!profile, badRoute: rawHash || path, profile });
    return;
  }

  const route = routes[path];

  try {
    if (route.public) {
      workspaceShell?.stopIdleTimeoutWatcher();
      if (profile && !route.allowAuthed) {
        if (document.querySelector(".approval-wait") || document.querySelector(".twofa-gate")) {
          return;
        }
        return navigate(resolvePostLoginDestination(profile, routes, getDefaultRoute));
      }
      stopShellListeners();
      const view = await loadView(path, route);
      if (isStale()) return;
      const content = await view.render({ profile, params });
      if (isStale()) return;
      app.innerHTML = "";
      app.appendChild(content);
      document.querySelectorAll(".signout-modal-backdrop").forEach((el) => el.remove());
      await view.init?.();
      return;
    }

    if (!profile) {
      stopShellListeners();
      document.querySelectorAll(".signout-modal-backdrop").forEach((el) => el.remove());
      const target = rawHash || (typeof location !== "undefined" ? location.hash : "");
      if (target && !["#/login", "#/", "#", ""].includes(target.trim())) {
        savePostLoginRedirect(target);
      }
      return navigate("/login");
    }

    // Replace the login form before the first async access check. The
    // destination view or verification screen takes over once it is ready.
    if (app.querySelector("#login-form")) {
      showWorkspaceLoading(app);
    }

    // Every account starts life with mustChangePassword: true (set by
    // createUserAccount / createSchool alongside its temp password). Until
    // that's cleared, this gate replaces the entire app - no route, shell,
    // or nav is reachable, so a handed-out temp password can't linger as a
    // standing credential once someone else has read it off a shared link,
    // a chat message, or a sticky note.
    if (profile.mustChangePassword) {
      const changePasswordView = await import("../views/change-password.js");
      const content = await changePasswordView.render({ profile, forced: true });
      if (isStale()) return;
      app.innerHTML = "";
      app.appendChild(content);
      changePasswordView.init({ onDone: () => { returnToDashboard(); return renderRoute(); } });
      return;
    }

    // Device-approval / 2FA gate. Re-checked on EVERY protected-route
    // render (not just once at login form submit) - see
    // auth.service.js's getAuthGateStatus() header for why that matters.
    // An unresolved gate replaces the entire app the same way
    // mustChangePassword above does: no route, shell, or nav underneath.
    let gate;
    try {
      window.__jssBootPing?.();
      gate = await getAuthGateStatus(profile);
    } catch (err) {
      if (!isStale()) showFatalError(err, { where: "router.getAuthGateStatus" });
      return;
    }
    if (isStale()) return;
    if (gate) {
      stopShellListeners();
      const onDone = () => navigate(path);
      if (gate.type === "approval") {
        renderApprovalGate(gate, onDone);
      } else if (gate.type === "2fa") {
        renderTwoFactorGate(gate, onDone);
      } else if (gate.type === "device_limit") {
        renderDeviceLimitGate(gate);
      } else if (gate.type === "registration_error") {
        renderRegistrationErrorGate(gate);
      }
      return;
    }

    try {
      await ensureWorkspaceAssetSession();
    } catch (error) {
      if (isStale()) return;
      const where = "router.workspaceAssetSession";
      if (error?.code === "auth/requires-recent-login") {
        stopShellListeners();
        reportError(error, { where });
        renderRegistrationErrorGate({ uid: profile.uid, needsSignIn: true });
      } else if (connectivityFailure(error)) {
        const sameWorkspace = shellProfile?.uid === profile.uid && shellProfile.schoolId === profile.schoolId
          && shellProfile.role === profile.role && shellProfile.securityGeneration === profile.securityGeneration;
        const main = sameWorkspace && app.querySelector(".shell main");
        if (main) {
          const loading = app.querySelector(".workspace-loading");
          if (loading) {
            main.closest(".shell").inert = false;
            loading.remove();
          }
        } else {
          stopShellListeners();
        }
        renderInlineError(main || app, error, {
          context: { where }, homePath: main ? "/dashboard" : null, onRetry: renderRoute,
        });
      } else {
        stopShellListeners();
        showFatalError(error, { where });
        return;
      }
      window.__jssBootOk?.();
      return;
    }
    if (isStale()) return;

    // Hard lock, layer two (layer one is firestore.rules' isSubscriptionActive()
    // - this just means people see a clear message instead of a wall of
    // failed reads/writes). Every school role lands here the
    // instant subscriptionExpiresAt lapses OR the school is suspended by the
    // platform admin (see getSubscriptionState()); the lock screen itself is
    // the one place an admin can still paste a fresh token for the expiry
    // case (see views/subscription-locked.js) - a suspension can only be
    // lifted by the platform admin, not a token.
    {
      let school = getCurrentSchool();
      if (!school && profile.schoolId) {
        window.__jssBootPing?.();
        school = await refreshCurrentSchool();
        if (isStale()) return;
      }
      const { getSubscriptionState } = await import("./services/subscription.service.js");
      if (isStale()) return;
      const subState = getSubscriptionState(school || {});
      
      // Ensure the router handles the new trial states returned by getSubscriptionState() properly.
      // This includes showing subscription-locked.js if trial is expired and grace period is also expired,
      // as well as during the grace period itself (subState.active is false in both cases).
      if (!subState.active) {
        stopShellListeners();
        const subscriptionLockedView = await import("../views/subscription-locked.js");
        const content = await subscriptionLockedView.render({ profile, school, subState });
        if (isStale()) return;
        app.innerHTML = "";
        app.appendChild(content);
        await subscriptionLockedView.init?.({ profile, school, subState });
        return;
      }
    }

    const allowed = route.allRoles || (route.roles || []).includes(profile.role);
    if (!allowed) {
      toast("You don't have access to that section.", "error");
      return navigate(getDefaultRoute(profile));
    }

    // Authenticated + authorized: render inside the app shell. The shell
    // itself is trusted infrastructure (nav, topbar) - if it throws, that's
    // fatal. The page content inside it is not: if the view's render()/
    // init() throws, we keep the shell/nav and show an inline error card
    // in the content area instead of losing navigation entirely.
    // A superseded render must bail out before renderShell replaces #app.
    if (isStale()) return;
    const offline = offlineMode();
    const pages = offline ? await getOfflinePages(profile) : null;
    if (isStale()) return;
    const workspaceLoading = app.querySelector(".workspace-loading:not([aria-hidden])");
    let main;
    try {
      workspaceShell ??= await import("./components/shell.js");
      if (isStale()) return;
      main = workspaceShell.renderShell(app, profile, path, skeletonPage(route.skeleton || {}));
      shellProfile = profile;
    } catch (err) {
      if (!isStale()) showFatalError(err, { where: "router.renderShell", pageTitle: route.title });
      return;
    }
    if (isStale()) return;
    const workspace = main.closest(".shell") || main;
    if (workspaceLoading) {
      workspace.inert = true;
      app.append(workspaceLoading);
    }

    // We successfully rendered the shell. The app has officially started.
    // Stand down the boot watchdog and hide the splash screen now, so any
    // slow network delays fetching the view chunk or data are handled by
    // the inline skeleton/error card (which keeps the shell intact) instead
    // of falsely triggering a full-screen "Eeskia couldn't start" fatal error.
    window.__jssBootOk?.();
    clearPostLoginRedirect();

    const ownsMain = () => !isStale() && main.isConnected;
    try {
      // The dynamic import() itself is covered by the same timeout as the
      // render call below - a slow/flaky connection fetching a route's
      // chunk for the first time should fail the same way a slow
      // Firestore read does, not hang the skeleton indefinitely.
      const maybeTimeout = (p) => withTimeout(p, offline ? 10000 : RENDER_TIMEOUT_MS);
      if (offline && path !== "/dashboard" && !pages.has(path)) {
        throw Object.assign(new Error("Reconnect to load this page."), { code: "unavailable" });
      }
      const view = offline && path === "/students"
        ? { render: async () => (await import("./components/offline-workspace.js")).renderOfflineRoster(profile) }
        : await maybeTimeout(loadView(path, route));
      if (!ownsMain()) return;
      const options = { profile, title: route.title, params, offlinePages: pages, ...route.viewOptions };
      const content = await maybeTimeout(view.render(options));
      if (!ownsMain()) return;
      if (!(content instanceof Node)) throw new TypeError("The view did not return a page.");
      main.replaceChildren(content);
      lastSafeHash = typeof location !== "undefined" ? location.hash : "";
      clearDirtyTrackers();
      await maybeTimeout(Promise.resolve(view.init?.({ ...options, content })));
    } catch (viewErr) {
      if (!ownsMain()) return;
      renderInlineError(main, viewErr, {
        context: { where: `view:${path}` },
        pageTitle: route.title,
        offline: offlineMode(),
        onRetry: () => ownsMain() ? renderRoute() : undefined,
      });
    } finally {
      if (workspaceLoading && ownsMain()) {
        workspace.inert = false;
        dismissWorkspaceLoading(workspaceLoading);
      }
    }
  } catch (err) {
    // Catch-all for anything unexpected above (e.g. a role/auth check
    // itself throwing) so renderRoute() can never leave the tab hung on a
    // blank page.
    if (!isStale()) showFatalError(err, { where: "router.renderRoute", pageTitle: route.title });
  }
}

let lastSafeHash = typeof location !== "undefined" ? location.hash : "";
let isRevertingHash = false;

export function startRouter() {
  lastSafeHash = typeof location !== "undefined" ? location.hash : "";
  window.addEventListener("hashchange", async () => {
    if (isRevertingHash) {
      isRevertingHash = false;
      return;
    }
    const targetHash = location.hash;
    if (targetHash === lastSafeHash) return;
    const main = document.querySelector("#app .shell main");
    const availability = checkOfflineNavigation(targetHash, main);
    if (availability) {
      const available = await availability;
      if (!main.isConnected || location.hash !== targetHash) return;
      if (!available) {
        const currentUrl = new URL(location.href);
        currentUrl.hash = lastSafeHash;
        history.replaceState(history.state, "", currentUrl);
        toast(reconnectMessage);
        return;
      }
    }
    if (isFormDirty()) {
      if (!confirmNavigationIfDirty()) {
        isRevertingHash = true;
        location.hash = lastSafeHash;
        return;
      }
      clearDirtyTrackers();
    }
    lastSafeHash = location.hash;
    renderRoute().catch((err) => showFatalError(err, { where: "router.hashchange" }));
  });
}
