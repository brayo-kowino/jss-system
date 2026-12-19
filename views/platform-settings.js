// ==========================================================================
// Platform Settings (Super Admin Only)
// Direct, clean settings portal for Platform Administrators.
// ==========================================================================

import {
  getPlatformSecuritySettings,
  savePlatformSecuritySettings,
  getPlatformEmailSettings,
  savePlatformEmailSettings,
  getPlatformTrialConfig,
  savePlatformTrialConfig,
  fetchMaintenanceStatus,
  setEmergencyKillswitch,
} from "../js/services/platform-settings.service.js";
import {
  listTrustedDevices,
  removeTrustedDevice,
  resetAllTrustedDevices,
} from "../js/services/device.service.js";
import {
  is2FAEnabled,
  generate2FASetup,
  enable2FA,
  disable2FA,
} from "../js/services/two-factor.service.js";
import { auth } from "../js/firebase-config.js";
import { confirmAction, openModal } from "../js/components/modal.js";
import { platformIntro } from "../js/components/platform-admin.js";
import { el, icon, toast, busyButton } from "../js/utils.js";

const TABS = [
  { id: "security", label: "Security & Devices", icon: "shield" },
  { id: "email", label: "Email Engine", icon: "mail" },
  { id: "trials", label: "Subscriptions & Trials", icon: "workspace_premium" },
  { id: "account", label: "Profile", icon: "badge" },
];

let securitySettings = null;
let emailSettings = null;
let trialConfig = null;
let trustedDevices = [];
let has2FA = false;
let maintenanceState = null;

function getActiveTabFromUrl() {
  const hash = location.hash || "";
  const queryIndex = hash.indexOf("?");
  if (queryIndex !== -1) {
    const params = new URLSearchParams(hash.slice(queryIndex));
    const tab = params.get("tab");
    if (tab && TABS.some((t) => t.id === tab)) return tab;
  }
  return "security";
}

export async function render({ profile, params }) {
  if (profile.role !== "super_admin") {
    return el("div", { class: "card", style: "padding:var(--sp-6); text-align:center;" }, [
      icon("lock", "text-danger", "style: font-size:48px;"),
      el("h3", {}, "Access Restricted"),
      el("p", { class: "text-muted" }, "Reserved for Platform Administrators."),
    ]);
  }

  [securitySettings, emailSettings, trialConfig, trustedDevices, has2FA, maintenanceState] = await Promise.all([
    getPlatformSecuritySettings().catch(() => null),
    getPlatformEmailSettings(),
    getPlatformTrialConfig(),
    listTrustedDevices(profile.uid).catch(() => null),
    is2FAEnabled(profile.uid).catch(() => null),
    fetchMaintenanceStatus().catch(() => null),
  ]);

  const wrap = el("div", { class: "platform-admin platform-settings-wrap" },
    platformIntro("Configure platform security, email delivery, and trial defaults."));

  // Tabs Navigation
  const tabsNav = el("div", { class: "profile-tabs platform-admin__settings-tabs no-print", role: "tablist", "aria-label": "Platform settings sections" });
  const activeTab = getActiveTabFromUrl();

  const panels = {};
  for (const t of TABS) {
    const selected = t.id === activeTab;
    panels[t.id] = el("div", {
      class: "settings-tab-panel", id: `panel-${t.id}`, role: "tabpanel", "aria-labelledby": `platform-settings-${t.id}`,
    });
    panels[t.id].hidden = !selected;
    const btn = el(
      "button",
      {
        type: "button",
        id: `platform-settings-${t.id}`, role: "tab",
        class: `profile-tab${selected ? " profile-tab--active" : ""}`,
        "aria-selected": String(selected), "aria-controls": panels[t.id].id, tabindex: selected ? "0" : "-1",
        "data-tab": t.id,
        onClick: () => switchTab(t.id, tabsNav, panels),
      },
      [icon(t.icon), t.label]
    );
    tabsNav.append(btn);
  }

  tabsNav.addEventListener("keydown", (event) => {
    const index = TABS.findIndex(tab => tab.id === event.target.dataset.tab);
    if (index < 0) return;
    const destinations = { ArrowLeft: (index + TABS.length - 1) % TABS.length, ArrowRight: (index + 1) % TABS.length, Home: 0, End: TABS.length - 1 };
    const destination = destinations[event.key];
    if (destination === undefined) return;
    event.preventDefault();
    const id = TABS[destination].id;
    switchTab(id, tabsNav, panels);
    tabsNav.querySelector(`[data-tab="${id}"]`).focus();
  });

  panels.security.append(buildSecurityTab(profile, params?.section === "lockdown"));
  panels.email.append(buildEmailTab(profile));
  panels.trials.append(buildTrialsTab(profile));
  panels.account.append(buildAccountTab(profile));

  wrap.append(tabsNav);
  for (const t of TABS) wrap.append(panels[t.id]);

  return wrap;
}

