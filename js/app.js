import { initErrorHandling, showFatalError } from "./error-handler.js";
import { checkVersionAtBoot, initVersionWatcher } from "./services/version.service.js";
import { disconnected, offlineState, pauseWorkspace } from "./services/offline-store.js";
import { initTheme } from "./theme.js";
import { ensureWorkspaceAssetSession } from "./services/workspace-asset-session.js";
// Attaches the beforeinstallprompt listener as a side effect of import -
// needs to happen this early since the event can fire before the router
// or shell exist yet. See that module for why.
import "./services/install-prompt.js";

// Installed first, before anything else - so a failure in auth, the router,
// or Firebase itself still gets caught and shown nicely instead of leaving
// a blank/frozen splash screen.
// Remove timetable snapshots left on this browser by older releases.
try {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("eeskia_shared_tt_")) localStorage.removeItem(key);
  }
} catch {}
initErrorHandling();
initTheme();

// PWA shell caching (see /sw.js for what this does and doesn't cache).
// The file is served from the site root (same reason site.webmanifest is),
// but registered with an explicit narrower scope so it only ever controls
// the dashboard app - never the marketing site at "/". Registered
// fire-and-forget: a failure here (unsupported browser, blocked by an
// extension, served over plain http on some LAN setup) should never
// affect the app itself, so it's not awaited and has no effect on boot.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js", { scope: "/app/" }).catch(() => {});
}

// Tells the early inline boot-watchdog in index.html that JS is alive and
// running, so it can stand down its "taking too long" fallback timer.
window.__jssBootPing?.();

async function bootApp() {
  try {
    // Check with the server if our code bundle is truly up to date.
    // If outdated, checkVersionAtBoot() triggers a hard reload,
    // returning true so we abort booting the outdated bundle right here.
    window.__jssUpdateSplashProgress?.(10, "Checking and applying updates…");
    const isOutdated = await checkVersionAtBoot();
    if (isOutdated) {
      // Abort loading outdated code
      return;
    }

    // Initialize background watcher for visibility change, network reconnect, and periodic checks
    initVersionWatcher();

    window.__jssUpdateSplashProgress?.(30, "Loading fonts & icons…");
    const { loadIcons, preloadFonts, waitForTextFonts, preloadPrivateEngines } = await import("./services/asset-preloader.js");
    const fontsReady = Promise.all([loadIcons(), preloadFonts()]).then(([loaded]) => {
      if (loaded) {
        document.documentElement.removeAttribute("data-icons-pending");
        window.__jssUpdateSplashProgress?.(75, "Loading Eeskia…");
      }
      return loaded;
    });
    const [
      { onAuthChange, refreshSession, getCurrentProfile, hasVerifiedWorkspace },
      { initMaintenanceWatchdog, stopMaintenanceWatchdog },
      { startRouter, renderRoute, navigate, getDefaultRoute },
      iconsReady,
    ] = await Promise.all([
      import("./services/auth.service.js"),
      import("./services/maintenance.service.js"),
      import("./router.js"),
      fontsReady,
    ]);

    if (!iconsReady) {
      window.__jssBootFailed?.();
      return;
    }
    startRouter();

    const retry = () => refreshSession()?.catch(err => showFatalError(err, { where: "session.recovery" }));
    window.addEventListener("offline", pauseWorkspace);
    window.addEventListener("actually-online", retry);
    window.addEventListener("workspace-expired", retry);
    window.addEventListener("eeskia-platform-restored", retry);
    window.addEventListener("offline-storage-failed", () => {
      import("./utils.js").then(({ toast }) => toast("Offline storage unavailable. Keep this tab online.", "error"));
    });
    let workspaceWarmupScheduled = false;
    function scheduleWorkspaceWarmup() {
      if (workspaceWarmupScheduled || !hasVerifiedWorkspace()) return;
      workspaceWarmupScheduled = true;
      const warm = async () => {
        try {
          if (!hasVerifiedWorkspace()) return;
          await ensureWorkspaceAssetSession();
          if (hasVerifiedWorkspace()) navigator.serviceWorker?.controller?.postMessage({ type: "PRECACHE_WORKSPACE" });
        } catch {
          // Retry on the next verified workspace visit.
        } finally {
          workspaceWarmupScheduled = false;
        }
      };
      if ("requestIdleCallback" in window) window.requestIdleCallback(warm, { timeout: 4000 });
      else setTimeout(warm, 800);
    }
    navigator.serviceWorker?.addEventListener("controllerchange", scheduleWorkspaceWarmup);
    window.addEventListener("workspace-verified", async () => {
      scheduleWorkspaceWarmup();
      if (!offlineState().pending || disconnected()) return;
      try {
        await ensureWorkspaceAssetSession();
        const { resumeClasswork } = await import("./services/classwork-sync.js");
        await resumeClasswork();
      } catch {
        // The queue remains durable. Manual retry is also available from the sync indicator.
      }
    });
    let firstLoad = true
    onAuthChange(async (profile) => {
      try {
        if (profile) {
          initMaintenanceWatchdog(getCurrentProfile);
        } else {
          stopMaintenanceWatchdog();
        }
        window.__jssUpdateSplashProgress?.(85, "Authenticating session…");
        if (firstLoad) {
          firstLoad = false;
          if (!location.hash) {
            const home = profile ? getDefaultRoute(profile) : "/login";
            const targetHash = home.startsWith("#") ? home : `#${home}`;
            history.replaceState(null, "", targetHash);
          }
        }
        window.__jssUpdateSplashProgress?.(95, "Rendering view…");
        
        await renderRoute();
        if (document.getElementById("splash-screen")) await waitForTextFonts();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        window.__jssUpdateSplashProgress?.(100, "Ready!");
        window.__jssBootOk?.();

        if (hasVerifiedWorkspace()) {
          ensureWorkspaceAssetSession().then(() => {
            if (hasVerifiedWorkspace()) preloadPrivateEngines();
          }).catch(() => {});
        }
      } catch (err) {
        if (!window.__jssBootFailed?.()) showFatalError(err, { where: "app.onAuthChange" });
      }
    });

  } catch (err) {
    // Firebase/auth/router failed to even load (bad config, blocked CDN,
    // offline on first visit, syntax error in a module...). This is the one
    // place a hard failure is expected to be possible, so it gets its own
    // catch rather than relying on the global listeners.
    if (!window.__jssBootFailed?.()) showFatalError(err, { where: "app.boot" });
  }
}

bootApp();
