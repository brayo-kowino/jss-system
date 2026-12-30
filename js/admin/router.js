import { getAuthGateStatus, getCurrentProfile } from "../services/auth.service.js";
import { ADMIN_HOME, ADMIN_SIGN_IN, SCHOOL_HOME } from "../services/portal-location.js";
import { parseDeepLink } from "../services/deep-link.service.js";
import { connectivityFailure } from "../services/query-cache.js";
import { waitForConnection } from "../services/connection-wait.js";
import { watchSlowOperation } from "../components/slow-operation.js";
import { renderApprovalGate, renderTwoFactorGate, renderDeviceLimitGate, renderRegistrationErrorGate } from "../components/auth-gate.js";
import { el, skeletonPage } from "../utils.js";
import { renderInlineError, reportError, showFatalError } from "../error-handler.js";
import { mountAdminLogin } from "./login.js";
import { ensureWorkspaceAssetSession } from "../services/workspace-asset-session.js";
import { disconnected } from "../services/offline-store.js";
import { ADMIN_DEFAULT_PATH, adminRoutes } from "./routes.js";

const gates = {
  approval: renderApprovalGate,
  "2fa": renderTwoFactorGate,
  device_limit: renderDeviceLimitGate,
  registration_error: renderRegistrationErrorGate,
};
let generation = 0;
let finishRouteWait;
let lastUid;
let adminShell;
const closeAdminShell = () => adminShell?.closeAdminShell();

function goToOverview() {
  history.replaceState(null, "", `#${ADMIN_DEFAULT_PATH}`);
  return renderAdminRoute();
}

export async function renderAdminRoute() {
  const app = document.getElementById("app");
  if (!app) return;
  const token = ++generation;
  const current = () => token === generation;
  const onSignInPage = location.pathname.replace(/\/$/, "") === ADMIN_SIGN_IN.slice(0, -1);

  finishRouteWait?.();
  const finishWaiting = finishRouteWait = watchSlowOperation(() => current() && app.isConnected);
  try {
    const profile = getCurrentProfile();
    if (!profile || profile.role !== "super_admin") {
      closeAdminShell();
      lastUid = null;
      if (profile) {
        app.replaceChildren();
        location.replace(SCHOOL_HOME);
      } else if (import.meta.env.PROD && !onSignInPage) {
        app.replaceChildren();
        location.replace(ADMIN_SIGN_IN + location.hash);
      } else {
        document.title = "Eeskia Admin";
        mountAdminLogin(app, renderAdminRoute);
      }
      return;
    }

    if (lastUid !== profile.uid) {
      closeAdminShell();
      app.replaceChildren(el("div", { class: "admin-entry", role: "status" }, "Checking administrator access…"));
      lastUid = profile.uid;
    }

    if (profile.mustChangePassword) {
      closeAdminShell();
      const view = await adminRoutes["/change-password"].view();
      if (!current()) return;
      const content = await view.render({ profile, forced: true });
      if (!current()) return;
      content.classList.add("admin-forced-password");
      app.replaceChildren(content);
      view.init({ onDone: goToOverview });
      return;
    }

    const gate = await getAuthGateStatus(profile);
    if (!current()) return;
    if (gate) {
      closeAdminShell();
      const renderGate = gates[gate.type] || renderRegistrationErrorGate;
      renderGate(gate, renderAdminRoute);
      return;
    }

    try {
      if (onSignInPage && disconnected()) {
        throw Object.assign(new Error("Reconnect to open the admin console."), { code: "unavailable" });
      }
      await ensureWorkspaceAssetSession();
    } catch (error) {
      if (!current()) return;
      const where = "admin.workspaceAssetSession";
      if (error?.code === "auth/requires-recent-login") {
        closeAdminShell();
        reportError(error, { where });
        renderRegistrationErrorGate({ uid: profile.uid, needsSignIn: true });
      } else if (connectivityFailure(error)) {
        const mount = app.querySelector("#admin-view");
        renderInlineError(mount || app, error, {
          context: { where }, onRetry: renderAdminRoute,
          homePath: mount ? ADMIN_DEFAULT_PATH : null, homeLabel: "Go to overview",
        });
      } else {
        closeAdminShell();
        showFatalError(error, { where });
      }
      return;
    }
    if (!current()) return;
    if (onSignInPage) {
      location.replace(ADMIN_HOME + location.hash);
      return;
    }
    adminShell ??= await import("./shell.js");
    if (!current()) return;
    const { path: requested, params } = parseDeepLink(location.hash);
    const path = ["/", "/login"].includes(requested) ? ADMIN_DEFAULT_PATH : requested;
    if (requested === "/login") history.replaceState(null, "", `#${ADMIN_DEFAULT_PATH}`);
    const route = Object.hasOwn(adminRoutes, path) ? adminRoutes[path] : null;
    const mount = adminShell.renderAdminShell(app, profile, path, route?.title || "Page not found");
    if (!route) {
      mount.replaceChildren(el("div", { class: "platform-admin__surface admin-console__missing" }, [
        el("p", {}, "This page isn’t available in the admin console."),
        el("a", { href: `#${ADMIN_DEFAULT_PATH}`, class: "btn btn--primary" }, "Back to overview"),
      ]));
      return;
    }

    mount.replaceChildren(skeletonPage({ cards: path === ADMIN_DEFAULT_PATH ? 4 : 0, rows: 5 }));
    const options = { profile, title: route.title, params, onBack: goToOverview, onDone: goToOverview };
    try {
      const view = await waitForConnection(() => route.view());
      if (!current()) return;
      const content = await waitForConnection(() => view.render(options));
      if (!current()) return;
      mount.replaceChildren(content);
      await waitForConnection(() => view.init?.({ ...options, content }));
    } catch (error) {
      if (current()) renderInlineError(mount, error, {
        context: { where: `admin:${path}` }, pageTitle: route.title,
        onRetry: renderAdminRoute, homePath: ADMIN_DEFAULT_PATH, homeLabel: "Go to overview",
      });
    }
  } catch (error) {
    if (!current()) return;
    closeAdminShell();
    showFatalError(error, { where: "admin.route" });
  } finally {
    finishWaiting();
  }
}