function switchTab(tabId, tabsNav, panels) {
  for (const btn of tabsNav.querySelectorAll(".profile-tab")) {
    const selected = btn.dataset.tab === tabId;
    btn.classList.toggle("profile-tab--active", selected);
    btn.setAttribute("aria-selected", String(selected));
    btn.tabIndex = selected ? 0 : -1;
  }
  for (const t of TABS) panels[t.id].hidden = t.id !== tabId;
  try {
    history.replaceState(null, "", `#/platform-settings?tab=${encodeURIComponent(tabId)}`);
  } catch {}
}

// =========================================================================
// Tab 1: Security & Devices
// =========================================================================

function buildSecurityTab(profile, prioritizeLockdown) {
  const container = el("div", { class: "platform-admin__settings-grid" });
  const devices = trustedDevices || [];

  // Emergency school-access lockdown
  const isKillswitchActive = maintenanceState?.active === true;
  const killswitchCard = el("div", {
    class: `platform-admin__surface platform-admin__settings-card platform-admin__wide${isKillswitchActive ? " platform-admin__settings-card--attention" : ""}`,
  }, [
    el("div", { class: "platform-admin__section-head" }, [
      el("div", {}, [
        el("h3", { style: "margin:0; font-size:16px; display:flex; align-items:center; gap:8px;" }, [
          icon(isKillswitchActive ? "error" : "shield", isKillswitchActive ? "text-danger" : "text-primary"),
          "Emergency platform lockdown",
        ]),
        el("p", { class: "text-muted text-xs", style: "margin:4px 0 0;" },
          "Pause school data access and connected school workspaces during an incident."
        ),
      ]),
      el("span", {
        class: `badge badge--${maintenanceState === null ? "muted" : isKillswitchActive ? "danger" : "success"}`,
      }, maintenanceState === null ? "Status unavailable" : isKillswitchActive ? "Lockdown active" : "School access open"),
    ]),

    isKillswitchActive
      ? el("div", { style: "background:rgba(220, 38, 38, 0.08); border:1px solid rgba(220, 38, 38, 0.2); border-radius:8px; padding:12px; margin-bottom:14px;" }, [
          el("div", { style: "font-weight:600; color:#b91c1c; font-size:13px; margin-bottom:4px;" }, "Active Lockdown Notice:"),
          el("div", { class: "text-sm", style: "color:#7f1d1d; margin-bottom:4px;" }, maintenanceState.reason || "Emergency maintenance in progress."),
          maintenanceState.estimatedDuration
            ? el("div", { class: "text-xs text-muted" }, `Estimated Window: ${maintenanceState.estimatedDuration}`)
            : "",
        ])
      : "",

    el("div", { class: "platform-admin__actions" }, [
      maintenanceState === null ? el("button", { type: "button", class: "btn btn--outline btn--sm", onClick: reloadSettings }, "Retry status")
        : has2FA !== true
        ? el("p", { class: "text-muted text-sm" }, has2FA === null
            ? "Authenticator status is unavailable." : "Set up an authenticator to manage lockdown.")
        : isKillswitchActive
        ? el("button", {
            type: "button",
            class: "btn btn--success btn--sm",
            onClick: () => openLockdownModal(false),
          }, [icon("restart_alt", "text-xs"), "Restore school access"])
        : el("button", {
            type: "button",
            class: "btn btn--danger btn--sm",
            onClick: () => openLockdownModal(true),
          }, [icon("power_settings_new", "text-xs"), "Activate lockdown"]),
    ]),
  ]);
  if (isKillswitchActive || prioritizeLockdown) container.append(killswitchCard);

  // 1. Device Approval Policy
  let savedApproval = securitySettings?.requireDeviceApproval;
  const policyStatus = el("span", { role: "status" });
  const approvalCheckbox = el("input", {
    type: "checkbox",
    id: "ps-device-approval",
    checked: savedApproval === true ? "" : null,
    disabled: savedApproval === undefined ? "" : null,
  });
  const savePolicy = el("button", {
    type: "button",
    class: "btn btn--primary btn--sm",
    disabled: "",
    onClick: async () => {
      const restore = busyButton(savePolicy, "Saving…");
      approvalCheckbox.disabled = true;
      let error;
      try {
        const saved = await savePlatformSecuritySettings(approvalCheckbox.checked);
        savedApproval = saved.requireDeviceApproval;
      } catch (err) {
        error = err;
      } finally {
        restore();
        approvalCheckbox.disabled = false;
        updatePolicy();
      }
      if (error) toast(error.message || "Failed to update device policy.", "error");
      else toast("Device policy updated.", "success");
    },
  }, [icon("save", "text-xs"), "Save"]);
  function updatePolicy() {
    policyStatus.className = `badge badge--${savedApproval === undefined ? "muted" : savedApproval ? "warning" : "success"}`;
    policyStatus.textContent = savedApproval === undefined ? "Status unavailable" : savedApproval ? "Approval required" : "Approval off";
    savePolicy.disabled = savedApproval === undefined || approvalCheckbox.checked === savedApproval;
  }
  approvalCheckbox.addEventListener("change", updatePolicy);
  updatePolicy();
  const policyCard = el("div", { class: "platform-admin__surface platform-admin__settings-card" }, [
    el("div", { class: "platform-admin__section-head" }, [
      el("h3", { style: "margin:0; font-size:16px;" }, "Device approval policy"),
      policyStatus,
    ]),

    el("div", { style: "display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px;" }, [
      el("label", { style: "display:flex; align-items:center; gap:8px; cursor:pointer; font-size:var(--fs-sm);" }, [
        approvalCheckbox,
        "Require approval from another device when signing in from a new browser",
      ]),
      savedApproval === undefined
        ? el("button", { type: "button", class: "btn btn--outline btn--sm", onClick: reloadSettings }, "Retry policy")
        : savePolicy,
    ]),
  ]);
  container.append(policyCard);

  // 2. Two-Factor Authentication
  const mfaCard = el("div", { class: "platform-admin__surface platform-admin__settings-card" }, [
    el("div", { class: "platform-admin__section-head" }, [
      el("h3", { style: "margin:0; font-size:16px;" }, "Two-Factor Authentication (2FA)"),
      el("span", { class: `badge badge--${has2FA ? "success" : "muted"}` },
        has2FA === null ? "Status unavailable" : has2FA ? "Enabled" : "Disabled"
      ),
    ]),
    el("div", { style: "display:flex; gap:10px; align-items:center;" }, [
      has2FA === null ? el("button", { type: "button", class: "btn btn--outline btn--sm", onClick: reloadSettings }, "Retry status") : has2FA
        ? el("button", {
            type: "button",
            class: "btn btn--outline btn--sm",
            onClick: () => openDisable2FAModal(profile),
          }, [icon("lock_open", "text-xs"), "Disable 2FA"])
        : el("button", {
            type: "button",
            class: "btn btn--primary btn--sm",
            onClick: () => openEnable2FAModal(profile),
          }, [icon("security", "text-xs"), "Set Up Authenticator App"]),
    ]),
  ]);
  container.append(mfaCard);

  // 3. Trusted Devices
  const devicesCard = el("div", { class: "platform-admin__surface platform-admin__settings-card platform-admin__wide" }, [
    el("div", { class: "platform-admin__section-head" }, [
      el("h3", {}, trustedDevices === null ? "Trusted devices" : `Trusted devices (${devices.length})`),
      devices.length > 0
        ? el("button", {
            type: "button",
            class: "btn btn--danger btn--xs",
            onClick: async (e) => {
              const button = e.currentTarget;
              if (!await confirmAction({ title: "Revoke all trusted devices?", message: "You will need to verify your device again at your next sign-in.", label: "Revoke all", danger: true })) return;
              const restore = busyButton(button, "Resetting…");
              try {
                await resetAllTrustedDevices(profile.uid);
                toast("Devices cleared.", "success");
                await reloadSettings();
              } catch (err) {
                toast(err.message || "Failed to reset devices.", "error");
                restore();
              }
            },
          }, [icon("restart_alt", "text-xs"), "Reset All Devices"])
        : "",
    ]),

    trustedDevices === null ? el("div", { class: "platform-admin__actions" }, [
      el("p", { class: "text-muted text-sm" }, "Trusted devices couldn’t load."),
      el("button", { type: "button", class: "btn btn--outline btn--sm", onClick: reloadSettings }, "Retry"),
    ]) : devices.length === 0
      ? el("p", { class: "text-muted text-sm", style: "margin:0;" }, "No devices registered.")
      : el("div", { class: "table-wrap table-wrap--responsive platform-admin__table" }, [
          el("table", {}, [
            el("thead", {}, el("tr", {}, [
              el("th", {}, "Device / Browser"),
              el("th", {}, "Screen"),
              el("th", {}, "Timezone"),
              el("th", {}, "Status"),
              el("th", { style: "text-align:right;" }, "Action"),
            ])),
            el("tbody", {}, devices.map((d) =>
              el("tr", {}, [
                el("td", { "data-label": "Device" }, [
                  el("strong", {}, d.deviceName || "Browser"),
                  el("div", { class: "text-xs text-muted" }, d.browser || ""),
                ]),
                el("td", { class: "text-sm text-muted", "data-label": "Screen" }, d.screenRes || "—"),
                el("td", { class: "text-sm text-muted", "data-label": "Timezone" }, d.timezone || "—"),
                el("td", { "data-label": "Status" }, d.isPrimary
                  ? el("span", { class: "badge badge--success" }, "Primary")
                  : el("span", { class: "badge badge--muted" }, "Active")
                ),
                el("td", { class: "row-actions", "data-label": "Action" }, [
                  el("button", {
                    type: "button",
                    class: "btn btn--ghost btn--xs btn--danger",
                    onClick: async (e) => {
                      const button = e.currentTarget;
                      if (!await confirmAction({ title: "Revoke device?", message: `Stop trusting ${d.deviceName || "this device"}?`, label: "Revoke device", danger: true })) return;
                      const restore = busyButton(button, "Removing…");
                      try {
                        await removeTrustedDevice(profile.uid, d.id || d.fingerprint);
                        toast("Device removed.", "success");
                        await reloadSettings();
                      } catch (err) {
                        toast(err.message || "Failed to remove device.", "error");
                        restore();
                      }
                    },
                  }, [icon("delete", "text-xs"), "Revoke"]),
                ]),
              ])
            )),
          ]),
        ]),
  ]);
  container.append(devicesCard);
  if (!isKillswitchActive && !prioritizeLockdown) container.append(killswitchCard);

  return container;
}

