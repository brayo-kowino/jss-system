// ==========================================================================
// Account Recovery Service & Incident Response Suite (Super Admin Only)
// Connects to /account-recovery edge function to quarantine breached accounts,
// wipe unauthorized 2FA/trusted devices, and issue clean credentials.
// ==========================================================================

import { auth } from "../firebase-config.js";
import { confirmAction, openModal } from "../components/modal.js";
import { el, icon, toast, busyButton } from "../utils.js";

async function callRecoveryApi(action, data = {}) {
  if (action !== "get_details") {
    const code = await requestRecoveryCode();
    if (!code) throw new Error("Recovery cancelled.");
    const { verify2FAForStepUp } = await import("./two-factor.service.js");
    await verify2FAForStepUp(code);
  }
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) throw new Error("Authentication required.");

  const res = await fetch("/account-recovery", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ action, ...data }),
  });

  const body = await res.json();
  if (!res.ok) throw new Error(body.error || "Recovery operation failed.");
  return body;
}

function requestRecoveryCode() {
  return new Promise((resolve) => {
    let chosen = null;
    const code = el("input", { id: "recovery-step-up-code", type: "text", autocomplete: "one-time-code", required: "", placeholder: "Authenticator or backup code" });
    const cancel = el("button", { type: "button", class: "btn btn--ghost" }, "Cancel");
    const form = el("form", { class: "recovery-step-up" }, [
      el("p", { class: "text-muted" }, "Enter your own verification code to authorize this recovery action. Never ask the caller for their code."),
      el("div", { class: "field" }, [el("label", { for: code.id }, "Your verification code"), code]),
      el("div", { class: "recovery-step-up__actions" }, [cancel,
        el("button", { type: "submit", class: "btn btn--primary" }, "Continue")]),
    ]);
    const close = openModal({ title: "Verify recovery action", body: form, symbol: "verified_user", onClose: () => resolve(chosen) });
    cancel.addEventListener("click", () => close());
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!code.value.trim()) return;
      chosen = code.value.trim();
      close();
    });
    code.focus();
  });
}

export async function fetchAccountRecoveryDetails({ schoolId, uid }) {
  return callRecoveryApi("get_details", { schoolId, uid });
}

export async function toggleAccountQuarantine({ uid, status, reason }) {
  return callRecoveryApi("toggle_quarantine", { uid, status, reason });
}

export async function wipeAccountSecurity({ uid, schoolId }) {
  return callRecoveryApi("wipe_security", { uid, schoolId });
}

export async function issueTempRecoveryCredentials({ uid, schoolId }) {
  return callRecoveryApi("issue_temp_credentials", { uid, schoolId });
}

/**
 * Opens the interactive Super Admin Incident Response & Account Recovery Modal.
 */
export async function openAccountRecoveryModal(schoolId, uidOrEmail = null, profile = null) {
  const container = el("div", { class: "recovery-panel" });
  
  // Loading placeholder
  const loadingEl = el("div", { class: "recovery-panel__state" }, [
    el("div", { class: "spinner", "aria-hidden": "true" }),
    el("p", { class: "text-muted text-sm" }, "Loading account security details…"),
  ]);
  container.append(loadingEl);

  const close = openModal({ title: "Account recovery", body: container, symbol: "security" });

  try {
    const uid = typeof uidOrEmail === "string" && /^[\w-]{1,128}$/.test(uidOrEmail) ? uidOrEmail : undefined;
    const details = await fetchAccountRecoveryDetails({ schoolId, uid });
    container.innerHTML = "";
    renderRecoveryContent(container, details, schoolId, close);
  } catch (err) {
    container.innerHTML = "";
    container.append(
      el("div", { class: "recovery-panel__state" }, [
        icon("error", "text-danger"),
        el("h4", {}, "Could not load account"),
        el("p", { class: "text-muted text-sm" }, err.message || "Account details are unavailable."),
        el("button", { type: "button", class: "btn btn--ghost", onClick: () => close() }, "Close"),
      ])
    );
  }
}

