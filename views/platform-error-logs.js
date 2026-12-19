import { listErrorLogs } from "../js/services/support.service.js";
import { platformIntro } from "../js/components/platform-admin.js";
import { openRecordModal, recordEmpty, recordField } from "../js/components/records-workspace.js";
import { el, icon, formatDateTime } from "../js/utils.js";

function showErrorDetails(log) {
  const detail = (label, content) => el("section", { class: "field" }, [el("h4", {}, label), content]);
  const body = el("div", { class: "platform-admin__stack" }, [
    detail("Error message", el("p", { class: "platform-admin__error-message" }, log.message || "No message recorded.")),
    detail("Context", el("pre", { class: "platform-admin__error-message platform-admin__trace", tabindex: "0" }, log.context || "No context recorded.")),
    detail("Stack trace", el("pre", { class: "platform-admin__error-message platform-admin__trace", tabindex: "0" }, log.stack || "No stack trace recorded.")),
    detail("User agent", el("p", { class: "text-sm text-muted" }, log.userAgent || "Unknown")),
  ]);
  openRecordModal(`Error ${log.code || "details"}`, body);
}

function renderTable(logs) {
  return el("div", { class: "table-wrap table-wrap--responsive platform-admin__table platform-admin__table--logs" }, el("table", {}, [
    el("thead", {}, el("tr", {}, ["Code", "Severity and path", "School or user", "Recorded", "Actions"]
      .map(label => el("th", { scope: "col" }, label)))),
    el("tbody", {}, logs.map(log => el("tr", {}, [
      el("td", { "data-label": "Code" }, el("code", {}, log.code || "—")),
      el("td", { "data-label": "Severity and path" }, el("div", { class: "platform-admin__announcement" }, [
        el("div", { class: "platform-admin__error-heading" }, [
          el("span", { class: `platform-admin__severity platform-admin__severity--${["critical", "warning"].includes(log.severity) ? log.severity : "error"}` }, (log.severity || "error").toUpperCase()),
          el("strong", {}, log.kind || "Error"),
        ]),
        log.message ? el("span", { class: "platform-admin__error-preview text-muted" }, log.message) : null,
        el("code", { class: "text-xs text-muted" }, log.path || "/"),
      ])),
      el("td", { "data-label": "School or user" }, el("div", {}, [
        log.schoolId ? el("div", {}, log.schoolId) : null,
        el("div", { class: "text-xs text-muted" }, log.userId || "Unknown user"),
      ])),
      el("td", { class: "platform-admin__date", "data-label": "Recorded" }, log.createdAt ? formatDateTime(log.createdAt) : "Unknown"),
      el("td", { "data-label": "Actions", class: "row-actions" }, el("button", {
        type: "button", class: "btn btn--sm btn--outline", "aria-haspopup": "dialog", onClick: () => showErrorDetails(log),
      }, [icon("code", { "aria-hidden": "true" }), "Details"])),
    ]))),
  ]));
}

export function render() {
  const input = el("input", { id: "platform-error-code", type: "search", placeholder: "EKA- code", autocomplete: "off" });
  const severity = el("select", { id: "platform-error-severity" }, ["all", "critical", "error", "warning"]
    .map((value) => el("option", { value }, value === "all" ? "All severities" : value[0].toUpperCase() + value.slice(1))));
  const searchField = recordField("Reference code", input);
  searchField.classList.add("platform-admin__search");
  const form = el("form", { class: "platform-admin__filters", role: "search", "aria-label": "Error logs" }, [
    searchField,
    recordField("Severity", severity),
    el("button", { type: "submit", class: "btn btn--primary" }, [icon("search", { "aria-hidden": "true" }), "Search"]),
    el("button", { type: "button", class: "btn btn--outline", onClick: () => load(input.value.trim().toUpperCase()) }, [icon("refresh", { "aria-hidden": "true" }), "Refresh"]),
    el("button", { type: "button", class: "btn btn--outline", onClick: clearSearch }, "Clear"),
  ]);
  const summary = el("p", { class: "platform-admin__result", role: "status" });
  const results = el("div", { "aria-busy": "true" });
  const page = el("div", { class: "platform-admin" }, [
    platformIntro("Review warnings, errors, and critical failures from across the platform."),
    el("section", { class: "platform-admin__surface", "aria-labelledby": "platform-errors-heading" }, [
      el("div", { class: "platform-admin__section-head" }, el("h2", { id: "platform-errors-heading" }, "Error reports")),
      form, summary, results,
    ]),
  ]);
  let requestVersion = 0;

  async function load(code = "") {
    const request = ++requestVersion;
    summary.textContent = "Loading error reports…";
    results.setAttribute("aria-busy", "true");
    results.replaceChildren();
    try {
      const logs = await listErrorLogs(code || null);
      if (request !== requestVersion) return;
      const visible = logs.filter((log) => severity.value === "all" || (log.severity || "error") === severity.value);
      summary.textContent = `${visible.length} ${visible.length === 1 ? "report" : "reports"}`;
      results.replaceChildren(visible.length ? renderTable(visible) : recordEmpty("search_off", "No reports found",
        code ? `No error reports match ${code}.` : "Recent error reports will appear here."));
    } catch {
      if (request !== requestVersion) return;
      summary.textContent = "";
      results.replaceChildren(recordEmpty("error_outline", "Error reports couldn’t load", "Try the same search again.",
        el("button", { type: "button", class: "btn btn--sm btn--outline", onClick: () => load(code) }, "Retry")));
    } finally {
      if (request === requestVersion) results.setAttribute("aria-busy", "false");
    }
  }

  function clearSearch() {
    input.value = "";
    input.focus();
    load();
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    load(input.value.trim().toUpperCase());
  });
  severity.addEventListener("change", () => { void load(input.value.trim().toUpperCase()); });
  load();
  return page;
}
