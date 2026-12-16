// Platform-level Schools registry - super_admin only.
// Create new schools (each gets its own admin login), see every school on
// the platform, and suspend/reactivate one. Suspend is a hard lock,
// enforced the same way an expired subscription is - see
// firestore.rules' isSubscriptionActive() (server-side, the real
// boundary) and subscription.service.js's getSubscriptionState() (client
// mirror, used by router.js's lock gate and views/subscription-locked.js).
// An already-open session for a school that gets suspended is kicked to
// the lock screen within moments via auth.service.js's live listener on
// the school doc, not just on that tab's next sign-in.
import { listSchools, createSchool, setSchoolStatus, saveSchoolArrears } from "../js/services/school.service.js";
import { openAccountRecoveryModal } from "../js/services/recovery.service.js";
import { issueSubscriptionToken, listSubscriptionTokens, revokeSubscription, getSubscriptionState, SUBSCRIPTION_PLANS, SUBSCRIPTION_DURATIONS, REVOKE_REASONS } from "../js/services/subscription.service.js";
import { getTrialState, assignTrial, extendTrial, endTrial, getTrialConfig, updateTrialConfig } from "../js/services/trial.service.js";
import { confirmAction, openModal } from "../js/components/modal.js";
import { platformIntro } from "../js/components/platform-admin.js";
import { openRecordModal, recordEmpty, recordField } from "../js/components/records-workspace.js";
import { datePickerInput } from "../js/components/datepicker.js";
import { el, icon, toast, formatDate, formatDateTime, busyButton } from "../js/utils.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from "../js/firebase-config.js";