function renderRecoveryContent(container, data, schoolId, modalClose) {
  const { user, trustedDevicesCount, pendingTransfer, schoolName } = data;
  const isSuspended = user.status === "suspended";

  // Header status banner
  const statusBanner = el("div", { class: `recovery-panel__status recovery-panel__status--${isSuspended ? "suspended" : "active"}` }, [
    el("div", {}, [
      el("div", { class: "recovery-panel__identity" }, [
        icon(isSuspended ? "shield_lock" : "verified_user", isSuspended ? "text-danger" : "text-success"),
        user.fullName || "Administrator",
      ]),
      el("div", { class: "text-xs text-muted" }, `${user.email} • ${schoolName}`),
      user.freezeReason ? el("div", { class: "recovery-panel__reason" }, `Reason: ${user.freezeReason}`) : "",
    ]),
    el("span", {
      class: `badge badge--${isSuspended ? "danger" : "success"}`,
    }, isSuspended ? "Suspended" : "Active"),
  ]);
  container.append(statusBanner);

  // Security posture audit pills
  const statsGrid = el("div", { class: "recovery-panel__stats" }, [
    el("div", { class: "recovery-panel__stat" }, [
      el("div", { class: "text-xs text-muted" }, "Trusted devices"),
      el("div", { class: "recovery-panel__stat-value" }, trustedDevicesCount),
    ]),
    el("div", { class: "recovery-panel__stat" }, [
      el("div", { class: "text-xs text-muted" }, "Two-factor security"),
      el("div", { class: "recovery-panel__stat-value" },
        user.twoFactorEnabled ? "Enabled" : "Off"
      ),
    ]),
    el("div", { class: "recovery-panel__stat" }, [
      el("div", { class: "text-xs text-muted" }, "Ownership transfer"),
      el("div", { class: "recovery-panel__stat-value" },
        pendingTransfer ? "Pending" : "None"
      ),
    ]),
  ]);
  container.append(statsGrid);

  // Pending Transfer Alarm if present
  if (pendingTransfer) {
    const ptAlert = el("div", { class: "recovery-panel__alert" }, [
      el("strong", {}, "Pending ownership transfer. "),
      `A transfer to ${pendingTransfer.newAdmin?.email || "an unknown address"} is pending. Resetting account security will cancel it.`
    ]);
    container.append(ptAlert);
  }

  // Action Panel
  const actionsWrap = el("div", { class: "recovery-panel__actions" });
  actionsWrap.append(el("h4", {}, "Recovery actions"));

  // Action A: Quarantine / Reinstate
  const quarantineBtn = el("button", {
    type: "button",
    class: `btn btn--${isSuspended ? "success" : "danger"} btn--block`,
    onClick: async (e) => {
      const nextStatus = isSuspended ? "active" : "suspended";
      const confirmMsg = isSuspended
        ? `Reinstate active access for ${user.email}?`
        : `Suspend ${user.email}? This ends active sessions and blocks further account activity.`;
      const button = e.currentTarget;
      if (!await confirmAction({ title: isSuspended ? "Restore access?" : "Suspend account?", message: confirmMsg, label: isSuspended ? "Restore access" : "Suspend account", danger: !isSuspended })) return;
      const restore = busyButton(button, "Updating…");
      try {
        await toggleAccountQuarantine({ uid: user.uid, status: nextStatus, reason: "Super Admin Recovery Action" });
        toast(isSuspended ? "Account access restored." : "Account suspended.", "success");
        user.status = nextStatus;
        user.freezeReason = null;
        container.innerHTML = "";
        renderRecoveryContent(container, { user, trustedDevicesCount, pendingTransfer, schoolName }, schoolId, modalClose);
      } catch (err) {
        if (err.message !== "Recovery cancelled.") toast(err.message || "Could not update account access.", "error");
        restore();
      }
    },
  }, [icon(isSuspended ? "lock_open" : "power_settings_new"), isSuspended ? "Restore account access" : "Suspend account access"]);

  // Action B: Wipe Hacker Setup (2FA, Trusted Devices, Pending Transfers)
  const wipeBtn = el("button", {
    type: "button",
    class: "btn btn--tonal btn--block",
    onClick: async (e) => {
      const button = e.currentTarget;
      if (!await confirmAction({ title: "Reset account security?", message: `Remove all trusted devices and disable two-factor authentication for ${user.email}? This also cancels pending ownership transfers.`, label: "Reset security", danger: true })) return;
      const restore = busyButton(button, "Resetting security…");
      try {
        await wipeAccountSecurity({ uid: user.uid, schoolId });
        toast("Account security reset. Trusted devices, two-factor security and pending transfers were cleared.", "success");
        user.twoFactorEnabled = false;
        container.innerHTML = "";
        renderRecoveryContent(container, { user, trustedDevicesCount: 0, pendingTransfer: null, schoolName }, schoolId, modalClose);
      } catch (err) {
        if (err.message !== "Recovery cancelled.") toast(err.message || "Could not reset account security.", "error");
        restore();
      }
    },
  }, [icon("device_reset"), "Reset two-factor security and devices"]);

  // Action C: Issue Clean Temporary Password
  const tempCredsBtn = el("button", {
    type: "button",
    class: "btn btn--primary btn--block",
    onClick: async (e) => {
      const confirmMsg = `Issue a temporary password for ${user.email}? This resets the password, ends existing sessions, clears two-factor security and trusted devices, and requires a new password at the next sign-in.`;
      const button = e.currentTarget;
      if (!await confirmAction({ title: "Issue temporary password?", message: confirmMsg, label: "Issue password", danger: true })) return;
      const restore = busyButton(button, "Issuing temporary password…");
      try {
        const creds = await issueTempRecoveryCredentials({ uid: user.uid, schoolId });
        toast("Temporary password issued.", "success");
        showCredentialsModal(creds, modalClose);
      } catch (err) {
        if (err.message !== "Recovery cancelled.") toast(err.message || "Could not issue a temporary password.", "error");
        restore();
      }
    },
  }, [icon("key"), "Issue temporary password"]);

  actionsWrap.append(quarantineBtn, wipeBtn, tempCredsBtn);
  container.append(actionsWrap);
}

