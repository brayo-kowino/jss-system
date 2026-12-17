import { offlineMode } from "./offline-workspace.js";
import { offlineState, disconnected } from "../services/offline-store.js";
import { logout, refreshSession } from "../services/auth.service.js";
import { navigate } from "../router.js";
import { el, icon, setFavicon, toast } from "../utils.js";
import { ROLES } from "../services/auth.service.js";
import { getSchoolSettings } from "../services/settings.service.js";
import { startTour } from "./tour.js";
import { TOUR_STEPS } from "../tour-steps.js";
import { isInstallable, isRunningInstalled, installMethod, promptInstall, onInstallabilityChange } from "../services/install-prompt.js";
import { mountAnnouncementBanner } from "./announcement-banner.js";
import { watchPendingApprovals, approveLogin, denyLogin } from "../services/login-approval.service.js";
import { generateDeviceFingerprint } from "../services/device.service.js";
import { is2FAEnabled, verify2FAForStepUp } from "../services/two-factor.service.js";
import { subscribeToNotifications, getNotificationsLastSeen, countUnreadNotifications } from "../services/notification.service.js";
import { subscribeToActiveAnnouncements, countUndismissedAnnouncements, dismissKey } from "../services/platform-announcement.service.js";
import { registerFCMToken } from "../services/fcm.service.js";
import { subscribeToPlatformTickets } from "../services/support.service.js";
import { mountTrialBanner } from "./trial-banner.js";
import { getEffectiveTheme, getTheme, toggleTheme, setTheme } from "../theme.js";
import { applyThemeVariables, updateThemeColor, shade, tint } from "../theme-engine.js";

let commandPaletteModulePromise = null;
function getCommandPalette() {
  if (!commandPaletteModulePromise) {
    commandPaletteModulePromise = import("./command-palette.js");
  }
  return commandPaletteModulePromise;
}
import {
  subscribeNetworkHealth,
  triggerSyncCheck,
  getOfflineDurationInfo,
} from "../services/network-health.service.js";

// First-time visitors get the tour started for them automatically, once
// per account (per browser). Keyed by uid so switching accounts on a
// shared computer doesn't skip the tour for the next person, or replay it
// unnecessarily for someone who already saw it.
function tourSeenKey(uid) {
  return `jss_tour_seen_${uid}`;
}
function hasSeenTour(uid) {
  try {
    return localStorage.getItem(tourSeenKey(uid)) === "1";
  } catch {
    return true; // no localStorage (private browsing, etc.) - don't force it on every load
  }
}
function markTourSeen(uid) {
  try {
    localStorage.setItem(tourSeenKey(uid), "1");
  } catch {
    // best-effort only
  }
}

// Re-export color helpers and branding for backwards compatibility
export { updateThemeColor, shade, tint };
import { applyBranding } from "../services/branding.service.js";
export { applyBranding };

const NAV = [
  {
    label: "Overview",
    links: [{ path: "/dashboard", icon: "dashboard", text: "Dashboard", roles: ["admin", "principal", "deputy_principal", "academic_master", "bursar", "registrar"] }],
  },
  {
    // High-frequency, done daily/weekly by most staff - kept right under
    // the dashboard so the most-used actions are never more than one
    // click/scroll away.
    label: "Daily Tasks",
    links: [
      { path: "/attendance", icon: "fact_check", text: "Attendance", roles: ["class_teacher", "admin", "deputy_principal", "principal"] },
      { path: "/marks", icon: "edit_note", text: "Marks Entry", roles: ["subject_teacher", "class_teacher", "academic_master", "admin"] },
      { path: "/timetable", icon: "calendar_month", text: "Timetable", allRoles: true },
      { path: "/notifications", icon: "notifications", text: "Notifications", roles: ["admin", "principal", "deputy_principal", "academic_master", "class_teacher", "bursar", "registrar"] },
    ],
  },
  {
    label: "People",
    links: [
      { path: "/students", icon: "school", text: "Students", roles: ["admin", "principal", "deputy_principal", "academic_master", "registrar", "class_teacher"] },
      { path: "/teachers", icon: "person", text: "Staff & Logins", roles: ["admin", "principal", "deputy_principal"] },
      { path: "/parents", icon: "groups", text: "Parents", roles: ["admin", "deputy_principal", "principal", "class_teacher", "registrar"] },
    ],
  },
  {
    label: "Academics",
    links: [
      { path: "/assessments", icon: "quiz", text: "Assessments", roles: ["admin", "academic_master", "subject_teacher", "class_teacher", "principal", "deputy_principal"] },
      { path: "/grading", icon: "analytics", text: "Grading & Positions", roles: ["admin", "academic_master", "principal", "deputy_principal", "class_teacher"] },
      { path: "/reports", icon: "description", text: "Report Cards", roles: ["admin", "principal", "deputy_principal", "academic_master", "class_teacher"] },
      { path: "/release-results", icon: "visibility", text: "Release Results", roles: ["admin", "academic_master"] },
      { path: "/analytics", icon: "insert_chart", text: "School Analytics", roles: ["admin", "principal", "deputy_principal", "academic_master"] },
      { path: "/promotions", icon: "trending_up", text: "Promotions", roles: ["admin", "principal", "deputy_principal", "academic_master"] },
      { path: "/academics", icon: "meeting_room", text: "Classes & Streams", roles: ["admin", "deputy_principal", "principal", "academic_master"] },
      { path: "/subjects", icon: "menu_book", text: "Subjects", roles: ["admin", "academic_master", "class_teacher", "subject_teacher", "principal", "deputy_principal"] },
    ],
  },
  {
    label: "Operations",
    links: [
      { path: "/fees", icon: "payments", text: "Fees", roles: ["admin", "deputy_principal", "principal", "bursar"] },
      { path: "/student-issues", icon: "assignment_late", text: "Student Issues", roles: ["admin", "principal", "deputy_principal", "registrar", "class_teacher"] },
    ],
  },
  {
    label: "Administration",
    links: [
      { path: "/settings", icon: "settings", text: "School Settings", roles: ["admin"] },
      { path: "/audit", icon: "policy", text: "Audit Trail", roles: ["admin"] },
      { path: "/support", icon: "support_agent", text: "Contact Support", roles: ["admin", "principal", "deputy_principal", "registrar", "bursar", "academic_master", "class_teacher"] },
    ],
  },
  {
    label: "Platform",
    links: [
      { path: "/schools", icon: "corporate_fare", text: "Schools", roles: ["super_admin"] },
      { path: "/platform-announcements", icon: "campaign", text: "Announcements", roles: ["super_admin"] },
      { path: "/platform-tickets", icon: "confirmation_number", text: "Support Tickets", roles: ["super_admin"] },
      { path: "/platform-error-logs", icon: "bug_report", text: "Error Logs", roles: ["super_admin"] },
      { path: "/platform-settings", icon: "settings", text: "Platform Settings", roles: ["super_admin"] },
    ],
  },
];

function roleLabel(roleValue) {
  return ROLES.find((r) => r.value === roleValue)?.label || roleValue;
}