export async function render({ profile }) {
  const schools = await listSchools();
  const wrap = el("div", { class: "platform-admin" });
  wrap.append(platformIntro("Manage school access, subscriptions, and administrator accounts.", [
    el("button", { type: "button", class: "btn btn--outline", id: "trial-settings-btn" }, [icon("settings"), "Trial settings"]),
    el("button", { type: "button", class: "btn btn--primary", id: "new-school-btn" }, [icon("add_business"), "New school"]),
  ]));
  if (!schools.length) {
    wrap.append(el("div", { class: "card empty-state" }, [icon("corporate_fare", "empty-state__icon"), el("h3", {}, "No schools yet"), el("p", {}, "Create the first one to get started.")]));
    return wrap;
  }

  const accessBySchool = new Map(schools.map(school => [school.id, getSubscriptionState(school)]));
  const accessStates = [...accessBySchool.values()];
  const suspendedCount = accessStates.filter(state => state.suspended).length;
  const subbedCount = accessStates.filter(state => state.active && !state.trial).length;
  const trialCount = accessStates.filter(state => state.active && state.trial).length;

  wrap.append(el("div", { class: "platform-admin__metrics", role: "group", "aria-label": "School access overview" }, [
    schoolMetric("Total schools", schools.length, "corporate_fare", "total"),
    schoolMetric("Active subscriptions", subbedCount, "verified", "paid"),
    schoolMetric("On trial", trialCount, "stars", "trial"),
    schoolMetric("Suspended", suspendedCount, "block", "suspended"),
  ]));

  const pendingTransfers = schools.filter(s => s.pendingTransfer);
  if (pendingTransfers.length > 0) {
    const transfers = el("section", { class: "platform-admin__surface", "aria-labelledby": "platform-transfers-heading" },
      el("div", { class: "platform-admin__section-head" }, el("h2", { id: "platform-transfers-heading" }, "Pending admin transfers")));
    const ptWrap = el("div", { class: "table-wrap table-wrap--responsive platform-admin__table" });
    const ptTable = el("table", {}, [
      el("thead", {}, el("tr", {}, [
        el("th", {}, "School"), el("th", {}, "Requested By"), el("th", {}, "New Admin"), el("th", {}, "Status"), el("th", { style: "text-align: right;" }, "Actions")
      ]))
    ]);
    const ptBody = el("tbody");
    for (const s of pendingTransfers) {
      const pt = s.pendingTransfer;
      const reqTime = (pt.requestedAt?.toDate?.() || new Date(pt.requestedAt)).getTime();
      const coolOffEnd = reqTime + (24 * 60 * 60 * 1000);
      const now = Date.now();
      const isReady = now >= coolOffEnd;
      const approved = ["approved", "invited"].includes(pt.status);
      
      let timeText = "";
      if (pt.status === "invited") {
        timeText = el("span", { class: "badge badge--warning" }, "Awaiting recipient sign-in");
      } else if (approved) {
        timeText = el("span", { class: "badge badge--warning" }, "Approved · delivery pending");
      } else if (isReady) {
        timeText = el("span", { class: "badge badge--success" }, "Ready for Approval");
      } else {
        const remainingHours = Math.floor((coolOffEnd - now) / (1000 * 60 * 60));
        timeText = el("span", { class: "badge badge--warning" }, `${remainingHours}h remaining`);
      }

      ptBody.append(
        el("tr", {}, [
          el("td", { "data-label": "School" }, [
            el("div", { style: "display: flex; align-items: center; gap: 12px;" }, [
              el("div", { style: "width: 40px; height: 40px; border-radius: 8px; background: rgba(220, 38, 38, 0.1); color: var(--color-red); display: flex; align-items: center; justify-content: center; font-weight: 600; font-size: 16px; flex-shrink: 0;" }, icon("swap_horiz")),
              el("div", {}, [
                el("strong", { style: "display: block; color: var(--color-ink); margin-bottom: 2px;" }, s.schoolName || "(unnamed)"),
              ])
            ])
          ]),
          el("td", { "data-label": "Requested By" }, "Current Admin"),
          el("td", { "data-label": "New Admin" }, [
            el("div", { style: "display: flex; align-items: center; gap: 6px;" }, [icon("person", "text-muted", { style: "font-size: 16px;" }), pt.newAdmin?.fullName]),
            el("div", { class: "text-sm text-muted", style: "display: flex; align-items: center; gap: 6px; margin-top: 2px;" }, [icon("mail", "text-muted", { style: "font-size: 16px;" }), pt.newAdmin?.email])
          ]),
          el("td", { "data-label": "Status" }, timeText),
          el("td", { class: "row-actions", "data-label": "Actions" }, [
            el("div", { style: "display: flex; gap: 8px; justify-content: flex-end;" }, [
              el("button", {
                class: "btn btn--sm btn--primary",
                disabled: !isReady,
                title: !isReady ? "Wait for 24h cooling-off period" : approved ? "Resend invitation" : "Approve and send invitation",
                onClick: async (e) => {
                  const button = e.currentTarget;
                  if (!await confirmAction({
                    title: approved ? "Resend invitation?" : "Approve ownership transfer?",
                    message: approved ? `Resend the invitation to ${pt.newAdmin.email}?`
                      : `Send the ownership invitation for ${s.schoolName}? The current admin keeps access until the recipient signs in.`,
                    label: approved ? "Resend" : "Approve and send",
                  })) return;
                  const restore = busyButton(button, "Sending…");
                  try {
                    const { approveSchoolOwnershipTransfer } = await import("../js/services/school.service.js");
                    await approveSchoolOwnershipTransfer(s.id, pt.invitationId);
                    toast("Invitation sent. Waiting for the recipient to sign in.", "success");
                  } catch (err) {
                    toast(err.message || "Failed to send the invitation.", "error");
                  } finally {
                    restore();
                    const { renderRoute } = await import("../js/router.js");
                    renderRoute();
                  }
                }
              }, [icon(approved ? "forward_to_inbox" : "check"), approved ? "Resend" : "Approve & send"]),
              el("button", {
                class: "btn btn--sm btn--danger",
                title: "Reject Transfer",
                onClick: async (e) => {
                  const button = e.currentTarget;
                  if (!await confirmAction({ title: "Reject transfer?", message: `Reject this transfer request for ${s.schoolName}?`, label: "Reject transfer", danger: true })) return;
                  const restore = busyButton(button, "");
                  try {
                    const { rejectSchoolOwnershipTransfer } = await import("../js/services/school.service.js");
                    await rejectSchoolOwnershipTransfer(profile.uid, s.id, pt.invitationId);
                    toast("Transfer rejected.", "success");
                    const { renderRoute } = await import("../js/router.js");
                    renderRoute();
                  } catch (err) {
                    toast(err.message || "Failed to reject transfer.", "error");
                    restore();
                  }
                }
              }, [icon("close")])
            ])
          ])
        ])
      );
    }
    ptTable.append(ptBody);
    ptWrap.append(ptTable);
    transfers.append(ptWrap);
    wrap.append(transfers);
  }

  const directory = el("section", { class: "platform-admin__surface", "aria-labelledby": "platform-directory-heading" },
    el("div", { class: "platform-admin__section-head" }, el("h2", { id: "platform-directory-heading" }, "School directory")));
  const search = el("input", { type: "search", id: "platform-school-search", placeholder: "Name, code, or contact" });
  const filter = el("select", { id: "platform-school-filter" }, [
    ["all", "All schools"], ["paid", "Active subscriptions"], ["trial", "Active trials"],
    ["locked", "Locked"], ["suspended", "Suspended"],
  ].map(([value, label]) => el("option", { value }, label)));
  const searchField = recordField("Search schools", search);
  searchField.classList.add("platform-admin__search");
  const result = el("p", { class: "platform-admin__result", role: "status" });
  const empty = recordEmpty("search_off", "No matching schools", "Change the search or access filter.");
  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive platform-admin__table" });
  const table = el("table", {}, [
    el("thead", {}, el("tr", {}, [
      el("th", {}, "School"), el("th", {}, "Contact"), el("th", {}, "Account"), el("th", {}, "Billing"), el("th", {}, "Trial"), el("th", {}, "Created"), el("th", { style: "text-align: right;" }, "Actions"),
    ])),
  ]);
  const tbody = el("tbody");
  const rows = schools.map(s => {
    const ts = getTrialState(s);
    const access = accessBySchool.get(s.id);
    const name = s.schoolName || s.name || "Unnamed school";
    const keywords = [name, s.slug, s.address, s.email, s.adminEmail, s.phone].filter(Boolean).join(" ").toLowerCase();
    const category = access.suspended ? "suspended" : !access.active ? "locked" : access.trial ? "trial" : "paid";
    const element = el("tr", {}, [
        el("td", { "data-label": "School" }, [
          el("div", { class: "platform-admin__identity" }, [
            el("span", { class: "platform-admin__initial", "aria-hidden": "true" }, name.charAt(0).toUpperCase()),
            el("div", {}, [
              el("strong", {}, name),
              s.address ? el("div", { class: "text-xs text-muted" }, s.address) : null,
              s.slug ? el("div", { class: "text-xs text-muted" }, s.slug) : null,
            ])
          ])
        ]),
        el("td", { "data-label": "Contact" }, el("div", { class: "platform-admin__contact" }, [
          s.email ? el("div", {}, [icon("mail", { "aria-hidden": "true" }), s.email]) : null,
          s.adminEmail && s.adminEmail !== s.email ? el("div", {}, [icon("badge", { "aria-label": "Administrator" }), s.adminEmail]) : null,
          s.phone ? el("div", {}, [icon("phone", { "aria-hidden": "true" }), s.phone]) : null,
          !s.email && !s.adminEmail && !s.phone ? el("span", { class: "text-muted" }, "No contact details") : null,
        ])),
        el("td", { "data-label": "Account" }, el("span", { class: `badge badge--${access.active ? "success" : "danger"}` },
          access.suspended ? "Suspended" : access.active ? "Active" : "Locked")),
        el("td", { "data-label": "Billing" }, subscriptionBadge(s, access)),
        el("td", { "data-label": "Trial" }, trialBadge(s, ts)),
        el("td", { "data-label": "Created" }, s.createdAt ? formatDate(s.createdAt) : "N/A"),
        el("td", { class: "row-actions", "data-label": "Actions" }, el("button", {
          type: "button", class: "btn btn--sm btn--outline", "aria-label": `Manage ${name}`, "aria-haspopup": "dialog",
          onClick: event => openSchoolActions(profile, s, ts, event.currentTarget),
        }, ["Manage", icon("more_horiz", { "aria-hidden": "true" })])),
    ]);
    return { keywords, category, element };
  });
  table.append(tbody);
  tableWrap.append(table);
  directory.append(el("div", { class: "platform-admin__filters" }, [searchField, recordField("Access", filter)]), result, tableWrap, empty);
  wrap.append(directory);

  function updateDirectory() {
    const query = search.value.trim().toLowerCase();
    const matches = rows.filter(row => row.keywords.includes(query) && (filter.value === "all" || row.category === filter.value));
    result.textContent = `${matches.length} of ${schools.length} ${schools.length === 1 ? "school" : "schools"}`;
    tbody.replaceChildren(...matches.map(row => row.element));
    tableWrap.hidden = matches.length === 0;
    empty.hidden = matches.length > 0;
  }
  search.addEventListener("input", updateDirectory);
  filter.addEventListener("change", updateDirectory);
  updateDirectory();

  return wrap;
}

