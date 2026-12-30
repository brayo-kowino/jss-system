import { el, icon } from "../utils.js";
import { navigate } from "../router.js";

export function renderModuleUpgrade({
  profile,
  badgeText = "Starter Plan",
  title = "This module is not available for this plan",
  description = "Please upgrade your subscription plan to unlock this module.",
  perks = [],
  subject = "Upgrade Plan",
} = {}) {
  const isAdmin = profile?.role === "admin" || profile?.role === "super_admin";

  const actions = isAdmin ? [
    el("button", {
      type: "button",
      class: "btn access-notice__primary",
      onClick: () => navigate("/settings"),
    }, [icon("upgrade"), "Upgrade to Growth Plan"]),
    el("a", {
      class: "btn btn--ghost access-notice__link",
      href: `mailto:iskify360.tech@gmail.com?subject=${encodeURIComponent(subject)}`,
      target: "_blank",
      rel: "noopener",
    }, [icon("mail"), "Contact Us to Upgrade"]),
  ] : [
    el("button", {
      type: "button",
      class: "btn btn--ghost access-notice__link",
      onClick: () => navigate("/dashboard"),
    }, [icon("dashboard"), "Back to Dashboard"]),
  ];

  return el("section", {
    class: "access-notice module-upgrade-card",
    "aria-labelledby": "module-upgrade-title",
  }, [
    el("div", { class: "access-notice__content" }, [
      el("div", { class: "module-upgrade__status" }, [
        el("div", { class: "card-empty-state__halo card-empty-state__halo--primary" }, icon("lock")),
        el("span", { class: "badge badge--gold access-notice__badge" }, badgeText),
      ]),
      el("h2", { class: "access-notice__title", id: "module-upgrade-title" }, title),
      el("p", { class: "access-notice__description" }, description),
      perks.length ? el("ul", { class: "module-upgrade__perks", role: "list" },
        perks.map(perk => el("li", {}, [icon("check_circle"), el("span", {}, perk)]))
      ) : null,
      !isAdmin ? el("p", { class: "access-notice__description" }, "Please contact your school administrator to upgrade your school's plan.") : null,
    ]),
    el("div", { class: "access-notice__actions module-upgrade__footer" }, actions),
  ]);
}