// PWA App Installation handlers
// ---------------------------------------------------------------------------

async function handleNativeInstall() {
  try {
    const outcome = await promptInstall();
    if (outcome === "accepted") toast("Eeskia is installing…", "success");
  } catch {
    // Prompt was already consumed or unavailable - nothing to show; the
    // button itself will disappear on the next installability change.
  }
}

function showIosInstallHint() {
  import("./modal.js").then(({ openModal }) => {
    const body = el("div", { style: "display:flex;flex-direction:column;gap:var(--sp-3);" }, [
      el("p", {}, "Safari doesn't allow installing apps automatically - a couple of taps does it:"),
      el("ol", { style: "margin:0;padding-left:20px;line-height:1.7;" }, [
        el("li", {}, ['Tap the Share icon ', icon("ios_share"), ' in Safari\'s toolbar']),
        el("li", {}, 'Scroll down and tap "Add to Home Screen"'),
        el("li", {}, 'Tap "Add" - Eeskia will open from your Home Screen from then on, just like a normal app'),
      ]),
    ]);
    openModal("Install Eeskia on iPhone/iPad", body);
  });
}

// ---------------------------------------------------------------------------
// Network Status Pill (Cloud Sync indicator)
//
// Displays a sleek, non-intrusive compact icon indicator in the topbar:
//   - "online":  Compact cloud icon with tooltip ("Connected")
//                without expanding text or dropdown popovers.
//   - "syncing": Primary blue badge + spinning sync icon + "Syncing…"
//   - "offline": Amber badge + "Offline" (with duration tooltip)
// ---------------------------------------------------------------------------
let offlinePillCleanup = null;

function networkHealthPill() {
  const iconSlot = el("span", { class: "network-pill__icon-slot" });
  const textLabel = el("span", { class: "network-pill-text", style: "display: none;" }, "");

  const pillEl = el(
    "div",
    {
      class: "badge topbar__network-pill topbar__network-pill--online",
      "aria-label": "Network & Cloud Sync Status",
      title: "Connected",
    },
    [iconSlot, textLabel]
  );

  const wrap = el("div", { class: "topbar__network-pill-wrap", "data-tour": "topbar-sync" }, [pillEl]);

  let durationTimer = null;

  function applyState(state) {
    if (durationTimer) {
      clearInterval(durationTimer);
      durationTimer = null;
    }

    iconSlot.replaceChildren();

    if (state.status === "slow" || state.status === "reconnecting") {
      const slow = state.status === "slow";
      pillEl.className = "badge badge--warning topbar__network-pill topbar__offline-pill";
      iconSlot.append(icon(slow ? "wifi" : "sync", slow ? "" : "icon-spin"));
      textLabel.textContent = slow ? "Slow connection" : "Reconnecting…";
      textLabel.style.display = "inline-block";
      pillEl.title = slow ? "Loading may take longer than usual." : "Checking your connection…";
      return;
    }

    if (state.status === "offline") {
      pillEl.className = "badge badge--warning topbar__network-pill topbar__offline-pill topbar__network-pill--offline";
      iconSlot.append(icon("wifi_off"));
      textLabel.textContent = state.pending ? "Offline - " + state.pending + " pending" : "Offline";
      textLabel.style.display = "inline-block";

      const updateOfflineLabel = () => {
        const info = getOfflineDurationInfo(state.lastOnlineAt);
        pillEl.title = "Offline " + info.readableDuration + (state.trusted
          ? ". Only marks and attendance labelled On device are queued."
          : ". Reconnect to save or sign in with offline access on a private device.");
      };

      updateOfflineLabel();
      durationTimer = setInterval(updateOfflineLabel, 60 * 1000);
      return;
    }

    if (state.status === "pending" || state.problem) {
      pillEl.className = "badge badge--warning topbar__network-pill topbar__offline-pill";
      iconSlot.append(icon("cloud_off"));
      textLabel.textContent = state.problem ? "Sync failed - retry" : state.pending ? state.pending + " pending" : "Check sync";
      textLabel.style.display = "inline-block";
      pillEl.title = state.problem || "Click to retry synchronization.";
      return;
    }
    if (state.status === "syncing") {
      pillEl.className = "badge badge--primary topbar__network-pill topbar__offline-pill topbar__network-pill--syncing";
      const syncIcon = icon("sync", "icon-spin");
      iconSlot.append(syncIcon);
      textLabel.textContent = "Syncing…";
      textLabel.style.display = "inline-block";
      pillEl.title = "Uploading pending edits to the cloud server…";
      return;
    }

    // "online" -> Sleek compact cloud icon, zero text expansion, zero layout shift
    pillEl.className = "badge topbar__network-pill topbar__network-pill--online";
    iconSlot.append(icon("cloud_done"));
    textLabel.textContent = "";
    textLabel.style.display = "none";
    pillEl.title = "Connected";
  }

  pillEl.tabIndex = 0;
  pillEl.setAttribute("role", "button");
  pillEl.addEventListener("click", async () => {
    const { problem, pending } = offlineState();
    if (pending) {
      const { reviewDrafts } = await import("./sync-review.js");
      return reviewDrafts(problem);
    }
    if (disconnected()) return toast(pillEl.title, "info");
    if (offlineState().suspended) await refreshSession();
    await triggerSyncCheck();
  });
  pillEl.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") pillEl.click();
  });
  const unsub = subscribeNetworkHealth(applyState);

  if (offlinePillCleanup) offlinePillCleanup();
  offlinePillCleanup = () => {
    unsub();
    if (durationTimer) clearInterval(durationTimer);
  };

  return wrap;
}

function offlineStatusPill() {
  return networkHealthPill();
}

// ---------------------------------------------------------------------------
// Notification badge + OS push notifications
//
// Two live Firestore listeners (one on school notifications, one on platform
// announcements) keep a single red badge on the Notifications nav link up to
// date in real time. The same listeners fire native OS notifications (via the
// Web Notifications API) for items that arrive after the session starts —
// exactly like WhatsApp Web on Windows.
//
// Both listeners are torn down and replaced on every renderShell() call (same
// pattern as offlinePillCleanup) so navigating doesn't pile up stale listeners.
// ---------------------------------------------------------------------------
let unsubNotifications = null;
let unsubAnnouncements = null;
let unsubPlatformTickets = null;
let notifBadgeEl = null; // reference to the live DOM node — patched in-place
let supportBadgeEl = null;
let platformTicketsInitialized = false;
let knownPlatformTicketIds = new Set();
let platformWatchStartedAt = 0;
let latestTicketCount = 0;

// Timestamp of when this shell session started — used to gate OS push
// notifications so we don't re-fire for notifications that already existed
// when the page loaded.
let shellSessionStart = 0;

// Last known snapshots from each source, kept so we can recalculate the
// combined badge count whenever either source changes.
let latestSchoolNotifs = [];
let latestAnnouncements = [];