function schoolMetric(label, value, symbol, tone) {
  return el("div", { class: `platform-admin__metric platform-admin__metric--${tone}` }, [
    el("span", { class: "platform-admin__metric-icon", "aria-hidden": "true" }, icon(symbol)),
    el("dl", {}, [el("dt", {}, label), el("dd", {}, value)]),
  ]);
}

function openSchoolActions(profile, school, trial, trigger) {
  function action(label, symbol, run, danger = false) {
    return el("button", { type: "button", class: `btn ${danger ? "btn--danger" : "btn--ghost"}`, onClick: () => {
      close();
      run();
    } }, [icon(symbol, { "aria-hidden": "true" }), label]);
  }
  const suspended = school.status === "suspended";
  const body = el("div", { class: "platform-admin__manage-list" }, [
    el("section", { class: "platform-admin__manage-group" }, [
      el("h4", {}, "Billing and trials"),
      action("Issue subscription token", "key", () => openIssueTokenModal(school)),
      action("View token history", "history", () => openTokenHistoryModal(school)),
      action("Manage arrears", "receipt_long", () => openArrearsModal(school)),
      school.subscriptionStatus === "active" ? action("Revoke subscription", "money_off", () => openRevokeModal(school), true) : null,
      !trial.onTrial && school.subscriptionStatus !== "active" ? action("Assign trial", "stars", () => openAssignTrialModal(school)) : null,
      trial.onTrial && trial.canExtend ? action("Extend trial", "more_time", () => openExtendTrialModal(school, trial)) : null,
      trial.onTrial ? action("End trial", "timer_off", () => openEndTrialModal(school), true) : null,
    ]),
    el("section", { class: "platform-admin__manage-group" }, [
      el("h4", {}, "Account access"),
      action("Open support snapshot", "manage_search", async () => {
        const { navigateWithParams } = await import("../js/router.js");
        navigateWithParams("/platform-tickets", { lookup: school.id });
      }),
      action("Recover administrator account", "shield", () => openAccountRecoveryModal(school.id, null, profile)),
      action(suspended ? "Reactivate school" : "Suspend school", suspended ? "play_circle" : "pause_circle", () => toggleStatus(profile, school, trigger), !suspended),
    ]),
  ]);
  const close = openRecordModal(school.schoolName || school.name || "Manage school", body);
}

