import { listSchools } from "../services/school.service.js";
import { listAllPlatformTickets, listErrorLogs } from "../services/support.service.js";
import { getSubscriptionState } from "../services/subscription.service.js";
import { confirmOnline } from "../services/connectivity.js";
import { fetchMaintenanceStatus } from "../services/maintenance.service.js";
import { waitForConnection } from "../services/connection-wait.js";
import { busyButton, el, icon, toDate } from "../utils.js";

const date = new Intl.DateTimeFormat("en-KE", { day: "numeric", month: "short", timeZone: "Africa/Nairobi" });
const checkedTime = new Intl.DateTimeFormat("en-KE", { hour: "numeric", minute: "2-digit", timeZone: "Africa/Nairobi" });
const DAY_MS = 86_400_000;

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

function panel(title, action, ...content) {
  return el("section", { class: "admin-overview__panel" }, [
    el("header", { class: "admin-overview__section-head" }, [el("h2", {}, title), action]),
    ...content,
  ]);
}

function rows(entries) {
  return el("dl", { class: "admin-overview__access" }, entries.map(([label, value]) =>
    el("div", {}, [el("dt", {}, label), el("dd", {}, value)])));
}

function badge(label, tone) {
  return el("span", { class: `badge badge--${tone}` }, label);
}

async function firestoreCheck() {
  const start = performance.now();
  const lockdown = await fetchMaintenanceStatus();
  return { lockdown, elapsed: Math.round(performance.now() - start) };
}

async function readOperations() {
  const [web, firestore, errors] = await Promise.allSettled([
    confirmOnline(),
    waitForConnection(firestoreCheck),
    waitForConnection(listErrorLogs),
  ]);
  return {
    web: web.status === "fulfilled" && web.value,
    firestore: firestore.status === "fulfilled" ? firestore.value : null,
    errors: errors.status === "fulfilled" ? errors.value : null,
    checkedAt: new Date(),
  };
}

function errorSnapshot(logs, checkedAt) {
  if (!logs) return el("p", { class: "admin-overview__empty" }, "Error reports unavailable.");
  const lastDay = logs.filter(log => {
    const recorded = toDate(log.createdAt);
    return recorded && recorded.getTime() > checkedAt.getTime() - DAY_MS;
  });
  return rows([
    ["Critical", lastDay.filter(log => log.severity === "critical").length],
    ["Errors", lastDay.filter(log => !["critical", "warning"].includes(log.severity)).length],
    ["Warnings", lastDay.filter(log => log.severity === "warning").length],
  ]);
}

function renderOperations(initial) {
  const checks = el("div");
  const errors = el("div");
  const lockdown = el("div");
  const refresh = el("button", {
    type: "button", class: "btn btn--sm btn--outline",
    onClick: async () => {
      const restore = busyButton(refresh, "Checking…");
      try {
        show(await readOperations());
      } finally {
        restore();
      }
    },
  }, [icon("refresh", { "aria-hidden": "true" }), "Refresh"]);

  function show({ web, firestore, errors: logs, checkedAt }) {
    const status = firestore?.lockdown;
    checks.replaceChildren(rows([
      ["Web status endpoint", web ? badge("Reachable", "success") : badge("Unavailable", "muted")],
      ["Firestore response", firestore ? `${firestore.elapsed} ms` : badge("Unavailable", "muted")],
    ]), el("p", { class: "admin-overview__note", role: "status" }, [
      "Checked from this browser at ", el("time", { datetime: checkedAt.toISOString() }, checkedTime.format(checkedAt)), " EAT",
    ]));
    errors.replaceChildren(errorSnapshot(logs, checkedAt));
    if (logs?.length === 50) {
      errors.append(el("p", { class: "admin-overview__note" }, "Counts use the latest 50 reports."));
    }
    lockdown.replaceChildren(rows([
      ["School data access", status
        ? badge(status.active ? "Paused" : "Open", status.active ? "danger" : "success")
        : badge("Status unavailable", "muted")],
    ]), el("p", { class: "admin-overview__note" }, status?.active
      ? status.reason || "Emergency platform maintenance."
      : "Activation and restoration require an authenticator code."));
  }

  show(initial);
  return {
    checks: panel("Service checks", refresh, checks),
    errors: panel("Error reports · Last 24 hours", el("a", { href: "#/platform-error-logs" }, "View logs"), errors),
    lockdown: panel("Emergency lockdown", el("a", { href: "#/platform-settings?tab=security&section=lockdown" }, "Manage lockdown"), lockdown),
  };
}

export async function render() {
  const [[schoolResult, ticketResult], snapshot] = await Promise.all([
    Promise.allSettled([listSchools(), listAllPlatformTickets("open")]), readOperations(),
  ]);
  const schools = schoolResult.status === "fulfilled" ? schoolResult.value : null;
  const tickets = ticketResult.status === "fulfilled" ? ticketResult.value : null;
  const access = schools && summarizeSchools(schools);
  const operations = renderOperations(snapshot);

  return el("div", { class: "admin-overview" }, [
    el("div", { class: "admin-overview__metrics" }, [
      metric("Schools", schools?.length, "domain", "/schools"),
      metric("Schools with access", access ? access.active + access.trial : null, "verified_user", "/schools"),
      metric("Suspended schools", access?.suspended, "block", "/schools"),
      metric("Open support tickets", tickets?.length, "confirmation_number", "/platform-tickets"),
    ]),
    el("div", { class: "admin-overview__panels" }, [
      el("div", { class: "admin-overview__column" }, [operations.checks, operations.errors, el("section", { class: "admin-overview__panel" }, [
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
      ])]),
      el("div", { class: "admin-overview__column" }, [operations.lockdown, el("section", { class: "admin-overview__panel" }, [
        el("header", { class: "admin-overview__section-head" }, [el("h2", {}, "School access"), el("a", { href: "#/schools" }, "View schools")]),
        access ? el("dl", { class: "admin-overview__access" }, [
          ["active", "Active subscription"], ["trial", "On trial"], ["inactive", "Access expired or inactive"], ["suspended", "Suspended"],
        ].map(([key, label]) => el("div", {}, [
          el("dt", {}, [el("span", { class: `admin-overview__dot admin-overview__dot--${key}`, "aria-hidden": "true" }), label]),
          el("dd", {}, String(access[key])),
        ]))) : el("p", { class: "admin-overview__empty" }, "School access data couldn’t be loaded."),
      ])]),
    ]),
  ]);
}
