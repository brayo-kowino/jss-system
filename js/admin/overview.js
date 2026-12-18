import { listSchools } from "../services/school.service.js";
import { listAllPlatformTickets } from "../services/support.service.js";
import { getSubscriptionState } from "../services/subscription.service.js";
import { el, icon, toDate } from "../utils.js";

const date = new Intl.DateTimeFormat("en-KE", { day: "numeric", month: "short", timeZone: "Africa/Nairobi" });

function metric(label, value, glyph, path) {
  return el("a", { class: "admin-overview__metric", href: `#${path}` }, [
    el("span", { class: "admin-overview__metric-icon" }, icon(glyph, { "aria-hidden": "true" })),
    el("span", { class: "admin-overview__metric-label" }, label),
    el("strong", {}, value == null ? "—" : String(value)),
  ]);
}

function summarizeSchools(schools) {
  const counts = { active: 0, trial: 0, inactive: 0, suspended: 0 };
  for (const school of schools) {
    const state = getSubscriptionState(school);
    if (state.suspended) counts.suspended++;
    else if (!state.active) counts.inactive++;
    else if (state.trial) counts.trial++;
    else counts.active++;
  }
  return counts;
}

export async function render() {
  const [schoolResult, ticketResult] = await Promise.allSettled([listSchools(), listAllPlatformTickets("open")]);
  const schools = schoolResult.status === "fulfilled" ? schoolResult.value : null;
  const tickets = ticketResult.status === "fulfilled" ? ticketResult.value : null;
  const access = schools && summarizeSchools(schools);

  return el("div", { class: "admin-overview" }, [
    el("div", { class: "admin-overview__metrics" }, [
      metric("Schools", schools?.length, "domain", "/schools"),
      metric("Schools with access", access ? access.active + access.trial : null, "verified_user", "/schools"),
      metric("Suspended schools", access?.suspended, "block", "/schools"),
      metric("Open support tickets", tickets?.length, "confirmation_number", "/platform-tickets"),
    ]),
    el("div", { class: "admin-overview__panels" }, [
      el("section", { class: "admin-overview__panel" }, [
        el("header", { class: "admin-overview__section-head" }, [el("h2", {}, "Open support tickets"), el("a", { href: "#/platform-tickets" }, "View queue")]),
        tickets?.length ? el("ul", { class: "admin-overview__tickets" }, tickets.slice(0, 5).map(ticket => {
          const raised = toDate(ticket.raisedAt);
          return el("li", {}, el("a", { href: `#/platform-tickets?ticket=${encodeURIComponent(ticket.id)}` }, [
            el("span", { class: "admin-overview__ticket-copy" }, [el("strong", {}, ticket.subject || "Support ticket"),
              el("small", {}, ticket.schoolName || "Unknown school")]),
            raised && Number.isFinite(raised.getTime()) ? el("time", { datetime: raised.toISOString() }, date.format(raised)) : null,
            icon("chevron_right", { "aria-hidden": "true" }),
          ]));
        })) : el("p", { class: "admin-overview__empty" }, tickets ? "No open support tickets." : "Support tickets couldn’t be loaded."),
      ]),
      el("section", { class: "admin-overview__panel" }, [
        el("header", { class: "admin-overview__section-head" }, [el("h2", {}, "School access"), el("a", { href: "#/schools" }, "View schools")]),
        access ? el("dl", { class: "admin-overview__access" }, [
          ["active", "Active subscription"], ["trial", "On trial"], ["inactive", "Access expired or inactive"], ["suspended", "Suspended"],
        ].map(([key, label]) => el("div", {}, [
          el("dt", {}, [el("span", { class: `admin-overview__dot admin-overview__dot--${key}`, "aria-hidden": "true" }), label]),
          el("dd", {}, String(access[key])),
        ]))) : el("p", { class: "admin-overview__empty" }, "School access data couldn’t be loaded."),
      ]),
    ]),
  ]);
}