// Renders a school's subscription state as a badge + "N days left"/"expired
// N days ago"/"revoked" caption. Pure display - getSubscriptionState() is
// the single shared definition of "active" (also used by
// school-settings.js's activation panel and the router's lock gate).
function subscriptionBadge(school, access) {
  // Keep the billing term visible even on an account that is operationally suspended.
  const { active, daysRemaining, revoked, revokeReason, trial } = access.suspended
    ? getSubscriptionState({ ...school, status: "active" }) : access;
  const wrapEl = el("div", {});
  if (revoked) {
    wrapEl.append(
      el("span", { class: "badge badge--danger" }, "Revoked"),
      el("div", { class: "text-sm text-muted" }, REVOKE_REASONS.find((r) => r.value === revokeReason)?.label || "Unspecified reason")
    );
    return wrapEl;
  }
  if (trial) {
    wrapEl.append(el("span", { class: `badge badge--${active ? "gold" : "danger"}` }, active ? "Trial" : "Trial expired"));
    return wrapEl;
  }
  if (!["active", "expired"].includes(school.subscriptionStatus)) {
    wrapEl.append(el("span", { class: "badge badge--muted" }, "Not activated"));
    return wrapEl;
  }
  if (!school.subscriptionExpiresAt && school.subscriptionStatus === "active") {
    wrapEl.append(el("span", { class: "badge badge--danger" }, "Missing expiry"));
    return wrapEl;
  }
  if (active) {
    wrapEl.append(
      el("span", { class: `badge badge--${daysRemaining <= 7 ? "gold" : "success"}` }, `${SUBSCRIPTION_PLANS.find((p) => p.value === school.subscriptionPlan)?.label || school.subscriptionPlan || "Active"}`),
      el("div", { class: "text-sm text-muted" }, `${daysRemaining} day${daysRemaining === 1 ? "" : "s"} left`)
    );
  } else {
    wrapEl.append(
      el("span", { class: "badge badge--danger" }, "Expired"),
      el("div", { class: "text-sm text-muted" }, school.subscriptionExpiresAt ? `Lapsed ${formatDate(school.subscriptionExpiresAt)}` : "")
    );
  }
  return wrapEl;
}

export function init({ profile }) {
  document.getElementById("new-school-btn")?.addEventListener("click", () => openNewSchoolModal(profile));
  document.getElementById("trial-settings-btn")?.addEventListener("click", () => openTrialSettingsModal());
}

