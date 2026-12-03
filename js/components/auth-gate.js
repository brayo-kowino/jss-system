// ==========================================================================
// Auth gate screens: device-approval wait + 2FA code entry.
// ==========================================================================
// Originally these only rendered from views/login.js, right after the
// login form's submit handler got a needsApproval/needs2FA flag back from
// login(). That flag is a one-time signal from a single function call - it
// says nothing about the state of the world on the NEXT navigation, page
// refresh, or the router's independent onAuthStateChanged-driven render.
// Firebase Auth's own session is already fully live at that point
// regardless of these flags (see auth.service.js's login() - the
// signInWithEmailAndPassword call above the device/2FA checks always
// succeeds), so nothing stopped router.js from mounting the full app shell
// underneath/instead the moment the page re-rendered for any other reason.
// That's what let an unapproved device reach the dashboard (and its own
// pending-approval modal) directly.
//
// Now router.js calls getAuthGateStatus() (auth.service.js) on every
// protected-route render and, if it's non-null, renders one of these two
// screens INSTEAD of the shell - so the gate is enforced continuously, not
// just at the instant of form submission.
// ==========================================================================

import { watchLoginApproval, redeemLoginApproval } from "../services/login-approval.service.js";
import { validate2FALogin, is2FAEnabled, mark2FAVerifiedThisSession } from "../services/two-factor.service.js";
import { generateDeviceFingerprint, getDeviceInfo } from "../services/device.service.js";
import { logout, refreshCurrentSchool } from "../services/auth.service.js";
import { el, icon, toast, busyButton } from "../utils.js";

// ===========================================================================
// Device-registration error gate.
// Rendered when the /device-register edge function returns a 5xx (e.g. the
// failed on the server side). The user IS authenticated with Firebase, but
// GOOGLE_SERVICE_ACCOUNT_KEY env var is missing, or the Firestore transaction
// no deviceApprovedUntil claim was minted — so opening the shell would just
// give them a view where every Firestore call fails with permission-denied.
// A clear retry screen is better than a broken shell, a silent data-fail
// loop, or a full fatal crash.
//
// Security note: this is not a gate bypass. The claim absence means
// firestore.rules' isFullyVerified() still denies all protected reads/writes
// server-side. The only thing "letting them in past this screen" would do is
// show them an empty, broken shell — the actual data boundary is enforced
// independently by Google's infrastructure.
// ===========================================================================
export function renderRegistrationErrorGate() {
  const app = document.getElementById("app");
  if (!app) return;

  app.innerHTML = "";
  document.body.style.overflow = "hidden";

  const backdrop = el("div", {
    class: "modal-backdrop",
    style: "cursor:default;",
  });
  const modal = el("div", {
    class: "modal",
    style: "max-width:460px;width:calc(100% - 32px);text-align:center;",
  });
  const iconWrap = el("div", {
    style: "width:64px;height:64px;margin:0 auto 16px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:var(--color-warning-bg,#fef3c7);color:var(--color-warning,#d97706);",
  }, [icon("cloud_off", "")]);

  const reloadBtn = el("button", { class: "btn btn--primary", style: "margin-top:20px;" }, [
    icon("refresh"), " Reload & Retry",
  ]);
  reloadBtn.addEventListener("click", () => location.reload());

  modal.append(
    iconWrap,
    el("h2", { style: "margin:0 0 10px;font-size:20px;" }, "Device Registration Failed"),
    el("p", { style: "margin:0 0 8px;color:var(--color-text-muted,#64748b);line-height:1.6;" },
      "We couldn't register this device with the server right now. This is a temporary server-side issue — your account and data are untouched."
    ),
    el("p", { style: "margin:0;color:var(--color-text-muted,#64748b);line-height:1.6;font-size:0.875rem;" },
      "If this keeps happening, ask your platform administrator to check the Netlify function logs for a 500 error on /device-register."
    ),
    reloadBtn,
  );
  backdrop.append(modal);
  app.append(backdrop);
}

export function renderDeviceLimitGate(gate) {
  const app = document.getElementById("app");
  if (!app) return;

  app.innerHTML = "";
  document.body.style.overflow = "hidden";

  const backdrop = el("div", {
    class: "modal-backdrop",
    style: "cursor:default;",
  });
  const modal = el("div", {
    class: "modal",
    style: "max-width:460px;width:calc(100% - 32px);text-align:center;",
  });
  const iconWrap = el("div", {
    style: "width:64px;height:64px;margin:0 auto 16px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:var(--color-danger-bg,#fee2e2);color:var(--color-danger,#dc2626);",
  }, [icon("devices", "")]);
  modal.append(
    el("h2", { style: "margin:0 0 10px;font-size:20px;" }, "Trusted Device Limit Reached"),
    iconWrap,
    el("p", { style: "margin:0;color:var(--color-text-muted,#64748b);line-height:1.6;" },
      `This account has reached its limit of ${gate.limit || 5} trusted devices. Contact your administrator to review or remove a registered device.`
    ),
  );
  backdrop.append(modal);
  app.append(backdrop);
}

