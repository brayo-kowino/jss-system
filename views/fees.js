import { canReadReceipts } from "../js/services/school-permissions.js";
import { listClasses } from "../js/services/academic.service.js";
import { getSchoolSettings } from "../js/services/settings.service.js";
import { listStudents } from "../js/services/student.service.js";
import {
  PAYMENT_METHODS,
  listFeeStructures,
  saveFeeStructures,
  deleteFeeStructure,
  recordPayment,
  getPayment,
  getClassLedger,
  backfillAllFeeStatuses,
  formatKES,
} from "../js/services/fee.service.js";
import { downloadElementAsPdf, downloadPdfsAsZip, prewarmPdfLibs } from "../js/services/pdf.util.js";
import { confirmAction, openModal } from "../js/components/modal.js";
import { datePickerInput } from "../js/components/datepicker.js";
import { el, icon, toast, formatDate, skeleton, busyButton, attachSearchClear, attachCurrencyInput, makeCopyable, renderEmptyState } from "../js/utils.js";
import { trackForm } from "../js/services/unsaved-changes.service.js";
import { copyDeepLink, buildDeepLink, internalLink, navigateDeepLink } from "../js/services/deep-link.service.js";
import { workspaceOption, workspacePeriod } from "../js/services/workspace-selection.js";
import { workspaceResults } from "../js/components/workspace-results.js";

let classes = [];
let settings = null;
let structures = [];
let structureFilters = { year: "", term: "" };
let selection = { grade: "", stream: "", academicYear: "", term: "" };
let balanceRows = []; // [{ student, expected, paid, balance }]
let searchQuery = "";
let statusFilter = "all"; // "all" | "pending" | "cleared"
let feeRequest = 0;

/**
 * Contextual help tooltip using dark-slate bubble styling.
 */
function infoTooltip(title, text, align = "center") {
  const alignClass = align === "right" ? " tooltip-bubble--right" : (align === "left" ? " tooltip-bubble--left" : "");
  return el("span", {
    class: "tooltip-wrap tooltip-wrap--inline",
    tabindex: "0",
    role: "button",
    "aria-label": title,
  }, [
    el("span", { class: "tooltip-trigger-icon material-symbols-rounded" }, "help"),
    el("span", { class: `tooltip-bubble tooltip-bubble--wide${alignClass}`, role: "tooltip" }, [
      el("span", { class: "tooltip-bubble__title" }, [
        icon("info"),
        title,
      ]),
      el("span", { class: "tooltip-bubble__text" }, text),
    ]),
  ]);
}

export { buildFinanceMascotSvg } from "../js/components/mascot.js";

export async function render({ profile, params = {} }) {
  feeRequest++;
  [classes, settings, structures] = await Promise.all([listClasses(), getSchoolSettings(), listFeeStructures()]);
  const linkedGrade = params.grade ?? params.class;
  const grade = workspaceOption(classes.map((item) => item.grade), linkedGrade);
  const stream = workspaceOption(streamOptions(grade), params.stream);
  const { academicYear, term, terms } = workspacePeriod(settings, params);
  structureFilters = { year: params.tab === "structures" ? params.academicYear || "" : "", term: params.tab === "structures" ? params.term || "" : "" };
  selection = { grade, stream, academicYear, term };
  balanceRows = [];
  statusFilter = workspaceOption(["all", "pending", "cleared"], params.status) || "all";
  searchQuery = (params.q || params.search || "").toLowerCase().trim();

  const wrap = el("div", { class: "fees-page" });
  const startsInStructures = params.tab === "structures" || params.action === "new-structure";
  const balancesPanel = el("div", { id: "fees-balances-panel" });
  const structuresCard = el("div", { id: "fees-structures-panel", class: "card" });

  const balancesTab = el("button", {
    type: "button",
    class: "profile-tab",
    "aria-controls": balancesPanel.id,
    onClick: () => {
      if (!balancesPanel.classList.contains("hidden")) return;
      selectFeesTab(false);
      loadBalances(profile, balancesMount, paymentsMount, receiptMount);
    },
  }, [icon("account_balance_wallet", "text-xs"), "Balances & Payments"]);
  const structuresTab = el("button", {
    type: "button",
    class: "profile-tab",
    "aria-controls": structuresCard.id,
    onClick: () => selectFeesTab(true),
  }, [icon("price_change", "text-xs"), "Fee Structures"]);

  function selectFeesTab(showStructures) {
    balancesPanel.classList.toggle("hidden", showStructures);
    structuresCard.classList.toggle("hidden", !showStructures);
    balancesTab.classList.toggle("profile-tab--active", !showStructures);
    structuresTab.classList.toggle("profile-tab--active", showStructures);
    balancesTab.setAttribute("aria-pressed", String(!showStructures));
    structuresTab.setAttribute("aria-pressed", String(showStructures));
  }

  const tabs = el("div", { class: "page-tabs", role: "group", "aria-label": "Fee views" }, [balancesTab, structuresTab]);
  wrap.append(el("div", { class: "module-tab-bar no-print" }, tabs), balancesPanel, structuresCard);
  selectFeesTab(startsInStructures);
  renderStructures(structuresCard, profile);

  const pickerCard = el("div", { class: "card module-picker" });
  const balancesMount = el("div");
  const paymentsMount = el("div", { style: "margin-top:var(--sp-4);" });
  const receiptMount = el("div", { style: "margin-top:var(--sp-4);" });
  balancesPanel.append(pickerCard, balancesMount, paymentsMount, receiptMount);

  renderPicker(pickerCard, profile, balancesMount, paymentsMount, receiptMount, terms);

  // Auto-action if triggered via deep link
  if (params.action === "new-structure") {
    setTimeout(() => {
      if (wrap.isConnected) openStructureModal(profile, null, structuresCard);
    }, 150);
  } else if (!startsInStructures) {
    loadBalances(profile, balancesMount, paymentsMount, receiptMount).then((loaded) => {
      const targetStudentId = params.studentId || params.id || params.admNo;
      if (loaded && wrap.isConnected && !balancesPanel.classList.contains("hidden") && targetStudentId) {
        const found = balanceRows.find((r) =>
          r.student.id === targetStudentId ||
          r.student.admissionNumber === targetStudentId
        );
        if (found) {
          openPaymentModal(profile, found, balancesMount, paymentsMount, receiptMount);
        }
      }
    });
  }

  return wrap;
}

// -------------------------------------------------------- Fee Structures --