function trialBadge(school, ts) {
  const wrapEl = el("div", {});
  if (ts.converted) {
    wrapEl.append(el("span", { class: "badge badge--success" }, "Converted"));
    return wrapEl;
  }
  if (!ts.hadTrial) {
    wrapEl.append(el("span", { class: "badge badge--muted" }, "\u2014"));
    return wrapEl;
  }
  if (ts.trialExpired) {
    wrapEl.append(
      el("span", { class: "badge badge--danger" }, "Trial Expired"),
      el("div", { class: "text-sm text-muted" }, "Locked")
    );
    return wrapEl;
  }
  if (ts.onTrial) {
    wrapEl.append(
      el("span", { class: "badge badge--gold" }, school.status === "suspended" ? "Trial · access suspended" : "Active Trial"),
      el("div", { class: "text-sm text-muted" }, `${ts.daysRemaining}d left (Ext: ${ts.extensionCount}/${ts.maxExtensions})`)
    );
    return wrapEl;
  }
  wrapEl.append(el("span", { class: "badge badge--muted" }, "Ended"));
  return wrapEl;
}

async function openTrialSettingsModal() {
  const config = await getTrialConfig().catch(() => ({ 
    defaultTrialDays: 30, maxExtensions: 2, extensionDays: 7, 
    gracePeriodDays: 3, autoTrialOnCreate: true, enableTrialBanner: true 
  }));
  
  const form = el("form", {}, [
    el("h4", { style: "margin:4px 0 12px;" }, "Platform Trial Settings"),
    field("ts-default-days", "Default Trial Days", "number"),
    field("ts-max-ext", "Max Extensions", "number"),
    field("ts-ext-days", "Days per Extension", "number"),
    field("ts-grace", "Grace Period (Days)", "number"),
    el("div", { class: "field" }, [
      el("label", {}, [
        el("input", { type: "checkbox", id: "ts-auto", checked: config.autoTrialOnCreate }),
        " Auto-start trial on school creation"
      ])
    ]),
    el("div", { class: "field" }, [
      el("label", {}, [
        el("input", { type: "checkbox", id: "ts-banner", checked: config.enableTrialBanner }),
        " Show trial banner to schools"
      ])
    ]),
    el("button", { type: "submit", class: "btn btn--primary", style: "margin-top:8px;" }, [icon("save"), "Save settings"]),
  ]);

  const close = openModal("Trial Settings", form);
  
  document.getElementById("ts-default-days").value = config.defaultTrialDays;
  document.getElementById("ts-max-ext").value = config.maxExtensions;
  document.getElementById("ts-ext-days").value = config.extensionDays;
  document.getElementById("ts-grace").value = config.gracePeriodDays;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Saving…");
    try {
      await updateTrialConfig({
        defaultTrialDays: parseInt(val("ts-default-days")),
        maxExtensions: parseInt(val("ts-max-ext")),
        extensionDays: parseInt(val("ts-ext-days")),
        gracePeriodDays: parseInt(val("ts-grace")),
        autoTrialOnCreate: document.getElementById("ts-auto").checked,
        enableTrialBanner: document.getElementById("ts-banner").checked,
      });
      toast("Trial settings updated.", "success");
      close();
    } catch (err) {
      toast(err.message || "Failed to save settings.", "error");
      restore();
    }
  });
}

function openAssignTrialModal(school) {
  const form = el("form", {}, [
    field("at-days", "Trial Days", "number"),
    field("at-reason", "Reason"),
    el("button", { type: "submit", class: "btn btn--primary", style: "margin-top:8px;" }, [icon("stars"), "Assign Trial"]),
  ]);
  const close = openModal(`Assign Trial to ${school.schoolName || "School"}`, form);
  document.getElementById("at-days").value = "30";

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Assigning…");
    try {
      await assignTrial(school.id, parseInt(val("at-days")), val("at-reason"));
      toast("Trial assigned.", "success");
      close();
      const { renderRoute } = await import("../js/router.js");
      renderRoute();
    } catch (err) {
      toast(err.message || "Failed to assign trial.", "error");
      restore();
    }
  });
}

function openExtendTrialModal(school, ts) {
  const form = el("form", {}, [
    el("p", { class: "text-sm text-muted", style: "margin-bottom:12px;" }, `This school has used ${ts.extensionCount} of ${ts.maxExtensions} allowed extensions.`),
    field("xt-reason", "Reason for extension"),
    el("button", { type: "submit", class: "btn btn--primary", style: "margin-top:8px;" }, [icon("more_time"), "Extend Trial"]),
  ]);
  const close = openModal(`Extend Trial for ${school.schoolName || "School"}`, form);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Extending…");
    try {
      await extendTrial(school.id, val("xt-reason"));
      toast("Trial extended.", "success");
      close();
      const { renderRoute } = await import("../js/router.js");
      renderRoute();
    } catch (err) {
      toast(err.message || "Failed to extend trial.", "error");
      restore();
    }
  });
}