// ===========================================================================
// Awaiting-approval gate.
// Rendered when an admin/super_admin logs in from an unrecognized device.
// Shows device details and a live spinner while waiting for the primary
// device's holder to approve or deny the login attempt.
//
// @param {Object} gate - { uid, approvalId, fingerprint, deviceInfo }
// @param {Function} onDone - called once the gate clears (approved, and if
//   applicable, 2FA also passed) so the caller can proceed past it.
// ===========================================================================
export function renderApprovalGate(gate, onDone) {
  const app = document.getElementById("app");
  app.innerHTML = "";

  const di = gate.deviceInfo || {};
  const now = new Date();
  const timeStr = now.toLocaleString();

  const wrap = el("div", { class: "approval-wait" });
  wrap.append(
    el("span", { class: "material-symbols-rounded approval-wait__icon" }, "devices"),
    el("h1", { class: "approval-wait__title" }, "New Device Detected"),
    el("p", { class: "approval-wait__sub" }, "A login approval request has been sent to your primary device. Please approve the login from there to continue."),
    el("div", { class: "approval-wait__device-card" }, [
      el("div", { class: "approval-wait__device-row" }, [el("span", {}, "Request reference"), el("code", { style: "overflow-wrap:anywhere" }, gate.approvalId)]),
      el("div", { class: "approval-wait__device-row" }, [icon("computer"), el("span", { class: "approval-wait__device-label" }, "Device:"), el("span", {}, di.deviceName || "Unknown")]),
      el("div", { class: "approval-wait__device-row" }, [icon("aspect_ratio"), el("span", { class: "approval-wait__device-label" }, "Screen:"), el("span", {}, di.screenRes || "Unknown")]),
      el("div", { class: "approval-wait__device-row" }, [icon("schedule"), el("span", { class: "approval-wait__device-label" }, "Time:"), el("span", {}, timeStr)]),
      el("div", { class: "approval-wait__device-row" }, [icon("public"), el("span", { class: "approval-wait__device-label" }, "Timezone:"), el("span", {}, di.timezone || "Unknown")]),
    ]),
    el("div", { class: "approval-wait__spinner" }, [el("span", { class: "spinner spinner--md spinner--dark" })]),
    el("p", { class: "text-muted text-sm" }, "Waiting for approval..."),
  );

  const statusEl = el("div", { id: "approval-status" });
  wrap.append(statusEl);

  const actionsWrap = el("div", { style: "display:flex;gap:12px;justify-content:center;margin-top:20px;flex-wrap:wrap;align-items:center;" });
  const cancelBtn = el("button", { class: "btn btn--outline approval-wait__cancel" }, "Cancel & Sign Out");
  const refreshBtn = el("button", { class: "btn btn--subtle btn--sm", style: "display:inline-flex;align-items:center;gap:6px;" }, [
    icon("refresh"),
    el("span", {}, "Check for Updates / Refresh"),
  ]);
  actionsWrap.append(cancelBtn, refreshBtn);
  wrap.append(actionsWrap);

  refreshBtn.addEventListener("click", async () => {
    busyButton(refreshBtn, true, "Checking…");
    const { forceHardRefresh } = await import("../services/version.service.js");
    await forceHardRefresh({ reason: "approval_gate_manual_refresh" });
  });

  app.appendChild(wrap);

  // Real-time listener: watch for the approval doc to be updated to
  // "approved" or "denied". That write can now only ever have come from
  // login-approval-approve.ts (service-account credential) - see that
  // file's header - so this listener is safe to trust for UI purposes.
  const unsubscribe = watchLoginApproval(gate.uid, gate.approvalId, async (approval) => {
    if (!approval) return;
    if (approval.status === "approved") {
      unsubscribe();
      // Redeem the approval server-side - this independently re-verifies
      // the approval doc (not just the status this listener happened to
      // observe) before registering the device as trusted.
      try {
        const fingerprint = gate.fingerprint || generateDeviceFingerprint();
        const deviceInfo = gate.deviceInfo || getDeviceInfo();
        await redeemLoginApproval(gate.uid, gate.approvalId, fingerprint, deviceInfo);
      } catch (e) {
        console.error("Failed to redeem approved device:", e);
        statusEl.innerHTML = "";
        statusEl.append(
          el("p", { class: "approval-wait__denied", style: "color: var(--color-red);" }, "Failed to finalize approval. If on localhost, ensure you are running 'netlify dev' to support Edge Functions.")
        );
        return; // Halt here so we don't call onDone() and trigger an infinite loop
      }
      if (await is2FAEnabled(gate.uid)) {
        renderTwoFactorGate({ uid: gate.uid }, onDone);
        return;
      }
      await refreshCurrentSchool();
      toast("Login approved! Welcome in.", "success");
      onDone();
    } else if (approval.status === "denied") {
      unsubscribe();
      statusEl.innerHTML = "";
      statusEl.append(
        el("p", { class: "approval-wait__denied" }, "Login was denied from the primary device."),
      );
      // Sign out after a short delay so the message is visible
      setTimeout(async () => {
        await logout();
        window.location.hash = "#/login";
      }, 3000);
    }
  });

  cancelBtn.addEventListener("click", async () => {
    unsubscribe();
    const { signOutWithFeedback } = await import("./signout-modal.js");
    await signOutWithFeedback();
  });
}

