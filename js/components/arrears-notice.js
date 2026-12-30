import { el, icon } from "../utils.js";

export function renderArrearsNotice({ amountOwed, title, description, inDialog = false }) {
  return el("section", {
    class: inDialog ? "access-notice access-notice--embedded" : "access-notice",
  }, [
    el("div", { class: "access-notice__content" }, [
      el("div", { class: "card-empty-state__halo card-empty-state__halo--accent" }, icon("lock_clock")),
      el("h2", { class: "access-notice__title" }, title),
      amountOwed ? el("span", { class: "badge badge--gold access-notice__badge" },
        [icon("payments"), `Balance Due: KES ${amountOwed.toLocaleString()}`]) : null,
      el("p", { class: "access-notice__description" }, description),
      el("p", { class: "access-notice__description" }, "Please settle the outstanding balance to restore these features."),
      el("div", { class: "access-notice__actions" },
        el("a", {
          href: "mailto:iskify360.tech@gmail.com",
          class: "btn btn--ghost access-notice__link",
        }, [icon("mail"), "Email Billing"])),
    ]),
  ]);
}