function renderStructures(container, profile) {
  container.innerHTML = "";
  const canManage = canReadReceipts(profile.role);

  const header = el("div", {
    style: "display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:var(--sp-4); flex-wrap:wrap; gap:12px;",
  }, [
    el("div", {}, [
      el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
        icon("price_change", "text-gold"),
        el("h3", { style: "margin:0; font-family:var(--font-display); color:var(--color-primary-900);" }, "Fee Structures"),
        el("span", { class: "badge badge--neutral", style: "font-size:11px;" }, `${structures.length} Configured`),
      ]),
      el("p", { class: "text-muted text-sm", style: "margin:4px 0 0 0;" }, "Set fees for several grades and terms, or copy amounts from a saved period."),
    ]),
    el("div", { style: "display:flex; gap:8px; align-items:center; flex-wrap:wrap;" }, [
      el("button", {
        type: "button",
        class: "btn btn--ghost btn--sm deep-link-btn",
        title: "Copy link to Fee Structures",
        onClick: () => copyDeepLink("/fees", { tab: "structures", academicYear: structureFilters.year, term: structureFilters.term }, "Fee structures link"),
      }, [icon("share", "text-xs"), "Share Structures"]),
      canManage ? el("button", {
        type: "button",
        class: "btn btn--ghost btn--sm",
        title: "Sync fee balances across all active student records",
        onClick: (e) => handleBackfillFeeStatus(e.currentTarget),
      }, [icon("sync"), "Sync Fee Balances"]) : null,
      canManage ? el("button", {
        type: "button",
        class: "btn btn--primary btn--sm",
        onClick: () => openStructureModal(profile, null, container),
      }, [icon("add"), "Set Fee Structure"]) : null,
    ]),
  ]);
  container.append(header);

  if (!structures.length) {
    const emptyBox = el("div", { class: "empty-state", style: "padding:var(--sp-6);" }, [
      icon("price_change", "text-muted", "style: font-size:42px;"),
      el("h4", { style: "margin:8px 0 4px; color:var(--color-primary-900);" }, "No fee structures configured yet"),
      el("p", { class: "text-muted text-sm", style: "max-width:380px; margin:0 auto var(--sp-4);" }, "Set standard tuition fees for each grade to calculate student balances and generate fee invoices."),
      canManage ? el("button", {
        type: "button",
        class: "btn btn--primary btn--sm",
        onClick: () => openStructureModal(profile, null, container),
      }, [icon("add"), "Set First Fee Structure"]) : null,
    ]);
    container.append(emptyBox);
    return;
  }

  const years = [...new Set([structureFilters.year, ...structures.map(({ academicYear }) => String(academicYear))])].filter(Boolean).sort().reverse();
  const terms = [...new Set([structureFilters.term, ...structures.map(({ term }) => term)])].filter(Boolean).sort();
  function filter(label, key, values) {
    const control = el("select", { "aria-label": label }, [
      el("option", { value: "" }, `All ${label.toLowerCase()}s`),
      ...values.map((value) => el("option", { value }, value)),
    ]);
    control.value = values.includes(structureFilters[key]) ? structureFilters[key] : "";
    control.addEventListener("change", () => {
      structureFilters[key] = control.value;
      renderStructures(container, profile);
      container.querySelector(`select[aria-label="${label}"]`).focus();
    });
    return el("label", { class: "field" }, [el("span", {}, label), control]);
  }
  container.append(el("div", { class: "fee-structure-filters" }, [filter("Academic year", "year", years), filter("Term", "term", terms)]));
  const visible = structures.filter(({ academicYear, term }) => (!structureFilters.year || String(academicYear) === structureFilters.year) &&
    (!structureFilters.term || term === structureFilters.term))
    .sort((a, b) => String(b.academicYear).localeCompare(String(a.academicYear)) || a.term.localeCompare(b.term) ||
      a.grade.localeCompare(b.grade, undefined, { numeric: true }));
  if (!visible.length) {
    container.append(el("p", { class: "text-muted", role: "status" }, "No fees configured for this period."));
    return;
  }
  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive" });
  const table = el("table", { class: "fees-table" }, [
    el("thead", {}, el("tr", {}, [
      el("th", { style: "width:130px;" }, "Grade"),
      el("th", { style: "width:150px;" }, "Academic Year"),
      el("th", { style: "width:130px;" }, "Term"),
      el("th", { class: "col-num", style: "width:160px;" }, "Term Fee"),
      canManage ? el("th", { class: "col-action-head" }, "Actions") : null,
    ])),
  ]);
  const tbody = el("tbody", {});
  for (const s of visible) {
    tbody.append(el("tr", {}, [
      el("td", { "data-label": "Grade" }, [
        el("span", {
          class: "badge badge--primary",
          style: "font-weight:700; padding:3px 10px;",
        }, s.grade),
      ]),
      el("td", { "data-label": "Academic Year", style: "font-weight:500;" }, s.academicYear),
      el("td", { "data-label": "Term", style: "font-weight:500;" }, s.term),
      el("td", { class: "col-num", "data-label": "Term Fee" }, [
        el("strong", {
          style: "color:var(--color-primary-900); font-family:var(--font-mono, monospace); font-size:var(--fs-sm);",
        }, formatKES(s.amount)),
      ]),
      canManage ? el("td", { class: "col-action", "data-label": "Actions" }, [
        el("div", { style: "display:inline-flex; flex-wrap:wrap; gap:6px; justify-content:flex-end;" }, [
          el("button", {
            type: "button",
            class: "btn btn--ghost btn--xs",
            title: "Edit this structure",
            onClick: () => openStructureModal(profile, s, container),
          }, [icon("edit", "text-xs"), "Edit"]),
          el("button", {
            type: "button", class: "btn btn--ghost btn--xs",
            title: "Reuse this amount for selected grades and terms",
            onClick: () => openStructureModal(profile, null, container, s),
          }, [icon("content_copy", "text-xs"), "Reuse"]),
          el("button", {
            type: "button",
            class: "btn btn--ghost btn--xs",
            style: "color:var(--color-red);",
            title: "Delete this structure",
            onClick: () => handleDeleteStructure(profile, s, container),
          }, [icon("delete", "text-xs"), "Delete"]),
        ]),
      ]) : null,
    ]));
  }
  table.append(tbody);
  tableWrap.append(table);
  container.append(tableWrap);
}