function updateBadge(uid) {
  if (!notifBadgeEl) return;
  const since = getNotificationsLastSeen(uid);
  const unreadNotifs = latestSchoolNotifs.filter((n) => {
    const ts = n.createdAt?.toMillis
      ? n.createdAt.toMillis()
      : n.createdAt?.seconds
      ? n.createdAt.seconds * 1000
      : 0;
    return ts > since;
  }).length;

  const dismissed = (() => {
    try { return new Set(JSON.parse(localStorage.getItem("jss_dismissed_announcements") || "[]")); }
    catch { return new Set(); }
  })();
  const unreadAnnouncements = latestAnnouncements.filter(
    (a) => !dismissed.has(dismissKey(a))
  ).length;

  const total = unreadNotifs + unreadAnnouncements;
  if (total > 0) {
    notifBadgeEl.textContent = total > 99 ? "99+" : String(total);
    notifBadgeEl.removeAttribute("hidden");
  } else {
    notifBadgeEl.setAttribute("hidden", "");
  }
}

function fireOsPush(title, body, path = "/notifications") {
  if (typeof Notification === "undefined") return;
  if (Notification.permission !== "granted") return;
  try {
    const n = new Notification(title, {
      body: body ? (body.length > 80 ? body.slice(0, 77) + "…" : body) : "",
      icon: "/assets/logo.png",
      tag: `eeskia-${Date.now()}`,
    });
    n.addEventListener("click", () => {
      window.focus();
      navigate(path);
    });
  } catch {
    // Some browsers restrict Notification() in certain contexts — non-fatal.
  }
}

function requestOsPushPermission(uid, schoolId) {
  // FCM service handles the Notification.requestPermission() inside.
  registerFCMToken(uid, schoolId);
}

function teardownNotifListeners() {
  if (unsubNotifications) { unsubNotifications(); unsubNotifications = null; }
  if (unsubAnnouncements) { unsubAnnouncements(); unsubAnnouncements = null; }
  if (unsubPlatformTickets) { unsubPlatformTickets(); unsubPlatformTickets = null; }
  notifBadgeEl = null;
  supportBadgeEl = null;
  latestSchoolNotifs = [];
  latestAnnouncements = [];
}

let shellOwner = null;
let stopModeWatch;
let banner;
export function stopShellListeners() {
  shellOwner = null;
  stopModeWatch?.();
  banner = null;
  latestTicketCount = 0;
  platformWatchStartedAt = 0;
  platformTicketsInitialized = false;
  knownPlatformTicketIds = new Set();
  dismissedApprovals.clear();
  invalidateSchoolSettingsCache();
  window.dispatchEvent(new Event("shell-closed"));
  offlinePillCleanup?.();
  teardownNotifListeners();
  if (window.__jssApprovalUnsub) {
    window.__jssApprovalUnsub();
    window.__jssApprovalUnsub = null;
  }
  document.getElementById("jss-approval-modal")?.remove();
}

function startNotifListeners(profile, badgeEl, ticketBadgeEl) {
  notifBadgeEl = badgeEl;
  supportBadgeEl = ticketBadgeEl;
  shellSessionStart = Date.now();

  if (profile.role === "super_admin") {
    if (!platformWatchStartedAt) platformWatchStartedAt = Date.now();
    unsubPlatformTickets = subscribeToPlatformTickets((tickets) => {
      const open = tickets.filter((ticket) => ticket.status === "open");
      latestTicketCount = open.length;
      if (supportBadgeEl) {
        supportBadgeEl.textContent = open.length >= 100 ? "100+" : String(open.length);
        supportBadgeEl.hidden = !open.length;
      }
      const ids = new Set(tickets.map((ticket) => ticket.id));
      if (platformTicketsInitialized) {
        for (const ticket of tickets) {
          if (knownPlatformTicketIds.has(ticket.id) || ticket.status !== "open") continue;
          const raised = ticket.raisedAt?.toMillis?.() || (ticket.raisedAt?.seconds || 0) * 1000;
          if (raised < platformWatchStartedAt) continue;
          toast(`New support ticket from ${ticket.schoolName || "a school"}`, "info", 7000);
          fireOsPush("New support ticket", ticket.subject || "Open the support queue", `/platform-tickets?ticket=${encodeURIComponent(ticket.id)}`);
        }
        document.getElementById("platform-queue-heading")?.closest(".platform-admin")?.dispatchEvent(new Event("platform-support-changed"));
      }
      knownPlatformTicketIds = ids;
      platformTicketsInitialized = true;
    }, (error) => console.warn("Support queue live updates unavailable", error.code || error.name));
  }

  // --- School notifications listener ---
  if (profile.schoolId) {
    unsubNotifications = subscribeToNotifications(profile.schoolId, (docs) => {
      // Detect genuinely new arrivals (after session start) for OS push.
      const newOnes = docs.filter((n) => {
        const ts = n.createdAt?.toMillis
          ? n.createdAt.toMillis()
          : n.createdAt?.seconds
          ? n.createdAt.seconds * 1000
          : 0;
        return ts > shellSessionStart;
      });
      // Only push for docs that weren't in the previous snapshot.
      const prevIds = new Set(latestSchoolNotifs.map((n) => n.id));
      for (const n of newOnes) {
        if (!prevIds.has(n.id)) fireOsPush(n.title || "New notification", n.body || "");
      }
      latestSchoolNotifs = docs;
      updateBadge(profile.uid);
    });
  }

  // --- Platform announcements listener ---
  unsubAnnouncements = subscribeToActiveAnnouncements((announcements) => {
    const prevIds = new Set(latestAnnouncements.map((a) => a.id));
    for (const a of announcements) {
      const ts = a.createdAt?.toMillis
        ? a.createdAt.toMillis()
        : a.createdAt?.seconds
        ? a.createdAt.seconds * 1000
        : 0;
      if (ts > shellSessionStart && !prevIds.has(a.id)) {
        fireOsPush(a.title || "Platform notice", a.message || "");
      }
    }
    latestAnnouncements = announcements;
    const next = mountAnnouncementBanner(announcements);
    banner?.replaceWith(next);
    banner = next;
    updateBadge(profile.uid);
  });
}

// Which nav groups the user has manually collapsed, persisted across
// sessions. A group holding the currently active link is always forced
// open regardless of this, so navigating never hides the page you're on.
const NAV_COLLAPSE_KEY = "jss_nav_collapsed_groups";
function getCollapsedGroups() {
  try {
    return new Set(JSON.parse(localStorage.getItem(NAV_COLLAPSE_KEY) || "[]"));
  } catch {
    return new Set();
  }
}
function saveCollapsedGroups(set) {
  try {
    localStorage.setItem(NAV_COLLAPSE_KEY, JSON.stringify([...set]));
  } catch {
    // localStorage unavailable (private browsing, etc.) - collapse state
    // just won't persist across reloads, which is harmless.
  }
}

// Whether the whole sidebar is collapsed to an icon-only strip, persisted
// across sessions/tabs the same way the per-group collapse state is.
const SIDEBAR_COLLAPSE_KEY = "jss_sidebar_collapsed";
function isSidebarCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}
function saveSidebarCollapsed(collapsed) {
  try {
    localStorage.setItem(SIDEBAR_COLLAPSE_KEY, collapsed ? "1" : "0");
  } catch {
    // Non-fatal - just won't be remembered next load.
  }
}

