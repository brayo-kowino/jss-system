import { lookupSupportAccount } from "../services/support.service.js";
import { openAccountRecoveryModal } from "../services/recovery.service.js";
import { el, icon, formatDate, formatDateTime } from "../utils.js";
import { recordEmpty, recordField } from "./records-workspace.js";

const metric = (label, value) => el("div", { class: "support-account__metric" }, [
  el("dt", {}, label), el("dd", {}, value == null ? "Unavailable" : String(value)),
]);
const fact = (label, value) => el("div", {}, [el("dt", {}, label), el("dd", {}, value || "—")]);

export function createSupportAccountLookup({ profile, onOpenTicket }) {
  let requestVersion = 0;
  const input = el("input", { id: "support-account-query", type: "search", autocomplete: "off", placeholder: "School code, admin email, or school ID" });
  const submit = el("button", { type: "submit", class: "btn btn--primary" }, [icon("search"), "Find account"]);
  const status = el("p", { class: "platform-admin__result", role: "status" }, "Search to load a school’s support snapshot.");
  const results = el("div", { class: "support-account__results", "aria-live": "polite" });
  const form = el("form", { class: "platform-admin__filters support-account__form", role: "search", "aria-label": "Find a school account" }, [
    recordField("School code or admin email", input), submit,
  ]);
  const element = el("section", { class: "platform-admin__surface support-account", "aria-labelledby": "support-account-heading" }, [
    el("div", { class: "platform-admin__section-head" }, [
      el("div", {}, [el("h2", { id: "support-account-heading" }, "Live account lookup"),
        el("p", { class: "records-muted" }, "Find the account while the caller is on the line. Verify them before discussing sensitive details or changing access.")]),
    ]),
    form, status, results,
  ]);

  async function load() {
    const query = input.value.trim();
    if (!query) { input.focus(); return; }
    const request = ++requestVersion;
    submit.disabled = true;
    status.textContent = "Loading account snapshot…";
    results.replaceChildren();
    try {
      const data = await lookupSupportAccount(query);
      if (request !== requestVersion) return;
      const partial = Object.values(data.counts).some((value) => value == null) || data.admins == null || data.recentTickets == null || data.recentErrors == null || data.recentActivity == null;
      status.textContent = `Showing ${data.school.schoolName}${partial ? " · Some details are unavailable" : ""}`;
      results.replaceChildren(renderSnapshot(data, profile, onOpenTicket));
    } catch (error) {
      if (request !== requestVersion) return;
      status.textContent = "";
      results.replaceChildren(recordEmpty("search_off", "Account not found", error.message || "Check the code or email and try again."));
    } finally {
      if (request === requestVersion) submit.disabled = false;
    }
  }

  form.addEventListener("submit", (event) => { event.preventDefault(); void load(); });
  return { element, search(value) { input.value = value || ""; void load(); element.scrollIntoView?.({ behavior: "smooth", block: "start" }); } };
}