function openStructureModal(profile, existing, structuresContainer, seed) {
  if (!canReadReceipts(profile.role)) return;
  const body = el("form", {});
  const periodKey = (academicYear, term) => JSON.stringify([String(academicYear), term]);
  const periods = new Map();
  for (const row of structures) {
    const key = periodKey(row.academicYear, row.term);
    if (!periods.has(key)) periods.set(key, new Map());
    periods.get(key).set(row.grade, row.amount);
  }
  const source = el("select", { id: "fee-structure-source" }, [
    el("option", { value: "" }, "Enter one amount"),
  ]);
  const byYear = new Map();
  for (const key of periods.keys()) {
    const [year, term] = JSON.parse(key);
    if (!byYear.has(year)) byYear.set(year, []);
    byYear.get(year).push(term);
  }
  for (const [academicYear, savedTerms] of [...byYear].sort(([a], [b]) => b.localeCompare(a))) {
    source.append(el("optgroup", { label: academicYear }, [
      el("option", { value: periodKey(academicYear, null) }, `Copy full ${academicYear} schedule`),
      ...savedTerms.map((term) => el("option", { value: periodKey(academicYear, term) }, `${term} ${academicYear}`)),
    ]));
  }
  const year = el("input", {
    id: "fee-structure-year", type: "text", inputmode: "numeric",
    value: existing?.academicYear || settings.currentAcademicYear || "", required: "",
  });
  const amount = el("input", {
    id: "fee-structure-amount", type: "number", min: "0", step: "any", inputmode: "decimal",
    value: existing?.amount ?? seed?.amount ?? "", placeholder: "e.g. 15000",
  });
  const field = (label, control) => el("div", { class: "field" }, [el("label", { for: control.id }, label), control]);
  const amountField = field("Amount per learner (KES)", amount);

  function checks(title, values, defaults) {
    const inputs = values.map((value) => el("input", { type: "checkbox", value, checked: defaults.includes(value) ? "" : null }));
    const group = el("fieldset", { class: "fee-structure-options" }, [
      el("legend", {}, title),
      el("div", { class: "fee-structure-options__grid" },
        inputs.map((input) => el("label", {}, [input, input.value]))),
    ]);
    return { group, inputs, chosen: () => inputs.filter((input) => input.checked && !input.disabled).map((input) => input.value) };
  }
  const gradeNames = [...new Set(classes.map(({ grade }) => grade).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }));
  const grades = checks("Grades", gradeNames, [seed?.grade]);
  const terms = checks("Terms", settings.terms || [], [settings.currentTerm]);
  const all = el("button", {
    type: "button", class: "btn btn--ghost btn--sm",
    onClick: () => {
      const selectAll = grades.inputs.some((input) => !input.disabled && !input.checked);
      grades.inputs.forEach((input) => { if (!input.disabled) input.checked = selectAll; });
      replace.checked = false;
      syncPlan();
    },
  }, "Select all grades");
  grades.group.insertBefore(all, grades.group.lastElementChild);

  const review = el("details", { class: "fee-structure-review", hidden: "" }, [
    el("summary", {}, "Review amounts"),
    el("ul", {}),
  ]);
  const status = el("p", { class: "text-sm text-muted", role: "status" });
  const replace = el("input", { type: "checkbox" });
  const approval = el("label", { class: "fee-structure-replace", hidden: "" }, [replace, "Replace the existing amounts shown above"]);
  const submit = el("button", { type: "submit", class: "btn btn--primary btn--block" }, existing ? "Save Changes" : "Apply Fees");
  const controls = el("fieldset", { class: "fee-structure-controls" }, [
    existing ? el("p", {}, [existing.grade, existing.term, existing.academicYear].join(" · ")) : el("div", {}, [
      periods.size ? field("Copy fees from", source) : null,
      field("Destination academic year", year),
      grades.group,
      terms.group,
    ]),
    amountField, status, review, approval,
  ]);
  body.append(controls, submit);

  let saving = false;
  let entries = [];
  function syncPlan() {
    const [sourceYear, sourceTerm] = source.value ? JSON.parse(source.value) : [];
    amountField.hidden = Boolean(sourceYear);
    const input = amount.value.trim();
    const validAmount = Boolean(input) && Number.isFinite(Number(input)) && Number(input) >= 0;
    const academicYear = existing ? existing.academicYear : year.value.trim();
    const selectedGrades = existing ? [existing.grade] : grades.chosen();
    const selectedTerms = existing ? [existing.term] : terms.chosen();
    entries = academicYear && (sourceYear || validAmount) ? selectedTerms.flatMap((term) => {
      const destination = periods.get(periodKey(academicYear, term));
      const original = sourceYear ? periods.get(periodKey(sourceYear, sourceTerm || term)) : null;
      return selectedGrades.filter((grade) => !sourceYear || original?.has(grade)).map((grade) => ({
        grade, academicYear, term, amount: Number(sourceYear ? original.get(grade) : input),
        previousAmount: (existing ? existing.amount : destination?.get(grade)) ?? null,
      }));
    }) : [];

    const replacements = entries.filter(({ previousAmount, amount }) => previousAmount !== null && Number(previousAmount) !== amount);
    const needsApproval = !existing && replacements.length > 0;
    approval.hidden = !needsApproval;
    if (!needsApproval) replace.checked = false;
    if (needsApproval && !replace.checked) review.open = true;
    review.hidden = !entries.length;
    review.querySelector("summary").textContent = `Review ${entries.length} fee ${entries.length === 1 ? "entry" : "entries"}`;
    review.querySelector("ul").replaceChildren(...entries.map(({ grade, term, amount, previousAmount }) => el("li", {}, [
      `${grade} · ${term} ${academicYear} · `,
      previousAmount !== null && Number(previousAmount) !== amount ? `${formatKES(previousAmount)} → ` : "",
      formatKES(amount),
    ])));
    const skipped = sourceYear && academicYear ? selectedGrades.length * selectedTerms.length - entries.length : 0;
    status.textContent = [
      needsApproval ? `${replacements.length} existing fee ${replacements.length === 1 ? "amount will" : "amounts will"} change.` : "",
      skipped ? `${skipped} selected grade and term combinations have no source fee.` : "",
    ].filter(Boolean).join(" ");
    submit.disabled = saving || !entries.length || (needsApproval && !replace.checked);
  }

  source.addEventListener("change", () => {
    const [sourceYear, sourceTerm] = source.value ? JSON.parse(source.value) : [];
    const sourceTerms = sourceTerm ? [sourceTerm] : byYear.get(sourceYear) || [];
    grades.inputs.forEach((input) => {
      input.disabled = Boolean(sourceYear && !sourceTerms.some((term) => periods.get(periodKey(sourceYear, term))?.has(input.value)));
      if (sourceYear) input.checked = !input.disabled;
    });
    terms.inputs.forEach((input) => {
      input.disabled = Boolean(sourceYear && !sourceTerm && !sourceTerms.includes(input.value));
      if (sourceYear && !sourceTerm) input.checked = !input.disabled;
    });
  });
  body.addEventListener("input", (event) => {
    if (event.target !== replace) replace.checked = false;
    syncPlan();
  });
  body.addEventListener("change", (event) => {
    if (event.target !== replace) replace.checked = false;
    syncPlan();
  });

  const title = existing ? "Edit Fee Structure" : seed ? "Reuse Fee Structure" : "Set Fee Structure";
  const close = openModal({ title, body, maxWidth: "660px" });
  trackForm(body, { name: title });
  syncPlan();
  body.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled || saving) return;
    saving = true;
    const restore = busyButton(submit, "Saving…");
    controls.disabled = true;
    const submitted = entries;
    try {
      const { rows, stalePeriods } = await saveFeeStructures(profile.uid, submitted);
      if (!structuresContainer.isConnected) return;
      const savedIds = new Set(rows.map(({ id }) => id));
      structures = [...structures.filter(({ id }) => !savedIds.has(id)), ...rows];
      structureFilters = {
        year: String(rows[0].academicYear),
        term: rows.every(({ term }) => term === rows[0].term) ? rows[0].term : "",
      };
      renderStructures(structuresContainer, profile);
      close();
      toast(stalePeriods.length
        ? `Fees saved. Use Sync Fee Balances for ${stalePeriods.join(", ")}.`
        : `${rows.length} fee ${rows.length === 1 ? "entry" : "entries"} saved.`, stalePeriods.length ? "warning" : "success");
    } catch (error) {
      status.textContent = error.message || "Could not save fee structures.";
      if (error.code === "fee-structure-conflict" && structuresContainer.isConnected) {
        try {
          structures = await listFeeStructures(true);
          renderStructures(structuresContainer, profile);
          status.textContent = "Fee amounts changed. Reopen this form to review the latest amounts.";
        } catch { /* Keep the original conflict message if the refresh fails. */ }
      }
    } finally {
      saving = false;
      controls.disabled = false;
      restore();
      submit.disabled = !entries.length || (!approval.hidden && !replace.checked);
    }
  });
}

async function handleDeleteStructure(profile, structure, container) {
  if (!await confirmAction({ title: "Delete fee structure?", message: `Delete the ${structure.grade} · ${structure.term} ${structure.academicYear} fee structure?`, label: "Delete structure", danger: true })) return;
  try {
    const { stalePeriods } = await deleteFeeStructure(profile.uid, structure.id);
    if (!container.isConnected) return;
    structures = structures.filter(({ id }) => id !== structure.id);
    renderStructures(container, profile);
    toast(stalePeriods.length ? `Fee structure deleted. Use Sync Fee Balances for ${stalePeriods.join(", ")}.`
      : "Fee structure deleted.", stalePeriods.length ? "warning" : "success");
  } catch (err) {
    toast(err.message || "Could not delete fee structure.", "error");
  }
}