async function reloadSettings() {
  if (location.hash.split("?")[0] !== "#/platform-settings") return;
  const { renderAdminRoute } = await import("../js/admin/router.js");
  return renderAdminRoute();
}

// -------------------------------------------------------------------------
// Emergency Killswitch Modals
// -------------------------------------------------------------------------

function openLockdownModal(active) {
  const word = active ? "LOCKDOWN" : "RESTORE";
  const title = active ? "Activate school lockdown" : "Restore school access";
  const field = (label, input) => el("div", { class: "field" }, [el("label", { for: input.id }, label), input]);
  const reason = el("textarea", {
    id: "lockdown-reason", rows: "2", class: "input", maxlength: 300,
  }, "Emergency platform maintenance.");
  const duration = el("input", { id: "lockdown-duration", class: "input", maxlength: 60, placeholder: "e.g. 15 minutes" });
  const confirmation = el("input", {
    id: "lockdown-confirmation", class: "input", required: "", maxlength: 12,
    autocomplete: "off", autocapitalize: "characters", spellcheck: "false",
  });
  const code = el("input", {
    id: "lockdown-authenticator", class: "input", required: "", maxlength: 6,
    inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9]{6}",
  });
  const submit = el("button", { type: "submit", class: active ? "btn btn--danger" : "btn btn--primary" }, title);
  const form = el("form", { class: "platform-admin__stack" }, [
    el("p", { class: "text-muted text-sm" }, active
      ? "School data access will pause, and connected school workspaces will show the maintenance notice."
      : "School data access will reopen, and connected school workspaces can resume."),
    active ? field("Public maintenance notice", reason) : null,
    active ? field("Estimated duration (optional)", duration) : null,
    field("Type " + word + " to confirm", confirmation),
    field("Authenticator code", code),
    el("div", { class: "platform-admin__actions" }, submit),
  ]);
  const close = openModal(title, form);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const typed = confirmation.value.trim().toUpperCase();
    if (typed !== word) {
      confirmation.focus();
      toast("Type " + word + " to confirm.", "warning");
      return;
    }

    const restore = busyButton(submit, active ? "Activating…" : "Restoring…");
    let error;
    try {
      await setEmergencyKillswitch({
        active, confirmation: typed, code: code.value.trim(),
        ...(active && { reason: reason.value.trim(), estimatedDuration: duration.value.trim() }),
      });
    } catch (err) {
      error = err;
    } finally {
      restore();
      code.value = "";
    }
    if (error) {
      code.focus();
      toast(error.message || "Couldn’t change school access.", "error");
      return;
    }
    close();
    toast(active ? "School lockdown is active." : "School access restored.", "success");
    await reloadSettings();
  });
}