// Cached across renderShell calls: the shell re-renders on every navigation,
// but the school's name/logo/branding don't change mid-session, so we only
// fetch them once and reuse the result (avoids a "School Portal" flash on
// every route change).
let cachedSettings = null;
let settingsGeneration = 0;
let settingsUntil = 0;
async function loadSchoolSettingsOnce() {
  if (cachedSettings && settingsUntil > Date.now()) return cachedSettings;
  const token = settingsGeneration;
  const settings = await getSchoolSettings();
  if (token !== settingsGeneration) throw new Error("School changed.");
  cachedSettings = settings;
  settingsUntil = Date.now() + 60000;
  return settings;
}
if (typeof window !== "undefined") {
  window.addEventListener("read-cache-reset", invalidateSchoolSettingsCache);
  window.addEventListener("school-changed", () => {
    if (shellOwner) refreshSchoolChrome().catch(() => {});
  });
}
// Called after School Settings saves changes, so the cached name/logo/
// branding shown in the shell picks up the edit on the next navigation
// instead of staying stale for the rest of the session.
export function invalidateSchoolSettingsCache() {
  cachedSettings = null;
  settingsGeneration++;
  settingsUntil = 0;
}

// References to the currently-mounted topbar/sidebar chrome, kept live so
// refreshSchoolChrome() can patch them in place. Set on every renderShell()
// call; null before the shell has ever been rendered.
// Keeps the (now CSS-truncated, see .topbar__school-name) name element's
// full text available as a native hover tooltip, since ellipsis alone
// hides whatever doesn't fit with no way to see the rest.
function setSchoolNameText(nameEl, text) {
  nameEl.textContent = text;
  nameEl.title = text;
}

let schoolNameElRef = null;
let logoMountRef = null;

// Re-fetches settings and patches the *already-rendered* shell (topbar
// name, sidebar logo, theme colors) immediately - without this, School
// Settings saves would invalidate the cache but the visible chrome would
// stay stale until the user happened to navigate to another route (the
// shell only rebuilds on route change), which looked like "nothing
// updates until I refresh the page".
export async function refreshSchoolChrome() {
  invalidateSchoolSettingsCache();
  const settings = await loadSchoolSettingsOnce();
  if (schoolNameElRef && settings.schoolName) {
    setSchoolNameText(schoolNameElRef, settings.schoolName);
  }
  if (logoMountRef && settings.logoUrl) {
    logoMountRef.innerHTML = "";
    logoMountRef.append(el("img", { src: settings.logoUrl, alt: "School Logo", class: "sidebar__logo-img" }));
  }
  applyBranding(settings);
  return settings;
}

const dismissedApprovals = new Set();

// Shows the new-device login approval modal on the primary (admin) device.
export async function showApprovalModal(approval, profile) {
  // Don't stack duplicate modals for the same approval
  if (document.getElementById("jss-approval-modal")) return;

  // Do NOT show approval modal on the device that originated the login request.
  // The requesting device should only display the waiting screen.
  const currentFingerprint = generateDeviceFingerprint();
  if (approval.deviceFingerprint && approval.deviceFingerprint === currentFingerprint) {
    return;
  }

  const requestedAt = approval.requestedAt?.toDate
    ? approval.requestedAt.toDate().toLocaleString()
    : (approval.requestedAt?.seconds ? new Date(approval.requestedAt.seconds * 1000).toLocaleString() : (typeof approval.requestedAt === 'string' ? new Date(approval.requestedAt).toLocaleString() : new Date().toLocaleString()));

  // /login-approval-approve.ts requires a fresh 2FA code on this call when
  // the account has 2FA enabled - check once up front so the modal can
  // show the code field only when it's actually needed.
  const needsCode = await is2FAEnabled(profile.uid).catch(() => false);

  const overlay = el("div", { class: "approval-modal-overlay", id: "jss-approval-modal" });
  const modal = el("div", { class: "approval-modal", style: "position:relative;" });

  const closeBtn = el("button", {
    type: "button",
    class: "approval-modal__close",
    style: "position:absolute;top:12px;right:12px;background:none;border:none;cursor:pointer;font-size:20px;color:#888;line-height:1;padding:4px 8px;",
    title: "Dismiss (You can still approve from Settings)",
    onClick: () => {
      dismissedApprovals.add(approval.id);
      overlay.remove();
    }
  }, "✕");

  modal.append(
    closeBtn,
    el("div", { class: "approval-modal__header" }, [
      icon("security"),
      el("div", {}, [
        el("div", { class: "approval-modal__title" }, "New Device Login Detected"),
        el("div", { class: "approval-modal__subtitle" }, "Someone is trying to sign in to your account from a new device."),
      ]),
    ]),
    el("div", { class: "approval-modal__device-info" }, [
      el("div", { class: "approval-modal__device-row" }, [
        icon("computer"),
        el("span", { class: "approval-modal__device-label" }, "Device:"),
        el("span", {}, approval.deviceName || "Unknown"),
      ]),
      el("div", { class: "approval-modal__device-row" }, [
        icon("aspect_ratio"),
        el("span", { class: "approval-modal__device-label" }, "Screen:"),
        el("span", {}, approval.screenRes || "Unknown"),
      ]),
      el("div", { class: "approval-modal__device-row" }, [
        icon("public"),
        el("span", { class: "approval-modal__device-label" }, "Timezone:"),
        el("span", {}, approval.timezone || "Unknown"),
      ]),
      el("div", { class: "approval-modal__device-row" }, [
        icon("schedule"),
        el("span", { class: "approval-modal__device-label" }, "Time:"),
        el("span", {}, requestedAt),
      ]),
    ]),
  );

  const errorEl = el("p", { class: "approval-modal__error", style: "color:#c0392b;min-height:18px;margin:4px 0;" }, "");
  let codeInput = null;
  if (needsCode) {
    modal.append(
      el("div", { class: "approval-modal__2fa" }, [
        el("label", { class: "approval-modal__device-label" }, "Confirm with your 2FA code to approve or deny:"),
      ]),
    );
    codeInput = el("input", {
      type: "text", inputmode: "numeric", maxlength: "6", placeholder: "6-digit code",
      class: "approval-modal__code-input",
    });
    modal.append(codeInput, errorEl);
  } else {
    modal.append(errorEl);
  }

  const approveBtn = el("button", { class: "btn btn--primary" }, [icon("check"), " Approve"]);
  const denyBtn = el("button", { class: "btn btn--danger" }, [icon("block"), " Deny"]);
  const actions = el("div", { class: "approval-modal__actions" }, [denyBtn, approveBtn]);
  modal.append(actions);

  // Resolves the step-up token when 2FA is required, or undefined when
  // it isn't. Returns null (and shows an error) if the code was wrong.
  async function resolveStepUpToken() {
    if (!needsCode) return undefined;
    const code = (codeInput?.value || "").trim();
    if (code.length < 6) {
      errorEl.textContent = "Enter your 6-digit code first.";
      return null;
    }
    try {
      const data = await verify2FAForStepUp(code);
      return data.stepUpToken;
    } catch (err) {
      errorEl.textContent = "Invalid code. Please try again.";
      return null;
    }
  }

  approveBtn.addEventListener("click", async () => {
    errorEl.textContent = "";
    const stepUpToken = await resolveStepUpToken();
    if (stepUpToken === null) return; // error already shown, nothing disabled yet
    approveBtn.disabled = true;
    denyBtn.disabled = true;
    approveBtn.textContent = "Approving…";
    try {
      await approveLogin(profile.uid, approval.id, currentFingerprint, stepUpToken);
      toast("Login approved. The new device can now access the account.", "success");
    } catch (err) {
      toast(err.message || "Failed to approve login. Try again.", "error");
      approveBtn.disabled = false;
      denyBtn.disabled = false;
      approveBtn.textContent = "Approve";
      return;
    }
    overlay.remove();
  });

  denyBtn.addEventListener("click", async () => {
    errorEl.textContent = "";
    const stepUpToken = await resolveStepUpToken();
    if (stepUpToken === null) return;
    approveBtn.disabled = true;
    denyBtn.disabled = true;
    denyBtn.textContent = "Denying…";
    try {
      await denyLogin(profile.uid, approval.id, currentFingerprint, stepUpToken);
      toast("Login denied. The device has been blocked.", "info");
    } catch (err) {
      toast(err.message || "Failed to deny login. Try again.", "error");
      approveBtn.disabled = false;
      denyBtn.disabled = false;
      denyBtn.textContent = "Deny";
      return;
    }
    overlay.remove();
  });

  overlay.append(modal);
  document.body.appendChild(overlay);
}

