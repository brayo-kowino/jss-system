import { offlineMode } from "./offline-workspace.js";
import { offlineState, disconnected } from "../services/offline-store.js";
import { refreshSession } from "../services/auth.service.js";
import { navigate } from "../router.js";
import { el, icon, toast } from "../utils.js";
import { ROLES } from "../services/auth.service.js";
import { getSchoolSettings } from "../services/settings.service.js";
import { startTour } from "./tour.js";
import { TOUR_STEPS } from "../tour-steps.js";
import { isInstallable, isRunningInstalled, installMethod, promptInstall, onInstallabilityChange } from "../services/install-prompt.js";
import { mountAnnouncementBanner } from "./announcement-banner.js";
import { watchDeviceApprovals } from "./device-approval.js";
import { startIdleTimeoutWatcher } from "./idle-session.js";
export { showApprovalModal } from "./device-approval.js";
export { stopIdleTimeoutWatcher } from "./idle-session.js";
import { subscribeToNotifications, getNotificationsLastSeen, countUnreadNotifications } from "../services/notification.service.js";
import { subscribeToActiveAnnouncements, dismissKey } from "../services/platform-announcement.service.js";
import { registerFCMToken } from "../services/fcm.service.js";
import { mountTrialBanner } from "./trial-banner.js";
import { getTheme, setTheme } from "../theme.js";
import { updateThemeColor, shade, tint } from "../theme-engine.js";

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
    const steps = el("ol", { style: "margin:0;padding-inline-start:1.25em;line-height:1.7;" }, [
      el("li", {}, ["Open the Share menu ", icon("ios_share"), " in Safari."]),
      el("li", {}, "Tap Add to Home Screen."),
      el("li", {}, "Tap Add, then launch Eeskia from your Home Screen."),
    ]);
    openModal({ title: "Install on iPhone or iPad", body: el("div", {}, steps), symbol: "install_mobile" });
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
          : ". Reconnect to save changes.");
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
let notifBadgeEl = null; // reference to the live DOM node — patched in-place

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
  notifBadgeEl = null;
  latestSchoolNotifs = [];
  latestAnnouncements = [];
}

let shellOwner = null;
let stopModeWatch;
let stopApprovalWatch;
let banner;
export function stopShellListeners() {
  shellOwner = null;
  stopModeWatch?.();
  banner = null;
  invalidateSchoolSettingsCache();
  window.dispatchEvent(new Event("shell-closed"));
  offlinePillCleanup?.();
  teardownNotifListeners();
  stopApprovalWatch?.();
  stopApprovalWatch = null;
}