// -------------------------------------------------------------------------
// 2FA Modals
// -------------------------------------------------------------------------

async function openEnable2FAModal(profile) {
  const modalBody = el("div", { style: "padding:8px 0;" }, [
    el("div", { class: "spinner-overlay", style: "padding:24px; text-align:center;" }, [
      el("span", { class: "spinner spinner--md spinner--dark" }),
    ]),
  ]);

  const close = openModal("Set Up 2FA", modalBody);

  try {
    const setup = await generate2FASetup(profile.uid, profile.email);
    modalBody.innerHTML = "";

    const codeInput = el("input", {
      type: "text",
      id: "twofa-code",
      placeholder: "123456",
      maxlength: "6",
      style: "font-size:18px; font-weight:700; letter-spacing:4px; text-align:center; max-width:180px; margin:0 auto;",
    });

    const form = el("form", { style: "display:flex; flex-direction:column; gap:14px;" }, [
      el("p", { class: "text-sm text-muted", style: "margin:0;" },
        "Scan this QR code in your Authenticator app and enter the 6-digit code:"
      ),
      el("div", { style: "text-align:center; padding:12px; background:var(--color-surface); border:1px solid var(--color-line); border-radius:8px; margin:0 auto;" }, [
        setup.qrImage
          ? el("img", { src: setup.qrImage, style: "width:160px; height:160px; display:block; margin:0 auto; background:#fff; padding:6px; border-radius:6px;" })
          : el("code", { style: "color:var(--color-primary-700); font-weight:700;" }, setup.secret),
      ]),
      el("div", { style: "background:var(--color-surface-soft); padding:8px 12px; border-radius:6px; text-align:center;" }, [
        el("div", { class: "text-xs text-muted" }, "Manual key:"),
        el("code", { style: "font-size:12px; font-weight:700; letter-spacing:1px;" }, setup.secret),
      ]),
      el("div", { class: "field", style: "text-align:center;" }, [
        codeInput,
      ]),
      el("button", { type: "submit", class: "btn btn--primary btn--block" }, "Enable 2FA"),
    ]);

    modalBody.append(form);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = codeInput.value.trim();
      if (!code || code.length !== 6) return toast("Enter a valid 6-digit code.", "error");
      const restore = busyButton(e.submitter, "Verifying…");
      try {
        const backupCodes = await enable2FA(profile.uid, setup.secret, code);
        toast("2FA enabled.", "success");
        close({ immediate: true });
        const codesBody = el("div", {}, [
          el("p", { class: "text-sm" }, "Save these one-time backup codes before closing."),
          el("div", { class: "backup-codes" }, backupCodes.map((code) => el("div", { class: "backup-codes__code" }, code))),
          el("p", { class: "backup-codes__warning" }, "Keep these codes private. They will only be shown once."),
        ]);
        openModal({
          title: "Backup codes",
          body: codesBody,
          actions: [{ label: "Done", variant: "primary" }],
          onClose: async () => {
            codesBody.replaceChildren();
            await reloadSettings();
          },
        });
      } catch (err) {
        toast(err.message || "Invalid code.", "error");
        restore();
      }
    });
  } catch (err) {
    modalBody.innerHTML = "";
    modalBody.append(el("p", { class: "text-danger" }, err.message));
  }
}