// One-off (or occasional) full resync of student_fee_status for the
// school's current term - the dashboard's "students with balances" count
// only reflects students who've had a payment recorded or a fee structure
// resaved since that summary collection was introduced, so this catches
// everyone else up in one go.
async function handleBackfillFeeStatus(button) {
  const restore = busyButton(button, "Syncing…");
  try {
    const filtered = structureFilters.year && structureFilters.term;
    const year = filtered ? structureFilters.year : settings.currentAcademicYear;
    const term = filtered ? structureFilters.term : settings.currentTerm;
    const count = await backfillAllFeeStatuses(year, term);
    toast(`Synced fee balances for ${count} student(s).`, "success");
  } catch (err) {
    toast(err.message || "Could not sync fee balances.", "error");
  } finally {
    restore();
  }
}

// ------------------------------------------------------ Balances Picker --

function streamOptions(grade) {
  return classes.find((c) => c.grade === grade)?.streams || [];
}

function renderPicker(container, profile, balancesMount, paymentsMount, receiptMount, terms) {
  container.innerHTML = "";

  const header = el("div", { style: "margin-bottom:var(--sp-4);" }, [
    el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
      icon("account_balance_wallet", "text-gold"),
      el("h3", { style: "margin:0; font-family:var(--font-display); color:var(--color-primary-900);" }, "Class Fee Balances"),
      infoTooltip("Class Roster Reconciliation", "Select an enrolled class to inspect live tuition collection stats, filter students by balance status, and record payments."),
    ]),
    el("p", { class: "text-muted text-sm", style: "margin:4px 0 0 0;" }, "Select an enrolled class and term to view student balances, fee records, and collection rates."),
  ]);
  container.append(header);

  const form = el("form", { class: "filter-grid", style: "margin-bottom:var(--sp-3);" });

  const gradeSelect = el("select", { "aria-label": "Select Grade" }, [
    el("option", { value: "" }, "Select grade"),
    ...classes.map((c) => el("option", { value: c.grade, ...(c.grade === selection.grade ? { selected: "true" } : {}) }, c.grade)),
  ]);
  const streamSelect = el("select", { "aria-label": "Select Stream" }, [el("option", { value: "" }, "Select stream")]);
  const yearInput = el("input", { type: "text", value: selection.academicYear, placeholder: "2026", "aria-label": "Academic Year" });
  const termSelect = el("select", { "aria-label": "Select Term" }, [
    el("option", { value: "" }, "Select term"),
    ...terms.map((t) => el("option", { value: t, ...(t === selection.term ? { selected: "true" } : {}) }, t)),
  ]);

  function refreshStreams() {
    streamSelect.innerHTML = "";
    const opts = streamOptions(gradeSelect.value);
    if (!opts.length && gradeSelect.value) {
      streamSelect.append(el("option", { value: "" }, "No streams"));
      streamSelect.disabled = true;
    } else {
      streamSelect.disabled = false;
      streamSelect.append(el("option", { value: "" }, "Select stream"));
      for (const s of opts) {
        streamSelect.append(el("option", { value: s, ...(s === selection.stream ? { selected: "true" } : {}) }, s));
      }
    }
  }
  refreshStreams();

  function updateSelection() {
    selection = { grade: gradeSelect.value, stream: streamSelect.value, academicYear: yearInput.value.trim(), term: termSelect.value };
    loadBalances(profile, balancesMount, paymentsMount, receiptMount);
  }
  gradeSelect.addEventListener("change", () => {
    selection.grade = gradeSelect.value;
    selection.stream = workspaceOption(streamOptions(gradeSelect.value));
    refreshStreams();
    updateSelection();
  });
  for (const control of [streamSelect, yearInput, termSelect]) control.addEventListener("change", updateSelection);

  form.append(
    el("div", { class: "field" }, [el("label", {}, "Grade"), gradeSelect]),
    el("div", { class: "field" }, [el("label", {}, "Stream"), streamSelect]),
    el("div", { class: "field" }, [el("label", {}, "Academic Year"), yearInput]),
    el("div", { class: "field" }, [el("label", {}, "Term"), termSelect])
  );
  container.append(form);

  const actions = el("div", { class: "module-actions module-picker__footer" }, [
    el("button", {
      type: "button",
      class: "btn btn--ghost btn--sm deep-link-btn",
      title: "Share a link with these class & term filters",
      onClick: () => {
        const p = {};
        if (gradeSelect.value) p.grade = gradeSelect.value;
        if (streamSelect.value) p.stream = streamSelect.value;
        if (yearInput.value.trim()) p.academicYear = yearInput.value.trim();
        if (termSelect.value) p.term = termSelect.value;
        copyDeepLink("/fees", p, "Fee filter link");
      },
    }, [icon("share", "text-xs"), "Share Filter"]),
    el("button", {
      type: "button",
      class: "btn btn--primary btn--sm",
      onClick: () => loadBalances(profile, balancesMount, paymentsMount, receiptMount, { refresh: true }),
    }, [icon("search"), "Load Balances & Records"]),
  ]);
  container.append(actions);
}

async function loadBalances(profile, balancesMount, paymentsMount, receiptMount, { refresh = false, paymentId } = {}) {
  const request = ++feeRequest;
  let payments;
  const { grade, stream, academicYear, term } = selection;
  const hasStreams = streamOptions(grade).length > 0;
  paymentsMount.replaceChildren();
  receiptMount.replaceChildren();
  balanceRows = [];
  if (!grade || (hasStreams && !stream) || !academicYear || !term) {
    balancesMount.replaceChildren(workspaceResults("Balances & Payments", !classes.length ? "Add a class before viewing fee balances."
      : !grade ? "Select a grade to view its fee balances and payments."
      : hasStreams && !stream ? "Select a stream to open its fee ledger."
      : "Choose the academic year and term for this ledger.", { symbol: "payments" }));
    return false;
  }

  balancesMount.innerHTML = "";
  balancesMount.append(el("div", { class: "skeleton-rows", style: "padding:var(--sp-4);" }, [
    skeleton("", "30%"), skeleton("", "95%"), skeleton("", "95%"), skeleton("", "95%"), skeleton("", "80%"),
  ]));
  try {
    const students = (await listStudents(refresh)).filter((s) => s.grade === grade && (s.stream || "") === stream && s.status === "active")
      .sort((a, b) => (a.fullName || "").localeCompare(b.fullName || ""));

    if (request !== feeRequest) return false;
    const ledger = await getClassLedger(students, { grade, stream, academicYear, term }, { refresh });
    if (request !== feeRequest) return false;
    balanceRows = ledger.rows;
    payments = ledger.payments;
  } catch (err) {
    if (request !== feeRequest) return false;
    balancesMount.innerHTML = "";
    balancesMount.append(el("div", { class: "card" }, [
      el("div", { class: "empty-state", style: "padding:var(--sp-6);" }, [
        icon("wifi_off", "text-muted", "style: font-size:42px;"),
        el("h3", { style: "margin:8px 0 4px;" }, "Could not load data"),
        el("p", { class: "text-muted text-sm" }, err.message || "Please check your internet connection and try again.")
      ])
    ]));
    return false;
  }

  renderBalances(balancesMount, profile, paymentsMount, receiptMount);
  renderPaymentsHistory(paymentsMount, profile, receiptMount, payments);
  if (paymentId) {
    const payment = payments.find(row => row.id === paymentId);
    if (payment) renderReceipt(receiptMount, payment);
  }
  return request === feeRequest;
}

