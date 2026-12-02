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
import { listSchools, createSchool, setSchoolStatus } from "../js/services/school.service.js";
import { openAccountRecoveryModal } from "../js/services/recovery.service.js";
import { issueSubscriptionToken, listSubscriptionTokens, revokeSubscription, getSubscriptionState, SUBSCRIPTION_PLANS, SUBSCRIPTION_DURATIONS, REVOKE_REASONS } from "../js/services/subscription.service.js";
import { getTrialState, assignTrial, extendTrial, endTrial, getTrialConfig, updateTrialConfig } from "../js/services/trial.service.js";
import { openModal } from "../js/components/modal.js";
import { datePickerInput } from "../js/components/datepicker.js";
import { el, icon, toast, formatDate, formatDateTime, busyButton } from "../js/utils.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from "../js/firebase-config.js";

let schools = [];

export async function render({ profile }) {
  schools = await listSchools();
  const wrap = el("div", {});
  wrap.append(
    el("div", { class: "page-header" }, [
      el("div", {}, [
        el("p", {}, "Manage or create schools on this platform."),
      ]),
      el("div", { style: "display: flex; gap: 8px;" }, [
        el("button", { class: "btn btn--ghost", id: "trial-settings-btn" }, [
          el("span", { class: "material-symbols-rounded" }, "settings"),
          " Trial Settings",
        ]),
        el("button", { class: "btn btn--primary", id: "new-school-btn" }, [
          el("span", { class: "material-symbols-rounded" }, "add_business"),
          " New School",
        ]),
      ])
    ])
  );
  if (!schools.length) {
    wrap.append(el("div", { class: "card empty-state" }, [icon("corporate_fare", "empty-state__icon"), el("h3", {}, "No schools yet"), el("p", {}, "Create the first one to get started.")]));
    return wrap;
  }

  const activeCount = schools.filter(s => s.status === "active").length;
  const suspendedCount = schools.filter(s => s.status === "suspended").length;
  const subbedCount = schools.filter(s => s.subscriptionStatus === "active").length;
  const trialCount = schools.filter(s => s.subscriptionStatus === "trial").length;

  const statsRow = el("div", { style: "display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 24px;" }, [
    el("div", { class: "card", style: "padding: 20px; display: flex; align-items: center; gap: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.05);" }, [
      el("div", { style: "width: 48px; height: 48px; border-radius: 12px; background: var(--color-primary-100); color: var(--color-primary-700); display: flex; align-items: center; justify-content: center;" }, [icon("corporate_fare")]),
      el("div", {}, [
        el("div", { class: "text-muted text-sm", style: "text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600;" }, "Total Schools"),
        el("div", { style: "font-size: 28px; font-weight: 700; color: var(--color-ink); line-height: 1.2;" }, schools.length)
      ])
    ]),
    el("div", { class: "card", style: "padding: 20px; display: flex; align-items: center; gap: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.05);" }, [
      el("div", { style: "width: 48px; height: 48px; border-radius: 12px; background: rgba(34, 197, 94, 0.12); color: #16a34a; display: flex; align-items: center; justify-content: center;" }, [icon("verified")]),
      el("div", {}, [
        el("div", { class: "text-muted text-sm", style: "text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600;" }, "Active Subs"),
        el("div", { style: "font-size: 28px; font-weight: 700; color: var(--color-ink); line-height: 1.2;" }, subbedCount)
      ])
    ]),
    el("div", { class: "card", style: "padding: 20px; display: flex; align-items: center; gap: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.05);" }, [
      el("div", { style: "width: 48px; height: 48px; border-radius: 12px; background: rgba(201, 162, 39, 0.12); color: var(--color-gold); display: flex; align-items: center; justify-content: center;" }, [icon("stars")]),
      el("div", {}, [
        el("div", { class: "text-muted text-sm", style: "text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600;" }, "On Trial"),
        el("div", { style: "font-size: 28px; font-weight: 700; color: var(--color-ink); line-height: 1.2;" }, trialCount)
      ])
    ]),
    el("div", { class: "card", style: "padding: 20px; display: flex; align-items: center; gap: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.05);" }, [
      el("div", { style: "width: 48px; height: 48px; border-radius: 12px; background: rgba(220, 38, 38, 0.08); color: var(--color-red); display: flex; align-items: center; justify-content: center;" }, [icon("block")]),
      el("div", {}, [
        el("div", { class: "text-muted text-sm", style: "text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600;" }, "Suspended"),
        el("div", { style: "font-size: 28px; font-weight: 700; color: var(--color-ink); line-height: 1.2;" }, suspendedCount)
      ])
    ])
  ]);
  wrap.append(statsRow);

  const pendingTransfers = schools.filter(s => s.pendingTransfer);
  if (pendingTransfers.length > 0) {
    wrap.append(el("h3", { style: "margin-top: 24px; color: var(--color-red);" }, [icon("swap_horiz"), " Pending Admin Transfers"]));
    const ptWrap = el("div", { class: "table-wrap table-wrap--responsive card", style: "border: 1px solid var(--color-red-light); background: rgba(220, 38, 38, 0.02); margin-bottom: 32px;" });
    const ptTable = el("table", {}, [
      el("thead", {}, el("tr", {}, [
        el("th", {}, "School"), el("th", {}, "Requested By"), el("th", {}, "New Admin"), el("th", {}, "Time Left"), el("th", { style: "text-align: right;" }, "Actions")
      ]))
    ]);
    const ptBody = el("tbody");
    for (const s of pendingTransfers) {
      const pt = s.pendingTransfer;
      const reqTime = (pt.requestedAt?.toDate?.() || new Date(pt.requestedAt)).getTime();
      const coolOffEnd = reqTime + (24 * 60 * 60 * 1000);
      const now = Date.now();
      const isReady = now >= coolOffEnd;
      
      let timeText = "";
      if (isReady) {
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
          el("td", { "data-label": "Time Left" }, timeText),
          el("td", { class: "row-actions", "data-label": "Actions" }, [
            el("div", { style: "display: flex; gap: 8px; justify-content: flex-end;" }, [
              el("button", {
                class: "btn btn--sm btn--primary",
                disabled: !isReady,
                title: !isReady ? "Wait for 24h cooling-off period" : "Approve Transfer",
                onClick: async (e) => {
                  if (!confirm(`Approve transfer for ${s.schoolName}? This will instantly replace the current admin.`)) return;
                  const restore = busyButton(e.currentTarget, "");
                  try {
                    const { approveSchoolOwnershipTransfer } = await import("../js/services/school.service.js");
                    await approveSchoolOwnershipTransfer(profile.uid, s.id);
                    toast("Ownership transfer approved.", "success");
                    const { renderRoute } = await import("../js/router.js");
                    renderRoute();
                  } catch (err) {
                    toast(err.message || "Failed to approve transfer.", "error");
                    restore();
                  }
                }
              }, [icon("check")]),
              el("button", {
                class: "btn btn--sm btn--danger",
                title: "Reject Transfer",
                onClick: async (e) => {
                  if (!confirm(`Reject this transfer request for ${s.schoolName}?`)) return;
                  const restore = busyButton(e.currentTarget, "");
                  try {
                    const { rejectSchoolOwnershipTransfer } = await import("../js/services/school.service.js");
                    await rejectSchoolOwnershipTransfer(profile.uid, s.id);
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
    wrap.append(ptWrap);
  }

  wrap.append(el("h3", { style: "margin-top: 24px;" }, [icon("corporate_fare"), " All Schools"]));
  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive card" });
  const table = el("table", {}, [
    el("thead", {}, el("tr", {}, [
      el("th", {}, "School"), el("th", {}, "Contact"), el("th", {}, "Account"), el("th", {}, "Billing"), el("th", {}, "Trial"), el("th", {}, "Created"), el("th", { style: "text-align: right;" }, "Actions"),
    ])),
  ]);
  const tbody = el("tbody");
  for (const s of schools) {
    const ts = getTrialState(s);
    tbody.append(
      el("tr", {}, [
        el("td", { "data-label": "School" }, [
          el("div", { style: "display: flex; align-items: center; gap: 12px;" }, [
            el("div", { style: "width: 40px; height: 40px; border-radius: 8px; background: var(--color-primary-100); color: var(--color-primary-700); display: flex; align-items: center; justify-content: center; font-weight: 600; font-size: 16px; flex-shrink: 0;" }, s.schoolName ? s.schoolName.charAt(0).toUpperCase() : "?"),
            el("div", {}, [
              el("strong", { style: "display: block; color: var(--color-ink); margin-bottom: 2px;" }, s.schoolName || "(unnamed)"),
              el("div", { class: "text-sm text-muted", style: "display: flex; align-items: center; gap: 4px;" }, [icon("location_on", "text-muted", { style: "font-size: 14px;" }), s.address || "No address provided"])
            ])
          ])
        ]),
        el("td", { "data-label": "Contact" }, [
          el("div", { style: "display: flex; flex-direction: column; gap: 4px;" }, [
            el("div", { style: "display: flex; align-items: center; gap: 6px; font-size: var(--fs-sm); color: var(--color-ink);" }, [icon("mail", "text-muted", { style: "font-size: 16px;" }), s.email || "N/A"]),
            s.adminEmail && s.adminEmail !== s.email ? el("div", { style: "display: flex; align-items: center; gap: 6px; font-size: var(--fs-xs); color: var(--color-primary-700);" }, [icon("badge", "text-xs"), s.adminEmail]) : "",
            el("div", { style: "display: flex; align-items: center; gap: 6px; font-size: var(--fs-sm); color: var(--color-ink-soft);" }, [icon("phone", "text-muted", { style: "font-size: 16px;" }), s.phone || "N/A"])
          ])
        ]),
        el("td", { "data-label": "Account" }, el("span", { class: `badge badge--${s.status === "active" ? "success" : "danger"}` }, s.status || "active")),
        el("td", { "data-label": "Billing" }, subscriptionBadge(s)),
        el("td", { "data-label": "Trial" }, trialBadge(s, ts)),
        el("td", { "data-label": "Created" }, s.createdAt ? formatDate(s.createdAt) : "N/A"),
        el("td", { class: "row-actions", "data-label": "Actions" }, [
          el("div", { style: "display: flex; gap: 8px; justify-content: flex-end;" }, [
            el("button", {
              class: "btn btn--sm btn--ghost",
              title: "Issue subscription token",
              onClick: () => openIssueTokenModal(s),
            }, [icon("key")]),
            el("button", {
              class: "btn btn--sm btn--ghost",
              style: "color: #b45309;",
              title: "Admin Account Recovery & Security",
              onClick: () => openAccountRecoveryModal(s.id, s.adminEmail, profile),
            }, [icon("shield", "text-amber")]),
            el("button", {
              class: "btn btn--sm btn--ghost",
              title: "Token history",
              onClick: () => openTokenHistoryModal(s),
            }, [icon("history")]),
              el("button", {
                class: "btn btn--sm btn--ghost",
                title: "Manage Arrears",
                onClick: () => openArrearsModal(s),
              }, [icon("receipt_long")]),

            ...(s.subscriptionStatus === "active" ? [
              el("button", {
                class: "btn btn--sm btn--ghost",
                style: "color: var(--color-red);",
                title: "Revoke subscription",
                onClick: () => openRevokeModal(s),
              }, [icon("money_off")]),
            ] : []),
            ...(!ts.onTrial && s.subscriptionStatus !== "active" ? [
              el("button", {
                class: "btn btn--sm btn--ghost",
                style: "color: var(--color-gold);",
                title: "Assign trial",
                onClick: () => openAssignTrialModal(s),
              }, [icon("stars")]),
            ] : []),
            ...(ts.onTrial && ts.canExtend ? [
              el("button", {
                class: "btn btn--sm btn--ghost",
                title: "Extend trial",
                onClick: () => openExtendTrialModal(s, ts),
              }, [icon("more_time")]),
            ] : []),
            ...(ts.onTrial ? [
              el("button", {
                class: "btn btn--sm btn--ghost",
                style: "color: var(--color-red);",
                title: "End trial",
                onClick: () => openEndTrialModal(s),
              }, [icon("timer_off")]),
            ] : []),
            el("button", {
              class: "btn btn--sm btn--ghost",
              title: s.status === "suspended" ? "Reactivate school" : "Suspend school",
              onClick: (e) => toggleStatus(profile, s, e.currentTarget),
            }, [icon(s.status === "suspended" ? "play_circle" : "pause_circle")]),
          ])
        ]),
      ])
    );
  }
  table.append(tbody);
  tableWrap.append(table);
  wrap.append(tableWrap);

  return wrap;
}

// Renders a school's subscription state as a badge + "N days left"/"expired
// N days ago"/"revoked" caption. Pure display - getSubscriptionState() is
// the single shared definition of "active" (also used by
// school-settings.js's activation panel and the router's lock gate).
function subscriptionBadge(school) {
  const { active, daysRemaining, revoked, revokeReason } = getSubscriptionState(school);
  const wrapEl = el("div", {});
  if (revoked) {
    wrapEl.append(
      el("span", { class: "badge badge--danger" }, "Revoked"),
      el("div", { class: "text-sm text-muted" }, REVOKE_REASONS.find((r) => r.value === revokeReason)?.label || "Unspecified reason")
    );
    return wrapEl;
  }
  if (school.subscriptionStatus === "inactive" || !school.subscriptionExpiresAt) {
    wrapEl.append(el("span", { class: "badge badge--muted" }, "Not activated"));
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
      el("div", { class: "text-sm text-muted" }, ts.inGracePeriod ? `Grace: ${ts.graceDaysRemaining}d left` : "Locked")
    );
    return wrapEl;
  }
  if (ts.onTrial) {
    wrapEl.append(
      el("span", { class: "badge badge--gold" }, "Active Trial"),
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
    el("h4", { style: "margin:4px 0 12px;" }, "School details"),
    field("s-name", "School Name"),
    field("s-address", "Address"),
    field("s-phone", "Phone"),
    field("s-email", "School Email", "email"),
    el("h4", { style: "margin:20px 0 12px;" }, "First admin login"),
    field("a-name", "Admin Full Name"),
    field("a-email", "Admin Email", "email"),
    field("a-pass", "Temporary Password", "text"),
    el("button", { type: "submit", class: "btn btn--primary", style: "margin-top:8px;" }, [icon("add_business"), "Create school"]),
  ]);

  const close = openModal("New School", form);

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
    el("p", { class: "text-sm text-muted" }, `Issuing a token for ${school.schoolName || "this school"}. Hand it to their school administrator to paste into Settings \u2192 Subscription - it's single-use and only works for this school.`),
    el("div", { class: "field" }, [
      el("label", { for: "sub-plan" }, "Plan"),
      el("select", { id: "sub-plan" }, SUBSCRIPTION_PLANS.map((p) => el("option", { value: p.value }, p.label))),
    ]),
    el("div", { class: "field" }, [el("label", { for: "sub-duration" }, "Duration"), durationSelect]),
    customDateField,
    el("button", { type: "submit", class: "btn btn--primary", style: "margin-top:8px;" }, [icon("key"), "Issue token"]),
  ]);

  const close = openModal("Issue subscription token", form);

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
    style: "width:100%;font-family:monospace;font-size:0.85rem;resize:vertical;",
  });
  tokenBox.value = result.token;

  const body = el("div", {}, [
    el("p", { class: "text-sm text-muted" }, `Expires ${formatDate(result.expiresAt)}. Share this token with ${school.schoolName || "the school"}'s administrator - it's only shown once.`),
    tokenBox,
    el("button", {
      type: "button", class: "btn btn--sm btn--ghost", style: "margin-top:8px;",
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
  openModal("Subscription token issued", body);
}

async function toggleStatus(profile, school, button) {
  const next = school.status === "suspended" ? "active" : "suspended";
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
        el("input", { type: "number", id: "arrears-amount", value: amountOwed, placeholder: "e.g. 50000" })
      ]),
      el("button", { type: "submit", class: "btn btn--primary", style: "margin-top: 16px;" }, "Save Arrears Policy")
    ]);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.submitter;
      const originalText = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        const isNowBlocked = document.getElementById("arrears-block").value === "true";
        const newAmount = parseInt(document.getElementById("arrears-amount").value, 10) || 0;
        
        // This relies on touchesSubscriptionFields allowing this if super_admin updates it.
        const { updateDoc, doc } = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");
        const { db } = await import("../js/firebase-config.js");
        await updateDoc(doc(db, "schools", school.id), {
          canComputeOrGenerate: !isNowBlocked,
          amountOwed: newAmount
        });
        toast("Arrears policy saved", "success");
        const { renderRoute } = await import("../js/router.js");
        renderRoute();
        import("../js/components/modal.js").then(m => m.closeModal());
      } catch (err) {
        toast(err.message || "Failed to save arrears policy", "error");
        btn.disabled = false;
        btn.textContent = originalText;
      }
    });

    openModal(`Manage Arrears for ${school.schoolName || "School"}`, form);
  }