async function openDisable2FAModal(profile) {
  const codeInput = el("input", {
    type: "text",
    id: "twofa-disable-code",
    placeholder: "123456",
    maxlength: "6",
    style: "font-size:18px; font-weight:700; letter-spacing:4px; text-align:center; max-width:180px; margin:0 auto;",
  });

  const form = el("form", { style: "display:flex; flex-direction:column; gap:14px;" }, [
    el("p", { class: "text-sm text-muted", style: "margin:0;" }, "Enter 6-digit code to turn off 2FA:"),
    el("div", { class: "field", style: "text-align:center;" }, [codeInput]),
    el("button", { type: "submit", class: "btn btn--danger btn--block" }, "Disable 2FA"),
  ]);

  const close = openModal("Disable 2FA", form);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = codeInput.value.trim();
    if (!code || code.length !== 6) return toast("Enter a valid 6-digit code.", "error");
    const restore = busyButton(e.submitter, "Disabling…");
    try {
      await disable2FA(profile.uid, code);
      toast("2FA disabled.", "success");
      close();
      await reloadSettings();
    } catch (err) {
      toast(err.message || "Invalid code.", "error");
      restore();
    }
  });
}

// =========================================================================
// Tab 2: Email Engine
// =========================================================================

function buildEmailTab(profile) {
  const card = el("div", { class: "platform-admin__surface platform-admin__settings-card" });

  card.append(
    el("div", { class: "platform-admin__section-head" }, [
      el("h3", {}, "Email delivery"),
      el("button", {
        type: "button",
        class: "btn btn--outline btn--xs",
        onClick: async (e) => {
          const defaultEmail = profile.email || emailSettings.smtpUser || emailSettings.senderEmail || "";
          const targetEmail = prompt("Enter recipient email address to send a test message:", defaultEmail);
          if (!targetEmail || !targetEmail.trim()) return;

          const restore = busyButton(e.currentTarget, "Sending…");
          try {
            const signedIn = auth.currentUser;
            if (!signedIn || signedIn.uid !== profile.uid) throw new Error("Sign in again to send a test email.");
            const idToken = await signedIn.getIdToken();
            const res = await fetch("/.netlify/functions/broadcast-service-announcement", {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
              body: JSON.stringify({
                serviceName: "Eeskia Platform Operations",
                status: "Restored",
                headline: "Email Engine Test: Verified Operational",
                summary: "This is a live test of the Eeskia email delivery system. Platform notifications, fee reminders, and announcements are fully operational.",
                resolution: "SMTP gateway connectivity verified.",
                testRecipient: targetEmail.trim(),
              }),
            });
            const data = await res.json().catch(() => null);
            if (res.ok && data?.success && data?.broadcastCount > 0) {
              toast(`Test email sent to ${data.dispatchedTo.join(", ")}. Check your inbox.`, "success");
            } else {
              toast(data?.error || "Email delivery failed. Please check SMTP configuration.", "error");
            }
          } catch (err) {
            toast(err.message || "Test delivery failed.", "error");
          } finally {
            restore();
          }
        },
      }, [icon("send", "text-xs"), "Send Test Email"]),
    ])
  );

  const smtpUserInput = el("input", {
    id: "platform-smtp-user",
    type: "email",
    placeholder: "e.g. notifications@eeskia.iskify360.tech or your-admin@gmail.com",
    value: emailSettings.smtpUser || "",
  });

  const smtpPassInput = el("input", {
    id: "platform-smtp-pass",
    type: "password",
    placeholder: "16-character Google App Password (•••• •••• •••• ••••)",
    value: emailSettings.smtpPass || "",
    autocomplete: "off",
  });

  const passWrap = el("div", { class: "input-with-action" }, [
    smtpPassInput,
    el("button", {
      type: "button",
      class: "input-with-action__btn",
      "aria-label": "Show app password",
      onClick: (event) => {
        const isPass = smtpPassInput.type === "password";
        smtpPassInput.type = isPass ? "text" : "password";
        event.currentTarget.setAttribute("aria-label", isPass ? "Hide app password" : "Show app password");
      },
    }, [icon("visibility", "text-xs")]),
  ]);

  const senderNameInput = el("input", { type: "text", value: emailSettings.senderName || "Eeskia Platform Operations" });
  const senderEmailInput = el("input", { type: "email", value: emailSettings.senderEmail || "support@eeskia.iskify360.tech" });
  const replyToInput = el("input", { type: "email", value: emailSettings.replyTo || "support@eeskia.iskify360.tech" });

  const form = el("form", { style: "display:flex; flex-direction:column; gap:16px;" }, [
    el("div", { style: "border-bottom:1px solid var(--color-line); padding-bottom:12px;" }, [
      el("div", { style: "font-weight:600; font-size:14px; margin-bottom:10px; display:flex; align-items:center; gap:6px;" }, [
        icon("forward_to_inbox", "text-xs"),
        "SMTP Gateway (Google Workspace / Gmail)",
      ]),
      el("div", { class: "filter-grid" }, [
        el("div", { class: "field" }, [
          el("label", { for: smtpUserInput.id }, "SMTP Gmail Address"),
          smtpUserInput,
          el("small", { class: "text-muted", style: "font-size:11px;" }, "Google/Gmail account used to authenticate and send"),
        ]),
        el("div", { class: "field" }, [
          el("label", { for: smtpPassInput.id }, "Google App Password"),
          passWrap,
          el("small", { class: "text-muted", style: "font-size:11px;" }, "16-char password from Google Account > Security > 2-Step > App Passwords"),
        ]),
      ]),
    ]),

    el("div", { style: "border-bottom:1px solid var(--color-line); padding-bottom:12px;" }, [
      el("div", { style: "font-weight:600; font-size:14px; margin-bottom:10px; display:flex; align-items:center; gap:6px;" }, [
        icon("badge", "text-xs"),
        "Sender Identity & Branding",
      ]),
      el("div", { class: "filter-grid" }, [
        el("div", { class: "field" }, [el("label", {}, "Sender Display Name"), senderNameInput]),
        el("div", { class: "field" }, [el("label", {}, "Display Email"), senderEmailInput]),
        el("div", { class: "field" }, [el("label", {}, "Reply-To Email"), replyToInput]),
      ]),
    ]),

    el("div", { style: "display:flex; flex-direction:column; gap:8px;" }, [
      el("label", { style: "display:flex; align-items:center; gap:8px; font-size:var(--fs-sm); cursor:pointer;" }, [
        el("input", { type: "checkbox", id: "pe-sub-reminders", checked: emailSettings.enableSubscriptionReminderEmails !== false, style: "width:16px; height:16px;" }),
        "Automated subscription expiry countdown emails (7d, 3d, 1d)",
      ]),
      el("label", { style: "display:flex; align-items:center; gap:8px; font-size:var(--fs-sm); cursor:pointer;" }, [
        el("input", { type: "checkbox", id: "pe-service-alerts", checked: emailSettings.enableServiceAlertEmails !== false, style: "width:16px; height:16px;" }),
        "Allow service news & restored alerts from Platform Announcements",
      ]),
    ]),

    el("div", { style: "display:flex; justify-content:flex-end; margin-top:4px;" }, [
      el("button", { type: "submit", class: "btn btn--primary btn--sm" }, [icon("save", "text-xs"), "Save Settings"]),
    ]),
  ]);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Saving…");
    const payload = {
      smtpUser: smtpUserInput.value.trim(),
      smtpPass: smtpPassInput.value.trim(),
      senderName: senderNameInput.value.trim(),
      senderEmail: senderEmailInput.value.trim(),
      replyTo: replyToInput.value.trim(),
      enableSubscriptionReminderEmails: document.getElementById("pe-sub-reminders").checked,
      enableServiceAlertEmails: document.getElementById("pe-service-alerts").checked,
    };
    try {
      await savePlatformEmailSettings(profile.uid, payload);
      emailSettings = payload;
      toast("Email settings saved.", "success");
    } catch (err) {
      toast(err.message || "Failed to save email settings.", "error");
    } finally {
      restore();
    }
  });

  card.append(form);
  return card;
}