function renderSnapshot({ school, counts, admins, recentTickets, recentErrors, recentActivity }, profile, onOpenTicket) {
  const verified = el("input", { type: "checkbox", id: "support-caller-verified" });
  const recoveryButtons = [];
  const adminRows = admins?.length ? admins.map((admin) => {
    const button = el("button", { type: "button", class: "btn btn--outline btn--sm", disabled: "", onClick: () => openAccountRecoveryModal(school.id, admin.uid, profile) },
      [icon("shield"), "Recovery tools"]);
    recoveryButtons.push(button);
    return el("li", { class: "support-account__row" }, [
      el("div", {}, [el("strong", {}, admin.fullName), el("span", { class: "records-muted" }, `${admin.email} · ${admin.status}${admin.twoFactorEnabled ? " · 2FA on" : " · 2FA off"}${admin.mustChangePassword ? " · Password change due" : ""}`),
        admin.lastSignInAt ? el("span", { class: "records-muted" }, `Last sign-in: ${formatDateTime(admin.lastSignInAt)}${admin.emailVerified === false ? " · Email unverified" : ""}`) : null]),
      button,
    ]);
  }) : [el("li", { class: "support-account__row" }, admins == null ? "Administrator accounts are unavailable. Refresh after the indexes are ready." : "No administrator account was returned. Check the Schools directory before recovery.")];
  verified.addEventListener("change", () => { for (const button of recoveryButtons) button.disabled = !verified.checked; });

  return el("div", { class: "support-account__body" }, [
    el("div", { class: "support-account__heading" }, [
      el("div", {}, [el("h3", {}, school.schoolName), el("p", { class: "records-muted" }, `Code: ${school.slug || "unavailable"} · School ID: ${school.id}`)]),
      el("span", { class: `badge badge--${school.status === "active" ? "success" : "danger"}` }, school.status === "active" ? "Active" : school.status || "Unknown"),
    ]),
    el("dl", { class: "support-account__facts" }, [
      fact("Administrator email", school.adminEmail), fact("School email", school.email), fact("Registered phone", school.phone),
      fact("Address", school.address), fact("Subscription", `${school.subscriptionStatus}${school.subscriptionPlan ? ` · ${school.subscriptionPlan}` : ""}`),
      fact("Access ends", school.subscriptionExpiresAt ? formatDate(school.subscriptionExpiresAt) : school.trialExpiresAt ? formatDate(school.trialExpiresAt) : "—"),
    ]),
    el("dl", { class: "support-account__metrics" }, [
      metric("Students", counts.students), metric("Teachers", counts.teachers), metric("Staff accounts", counts.staff),
      metric("Attendance records", counts.attendance), metric("Results", counts.results), metric("Open learner issues", counts.openStudentIssues),
      metric("Fee records", counts.fees), metric("Payments", counts.payments), metric("Open tickets", counts.openTickets),
      metric("All tickets", counts.tickets), metric("Error reports", counts.errors),
    ]),
    school.pendingTransfer ? el("p", { class: "support-account__notice" }, "An administrator ownership transfer is pending. Review it before changing access.") : null,
    el("section", { class: "support-account__panel" }, [
      el("h4", {}, "Administrator accounts"),
      el("label", { class: "support-account__verify", for: "support-caller-verified" }, [verified,
        "I verified the caller using a registered school contact. School code or email alone does not verify identity."]),
      el("ul", { class: "support-account__list" }, adminRows),
    ]),
    el("section", { class: "support-account__panel" }, [
      el("h4", {}, "Recent support requests"),
      recentTickets?.length ? el("ul", { class: "support-account__list" }, recentTickets.map((ticket) => el("li", { class: "support-account__row" }, [
        el("div", {}, [el("strong", {}, ticket.subject), el("span", { class: "records-muted" }, `#${ticket.id.slice(0, 6).toUpperCase()} · ${ticket.status} · ${formatDateTime(ticket.raisedAt)}`)]),
        el("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => onOpenTicket(ticket.id) }, "Open ticket"),
      ]))) : el("p", { class: "records-muted" }, recentTickets == null ? "Recent tickets are unavailable." : "No recent tickets."),
    ]),
    el("section", { class: "support-account__panel" }, [
      el("h4", {}, "Recent error reports"),
      recentErrors?.length ? el("ul", { class: "support-account__list" }, recentErrors.map((entry) => el("li", { class: "support-account__row" }, [
        el("div", {}, [el("strong", {}, `${entry.severity.toUpperCase()} · ${entry.code || "No code"}`),
          el("span", { class: "records-muted" }, `${entry.message || "No message"} · ${formatDateTime(entry.createdAt)}`)]),
      ]))) : el("p", { class: "records-muted" }, recentErrors == null ? "Recent error reports are unavailable." : "No recent error reports."),
    ]),
    el("section", { class: "support-account__panel" }, [
      el("h4", {}, "Recent account activity"),
      recentActivity?.length ? el("ul", { class: "support-account__list" }, recentActivity.map((entry) => el("li", { class: "support-account__row" }, [
        el("strong", {}, entry.action.replaceAll("_", " ")), el("span", { class: "records-muted" }, formatDateTime(entry.at)),
      ]))) : el("p", { class: "records-muted" }, recentActivity == null ? "Recent activity is unavailable." : "No recent activity."),
    ]),
  ]);
}