function exportClassFeeSheetCsv() {
  const { grade, stream, academicYear, term } = selection;
  const header = ["Adm No.", "Student Name", "Grade", "Stream", "Academic Year", "Term", "Expected (KES)", "Paid (KES)", "Balance (KES)", "Status"].join(",");
  const rows = balanceRows.map((r) => {
    const status = (r.balance || 0) <= 0 ? "Cleared" : ((r.paid || 0) > 0 ? "Partial" : "Unpaid");
    return [
      `"${r.student.admissionNumber || ""}"`,
      `"${(r.student.fullName || "").replace(/"/g, '""')}"`,
      `"${grade}"`,
      `"${stream}"`,
      `"${academicYear}"`,
      `"${term}"`,
      r.expected || 0,
      r.paid || 0,
      r.balance || 0,
      `"${status}"`,
    ].join(",");
  });
  const csv = [header, ...rows].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `fee_balances_${grade}_${stream}_${term}_${academicYear}.csv`.replace(/\s+/g, "_");
  a.click();
  URL.revokeObjectURL(url);
  toast("Fee balance sheet exported.", "success");
}

function renderBalances(container, profile, paymentsMount, receiptMount) {
  container.innerHTML = "";
  const { grade, stream, academicYear, term } = selection;

  if (!balanceRows.length) {
    container.append(el("div", { class: "card" }, [
      el("div", { class: "empty-state", style: "padding:var(--sp-6);" }, [
        icon("group_off", "text-muted", "style: font-size:42px;"),
        el("h3", { style: "margin:8px 0 4px; color:var(--color-primary-900);" }, "No active students in this class"),
        el("p", { class: "text-muted text-sm", style: "display:inline-flex; align-items:center; gap:4px; flex-wrap:wrap; justify-content:center;" }, [
          "Check the active student roster or admit new learners under the ",
          internalLink("/students", { grade, stream, action: "admit" }, `Students Directory for ${grade}${stream ? " " + stream : ""}`),
          ".",
        ]),
      ])
    ]));
    return;
  }

  // 1. KPI Summary Calculations
  const totalStudents = balanceRows.length;
  const totalExpected = balanceRows.reduce((sum, r) => sum + (r.expected || 0), 0);
  const totalPaid = balanceRows.reduce((sum, r) => sum + (r.paid || 0), 0);
  const totalBalance = balanceRows.reduce((sum, r) => sum + (r.balance || 0), 0);
  const clearedCount = balanceRows.filter((r) => (r.balance || 0) <= 0).length;
  const pendingCount = balanceRows.filter((r) => (r.balance || 0) > 0).length;
  const collectionRate = totalExpected > 0 ? Math.round((totalPaid / totalExpected) * 100) : (totalStudents ? 100 : 0);

  // 2. Render KPI Summary Grid
  const kpiGrid = el("div", { class: "fees-kpi-grid" }, [
    // KPI 1: Total Expected
    el("div", { class: "fees-kpi-card" }, [
      el("div", { class: "fees-kpi-card__head" }, [
        el("span", { class: "fees-kpi-card__label" }, "Total Expected"),
        el("div", { class: "fees-kpi-card__icon fees-kpi-card__icon--primary" }, [icon("account_balance")]),
      ]),
      el("div", { class: "fees-kpi-card__value" }, formatKES(totalExpected)),
      el("div", { class: "fees-kpi-card__sub" }, `${totalStudents} students × standard fee rate`),
    ]),

    // KPI 2: Total Collected
    el("div", { class: "fees-kpi-card" }, [
      el("div", { class: "fees-kpi-card__head" }, [
        el("span", { class: "fees-kpi-card__label" }, "Total Collected"),
        el("div", { class: "fees-kpi-card__icon fees-kpi-card__icon--primary" }, [icon("payments")]),
      ]),
      el("div", { class: "fees-kpi-card__value fees-kpi-card__value--success" }, formatKES(totalPaid)),
      el("div", { class: "fees-kpi-card__sub" }, `Payments recorded in ${term}`),
    ]),

    // KPI 3: Outstanding Balance
    el("div", { class: "fees-kpi-card" }, [
      el("div", { class: "fees-kpi-card__head" }, [
        el("span", { class: "fees-kpi-card__label" }, "Outstanding Balance"),
        el("div", { class: "fees-kpi-card__icon fees-kpi-card__icon--accent" }, [icon("receipt_long")]),
      ]),
      el("div", {
        class: `fees-kpi-card__value ${totalBalance > 0 ? "fees-kpi-card__value--danger" : "fees-kpi-card__value--success"}`,
      }, formatKES(totalBalance)),
      el("div", { class: "fees-kpi-card__sub" }, `${pendingCount} student(s) with pending balances`),
    ]),

    // KPI 4: Collection Rate
    el("div", { class: "fees-kpi-card" }, [
      el("div", { class: "fees-kpi-card__head" }, [
        el("span", { class: "fees-kpi-card__label" }, "Collection Rate"),
        el("div", { class: "fees-kpi-card__icon fees-kpi-card__icon--primary" }, [icon("donut_large")]),
      ]),
      el("div", { class: "fees-kpi-card__value" }, `${collectionRate}%`),
      el("div", { class: "fees-kpi-card__sub" }, `${clearedCount} of ${totalStudents} students cleared`),
      el("div", { class: "fees-progress-track" }, [
        el("div", { class: "fees-progress-fill", style: `width:${Math.min(100, Math.max(0, collectionRate))}%;` }),
      ]),
    ]),
  ]);
  container.append(kpiGrid);

  // 3. Render Student Roster Card
  const rosterCard = el("div", { class: "card" });

  const rosterHeader = el("div", {
    style: "display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:var(--sp-4);",
  }, [
    el("div", {}, [
      el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
        icon("groups", "text-gold"),
        el("h3", { style: "margin:0; font-family:var(--font-display); color:var(--color-primary-900);" }, `${grade} ${stream}`),
        el("span", { class: "badge badge--neutral" }, `${term} ${academicYear}`),
      ]),
      el("p", { class: "text-muted text-sm", style: "margin:4px 0 0 0;" }, `${totalStudents} active student records in this class roster.`),
    ]),
    el("div", { style: "display:flex; gap:8px; align-items:center; flex-wrap:wrap;" }, [
      el("button", {
        type: "button",
        class: "btn btn--ghost btn--sm deep-link-btn",
        title: "Share direct link to this class fee roster",
        onClick: () => {
          const p = { grade, stream, academicYear, term };
          if (statusFilter !== "all") p.status = statusFilter;
          if (searchQuery) p.q = searchQuery;
          copyDeepLink("/fees", p, `${grade} ${stream} fee roster link`);
        },
      }, [icon("share", "text-xs"), "Share Balances"]),
      el("button", {
        type: "button",
        class: "btn btn--ghost btn--sm",
        onClick: () => exportClassFeeSheetCsv(),
      }, [icon("download"), "Export Sheet (CSV)"]),
    ]),
  ]);
  rosterCard.append(rosterHeader);

  // 4. Toolbar: Search + Status Filter Tabs
  const searchInput = el("input", {
    type: "text",
    placeholder: "Search by student name or admission no…",
    value: searchQuery,
  });
  attachSearchClear(searchInput, {
    onClear: () => {
      searchQuery = "";
      renderRosterRows(tbody);
    },
  });

  const filterTabsContainer = el("div", { class: "fees-status-filter" });
  const filterOptions = [
    { id: "all", label: `All (${totalStudents})` },
    { id: "pending", label: `With Balance (${pendingCount})` },
    { id: "cleared", label: `Cleared (${clearedCount})` },
  ];

  function updateStatusButtons() {
    filterTabsContainer.innerHTML = "";
    for (const opt of filterOptions) {
      const btn = el("button", {
        type: "button",
        class: `fees-status-btn ${statusFilter === opt.id ? "fees-status-btn--active" : ""}`,
        onClick: () => {
          statusFilter = opt.id;
          updateStatusButtons();
          renderRosterRows(tbody);
        },
      }, opt.label);
      filterTabsContainer.append(btn);
    }
  }
  updateStatusButtons();

  searchInput.addEventListener("input", (e) => {
    searchQuery = e.target.value.toLowerCase().trim();
    renderRosterRows(tbody);
  });

  const toolbar = el("div", { class: "fees-roster-toolbar" }, [
    el("div", { class: "fees-search-wrap" }, [
      icon("search"),
      searchInput,
    ]),
    filterTabsContainer,
  ]);
  rosterCard.append(toolbar);

  // 5. Roster Table
  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive" });
  const table = el("table", { class: "fees-table" }, [
    el("thead", {}, el("tr", {}, [
      el("th", { style: "width:115px;" }, "Adm No."),
      el("th", { style: "min-width:170px;" }, "Student Name"),
      el("th", { class: "col-num", style: "width:130px;" }, "Expected"),
      el("th", { class: "col-num", style: "width:130px;" }, "Paid"),
      el("th", { class: "col-num", style: "width:130px;" }, "Balance"),
      el("th", { class: "col-center", style: "width:105px;" }, "Status"),
      el("th", { class: "col-action-head", style: "width:155px;" }, "Action"),
    ])),
  ]);
  const tbody = el("tbody", {});

  function renderRosterRows(targetTbody) {
    targetTbody.innerHTML = "";
    const query = searchQuery;
    const filtered = balanceRows.filter((row) => {
      const matchSearch =
        !query ||
        (row.student.fullName || "").toLowerCase().includes(query) ||
        (row.student.admissionNumber || "").toLowerCase().includes(query);
      if (!matchSearch) return false;

      const bal = row.balance || 0;
      if (statusFilter === "pending") return bal > 0;
      if (statusFilter === "cleared") return bal <= 0;
      return true;
    });

    if (!filtered.length) {
      const resetBtn = el("button", {
        type: "button",
        class: "btn btn--ghost btn--xs",
        style: "margin-left:8px; display:inline-flex; align-items:center; gap:4px;",
        onClick: () => {
          searchQuery = "";
          statusFilter = "all";
          searchInput.value = "";
          searchInput.dispatchEvent(new Event("input", { bubbles: true }));
          updateStatusButtons();
          renderRosterRows(targetTbody);
        },
      }, [icon("restart_alt", "text-xs"), "Reset Filters"]);

      targetTbody.append(
        el("tr", {}, [
          el("td", { colspan: "7", style: "text-align:center; padding:var(--sp-5); color:var(--color-ink-soft);" }, [
            icon("search_off", "", "style: vertical-align:middle; margin-right:4px;"),
            "No students match the active search or filter criteria. ",
            resetBtn,
          ]),
        ])
      );
      return;
    }

    for (const row of filtered) {
      const { student, expected, paid, balance } = row;
      const isCleared = (balance || 0) <= 0;
      const isPartial = (paid || 0) > 0 && !isCleared;

      let statusPill;
      if (isCleared) {
        statusPill = el("span", { class: "badge badge--success", style: "display:inline-flex; align-items:center; gap:4px; font-weight:600;" }, [
          icon("check_circle", "text-xs"), "Cleared",
        ]);
      } else if (isPartial) {
        statusPill = el("span", { class: "badge badge--warning", style: "display:inline-flex; align-items:center; gap:4px; font-weight:600;" }, [
          icon("schedule", "text-xs"), "Partial",
        ]);
      } else {
        statusPill = el("span", { class: "badge badge--danger", style: "display:inline-flex; align-items:center; gap:4px; font-weight:600;" }, [
          icon("error_outline", "text-xs"), "Unpaid",
        ]);
      }

      const paidColor = (paid || 0) > 0 ? "var(--color-green)" : "var(--color-ink-soft)";
      const paidWeight = (paid || 0) > 0 ? "600" : "400";
      const balColor = isCleared ? "var(--color-green)" : "var(--color-red)";

      targetTbody.append(el("tr", {}, [
        el("td", { "data-label": "Adm No." }, [
          el("span", { style: "font-family:var(--font-mono, monospace); font-weight:600; color:var(--color-ink-soft); font-size:var(--fs-xs);" }, student.admissionNumber || "—"),
        ]),
        el("td", { "data-label": "Student Name" }, [
          el("strong", { style: "color:var(--color-primary-900); font-size:var(--fs-sm);" }, student.fullName),
        ]),
        el("td", { class: "col-num", "data-label": "Expected", style: "font-family:var(--font-mono, monospace); font-size:var(--fs-xs); color:var(--color-ink); font-weight:500;" }, formatKES(expected)),
        el("td", { class: "col-num", "data-label": "Paid", style: `font-family:var(--font-mono, monospace); font-size:var(--fs-xs); color:${paidColor}; font-weight:${paidWeight};` }, formatKES(paid)),
        el("td", { class: "col-num", "data-label": "Balance" }, [
          el("strong", {
            style: `font-family:var(--font-mono, monospace); font-size:var(--fs-xs); color:${balColor};`,
          }, formatKES(balance)),
        ]),
        el("td", { class: "col-center", "data-label": "Status" }, statusPill),
        el("td", { class: "col-action", "data-label": "Action" }, [
          el("button", {
            type: "button",
            class: `btn ${isCleared ? "btn--ghost" : "btn--primary"} btn--xs fees-pay-btn`,
            title: isCleared ? `Record additional payment for ${student.fullName}` : `Record payment for ${student.fullName}`,
            onClick: () => openPaymentModal(profile, row, container, paymentsMount, receiptMount),
          }, [icon(isCleared ? "receipt_long" : "payments", "text-xs"), isCleared ? "Add Payment" : "Record Payment"]),
        ]),
      ]));
    }
  }

  renderRosterRows(tbody);
  table.append(tbody);
  tableWrap.append(table);
  rosterCard.append(tableWrap);
  container.append(rosterCard);
}

