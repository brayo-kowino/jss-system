import { initErrorHandling, showFatalError } from "../error-handler.js";
import { onAuthChange, getCurrentProfile, refreshSession } from "../services/auth.service.js";
import { initMaintenanceWatchdog, stopMaintenanceWatchdog } from "../services/maintenance.service.js";
import { checkVersionAtBoot, initVersionWatcher } from "../services/version.service.js";
import { pauseWorkspace } from "../services/offline-store.js";
import { initTheme } from "../theme.js";
import { updateThemeColor } from "../theme-engine.js";
import { renderAdminRoute } from "./router.js";

initErrorHandling();
initTheme();
const syncThemeColor = () => updateThemeColor(getComputedStyle(document.documentElement).getPropertyValue("--color-sidebar-bg").trim());
syncThemeColor();
window.addEventListener("themechange", syncThemeColor);

async function start() {
  if (await checkVersionAtBoot()) return;
  initVersionWatcher();

  const retrySession = () => refreshSession()?.catch(error => showFatalError(error, { where: "admin.session" }));
  window.addEventListener("offline", pauseWorkspace);
  window.addEventListener("actually-online", retrySession);
  window.addEventListener("eeskia-platform-restored", retrySession);
  window.addEventListener("hashchange", renderAdminRoute);
  onAuthChange(profile => {
    if (profile?.role === "super_admin") initMaintenanceWatchdog(getCurrentProfile);
    else stopMaintenanceWatchdog();
    return renderAdminRoute();
  });
}

start().catch(error => showFatalError(error, { where: "admin.boot" }));
