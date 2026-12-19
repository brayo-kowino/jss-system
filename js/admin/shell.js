import { el, icon, toast, toDate } from "../utils.js";
import { getEffectiveTheme, toggleTheme } from "../theme.js";
import { subscribeToPlatformTickets } from "../services/support.service.js";
import { watchDeviceApprovals } from "../components/device-approval.js";
import { startIdleTimeoutWatcher, stopIdleTimeoutWatcher } from "../components/idle-session.js";
import { signOutWithFeedback } from "../components/signout-modal.js";
import { ADMIN_DEFAULT_PATH, adminRoutes } from "./routes.js";

const groups = [
  ["Operations", ["/overview", "/schools", "/platform-tickets"]],
  ["Platform", ["/platform-announcements", "/platform-error-logs", "/platform-settings"]],
];
let session;

export function closeAdminShell() {
  if (!session) return;
  session.stopApprovals();
  session.stopTickets();
  stopIdleTimeoutWatcher();
  session = null;
}

function watchTickets(badge) {
  const started = Date.now();
  let seen;
  return subscribeToPlatformTickets(tickets => {
    const open = tickets.filter(ticket => ticket.status === "open");
    badge.hidden = !open.length;
    badge.textContent = open.length === 100 ? "100+" : String(open.length);
    if (seen) {
      for (const ticket of open) {
        if (seen.has(ticket.id) || !(toDate(ticket.raisedAt)?.getTime() >= started)) continue;
        toast(`New support ticket from ${ticket.schoolName || "a school"}`, "info");
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          try {
            const notice = new Notification("New support ticket", { body: ticket.subject || "Open the support queue", icon: "/assets/logo.png" });
            notice.onclick = () => {
              window.focus();
              location.hash = `/platform-tickets?ticket=${encodeURIComponent(ticket.id)}`;
            };
          } catch { /* Browser notifications are optional. */ }
        }
      }
    }
    seen = new Set(tickets.map(ticket => ticket.id));
    document.getElementById("platform-queue-heading")?.closest(".platform-admin")?.dispatchEvent(new Event("platform-support-changed"));
  }, error => console.warn("Support ticket updates unavailable:", error));
}

function mountShell(app, profile) {
  const badge = el("span", { class: "admin-rail__badge", hidden: "", title: "Open support tickets" });
  const navigation = el("nav", { class: "admin-rail__nav", "aria-label": "Platform navigation" }, groups.map(([label, paths]) =>
    el("div", { class: "admin-rail__group" }, [el("div", { class: "admin-rail__label" }, label),
      ...paths.map(path => {
        const route = adminRoutes[path];
        return el("a", { href: `#${path}`, "data-admin-route": path }, [
          icon(route.icon, { "aria-hidden": "true" }), el("span", {}, route.title), path === "/platform-tickets" ? badge : null,
        ]);
      }),
    ])));
  const rail = el("aside", { class: "admin-rail" }, [
    el("a", { class: "admin-rail__brand", href: `#${ADMIN_DEFAULT_PATH}` }, [
      el("img", { src: "/assets/logo.png", alt: "", width: 32, height: 32 }), "Eeskia Admin",
    ]), navigation,
  ]);

  const theme = el("button", { class: "admin-toolbar__icon", type: "button", "aria-label": "Toggle color theme" });
  const updateThemeIcon = () => theme.replaceChildren(icon(getEffectiveTheme() === "dark" ? "light_mode" : "dark_mode", { "aria-hidden": "true" }));
  updateThemeIcon();
  theme.addEventListener("click", () => { toggleTheme(); updateThemeIcon(); });
  const name = profile.fullName || profile.email || "Administrator";
  const account = el("details", { class: "admin-toolbar__account" }, [
    el("summary", { "aria-label": `Account options for ${name}` }, [
      el("span", { class: "admin-toolbar__avatar", "aria-hidden": "true" }, name.trim()[0]?.toUpperCase() || "A"),
      el("span", { class: "admin-toolbar__name" }, name), icon("expand_more", { "aria-hidden": "true" }),
    ]),
    el("div", { class: "admin-toolbar__menu" }, [
      el("a", { href: "#/change-password" }, [icon("lock_reset"), "Change password"]),
      el("button", { type: "button", onClick: () => { account.open = false; void signOutWithFeedback(); } }, [icon("logout"), "Sign out"]),
    ]),
  ]);
  account.addEventListener("keydown", event => {
    if (event.key === "Escape") { account.open = false; account.querySelector("summary").focus(); }
  });
  const breadcrumb = el("span", { class: "admin-toolbar__current" });
  const breadcrumbNav = el("nav", { class: "admin-toolbar__location", "aria-label": "Breadcrumb" }, [
    el("a", { href: `#${ADMIN_DEFAULT_PATH}` }, "Admin console"), breadcrumb,
  ]);
  const title = el("h1", { id: "admin-page-title", class: "admin-console__page-title" });
  const content = el("div", { class: "admin-console__view", id: "admin-view" });
  const main = el("main", { class: "admin-console__main", id: "admin-content", "aria-labelledby": title.id, tabindex: "-1" }, [title, content]);
  const root = el("div", { class: "admin-console" }, [
    el("a", { class: "admin-console__skip", href: "#admin-content", onClick: event => { event.preventDefault(); main.focus(); } }, "Skip to content"),
    rail,
    el("div", { class: "admin-console__body" }, [
      el("header", { class: "admin-toolbar" }, [breadcrumbNav, el("div", { class: "admin-toolbar__tools" }, [theme, account])]),
      main,
    ]),
  ]);
  app.replaceChildren(root);
  try {
    session = { uid: profile.uid, root, title, breadcrumb, content, account,
      stopApprovals: () => {}, stopTickets: () => {} };
    session.stopApprovals = watchDeviceApprovals(profile);
    session.stopTickets = watchTickets(badge);
    startIdleTimeoutWatcher({ mascot: false });
  } catch (error) {
    closeAdminShell();
    throw error;
  }
}

export function renderAdminShell(app, profile, path, title) {
  if (session?.uid !== profile.uid || !session.root.isConnected) {
    closeAdminShell();
    mountShell(app, profile);
  }
  session.title.textContent = title;
  session.breadcrumb.textContent = title;
  session.breadcrumb.hidden = path === ADMIN_DEFAULT_PATH;
  session.account.open = false;
  document.title = `${title} | Eeskia Admin`;
  for (const link of session.root.querySelectorAll("[data-admin-route]")) {
    if (link.dataset.adminRoute === path) {
      link.setAttribute("aria-current", "page");
      const nav = link.closest("nav");
      if (nav.scrollWidth > nav.clientWidth) link.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else link.removeAttribute("aria-current");
  }
  return session.content;
}