function showCredentialsModal(creds, parentModalClose) {
  if (parentModalClose) parentModalClose();

  const wrap = el("div", { class: "recovery-result" }, [
    el("div", { class: "recovery-result__success" }, [
      el("div", { class: "recovery-result__icon" }, [
        icon("lock_reset"),
      ]),
      el("h4", {}, "Temporary password issued"),
      el("p", { class: "text-sm text-muted" }, "Share this password with the verified school administrator through a trusted channel."),
    ]),

    el("div", { class: "recovery-result__credentials" }, [
      el("div", {}, [
        el("div", { class: "text-xs text-muted" }, "Sign-in email"),
        el("div", { class: "recovery-result__email" }, creds.email),
      ]),
      el("div", {}, [
        el("label", { class: "text-xs text-muted", for: "recov-temp-pw" }, "Temporary password"),
        el("div", { class: "recovery-result__password" }, [
          el("input", {
            type: "text",
            readonly: "true",
            value: creds.tempPassword,
            id: "recov-temp-pw",
            "aria-label": "Temporary password",
          }),
          el("button", {
            type: "button",
            class: "btn btn--tonal btn--sm",
            onClick: async () => {
              const input = document.getElementById("recov-temp-pw");
              input.select();
              try {
                await navigator.clipboard.writeText(creds.tempPassword);
                toast("Temporary password copied.", "success");
              } catch {
                toast("Select and copy the password manually.", "info");
              }
            },
          }, [icon("content_copy"), "Copy"]),
        ]),
      ]),
    ]),

    el("div", { class: "recovery-result__note" }, [
      el("strong", {}, "Next sign-in: "),
      "The administrator must set a new password. Previous sessions, trusted devices and two-factor settings have been cleared."
    ]),

    el("button", {
      type: "button",
      class: "btn btn--primary btn--block",
      onClick: () => credsClose(),
    }, "Done"),
  ]);

  const credsClose = openModal({ title: "Temporary password", body: wrap, symbol: "key" });
}