function openEndTrialModal(school) {
  const form = el("form", {}, [
    el("p", { class: "text-sm text-muted", style: "margin-bottom:12px;" }, "This will immediately end the active trial and lock the school out until a subscription is purchased."),
    field("et-reason", "Reason for ending early"),
    el("button", { type: "submit", class: "btn btn--danger", style: "margin-top:8px;" }, [icon("timer_off"), "End Trial Now"]),
  ]);
  const close = openModal(`End Trial for ${school.schoolName || "School"}`, form);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Ending…");
    try {
      await endTrial(school.id, val("et-reason"));
      toast("Trial ended.", "success");
      close();
      const { renderRoute } = await import("../js/router.js");
      renderRoute();
    } catch (err) {
      toast(err.message || "Failed to end trial.", "error");
      restore();
    }
  });
}

function openNewSchoolModal(profile) {
  const form = el("form", {}, [
    el("h4", {}, "School details"),
    field("s-name", "School Name"),
    field("s-address", "Address"),
    field("s-phone", "Phone"),
    field("s-email", "School Email", "email"),
    el("h4", {}, "First admin login"),
    field("a-name", "Admin Full Name"),
    field("a-email", "Admin Email", "email"),
    field("a-pass", "Temporary Password", "text"),
    el("button", { type: "submit", class: "btn btn--primary", style: "margin-top:8px;" }, [icon("add_business"), "Create school"]),
  ]);

  const close = openModal({ title: "New school", body: form, symbol: "add_business", extraClass: "modal--columns" });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Creating…");
    try {
      await createSchool(profile.uid, {
        name: val("s-name"),
        address: val("s-address"),
        phone: val("s-phone"),
        email: val("s-email"),
        adminFullName: val("a-name"),
        adminEmail: val("a-email"),
        tempPassword: val("a-pass"),
      });
      toast("School created - share the admin login with them.", "success");
      close();
      const { navigate } = await import("../js/router.js");
      navigate("/schools");
      // Force a re-render since navigate() no-ops on same-path hash changes.
      const { renderRoute } = await import("../js/router.js");
      renderRoute();
    } catch (err) {
      toast(err.message || "Couldn't create school.", "error");
      restore();
    }
  });
}

// Two-step modal: pick plan/duration and issue a token, then show that
// token in a copyable field once the server returns it. The token itself
// is never generated or held client-side before this - issueSubscriptionToken()
// is the only source of a real one.
function openIssueTokenModal(school) {
  const durationSelect = el("select", { id: "sub-duration" },
    SUBSCRIPTION_DURATIONS.map((d) => el("option", { value: d.value }, d.label))
  );
  const customDateField = el("div", { class: "field", id: "sub-custom-date-field", style: "display:none;" }, [
    el("label", { for: "sub-custom-date" }, "Expiry date"),
    datePickerInput({ id: "sub-custom-date" }, { minDate: "today" }),
  ]);
  durationSelect.addEventListener("change", () => {
    customDateField.style.display = durationSelect.value === "custom" ? "" : "none";
  });

  const form = el("form", {}, [
    el("p", { class: "modal__summary" }, `This single-use token works only for ${school.schoolName || "this school"}. The administrator can redeem it in Settings → Subscription.`),
    el("div", { class: "field" }, [
      el("label", { for: "sub-plan" }, "Plan"),
      el("select", { id: "sub-plan" }, SUBSCRIPTION_PLANS.map((p) => el("option", { value: p.value }, p.label))),
    ]),
    el("div", { class: "field" }, [el("label", { for: "sub-duration" }, "Duration"), durationSelect]),
    customDateField,
    el("button", { type: "submit", class: "btn btn--primary", style: "margin-top:8px;" }, [icon("key"), "Issue token"]),
  ]);

  const close = openModal({ title: "Issue subscription token", body: form, symbol: "key" });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Issuing…");
    try {
      const duration = document.getElementById("sub-duration").value;
      const result = await issueSubscriptionToken({
        schoolId: school.id,
        plan: document.getElementById("sub-plan").value,
        duration,
        customExpiresAt: duration === "custom" ? document.getElementById("sub-custom-date").value : undefined,
      });
      showIssuedTokenModal(school, result);
      close();
    } catch (err) {
      toast(err.message || "Couldn't issue a token.", "error");
      restore();
    }
  });
}