function startNotifListeners(profile, badgeEl) {
  notifBadgeEl = badgeEl;
  shellSessionStart = Date.now();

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
  const shellEvents = new AbortController();

  // Sidebar
  const sidebar = el("nav", { class: "sidebar", id: "school-navigation", "aria-label": "School navigation" });

  // Logo only in the sidebar, centered above the nav.
  const logoMount = el("div", { class: "sidebar__seal-mount", "data-tour": "sidebar-logo" }, [
    el("div", { class: "seal seal--lg" }, [el("img", { class: "seal__img", src: "/assets/logo.png", alt: "Eeskia logo" })])
  ]);

  // The school name now lives in the topbar, above the page title.
  const schoolNameEl = el("div", { class: "topbar__school-name", title: cachedSettings?.schoolName || "School Portal" }, cachedSettings?.schoolName || "School Portal");

  // Reuse the school branding across navigation while refreshing it in the background.
  if (cachedSettings) {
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

  for (const [index, group] of NAV.entries()) {
    const visibleLinks = group.links.filter(link => link.allRoles || link.roles?.includes(profile.role));
    if (!visibleLinks.length) continue;

    const hasActiveLink = visibleLinks.some((l) => l.path === activePath);
    const groupEl = el("div", { class: "nav-group" });
    const isCollapsed = collapsedGroups.has(group.label) && !hasActiveLink;
    const linksId = `school-nav-group-${index}`;
    const chevron = icon("expand_more", "nav-group__chevron");
    const labelRow = el(
      "button",
      {
        type: "button", class: "nav-group__label", "aria-controls": linksId, "aria-expanded": String(!isCollapsed),
        onClick: () => toggleGroupCollapsed(group.label, groupEl, labelRow, chevron),
      },
      [el("span", {}, group.label), chevron]
    );
    groupEl.append(labelRow);

    const linksWrap = el("div", { class: "nav-group__links", id: linksId });
    for (const link of visibleLinks) {
      const isActive = activePath === link.path;
      
      const iconWrap = el("span", { class: "nav-link__icon-wrap" }, [
        icon(link.icon)
      ]);
      
      if (link.path === "/notifications") {
        mainNavBadge = el("span", { class: "nav-notif-badge", hidden: "true" }, "");
        iconWrap.append(mainNavBadge);
      }

      const linkEl = el(
        "a",
        {
          class: `nav-link${isActive ? " active" : ""}`,
          href: `#${link.path}`,
          "aria-current": isActive ? "page" : null,
          "aria-label": link.text,
          "data-tour": `nav-${link.path.slice(1)}`,
          "data-route": link.path,
          title: link.text,
          onClick: (event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            navigate(link.path);
          },
        },
        [iconWrap, el("span", {}, link.text)]
      );
      linksWrap.append(linkEl);
    }
    groupEl.append(linksWrap);

    // Respect the saved collapse state, but never collapse the group the
    // user is currently on.
    if (isCollapsed) {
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
    [icon("left_panel_close")]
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
  const backdrop = el("div", { class: "sidebar-backdrop", onClick: () => closeMobileNav(true) });
  const mobileMenuBtn = el(
    "button",
    {
      type: "button", class: "topbar__mobile-menu-btn topbar__icon-btn", "aria-label": "Open navigation",
      "aria-controls": sidebar.id, "aria-expanded": "false",
    },
    [icon("menu")]
  );
  function openMobileNav() {
    sidebar.classList.add("open");
    backdrop.classList.add("open");
    mobileMenuBtn.setAttribute("aria-expanded", "true");
    mobileMenuBtn.setAttribute("aria-label", "Close navigation");
    (sidebar.querySelector('[aria-current="page"]') || sidebar.querySelector(".nav-group__label"))?.focus();
  }
  function closeMobileNav(restoreFocus = false) {
    sidebar.classList.remove("open");
    backdrop.classList.remove("open");
    mobileMenuBtn.setAttribute("aria-expanded", "false");
    mobileMenuBtn.setAttribute("aria-label", "Open navigation");
    if (restoreFocus) mobileMenuBtn.focus();
  }
  mobileMenuBtn.addEventListener("click", () => {
    sidebar.classList.contains("open") ? closeMobileNav() : openMobileNav();
  });
  // Tapping a nav link should close the panel too, not just navigate
  // behind it - relevant when a route re-renders content in place rather
  // than rebuilding the whole shell.
  sidebar.addEventListener("click", (ev) => {
    if (sidebar.classList.contains("open") && ev.target.closest(".nav-link")) closeMobileNav(true);
  });
  sidebar.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && sidebar.classList.contains("open")) {
      ev.preventDefault();
      closeMobileNav(true);
    }
  });

  sidebar.append(
    el("div", { class: "sidebar__footer" }, [
      `© ${new Date().getFullYear()} `,
      el("b", {}, "ISKIFY360 Softwares"),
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
        "aria-label": "Profile menu",
        "aria-expanded": "false",
        "aria-controls": "school-profile-menu",
        title: `${profile.fullName || profile.email} (${roleLabel(profile.role)})`,
      },
      [
        el("span", { class: "topbar__avatar" }, initials),
        icon("expand_more", "topbar__profile-chevron"),
      ]
    );

    const appearance = el("select", {
      class: "topbar__appearance-select",
      onChange: (event) => setTheme(event.currentTarget.value),
    }, [
      el("option", { value: "system" }, "System"),
      el("option", { value: "light" }, "Light"),
      el("option", { value: "dark" }, "Dark"),
    ]);
    appearance.value = getTheme();
    window.addEventListener("themechange", (event) => {
      appearance.value = event.detail.theme;
    }, { signal: shellEvents.signal });

    const dropdown = el("div", { class: "topbar__profile-dropdown", id: "school-profile-menu" }, [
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
                  setMenuOpen(false);
                  trigger.focus();
                  const method = installMethod();
                  method === "prompt" ? handleNativeInstall() : showIosInstallHint();
                },
              },
              [icon("install_desktop"), "Install app"]
            ),
          ]
        : []),
      el("label", { class: "topbar__appearance" }, [icon("palette"), "Appearance", appearance]),
      el(
        "button",
        {
          type: "button",
          class: "topbar__profile-item",
          "data-online-only": "",
          title: "Show commands and keyboard shortcuts",
          onClick: () => {
            setMenuOpen(false);
            trigger.focus();
            getCommandPalette().then((m) => m.openCommandPalette({ profile, defaultTab: "hints" })).catch(() => {});
          },
        },
        [
          icon("keyboard"),
          "Keyboard shortcuts",
          el("kbd", { class: "topbar__search-kbd", style: "margin-left:auto; font-size:10px;" }, "Ctrl K / ?"),
        ]
      ),
      el(
        "button",
        {
          type: "button",
          class: "topbar__profile-item",
          "data-online-only": "",
          onClick: () => {
            setMenuOpen(false);
            trigger.focus();
            navigate("/change-password");
          },
        },
        [icon("lock_reset"), "Change password"]
      ),
      el(
        "button",
        {
          type: "button",
          class: "topbar__profile-item topbar__profile-item--danger",
          onClick: () => {
            setMenuOpen(false);
            trigger.focus();
            handleLogout();
          },
        },
        [icon("logout"), "Sign out"]
      ),
    ]);

    function setMenuOpen(open) {
      dropdown.classList.toggle("open", open);
      trigger.setAttribute("aria-expanded", String(open));
    }
    trigger.addEventListener("click", () => {
      setMenuOpen(!dropdown.classList.contains("open"));
    });
    document.addEventListener("click", (e) => {
      if (!wrap.contains(e.target)) setMenuOpen(false);
    }, { signal: shellEvents.signal });
    wrap.addEventListener("focusout", (e) => {
      if (e.relatedTarget && !wrap.contains(e.relatedTarget)) setMenuOpen(false);
    });
    wrap.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !dropdown.classList.contains("open")) return;
      e.preventDefault();
      setMenuOpen(false);
      trigger.focus();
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
    shellEvents.abort();
    window.removeEventListener("workspace-change", syncNavigation);
    window.removeEventListener("offline", switchOffline);
    window.removeEventListener("workspace-verified", resumeEditorShell);
  };
  app.replaceChildren(shell);
  sidebar.scrollTop = savedScrollTop;

  // Auto-launch the tour once per account, the first time it lands on the
  // dashboard after login. Deferred a tick so the route's own content has painted.
  // Also skipped on phone-width screens - same reason the tour trigger
  // button is hidden there (see [data-tour="tour-trigger"] in layout.css):
  // the tour points at sidebar text/search that's off-canvas and awkward
  // to reach on a phone. Left unmarked-as-seen so it still auto-plays the
  // first time this account opens the dashboard on a larger screen.
  const isPhoneWidth = window.matchMedia("(max-width: 860px)").matches;
  if (!offline && activePath === "/dashboard" && !isPhoneWidth && !hasSeenTour(profile.uid)) {
    markTourSeen(profile.uid);
    if (sidebar.classList.contains("sidebar--collapsed")) {
      saveSidebarCollapsed(false);
      applyCollapsedState(false);
    }
    setTimeout(() => { if (shell.isConnected && !offlineMode()) startTour(TOUR_STEPS); }, 400);
  }

  function listenForApprovals() {
    if (profile.role !== "admin") return;
    stopApprovalWatch?.();
    stopApprovalWatch = watchDeviceApprovals(profile);
  }

  // A verified reconnect intentionally preserves the current editor.
  // Restore the listeners that were never started during cold offline boot.
  function resumeEditorShell() {
    if (shellOwner !== owner || !shell.isConnected || offlineMode() || main.querySelector("[data-offline-page]")) return;
    listenForApprovals();
    startNotifListeners(profile, mainNavBadge);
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
    updateBadge(profile.uid);
  } else if (!offline) {
    if (!disconnected()) requestOsPushPermission(profile.uid, profile.schoolId);
    startNotifListeners(profile, mainNavBadge);
  }
  startIdleTimeoutWatcher();

  return main;
}

function toggleGroupCollapsed(label, groupEl, labelRow, chevron) {
  const collapsed = getCollapsedGroups();
  const willCollapse = !groupEl.classList.contains("nav-group--collapsed");
  groupEl.classList.toggle("nav-group--collapsed", willCollapse);
  chevron.classList.toggle("nav-group__chevron--collapsed", willCollapse);
  labelRow.setAttribute("aria-expanded", String(!willCollapse));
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