// ---------------------------------------------------------------------------
// Idle Auto-Logout with Curious Mascot Warning
// ---------------------------------------------------------------------------
let idleWarningTimer = null;
let idleLogoutTimer = null;
let isIdleModalOpen = false;

// 30 minutes total idle time. Warn at 28 mins, logout 2 mins after.
const IDLE_WARNING_MS = 28 * 60 * 1000;
const IDLE_LOGOUT_MS = 2 * 60 * 1000;

function resetIdleTimer() {
  if (isIdleModalOpen) return;
  clearTimeout(idleWarningTimer);
  clearTimeout(idleLogoutTimer);
  idleWarningTimer = setTimeout(showIdleWarning, IDLE_WARNING_MS);
}

function showIdleWarning() {
  const existing = document.getElementById("idle-warning-overlay");
  if (existing) existing.remove();

  isIdleModalOpen = true;
  
  const overlay = el("div", { id: "idle-warning-overlay", class: "approval-modal-overlay", style: "z-index: 9999;" });

  idleLogoutTimer = setTimeout(() => {
    overlay.remove();
    isIdleModalOpen = false;
    void logout({ idle: true }).catch(() => location.reload());
  }, IDLE_LOGOUT_MS);
  const modal = el("div", { class: "approval-modal", style: "text-align: center; max-width: 320px;" });
  
  const mascotWrap = el("div", { style: "margin: -48px auto 16px; width: 80px; height: 80px; border-radius: 50%; background: var(--color-surface); padding: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.1);" });
  mascotWrap.innerHTML = `
    <svg viewBox="0 0 100 100" width="100%" height="100%">
      <path d="M 20 80 Q 20 30 50 30 Q 80 30 80 80" fill="var(--color-primary-700)" />
      <circle cx="35" cy="55" r="12" fill="white" />
      <circle cx="65" cy="55" r="12" fill="white" />
      <circle cx="32" cy="55" r="5" fill="var(--color-ink)" />
      <circle cx="62" cy="55" r="5" fill="var(--color-ink)" />
      <polygon points="45,65 55,65 50,75" fill="var(--color-gold)" />
    </svg>
  `;
  
  modal.append(
    mascotWrap,
    el("h3", { style: "margin-bottom: 8px; color: var(--color-ink);" }, "Are you still there?"),
    el("p", { style: "color: var(--color-ink-soft); font-size: var(--fs-sm); margin-bottom: 24px; line-height: 1.5;" }, offlineState().pending
      ? "In 2 minutes your drafts will lock. Sign back in online with offline access enabled before it expires to recover them."
      : "For your security, you will be logged out in 2 minutes due to inactivity."),
    el("button", {
      class: "btn btn--primary",
      style: "width: 100%; justify-content: center;",
      onClick: () => {
        overlay.remove();
        isIdleModalOpen = false;
        resetIdleTimer();
      }
    }, "I'm still here!")
  );
  
  overlay.append(modal);
  document.body.appendChild(overlay);
}

let throttleTimeout = null;
function handleUserActivity() {
  if (throttleTimeout) return;
  throttleTimeout = setTimeout(() => {
    resetIdleTimer();
    throttleTimeout = null;
  }, 1000);
}

let idleListenersAttached = false;
function startIdleTimeoutWatcher() {
  if (idleListenersAttached) {
    resetIdleTimer(); // Re-trigger just in case
    return;
  }
  idleListenersAttached = true;
  const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];
  events.forEach(e => document.addEventListener(e, handleUserActivity, { passive: true }));
  resetIdleTimer();
}


export function stopIdleTimeoutWatcher() {
  clearTimeout(idleWarningTimer);
  clearTimeout(idleLogoutTimer);
  idleWarningTimer = null;
  idleLogoutTimer = null;
  isIdleModalOpen = false;
  const existing = document.getElementById("idle-warning-overlay");
  if (existing) existing.remove();
  if (idleListenersAttached) {
    const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];
    events.forEach(e => document.removeEventListener(e, handleUserActivity, { passive: true }));
    idleListenersAttached = false;
  }
}