function openPaymentModal(profile, rowData, balancesContainer, paymentsMount, receiptMount) {
  const { student, balance, expected } = rowData;
  const { grade, stream, academicYear, term } = selection;

  const body = el("form", {});

  // Context card with balance indicator
  const contextCard = el("div", {
    class: "modal-student-context",
    style: "display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;",
  }, [
    el("div", {}, [
      el("strong", { style: "color:var(--color-primary-900); font-size:var(--fs-sm); display:block;" }, student.fullName),
      el("span", { class: "text-muted text-xs" }, `Adm No: ${student.admissionNumber || "—"} · ${grade} ${stream} · ${term} ${academicYear}`),
    ]),
    el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
      el("div", { style: "text-align:right;" }, [
        el("span", { class: "text-muted text-xs", style: "display:block;" }, "Outstanding Balance"),
        el("span", {
          class: `badge badge--${(balance || 0) > 0 ? "danger" : "success"}`,
          style: "font-weight:700; font-size:var(--fs-md); font-variant-numeric:tabular-nums;",
        }, formatKES(balance)),
      ]),
      el("button", {
        type: "button",
        class: "btn btn--ghost btn--xs deep-link-btn",
        title: "Copy link to this learner's fee ledger",
        onClick: () => {
          copyDeepLink("/fees", {
            grade,
            stream,
            academicYear,
            term,
            studentId: student.id,
          }, `Fee link for ${student.fullName}`);
        },
      }, [icon("share", "text-xs"), "Share Link"]),
    ]),
  ]);

  const amountInput = el("input", {
    type: "text",
    placeholder: "e.g. 5,000",
    required: "true",
    autocomplete: "off",
  });
  attachCurrencyInput(amountInput, { prefix: "KES " });

  const methodSelect = el("select", {}, PAYMENT_METHODS.map((m) => el("option", { value: m }, m)));
  const referenceInput = el("input", { type: "text", placeholder: "e.g. QKH782GH19 / Receipt ref" });

  let paymentDate = new Date().toISOString().slice(0, 10);
  const datePickerWrap = datePickerInput(
    { value: paymentDate },
    {
      onChange: (selectedDates, dateStr) => {
        paymentDate = dateStr;
      },
    }
  );

  // Quick fill remaining balance chip
  const quickFillRow = el("div", { style: "margin-bottom:8px; display:flex; gap:6px; flex-wrap:wrap;" });
  if ((balance || 0) > 0) {
    const fillBtn = el("button", {
      type: "button",
      class: "btn btn--ghost btn--xs",
      style: "font-size:11px; padding:2px 8px;",
      onClick: () => {
        amountInput.value = balance;
        amountInput.dispatchEvent(new Event("input", { bubbles: true }));
        amountInput.dispatchEvent(new Event("blur", { bubbles: true }));
      },
    }, [icon("paid", "text-xs"), `Fill Remaining: ${formatKES(balance)}`]);
    quickFillRow.append(fillBtn);
  }

  body.append(
    contextCard,
    el("div", { class: "field" }, [
      el("label", {}, "Amount to Pay (KES)"),
      quickFillRow,
      amountInput,
    ]),
    el("div", { class: "field" }, [el("label", {}, "Payment Channel"), methodSelect]),
    el("div", { class: "field" }, [el("label", {}, "Reference Code (Optional)"), referenceInput]),
    el("div", { class: "field" }, [el("label", {}, "Transaction Date"), datePickerWrap]),
    el("button", { type: "submit", class: "btn btn--primary btn--block", style: "margin-top:var(--sp-3);" }, [
      icon("payments"),
      "Record & Issue Receipt",
    ])
  );

  const paymentModalTitle = `Record Payment: ${student.fullName}`;
  const close = openModal({ title: "Record payment", body, symbol: "payments", extraClass: "modal--columns" });
  trackForm(body, { name: paymentModalTitle });

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Recording…");
    let paymentId;
    try {
      paymentId = await recordPayment(profile.uid, {
        studentId: student.id,
        studentName: student.fullName,
        grade,
        stream,
        academicYear,
        term,
        amount: (amountInput.dataset.rawValue || amountInput.value).replace(/[^0-9.]/g, ""),
        method: methodSelect.value,
        reference: referenceInput.value.trim(),
        date: paymentDate,
      });
    } catch (err) {
      toast(err.message || "Could not record payment.", "error");
      restore();
      return;
    }

    toast("Payment recorded successfully.", "success");
    close();

    try {
      await loadBalances(profile, balancesContainer, paymentsMount, receiptMount, { paymentId });
    } catch (refreshErr) {
      console.warn("Post-payment view refresh skipped:", refreshErr);
    }
  });
}