function showIssuedTokenModal(school, result) {
  const tokenBox = el("textarea", {
    readonly: "true",
    rows: "4",
    "aria-label": "Single-use subscription token",
    style: "width:100%;font-family:var(--font-mono);font-size:var(--fs-sm);resize:vertical;",
  });
  tokenBox.value = result.token;

  const body = el("div", {}, [
    el("div", { class: "modal__summary" }, [el("strong", {}, school.schoolName || "School"), ` · Expires ${formatDate(result.expiresAt)}`]),
    el("p", { class: "text-sm" }, "Copy this token before closing. It appears only once. Share it with the school administrator."),
    tokenBox,
    el("button", {
      type: "button", class: "btn btn--primary btn--block", style: "margin-top:var(--sp-3);",
      onClick: async (e) => {
        try {
          await navigator.clipboard.writeText(result.token);
          toast("Token copied.", "success");
        } catch {
          tokenBox.select();
          toast("Couldn't auto-copy - select and copy manually.", "error");
        }
      },
    }, [icon("content_copy"), "Copy token"]),
  ]);
  openModal({ title: "Subscription token issued", body, symbol: "key" });
}

async function toggleStatus(profile, school, button) {
  const next = school.status === "suspended" ? "active" : "suspended";
  const action = next === "suspended" ? "Suspend" : "Reactivate";
  if (!await confirmAction({ title: `${action} school?`, message: `${action} ${school.schoolName || "this school"}?`, label: action, danger: next === "suspended" })) return;
  const restore = button ? busyButton(button) : () => {};
  try {
    await setSchoolStatus(profile.uid, school.id, next);
    toast(`${school.schoolName || "School"} ${next === "suspended" ? "suspended" : "reactivated"}.`, "success");
    const { renderRoute } = await import("../js/router.js");
    renderRoute();
  } catch (err) {
    toast(err.message || "Couldn't update school status.", "error");
    restore();
  }
}

// Cuts an already-active, not-yet-expired subscription short - distinct
// from Suspend (see the file header): this is billing-family (non-payment,
// chargeback, fraud, contract default, or correcting a mis-issued token),
// requires a reason, and is lifted by issuing a fresh token rather than
// clicking Reactivate. Only offered in the row actions while
// subscriptionStatus === "active" - nothing to revoke otherwise.
function openRevokeModal(school) {
  const reasonSelect = el("select", { id: "revoke-reason" },
    REVOKE_REASONS.map((r) => el("option", { value: r.value }, r.label))
  );
  const noteField = el("div", { class: "field field--full" }, [
    el("label", { for: "revoke-note" }, "Note (required for \u201cOther\u201d)"),
    el("textarea", { id: "revoke-note", rows: "3", placeholder: "Internal note - not shown to the school's staff/parents, only kept in the audit trail.", maxlength: "500" }),
  ]);

  const form = el("form", {}, [
    el("p", { class: "text-sm text-muted" }, `This immediately cuts off ${school.schoolName || "this school"}'s access, even with time left on their current term. They'll see \u201cSubscription revoked\u201d and need a fresh token from you to come back.`),
    el("div", { class: "field" }, [el("label", { for: "revoke-reason" }, "Reason"), reasonSelect]),
    noteField,
    el("button", { type: "submit", class: "btn btn--danger", style: "margin-top:8px;" }, [icon("money_off"), "Revoke subscription"]),
  ]);

  const close = openModal(`Revoke subscription \u2014 ${school.schoolName || "School"}`, form);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Revoking\u2026");
    try {
      await revokeSubscription({
        schoolId: school.id,
        reason: document.getElementById("revoke-reason").value,
        note: document.getElementById("revoke-note").value.trim(),
      });
      toast(`${school.schoolName || "School"}'s subscription revoked.`, "success");
      close();
      const { renderRoute } = await import("../js/router.js");
      renderRoute();
    } catch (err) {
      toast(err.message || "Couldn't revoke the subscription.", "error");
      restore();
    }
  });
}

// Resolves a uid to a display name for the token-history modal below.
// subscription_tokens only ever stores issuedBy/consumedBy as uids (see
// subscription-issue.ts/subscription-activate.ts) - super_admin can read
// any users/{uid} doc directly per firestore.rules, so this reads straight
// from Firestore rather than needing another edge-function round trip.
// Cached at module scope since issuedBy in particular is almost always
// the same super_admin, repeated across many tokens/schools.
const userNameCache = new Map();
async function resolveUserName(uid) {
  if (!uid) return "\u2014";
  if (userNameCache.has(uid)) return userNameCache.get(uid);
  let name = uid;
  try {
    const snap = await getDoc(doc(db, "users", uid));
    if (snap.exists()) name = snap.data().fullName || snap.data().email || uid;
  } catch {
    // Fall back to the raw uid rather than blocking the whole history list.
  }
  userNameCache.set(uid, name);
  return name;
}