// ===========================================================================
// Two-factor authentication gate.
// Rendered when an admin/super_admin with 2FA enabled is on a trusted
// device but hasn't verified a code yet this browser session.
//
// @param {Object} gate - { uid }
// @param {Function} onDone - called once a valid code is entered.
// ===========================================================================
export function renderTwoFactorGate(gate, onDone) {
  const app = document.getElementById("app");
  app.innerHTML = "";

  const wrap = el("div", { class: "twofa-gate" });
  const card = el("div", { class: "twofa-gate__card" });

  const codeInput = el("input", {
    class: "twofa-gate__input",
    type: "text",
    maxlength: "6",
    placeholder: "000000",
    autocomplete: "one-time-code",
    inputmode: "numeric",
    pattern: "[0-9]*",
  });
  const errorEl = el("div", { class: "twofa-gate__error" });
  const submitBtn = el("button", { class: "btn btn--primary btn--block" }, "Verify");
  const backupLink = el("a", { href: "#", class: "twofa-gate__backup-link" }, "Use a backup code instead");

  card.append(
    el("span", { class: "material-symbols-rounded twofa-gate__icon" }, "lock"),
    el("h2", { class: "twofa-gate__title" }, "Two-Factor Authentication"),
    el("p", { class: "twofa-gate__sub" }, "Enter the 6-digit code from your authenticator app."),
    codeInput,
    errorEl,
    submitBtn,
    backupLink,
  );

  const cancelBtn = el("button", { class: "btn btn--outline", style: "margin-top:16px;" }, "Cancel & Sign Out");
  wrap.append(card, cancelBtn);
  app.appendChild(wrap);

  setTimeout(() => codeInput.focus(), 100);

  codeInput.addEventListener("input", () => {
    codeInput.value = codeInput.value.replace(/[^0-9]/g, "");
    if (codeInput.value.length === 6) {
      submitBtn.click();
    }
  });

  submitBtn.addEventListener("click", async () => {
    errorEl.textContent = "";
    const code = codeInput.value.trim();
    if (code.length < 6) {
      errorEl.textContent = "Enter the full 6-digit code.";
      return;
    }
    const restore = busyButton(submitBtn, "Verifying…");
    try {
      const valid = await validate2FALogin(gate.uid, code);
      if (valid) {
        mark2FAVerifiedThisSession(gate.uid);
        await refreshCurrentSchool();
        restore();
        toast("Verified! Welcome in.", "success");
        onDone();
      } else {
        errorEl.textContent = "Invalid code. Please try again.";
        codeInput.value = "";
        codeInput.focus();
        restore();
      }
    } catch (err) {
      errorEl.textContent = err.message || "Verification failed. Please try again.";
      restore();
    }
  });

  cancelBtn.addEventListener("click", async () => {
    const { signOutWithFeedback } = await import("./signout-modal.js");
    await signOutWithFeedback();
  });

  backupLink.addEventListener("click", (e) => {
    e.preventDefault();
    codeInput.setAttribute("maxlength", "8");
    codeInput.setAttribute("placeholder", "ABCD1234");
    codeInput.setAttribute("inputmode", "text");
    codeInput.removeAttribute("pattern");
    codeInput.value = "";
    codeInput.focus();
    backupLink.textContent = "Enter authenticator code";
    backupLink.addEventListener("click", (e2) => {
      e2.preventDefault();
      codeInput.setAttribute("maxlength", "6");
      codeInput.setAttribute("placeholder", "000000");
      codeInput.setAttribute("inputmode", "numeric");
      codeInput.setAttribute("pattern", "[0-9]*");
      codeInput.value = "";
      codeInput.focus();
      backupLink.textContent = "Use a backup code instead";
    }, { once: true });
  });
}