function renderPaymentMethodBadge(method) {
  const m = (method || "").toLowerCase();
  let mod = "cash";
  let iconName = "payments";
  if (m.includes("mpesa") || m.includes("m-pesa")) {
    mod = "mpesa";
    iconName = "phone_android";
  } else if (m.includes("bank") || m.includes("transfer")) {
    mod = "bank";
    iconName = "account_balance";
  } else if (m.includes("cheque")) {
    mod = "cheque";
    iconName = "receipt";
  }
  return el("span", { class: `payment-method-chip payment-method-chip--${mod}` }, [
    icon(iconName, "text-xs"),
    method || "Cash",
  ]);
}

// -------------------------------------------------------- Payment History --

function renderPaymentsHistory(container, profile, receiptMount, payments) {
  container.innerHTML = "";
  if (!canReadReceipts(profile.role)) return;
  const { grade, stream, academicYear, term } = selection;
  if (!payments.length) return;

  const card = el("div", { class: "card" });
  const headerRow = el("div", {
    style: "display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:var(--sp-4);",
  }, [
    el("div", {}, [
      el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
        icon("receipt_long", "text-gold"),
        el("h3", { style: "margin:0; font-family:var(--font-display); color:var(--color-primary-900);" }, "Recent Class Receipts"),
        el("span", { class: "badge badge--neutral", style: "font-size:11px;" }, `${payments.length} Payments`),
      ]),
      el("p", { class: "text-muted text-sm", style: "margin:4px 0 0 0;" }, `Audited payment transactions recorded for ${grade} ${stream} in ${term} ${academicYear}.`),
    ]),
  ]);

  const bulkBtn = el("button", {
    type: "button",
    class: "btn btn--ghost btn--sm",
    title: "Download all payment receipts for this class as a ZIP archive",
  }, [icon("folder_zip"), `Download All Receipts (ZIP)`]);
  bulkBtn.addEventListener("click", () => handleBulkReceiptDownload(bulkBtn, payments));
  headerRow.append(bulkBtn);
  card.append(headerRow);

  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive" });
  const table = el("table", { class: "fees-table" }, [
    el("thead", {}, el("tr", {}, [
      el("th", { style: "width:130px;" }, "Date"),
      el("th", { style: "min-width:160px;" }, "Student"),
      el("th", { class: "col-num", style: "width:130px;" }, "Amount"),
      el("th", { style: "width:130px;" }, "Channel"),
      el("th", { style: "width:140px;" }, "Reference"),
      el("th", { class: "col-action-head", style: "width:120px;" }, "Action"),
    ])),
  ]);
  const tbody = el("tbody", {});
  for (const p of payments.slice(0, 30)) {
    tbody.append(el("tr", {}, [
      el("td", { "data-label": "Date", style: "font-size:var(--fs-xs); color:var(--color-ink-soft);" }, [
        el("span", { style: "display:inline-flex; align-items:center; gap:4px;" }, [
          icon("calendar_today", "text-xs"),
          formatDate(p.date),
        ]),
      ]),
      el("td", { "data-label": "Student" }, [
        el("strong", { style: "color:var(--color-primary-900);" }, p.studentName || "N/A"),
      ]),
      el("td", { class: "col-num", "data-label": "Amount" }, [
        el("strong", { style: "color:var(--color-primary-900); font-family:var(--font-mono, monospace); font-size:var(--fs-xs);" }, formatKES(p.amount)),
      ]),
      el("td", { "data-label": "Channel" }, renderPaymentMethodBadge(p.method)),
      el("td", { "data-label": "Reference" }, [
        p.reference
          ? makeCopyable(el("span", { style: "font-family:var(--font-mono, monospace); font-size:var(--fs-xs); background:var(--color-cream-dim); padding:2px 6px; border-radius:var(--radius-sm);" }, p.reference), p.reference, { title: "Click to copy reference" })
          : el("span", { class: "text-muted text-xs" }, "—"),
      ]),
      el("td", { class: "col-action", "data-label": "Action" }, [
        el("button", {
          type: "button",
          class: "btn btn--ghost btn--xs fees-pay-btn",
          title: "View printable receipt",
          onClick: () => renderReceipt(receiptMount, p),
        }, [icon("receipt_long", "text-xs"), "Receipt"]),
      ]),
    ]));
  }
  table.append(tbody);
  tableWrap.append(table);
  card.append(tableWrap);
  container.append(card);
}