// =========================================================================
// Tab 3: Subscriptions & Trials
// =========================================================================

function buildTrialsTab(profile) {
  const card = el("div", { class: "platform-admin__surface platform-admin__settings-card" });

  card.append(
    el("div", { class: "platform-admin__section-head" }, el("h3", {}, "Trial defaults"))
  );

  const trialDaysInput = el("input", { id: "platform-trial-days", type: "number", min: "1", max: "365", value: trialConfig.defaultTrialDays ?? 30 });
  const maxExtInput = el("input", { id: "platform-trial-extensions", type: "number", min: "0", max: "10", value: trialConfig.maxExtensions ?? 2 });
  const extDaysInput = el("input", { id: "platform-extension-days", type: "number", min: "1", max: "60", value: trialConfig.extensionDays ?? 7 });
  const graceDaysInput = el("input", { id: "platform-trial-grace", type: "number", min: "0", max: "30", value: trialConfig.gracePeriodDays ?? 3 });
  const autoTrialCheckbox = el("input", { id: "platform-auto-trial", type: "checkbox", checked: trialConfig.autoTrialOnCreate !== false, style: "width:18px; height:18px; cursor:pointer;" });

  const form = el("form", { style: "display:flex; flex-direction:column; gap:14px;" }, [
    el("div", { class: "filter-grid" }, [
      el("div", { class: "field" }, [el("label", { for: trialDaysInput.id }, "Default trial days"), trialDaysInput]),
      el("div", { class: "field" }, [el("label", { for: extDaysInput.id }, "Days per extension"), extDaysInput]),
      el("div", { class: "field" }, [el("label", { for: maxExtInput.id }, "Maximum extensions"), maxExtInput]),
      el("div", { class: "field" }, [el("label", { for: graceDaysInput.id }, "Grace period (days)"), graceDaysInput]),
    ]),

    el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
      autoTrialCheckbox,
      el("label", { for: autoTrialCheckbox.id, style: "margin:0; cursor:pointer; font-size:var(--fs-sm);" },
        "Assign trial automatically when creating a school"
      ),
    ]),

    el("div", { style: "display:flex; justify-content:flex-end; margin-top:8px;" }, [
      el("button", { type: "submit", class: "btn btn--primary btn--sm" }, [icon("save", "text-xs"), "Save"]),
    ]),
  ]);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Saving…");
    const readNumber = (input, fallback) => input.value === "" ? fallback : Number(input.value);
    const payload = {
      defaultTrialDays: readNumber(trialDaysInput, 30),
      maxExtensions: readNumber(maxExtInput, 2),
      extensionDays: readNumber(extDaysInput, 7),
      gracePeriodDays: readNumber(graceDaysInput, 3),
      autoTrialOnCreate: autoTrialCheckbox.checked,
      warningThresholds: [7, 3, 1],
    };
    try {
      await savePlatformTrialConfig(profile.uid, payload);
      trialConfig = payload;
      toast("Trial defaults saved.", "success");
    } catch (err) {
      toast(err.message || "Failed to save trial defaults.", "error");
    } finally {
      restore();
    }
  });

  card.append(form);
  return card;
}

// =========================================================================
// Tab 4: Profile
// =========================================================================

function buildAccountTab(profile) {
  const card = el("div", { class: "platform-admin__surface platform-admin__settings-card" }, [
    el("div", { class: "platform-admin__section-head" }, el("h3", {}, "Administrator profile")),
    el("dl", { class: "platform-admin__profile" }, [
      ["Name", profile.fullName || "Platform Admin"], ["Email", profile.email || "—"], ["Role", "Super Administrator"],
    ].map(([label, value]) => el("div", {}, [el("dt", {}, label), el("dd", {}, value)]))),

    el("div", { style: "display:flex; justify-content:flex-start;" }, [
      el("a", { href: "#/change-password", class: "btn btn--primary btn--sm" }, [icon("lock_reset", "text-xs"), "Change Password"]),
    ]),
  ]);

  return card;
}

export function init() {}