export function renderShell(app, profile, activePath, initialContent, pages = null, loadOfflinePages) {
  const offline = offlineMode();
  const owner = JSON.stringify([profile.uid, profile.schoolId, profile.role, profile.securityGeneration, offline]);
  const reuse = shellOwner === owner;
  if (!reuse) stopShellListeners();
  shellOwner = owner;
  if (settingsUntil <= Date.now()) cachedSettings = null;
  const enablePalette = () => getCommandPalette().then((m) => {
    if (shellOwner === owner && !offlineMode()) m.initCommandPalette(profile);
  }).catch(() => {});
  if (!offline) enablePalette();
  // The whole shell rebuilds on every navigation, which would otherwise
  // reset the sidebar's scroll position back to the top each time.
  const previousSidebar = app.querySelector(".sidebar");
  const savedScrollTop = previousSidebar ? previousSidebar.scrollTop : 0;

  const shell = el("div", { class: "shell" });

  // Sidebar
  const sidebar = el("aside", { class: "sidebar" });

  // Logo only in the sidebar, centered above the nav.
  const logoMount = el("div", { class: "sidebar__seal-mount", "data-tour": "sidebar-logo" }, [
    el("div", { class: "seal seal--lg" }, [el("img", { class: "seal__img", src: "/assets/logo.png", alt: "Eeskia logo" })])
  ]);

  // The school name now lives in the topbar, above the page title.
  const schoolNameEl = el("div", { class: "topbar__school-name", title: cachedSettings?.schoolName || "School Portal" }, cachedSettings?.schoolName || "School Portal");

  // Fetch the real school settings in the background (super_admin has
  // no schoolId - they get the platform default look instead). Cached
  // after the first load, so it won't flash back to the placeholder
  // every time the shell re-renders on navigation.
  if (profile.role === "super_admin") {
    setSchoolNameText(schoolNameEl, "Platform Admin");
    document.title = "Platform Admin";
    setFavicon();
  } else if (cachedSettings) {
    if (cachedSettings.schoolName) setSchoolNameText(schoolNameEl, cachedSettings.schoolName);
    if (cachedSettings.logoUrl) {
      logoMount.innerHTML = "";
      logoMount.append(el("img", { src: cachedSettings.logoUrl, alt: "School Logo", class: "sidebar__logo-img" }));
    }
    applyBranding(cachedSettings);
  } else {
    loadSchoolSettingsOnce().then(settings => {
      // Update name
      if (settings.schoolName) {
        setSchoolNameText(schoolNameEl, settings.schoolName);
      }
      // Update logo if one exists
      if (settings.logoUrl) {
        logoMount.innerHTML = ""; // Clear the default "SP" seal
        logoMount.append(
          el("img", {
            src: settings.logoUrl,
            alt: "School Logo",
            class: "sidebar__logo-img"
          })
        );
      }
      applyBranding(settings);
    }).catch(() => {});
  }

  schoolNameElRef = schoolNameEl;
  logoMountRef = logoMount;

  sidebar.append(logoMount);

  const collapsedGroups = getCollapsedGroups();
  let mainNavBadge = null;
  let supportNavBadge = null;

  for (const group of NAV) {
    const visibleLinks = group.links.filter((l) =>
      profile.role === "super_admin"
        ? (l.roles || []).includes("super_admin")
        : l.allRoles || (l.roles || []).includes(profile.role)
    );
    if (!visibleLinks.length) continue;

    const hasActiveLink = visibleLinks.some((l) => l.path === activePath);
    const groupEl = el("div", { class: "nav-group" });
    const chevron = el("span", { class: "material-symbols-rounded icon nav-group__chevron" }, "expand_more");
    const labelRow = el(
      "div",
      { class: "nav-group__label", onClick: () => toggleGroupCollapsed(group.label, groupEl, chevron) },
      [el("span", {}, group.label), chevron]
    );
    groupEl.append(labelRow);

    const linksWrap = el("div", { class: "nav-group__links" });
    for (const link of visibleLinks) {
      const isActive = activePath === link.path;
      
      const iconWrap = el("span", { class: "nav-link__icon-wrap" }, [
        el("span", { class: "material-symbols-rounded icon" }, link.icon)
      ]);
      
      if (link.path === "/notifications") {
        mainNavBadge = el("span", { class: "nav-notif-badge", hidden: "true" }, "");
        iconWrap.append(mainNavBadge);
      }
      if (link.path === "/platform-tickets") {
        supportNavBadge = el("span", { class: "nav-notif-badge", hidden: "true" }, "");
        iconWrap.append(supportNavBadge);
      }

      const linkEl = el(
        "div",
        {
          class: `nav-link${isActive ? " active" : ""}`,
          "data-tour": `nav-${link.path.slice(1)}`,
          "data-route": link.path,
          title: link.text,
          onClick: () => navigate(link.path),
        },
        [iconWrap, el("span", {}, link.text)]
      );
      linksWrap.append(linkEl);
    }
    groupEl.append(linksWrap);

    // Respect the saved collapse state, but never collapse the group the
    // user is currently on.
    if (collapsedGroups.has(group.label) && !hasActiveLink) {
      groupEl.classList.add("nav-group--collapsed");
      chevron.classList.add("nav-group__chevron--collapsed");
    }

    sidebar.append(groupEl);
  }

  // Collapse-to-icons toggle now lives at the top of the topbar, before the
  // school name, so it's always reachable without scrolling and doesn't
  // shift position as nav groups expand/collapse.
  const collapseBtn = el(
    "button",
    {
      type: "button",
      class: "topbar__collapse-btn topbar__icon-btn",
      "data-tour": "sidebar-collapse",
      title: "Collapse sidebar",
      "aria-label": "Collapse sidebar",
    },
    [el("span", { class: "material-symbols-rounded icon" }, "left_panel_close")]
  );
  const applyCollapsedState = (collapsed) => {
    shell.classList.toggle("shell--collapsed", collapsed);
    sidebar.classList.toggle("sidebar--collapsed", collapsed);
    collapseBtn.querySelector(".icon").textContent = collapsed ? "left_panel_open" : "left_panel_close";
    collapseBtn.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Collapse sidebar");
    collapseBtn.setAttribute("title", collapsed ? "Expand sidebar" : "Collapse sidebar");
  };
  collapseBtn.addEventListener("click", () => {
    const collapsed = !sidebar.classList.contains("sidebar--collapsed");
    saveSidebarCollapsed(collapsed);
    applyCollapsedState(collapsed);
  });

  // Mobile nav toggle: below the 860px breakpoint the sidebar is an
  // off-canvas panel (see layout.css), so it needs its own open/close
  // control plus a backdrop - `collapseBtn` above only handles the
  // desktop icon-only mode and is hidden on mobile via CSS.
  const backdrop = el("div", { class: "sidebar-backdrop", onClick: () => closeMobileNav() });
  const mobileMenuBtn = el(
    "button",
    { type: "button", class: "topbar__mobile-menu-btn topbar__icon-btn", "aria-label": "Open menu", title: "Open menu" },
    [el("span", { class: "material-symbols-rounded icon" }, "menu")]
  );
  function openMobileNav() {
    sidebar.classList.add("open");
    backdrop.classList.add("open");
  }
  function closeMobileNav() {
    sidebar.classList.remove("open");
    backdrop.classList.remove("open");
  }
  mobileMenuBtn.addEventListener("click", () => {
    sidebar.classList.contains("open") ? closeMobileNav() : openMobileNav();
  });
  // Tapping a nav link should close the panel too, not just navigate
  // behind it - relevant when a route re-renders content in place rather
  // than rebuilding the whole shell.
  sidebar.addEventListener("click", (ev) => {
    if (ev.target.closest(".nav-link")) closeMobileNav();
  });

  sidebar.append(
    el("div", { class: "sidebar__footer" }, [
      `© ${new Date().getFullYear()} `,
      el("b", {}, "ISKIFY360 ERP Softwares"),
    ])
  );

  applyCollapsedState(isSidebarCollapsed());

  shell.append(sidebar);
  shell.append(backdrop);

  // Topbar
  const topbar = el("header", { class: "topbar" });
  const searchTriggerBtn = el(
    "button",
    {
      type: "button",
      class: "topbar__search-trigger",
      "data-tour": "topbar-search",
      title: "Search commands, students, classes (Ctrl+K)",
      "aria-label": "Search commands, students, classes (Ctrl+K)",
      onClick: () => getCommandPalette().then((m) => m.openCommandPalette({ profile })).catch(() => {}),
    },
    [
      icon("search", "topbar__search-icon"),
      el("span", { class: "topbar__search-text" }, "Search or jump to…"),
      el("kbd", { class: "topbar__search-kbd" }, "Ctrl K"),
    ]
  );
  topbar.append(
    el("div", { class: "topbar__left" }, [
      mobileMenuBtn,
      collapseBtn,
      el("div", { class: "topbar__titles" }, [
        schoolNameEl,
        el("div", { class: "topbar__title", role: "heading", "aria-level": "1" }, currentTitle(activePath)),
      ]),
    ]),
    el("div", { class: "topbar__center" }, [searchTriggerBtn])
  );
  const tourButton = el(
    "button",
    {
      class: "topbar__icon-btn hide-on-mobile",
      "data-tour": "tour-trigger",
      title: "Guided system tour",
      "aria-label": "Guided system tour",
      onClick: () => {
        if (sidebar.classList.contains("sidebar--collapsed")) {
          saveSidebarCollapsed(false);
          applyCollapsedState(false);
          setTimeout(() => startTour(TOUR_STEPS), 200);
        } else {
          startTour(TOUR_STEPS);
        }
      },
    },
    [icon("smart_toy")]
  );
  function getInitials(nameOrEmail) {
    if (!nameOrEmail) return "U";
    const parts = nameOrEmail.trim().split(/[\s._-]+/);
    if (parts.length >= 2 && parts[0] && parts[1]) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return nameOrEmail.slice(0, 2).toUpperCase();
  }

  function renderUserProfileMenu() {
    const initials = getInitials(profile.fullName || profile.email);
    const wrap = el("div", { class: "topbar__profile-wrap" });

    const trigger = el(
      "button",
      {
        type: "button",
        class: "topbar__profile-btn",
        "aria-label": "User profile menu",
        title: `${profile.fullName || profile.email} (${roleLabel(profile.role)})`,
      },
      [
        el("span", { class: "topbar__avatar" }, initials),
        el("span", { class: "material-symbols-rounded topbar__profile-chevron" }, "expand_more"),
      ]
    );

    const themeIcon = icon(getEffectiveTheme() === "dark" ? "light_mode" : "dark_mode");
    const themeLabel = el("span", {}, getEffectiveTheme() === "dark" ? "Light theme" : "Dark theme");
    const themeBtn = el(
      "button",
      {
        type: "button",
        class: "topbar__profile-item",
        onClick: () => {
          dropdown.classList.remove("open");
          toggleTheme();
        },
      },
      [themeIcon, themeLabel]
    );

    window.addEventListener("themechange", () => {
      themeIcon.textContent = getEffectiveTheme() === "dark" ? "light_mode" : "dark_mode";
      themeLabel.textContent = getEffectiveTheme() === "dark" ? "Light theme" : "Dark theme";
    });

    const dropdown = el("div", { class: "topbar__profile-dropdown" }, [
      el("div", { class: "topbar__profile-header" }, [
        el("div", { class: "topbar__avatar topbar__avatar--lg" }, initials),
        el("div", { class: "topbar__profile-meta" }, [
          el("div", { class: "topbar__profile-name" }, profile.fullName || profile.email),
          el("div", { class: "topbar__profile-email" }, profile.email || ""),
          el("span", { class: "badge badge--gold topbar__profile-role-badge" }, roleLabel(profile.role)),
        ]),
      ]),
      el("div", { class: "topbar__profile-divider" }),
      ...(isInstallable() && !isRunningInstalled()
        ? [
            el(
              "button",
              {
                type: "button",
                class: "topbar__profile-item",
                onClick: () => {
                  dropdown.classList.remove("open");
                  const method = installMethod();
                  method === "prompt" ? handleNativeInstall() : showIosInstallHint();
                },
              },
              [icon("install_desktop"), "Install app"]
            ),
          ]
        : []),
      themeBtn,
     // el(
     //   "button",
     //   {
     //     type: "button",
     //     class: "topbar__profile-item hide-on-mobile",
     //     title: "Guided system tour",
     //     onClick: () => {
     //       dropdown.classList.remove("open");
     //       if (sidebar.classList.contains("sidebar--collapsed")) {
     //         saveSidebarCollapsed(false);
      //        applyCollapsedState(false);
      //        setTimeout(() => startTour(TOUR_STEPS), 200);
      //      } else {
      //        startTour(TOUR_STEPS);
      //      }
      //    },
     //   },
      //  [icon("smart_toy"), "Guided Tour"]
      //),
      el(
        "button",
        {
          type: "button",
          class: "topbar__profile-item",
          "data-online-only": "",
          title: "View all keyboard shortcuts and letter jump instructions (Ctrl+K or ?)",
          onClick: () => {
            dropdown.classList.remove("open");
            getCommandPalette().then((m) => m.openCommandPalette({ profile, defaultTab: "hints" })).catch(() => {});
          },
        },
        [
          icon("keyboard"),
          "Commands & Shortcuts",
          el("kbd", { class: "topbar__search-kbd", style: "margin-left:auto; font-size:10px;" }, "Ctrl K / ?"),
        ]
      ),
      ...(profile.role === "super_admin" ? [
        el(
          "button",
          {
            type: "button",
            class: "topbar__profile-item",
            onClick: () => {
              dropdown.classList.remove("open");
              location.hash = "/platform-settings";
            },
          },
          [icon("settings"), "Platform Settings"]
        ),
      ] : []),
      el(
        "button",
        {
          type: "button",
          class: "topbar__profile-item",
          "data-online-only": "",
          onClick: () => {
            dropdown.classList.remove("open");
            location.hash = "/change-password";
          },
        },
        [icon("lock_reset"), "Change password"]
      ),
      el(
        "button",
        {
          type: "button",
          class: "topbar__profile-item topbar__profile-item--danger",
          onClick: handleLogout,
        },
        [icon("logout"), "Sign out"]
      ),
    ]);

    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      dropdown.classList.toggle("open");
    });

    document.addEventListener("click", (e) => {
      if (!wrap.contains(e.target)) {
        dropdown.classList.remove("open");
      }
    });

    wrap.append(trigger, dropdown);
    return wrap;
  }

  const userBox = el("div", { class: "topbar__user", "data-tour": "topbar-user" }, [
    offlineStatusPill(),
    tourButton,
    renderUserProfileMenu(),
  ]);
  topbar.append(userBox);

  // Main content mount point
  const main = el("main", { class: "main" }, initialContent);

  // Topbar, the platform-wide status banner, and the scrollable page
  // content are grouped into one flex column (.shell__content) that fills
  // the grid's non-sidebar cell. This is what lets the banner - which is
  // only sometimes present (see announcement-banner.js's header) - slot in
  // between the topbar and main without disturbing the sidebar's own grid
  // placement or main's independent scroll, the way giving it its own
  // grid row previously did.
  const content = el("div", { class: "shell__content" }, [
    topbar,
    offline ? null : mountTrialBanner(profile),
    (banner = mountAnnouncementBanner(latestAnnouncements)),
    main,
  ]);
  shell.append(content);

  // Keep an open marks or attendance form intact across network changes.
  // Its sidebar must still switch modes even when the router skips remounting.
  stopModeWatch?.();
  const syncNavigation = () => {
    const local = offlineMode();
    shell.classList.toggle("shell--offline", local);
    for (const group of sidebar.querySelectorAll(".nav-group")) {
      let visible = false;
      for (const link of group.querySelectorAll("[data-route]")) {
        const path = link.dataset.route;
        const supported = pages ? pages.has(path) : ["/dashboard", "/attendance", "/marks", "/timetable", "/students"].includes(path);
        link.hidden = local && !supported;
        if (!link.hidden) visible = true;
      }
      group.hidden = !visible;
    }
    if (!local && offline) enablePalette();
  };
  const switchOffline = async () => {
    syncNavigation();
    if (!loadOfflinePages) return;
    const saved = await loadOfflinePages().catch(() => new Set());
    if (shell.isConnected && offlineMode()) {
      pages = saved;
      syncNavigation();
    }
  };
  syncNavigation();
  window.addEventListener("workspace-change", syncNavigation);
  window.addEventListener("offline", switchOffline);
  stopModeWatch = () => {
    window.removeEventListener("workspace-change", syncNavigation);
    window.removeEventListener("offline", switchOffline);
    window.removeEventListener("workspace-verified", resumeEditorShell);
  };
  app.replaceChildren(shell);
  sidebar.scrollTop = savedScrollTop;

  // Auto-launch the tour once per account, the first time it lands on the
  // dashboard after login. Deferred a tick so the route's own content has
  // painted underneath it, and skipped entirely for super_admin's minimal
  // Schools-only shell where most of the tour's targets don't apply.
  // Also skipped on phone-width screens - same reason the tour trigger
  // button is hidden there (see [data-tour="tour-trigger"] in layout.css):
  // the tour points at sidebar text/search that's off-canvas and awkward
  // to reach on a phone. Left unmarked-as-seen so it still auto-plays the
  // first time this account opens the dashboard on a larger screen.
  const isPhoneWidth = window.matchMedia("(max-width: 860px)").matches;
  if (!offline && activePath === "/dashboard" && profile.role !== "super_admin" && !isPhoneWidth && !hasSeenTour(profile.uid)) {
    markTourSeen(profile.uid);
    if (sidebar.classList.contains("sidebar--collapsed")) {
      saveSidebarCollapsed(false);
      applyCollapsedState(false);
    }
    setTimeout(() => { if (shell.isConnected && !offlineMode()) startTour(TOUR_STEPS); }, 400);
  }

  // -----------------------------------------------------------------------
  // Admin account protection: watch for new-device login approval requests.
  // Only runs for admin/super_admin roles. Uses a real-time Firestore
  // listener to detect when someone (possibly the account holder from a
  // new browser/device) is waiting for approval to complete their login.
  // Shows a non-dismissible modal with device details and Approve/Deny.
  // -----------------------------------------------------------------------
  function listenForApprovals() {
    if (profile.role === "admin" || profile.role === "super_admin") {
      window.__jssApprovalUnsub = watchPendingApprovals(profile.uid, async (pending) => {
        // Remove any existing approval modal before potentially showing a new one
        document.getElementById("jss-approval-modal")?.remove();
        if (!pending || pending.length === 0) return;

        const unapproved = pending.filter(req => req.expiresAt > Date.now() && !dismissedApprovals.has(req.id));
        if (unapproved.length === 0) return;

        // Sort incoming by requestedAt descending so the newest request is always shown first
        unapproved.sort((a, b) => {
          const tA = a.requestedAt?.toDate ? a.requestedAt.toDate().getTime() : (a.requestedAt?.seconds ? a.requestedAt.seconds * 1000 : (typeof a.requestedAt === "string" ? new Date(a.requestedAt).getTime() : 0));
          const tB = b.requestedAt?.toDate ? b.requestedAt.toDate().getTime() : (b.requestedAt?.seconds ? b.requestedAt.seconds * 1000 : (typeof b.requestedAt === "string" ? new Date(b.requestedAt).getTime() : 0));
          return tB - tA;
        });

        // Show the most recent pending approval from an unapproved device
        const req = unapproved[0];
        showApprovalModal(req, profile);
      }, (error) => {
        if (shell.isConnected) console.warn("Login approval updates unavailable:", error);
      });
    }
  }

  // A verified reconnect intentionally preserves the current editor.
  // Restore the listeners that were never started during cold offline boot.
  function resumeEditorShell() {
    if (shellOwner !== owner || !shell.isConnected || offlineMode() || main.querySelector("[data-offline-page]")) return;
    listenForApprovals();
    startNotifListeners(profile, mainNavBadge, supportNavBadge);
  }
  if (!offline && !reuse) listenForApprovals();
  if (offline && ["/marks", "/attendance"].includes(activePath)) {
    window.addEventListener("workspace-verified", resumeEditorShell, { once: true });
  }

  // -------------------------------------------------------------------------
  // Start the notification badge / OS push listener orchestration
  // -------------------------------------------------------------------------
  if (reuse) {
    notifBadgeEl = mainNavBadge;
    supportBadgeEl = supportNavBadge;
    updateBadge(profile.uid);
    if (supportBadgeEl) {
      supportBadgeEl.hidden = !latestTicketCount;
      supportBadgeEl.textContent = latestTicketCount >= 100 ? "100+" : String(latestTicketCount);
    }
  } else if (!offline) {
    if (!disconnected()) requestOsPushPermission(profile.uid, profile.schoolId);
    startNotifListeners(profile, mainNavBadge, supportNavBadge);
  }
  startIdleTimeoutWatcher();

  return main;
}

function toggleGroupCollapsed(label, groupEl, chevron) {
  const collapsed = getCollapsedGroups();
  const willCollapse = !groupEl.classList.contains("nav-group--collapsed");
  groupEl.classList.toggle("nav-group--collapsed", willCollapse);
  chevron.classList.toggle("nav-group__chevron--collapsed", willCollapse);
  if (willCollapse) collapsed.add(label);
  else collapsed.delete(label);
  saveCollapsedGroups(collapsed);
}

function currentTitle(path) {
  for (const group of NAV) {
    const match = group.links.find((l) => l.path === path);
    if (match) return match.text;
  }
  return "";
}

export async function signOutWithFeedback() {
  const { signOutWithFeedback: doSignOut } = await import("./signout-modal.js");
  return doSignOut();
}
export async function showSignoutOverlay() {
  const { showSignoutOverlay: doShow } = await import("./signout-modal.js");
  return doShow();
}

async function handleLogout() {
  await signOutWithFeedback();
}