// -------------------------------------------------------------- Receipt --

async function handleBulkReceiptDownload(button, payments) {
  if (!payments.length) return;
  const original = button.textContent;
  button.disabled = true;
  const offscreen = el("div", { style: "position:fixed; left:-10000px; top:0; width:420px;" });
  document.body.appendChild(offscreen);
  try {
    const { grade, stream, academicYear, term } = selection;
    const items = payments.map((p) => ({
      filename: `receipt_${(p.studentName || "student").replace(/\s+/g, "_")}_${p.date}_${p.id.slice(0, 6)}.pdf`,
      build: () => {
        offscreen.innerHTML = "";
        const card = buildReceiptCard(p);
        offscreen.appendChild(card);
        return card;
      },
    }));
    await downloadPdfsAsZip(
      items,
      `Receipts_${grade}_${stream}_${term}_${academicYear}.zip`,
      { onProgress: (done, total) => { button.textContent = `Preparing ${done}/${total}…`; } }
    );
    toast(`Downloaded ${payments.length} receipt(s).`, "success");
  } catch (err) {
    toast(err.message || "Could not generate the ZIP.", "error");
  } finally {
    offscreen.remove();
    button.disabled = false;
    button.textContent = original;
  }
}

function buildReceiptCard(payment) {
  const card = el("div", { class: "receipt" });
  const schoolSettings = settings || {};

  const logoNode = schoolSettings.logoUrl
    ? el("img", { class: "receipt__logo", crossorigin: "anonymous", src: schoolSettings.logoUrl, alt: "School Crest" })
    : el("div", {
        class: "receipt__logo",
        style: "display:flex; align-items:center; justify-content:center; background:var(--color-primary-100); color:var(--color-primary-700); font-weight:700; border-radius:50%; width:44px; height:44px;",
      }, [icon("school", "text-lg")]);

  card.append(
    el("div", { class: "receipt__header" }, [
      logoNode,
      el("div", {}, [
        el("h3", { class: "receipt__school-name" }, schoolSettings.schoolName || "Institution Name"),
        schoolSettings.motto ? el("p", { style: "margin:0 0 2px 0; font-size:10px; font-style:italic; color:var(--color-gold);" }, `“${schoolSettings.motto}”`) : null,
        el("p", { class: "receipt__address" }, schoolSettings.address || ""),
      ]),
    ]),
    el("div", { class: "receipt__banner" }, "OFFICIAL FEE PAYMENT RECEIPT"),
    el("div", { class: "receipt__row" }, [el("span", {}, "Receipt No."), el("b", { style: "font-family:var(--font-mono, monospace);" }, (payment.id || "").slice(0, 10).toUpperCase() || "N/A")]),
    el("div", { class: "receipt__row" }, [el("span", {}, "Date"), el("b", {}, formatDate(payment.date))]),
    el("div", { class: "receipt__row" }, [el("span", {}, "Learner Name"), el("b", {}, payment.studentName || "N/A")]),
    el("div", { class: "receipt__row" }, [el("span", {}, "Class & Stream"), el("b", {}, `${payment.grade || ""} ${payment.stream || ""}`.trim() || "N/A")]),
    el("div", { class: "receipt__row" }, [el("span", {}, "Term & Year"), el("b", {}, `${payment.term || ""} ${payment.academicYear || ""}`.trim() || "N/A")]),
    el("div", { class: "receipt__row" }, [el("span", {}, "Payment Method"), el("b", {}, payment.method || "N/A")]),
    ...(payment.reference ? [el("div", { class: "receipt__row" }, [el("span", {}, "Ref / Transaction ID"), el("b", { style: "font-family:var(--font-mono, monospace);" }, payment.reference)])] : []),
    el("div", { class: "receipt__amount" }, formatKES(payment.amount)),
    el("div", { class: "receipt__footer" }, "Thank you for supporting quality CBC education. Keep this receipt for institutional records.")
  );
  return card;
}

function showReceiptModal(payment) {
  const card = buildReceiptCard(payment);
  const actions = el("div", {
    class: "no-print",
    style: "display:flex; gap:10px; justify-content:flex-end; width:100%; margin-top:16px; border-top:1px solid var(--color-line); padding-top:12px;",
  }, [
    el("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => window.print() }, [icon("print"), "Print Receipt"]),
    el("button", { type: "button", class: "btn btn--primary btn--sm", onClick: (e) => handleDownload(e.currentTarget, card, payment) }, [icon("download"), "Download PDF"]),
  ]);

  const body = el("div", { style: "display:flex; flex-direction:column; align-items:center; width:100%;" }, [
    card,
    actions,
  ]);

  const dismiss = () => close({ immediate: true });
  const close = openModal({
    title: `Payment Receipt: ${payment.studentName || "Learner"}`,
    body,
    maxWidth: "480px",
    onClose: () => {
      window.removeEventListener("hashchange", dismiss);
      window.removeEventListener("shell-closed", dismiss);
    },
  });
  window.addEventListener("hashchange", dismiss);
  window.addEventListener("shell-closed", dismiss);
}

function renderReceipt(container, payment) {
  container.innerHTML = "";
  const card = buildReceiptCard(payment);

  const actions = el("div", { class: "no-print", style: "display:flex; gap:8px; justify-content:center; margin-top:12px;" }, [
    el("button", { class: "btn btn--ghost btn--sm", onClick: () => window.print() }, [icon("print"), "Print"]),
    el("button", { class: "btn btn--primary btn--sm", onClick: (e) => handleDownload(e.currentTarget, card, payment) }, [icon("download"), "Download PDF"]),
  ]);

  container.append(card, actions);
  showReceiptModal(payment);
}

async function handleDownload(btn, node, payment) {
  const button = btn?.closest?.("button") || btn;
  if (!button) return;
  const restore = busyButton(button, "Preparing…");
  await new Promise((resolve) => setTimeout(resolve, 30));
  try {
    await downloadElementAsPdf(node, `receipt_${(payment.studentName || "student").replace(/\s+/g, "_")}_${payment.date}.pdf`);
  } catch (error) {
    console.error("Fee receipt PDF generation failed:", error);
    const message = error?.code === "pdf-build-changed"
      ? "Eeskia has been updated. Reload to download the PDF, or use Print to save the receipt."
      : "Couldn’t download the receipt PDF. Try again, or use Print to save a copy.";
    toast(message, "error");
  } finally {
    restore();
  }
}

export function init({ profile, params = {}, content } = {}) {
  prewarmPdfLibs();
  if (!params.receiptId || !canReadReceipts(profile?.role)) return;
  const receiptHash = location.hash;
  const isCurrent = () => content?.isConnected && location.hash === receiptHash;
  getPayment(params.receiptId).then(payment => {
    if (!isCurrent()) return;
    if (payment) showReceiptModal(payment);
    else toast("This receipt is unavailable.", "info");
  }).catch(() => {
    if (isCurrent()) toast("Couldn’t open the receipt. Try again.", "error");
  });
}
