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
import { signOutWithFeedback } from "./signout-modal.js";
import { el, icon, toast, busyButton } from "../utils.js";

// ===========================================================================
// Device verification retry and sign-in recovery.
// ===========================================================================
export function renderRegistrationErrorGate({ needsSignIn = false } = {}) {
  const app = document.getElementById("app");
  if (!app) return;

  app.innerHTML = "";

  const backdrop = el("div", {
    class: "modal-backdrop",
    style: "cursor:default;",
  });
  const modal = el("div", {
    class: "modal device-gate",
    role: "alertdialog",
    "aria-modal": "true",
    "aria-labelledby": "device-registration-title",
    "aria-describedby": "device-registration-detail",
  });
  const iconWrap = el("div", {
    class: "device-gate__badge", "aria-hidden": "true",
  }, [icon("cloud_off", "")]);

  const reloadBtn = el("button", { type: "button", class: "btn btn--primary" }, [
    icon("refresh"), " Reload & Retry",
  ]);
  reloadBtn.addEventListener("click", () => location.reload());
  const signOutBtn = el("button", { type: "button", class: needsSignIn ? "btn btn--primary" : "btn btn--outline" }, [
    icon("logout"), " Sign out",
  ]);
  signOutBtn.addEventListener("click", async () => {
    const restore = busyButton(signOutBtn, "Signing out…");
    reloadBtn.disabled = true;
    try {
      await signOutWithFeedback();
    } finally {
      restore();
      reloadBtn.disabled = false;
    }
  });

  modal.append(
    iconWrap,
    el("h2", { id: "device-registration-title" }, needsSignIn ? "Sign in again" : "Device verification unavailable"),
    el("p", { id: "device-registration-detail" },
      needsSignIn
        ? "Your current sign-in could not be verified. Sign out to clear this browser’s session and return to login."
        : "We couldn’t verify this device right now. Reload to try again, or sign out and return to login."
    ),
    el("div", { style: "display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:20px;" }, [
      needsSignIn ? null : reloadBtn, signOutBtn,
    ]),
  );
  backdrop.append(modal);
  app.append(backdrop);
  (needsSignIn ? signOutBtn : reloadBtn).focus();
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
    class: "modal device-gate", role: "alertdialog", "aria-modal": "true",
    "aria-labelledby": "device-limit-title", "aria-describedby": "device-limit-description",
  });
  const iconWrap = el("div", {
    class: "device-gate__badge", "aria-hidden": "true",
  }, [icon("devices", "")]);
  modal.append(
    iconWrap,
    el("h2", { id: "device-limit-title" }, "Trusted device limit reached"),
    el("p", { id: "device-limit-description" },
      `This account has reached its limit of ${gate.limit || 5} trusted devices. Contact us at iskify360.tech@gmail.com or visit our support page for assistance with reviewing or removing a registered device.`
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
  const waiting = el("div", {}, [
    el("div", { class: "approval-wait__spinner", "aria-hidden": "true" }, el("span", { class: "spinner spinner--md spinner--dark" })),
    el("p", { class: "text-muted text-sm", role: "status" }, "Waiting for approval…"),
  ]);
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
    waiting,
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
    const restore = busyButton(refreshBtn, "Checking…");
    try {
      const { forceHardRefresh } = await import("../services/version.service.js");
      await forceHardRefresh({ reason: "approval_gate_manual_refresh" });
    } catch (error) {
      console.warn("Couldn't refresh the approval screen.", error);
      showApprovalError("Couldn’t refresh the page. Try again or sign out.");
    } finally {
      restore();
    }
  });

  app.appendChild(wrap);

  function showApprovalError(message) {
    if (!wrap.isConnected) return;
    waiting.remove();
    statusEl.replaceChildren(el("p", { class: "approval-wait__denied", role: "alert" }, message));
  }

  // Real-time listener: watch for the approval doc to be updated to
  // "approved" or "denied". That write can now only ever have come from
  // login-approval-approve.ts (service-account credential) - see that
  // file's header - so this listener is safe to trust for UI purposes.
  const unsubscribe = watchLoginApproval(gate.uid, gate.approvalId, async (approval) => {
    if (!wrap.isConnected) {
      unsubscribe();
      return;
    }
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
        if (await is2FAEnabled(gate.uid)) {
          if (wrap.isConnected) renderTwoFactorGate({ uid: gate.uid }, onDone);
          return;
        }
        await refreshCurrentSchool();
        if (!wrap.isConnected) return;
        toast("Login approved! Welcome in.", "success");
        await onDone();
      } catch (e) {
        console.warn("Couldn’t finish device approval.", e);
        showApprovalError("Couldn’t finish signing in. Refresh to try again, or sign out.");
      }
    } else if (approval.status === "denied") {
      unsubscribe();
      showApprovalError("Login was denied from the primary device.");
      // Sign out after a short delay so the message is visible
      setTimeout(async () => {
        await logout();
        window.location.hash = "#/login";
      }, 3000);
    }
  }, () => {
    showApprovalError("Could not check the approval request. Refresh to try again, or cancel and sign out.");
  });

  cancelBtn.addEventListener("click", async () => {
    unsubscribe();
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
    class: "twofa-gate__input", "aria-label": "Verification code", "aria-describedby": "verification-help",
    type: "text",
    maxlength: "6",
    placeholder: "000000",
    autocomplete: "one-time-code",
    inputmode: "numeric",
    pattern: "[0-9]*",
  });
  const errorEl = el("div", { class: "twofa-gate__error", role: "alert" });
  const instructions = el("p", { class: "twofa-gate__sub", id: "verification-help" });
  let backup = false;
  const submitBtn = el("button", { class: "btn btn--primary btn--block" }, "Verify");
  const backupLink = el("a", { href: "#", class: "twofa-gate__backup-link" }, "Use a backup code instead");

  card.append(
    el("span", { class: "material-symbols-rounded twofa-gate__icon" }, "lock"),
    el("h2", { class: "twofa-gate__title" }, "Verify your sign-in"),
    instructions,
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
    if (backup) {
      codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
      return;
    }
    codeInput.value = codeInput.value.replace(/[^0-9]/g, "");
    if (codeInput.value.length === 6) {
      submitBtn.click();
    }
  });

  submitBtn.addEventListener("click", async () => {
    errorEl.textContent = "";
    const code = codeInput.value.trim();
    if (code.length !== (backup ? 8 : 6)) {
      errorEl.textContent = backup ? "Enter the full 8-character backup code." : "Enter the full 6-digit code.";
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
    await signOutWithFeedback();
  });

  function updateMode() {
    instructions.textContent = backup ? "Enter one of your 8-character backup codes." : "Enter the 6-digit code from your authenticator app.";
    backupLink.textContent = backup ? "Use an authenticator code" : "Use a backup code instead";
    codeInput.maxLength = backup ? 8 : 6;
    codeInput.placeholder = backup ? "ABCD2345" : "000000";
    codeInput.inputMode = backup ? "text" : "numeric";
    codeInput.pattern = backup ? "[A-Za-z0-9]{8}" : "[0-9]{6}";
    codeInput.value = "";
    errorEl.textContent = "";
  }
  updateMode();
  backupLink.addEventListener("click", (e) => {
    e.preventDefault();
    if (submitBtn.disabled) return;
    backup = !backup;
    updateMode();
    codeInput.focus();
  });
}