// Every token this platform has ever issued for one school - the only
// window into subscription_tokens (otherwise unreadable by any client, see
// firestore.rules), via subscription-tokens-list.ts.
async function openTokenHistoryModal(school) {
  const body = el("div", {}, [el("p", { class: "text-sm text-muted" }, "Loading\u2026")]);
  openModal(`Token history for ${school.schoolName || "School"}`, body);

  let tokens;
  try {
    ({ tokens } = await listSubscriptionTokens(school.id));
  } catch (err) {
    body.innerHTML = "";
    body.append(el("p", { class: "text-sm" }, err.message || "Couldn't load token history."));
    return;
  }

  body.innerHTML = "";
  if (!tokens.length) {
    body.append(el("p", { class: "text-sm text-muted" }, "No tokens have been issued for this school yet."));
    return;
  }

  const tbody = el("tbody");
  body.append(
    el("div", { class: "table-wrap table-wrap--responsive" }, [
      el("table", {}, [
        el("thead", {}, el("tr", {}, [
          el("th", {}, "Plan"), el("th", {}, "Expires"), el("th", {}, "Issued"), el("th", {}, "Status"), el("th", {}, "Consumed"),
        ])),
        tbody,
      ]),
    ])
  );

  for (const t of tokens) {
    const row = el("tr", {}, [
      el("td", { "data-label": "Plan" }, SUBSCRIPTION_PLANS.find((p) => p.value === t.plan)?.label || t.plan || "\u2014"),
      el("td", { "data-label": "Expires" }, formatDate(t.expiresAt)),
      el("td", { "data-label": "Issued" }, [el("div", {}, formatDateTime(t.issuedAt)), el("div", { class: "text-sm text-muted", "data-issued-by": "true" }, "\u2026")]),
      el("td", { "data-label": "Status" }, t.consumedAt
        ? el("span", { class: "badge badge--success" }, "Used")
        : el("span", { class: "badge badge--muted" }, "Unused")),
      el("td", { "data-label": "Consumed" }, t.consumedAt
        ? [el("div", {}, formatDateTime(t.consumedAt)), el("div", { class: "text-sm text-muted", "data-consumed-by": "true" }, "\u2026")]
        : "\u2014"),
    ]);
    tbody.append(row);

    // Resolve names after the row's already visible, so the modal isn't
    // stuck on "Loading…" while a handful of extra reads trickle in.
    resolveUserName(t.issuedBy).then((name) => {
      const cell = row.querySelector("[data-issued-by]");
      if (cell) cell.textContent = name;
    });
    if (t.consumedBy) {
      resolveUserName(t.consumedBy).then((name) => {
        const cell = row.querySelector("[data-consumed-by]");
        if (cell) cell.textContent = name;
      });
    }
  }
}

function field(id, label, type = "text") {
  return el("div", { class: "field" }, [el("label", { for: id }, label), el("input", { id, type, required: "true" })]);
}

function val(id) {
  return document.getElementById(id).value.trim();
}
  async function openArrearsModal(school) {
    const isBlocked = school.canComputeOrGenerate === false;
    const amountOwed = school.amountOwed || 0;
    const form = el("form", { id: "arrears-form" }, [
      el("div", { class: "field field--full" }, [
        el("label", {}, "Block Compute & Generate Reports?"),
        el("select", { id: "arrears-block" }, [
          el("option", { value: "false", ...(isBlocked ? {} : { selected: true }) }, "Allow (Not Blocked)"),
          el("option", { value: "true", ...(isBlocked ? { selected: true } : {}) }, "Block (In Arrears)")
        ])
      ]),
      el("div", { class: "field field--full", style: "margin-top:12px;" }, [
        el("label", {}, "Amount Owed (KES)"),
        el("input", { type: "number", min: 0, step: 1, id: "arrears-amount", value: amountOwed, placeholder: "e.g. 50000" })
      ]),
      el("button", { type: "submit", class: "btn btn--primary", style: "margin-top: 16px;" }, "Save Arrears Policy")
    ]);

    const close = openModal(`Manage Arrears for ${school.schoolName || "School"}`, form);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const restore = busyButton(e.submitter, "Saving…");
      try {
        const isNowBlocked = document.getElementById("arrears-block").value === "true";
        const newAmount = Number(document.getElementById("arrears-amount").value);
        await saveSchoolArrears(school.id, !isNowBlocked, newAmount);
        toast("Arrears policy saved", "success");
        close();
        const { renderRoute } = await import("../js/router.js");
        renderRoute();
      } catch (err) {
        toast(err.message || "Failed to save arrears policy", "error");
        restore();
      }
    });
  }

