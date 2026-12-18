import { watchPendingApprovals, approveLogin, denyLogin } from "../services/login-approval.service.js";
import { generateDeviceFingerprint } from "../services/device.service.js";
import { is2FAEnabled, verify2FAForStepUp } from "../services/two-factor.service.js";
import { el, icon, toast, toDate } from "../utils.js";

const dismissedApprovals = new Set();

// Shows the new-device login approval modal on the primary (admin) device.
export async function showApprovalModal(approval, profile, isCurrent = () => true) {
  // Don't stack duplicate modals for the same approval
  if (document.getElementById("jss-approval-modal")) return;

  // Do NOT show approval modal on the device that originated the login request.
  // The requesting device should only display the waiting screen.
  const currentFingerprint = generateDeviceFingerprint();
  if (approval.deviceFingerprint && approval.deviceFingerprint === currentFingerprint) {
    return;
  }

  const requestedAt = approval.requestedAt?.toDate
    ? approval.requestedAt.toDate().toLocaleString()
    : (approval.requestedAt?.seconds ? new Date(approval.requestedAt.seconds * 1000).toLocaleString() : (typeof approval.requestedAt === 'string' ? new Date(approval.requestedAt).toLocaleString() : new Date().toLocaleString()));

  // /login-approval-approve.ts requires a fresh 2FA code on this call when
  // the account has 2FA enabled - check once up front so the modal can
  // show the code field only when it's actually needed.
  const needsCode = await is2FAEnabled(profile.uid).catch(() => false);
  if (!isCurrent() || document.getElementById("jss-approval-modal")) return;

  const overlay = el("div", { class: "approval-modal-overlay", id: "jss-approval-modal" });
  const modal = el("div", { class: "approval-modal", style: "position:relative;" });

  const closeBtn = el("button", {
    type: "button",
    class: "approval-modal__close",
    style: "position:absolute;top:12px;right:12px;background:none;border:none;cursor:pointer;font-size:20px;color:#888;line-height:1;padding:4px 8px;",
    title: "Dismiss (You can still approve from Settings)",
    onClick: () => {
      dismissedApprovals.add(approval.id);
      overlay.remove();
    }
  }, "✕");

  modal.append(
    closeBtn,
    el("div", { class: "approval-modal__header" }, [
      icon("security"),
      el("div", {}, [
        el("div", { class: "approval-modal__title" }, "New Device Login Detected"),
        el("div", { class: "approval-modal__subtitle" }, "Someone is trying to sign in to your account from a new device."),
      ]),
    ]),
    el("div", { class: "approval-modal__device-info" }, [
      el("div", { class: "approval-modal__device-row" }, [
        icon("computer"),
        el("span", { class: "approval-modal__device-label" }, "Device:"),
        el("span", {}, approval.deviceName || "Unknown"),
      ]),
      el("div", { class: "approval-modal__device-row" }, [
        icon("aspect_ratio"),
        el("span", { class: "approval-modal__device-label" }, "Screen:"),
        el("span", {}, approval.screenRes || "Unknown"),
      ]),
      el("div", { class: "approval-modal__device-row" }, [
        icon("public"),
        el("span", { class: "approval-modal__device-label" }, "Timezone:"),
        el("span", {}, approval.timezone || "Unknown"),
      ]),
      el("div", { class: "approval-modal__device-row" }, [
        icon("schedule"),
        el("span", { class: "approval-modal__device-label" }, "Time:"),
        el("span", {}, requestedAt),
      ]),
    ]),
  );

  const errorEl = el("p", { class: "approval-modal__error", style: "color:#c0392b;min-height:18px;margin:4px 0;" }, "");
  let codeInput = null;
  if (needsCode) {
    modal.append(
      el("div", { class: "approval-modal__2fa" }, [
        el("label", { class: "approval-modal__device-label" }, "Confirm with your 2FA code to approve or deny:"),
      ]),
    );
    codeInput = el("input", {
      type: "text", inputmode: "numeric", maxlength: "6", placeholder: "6-digit code",
      class: "approval-modal__code-input",
    });
    modal.append(codeInput, errorEl);
  } else {
    modal.append(errorEl);
  }

  const approveBtn = el("button", { class: "btn btn--primary" }, [icon("check"), " Approve"]);
  const denyBtn = el("button", { class: "btn btn--danger" }, [icon("block"), " Deny"]);
  const actions = el("div", { class: "approval-modal__actions" }, [denyBtn, approveBtn]);
  modal.append(actions);

  // Resolves the step-up token when 2FA is required, or undefined when
  // it isn't. Returns null (and shows an error) if the code was wrong.
  async function resolveStepUpToken() {
    if (!needsCode) return undefined;
    const code = (codeInput?.value || "").trim();
    if (code.length < 6) {
      errorEl.textContent = "Enter your 6-digit code first.";
      return null;
    }
    try {
      const data = await verify2FAForStepUp(code);
      return data.stepUpToken;
    } catch (err) {
      errorEl.textContent = "Invalid code. Please try again.";
      return null;
    }
  }

  approveBtn.addEventListener("click", async () => {
    errorEl.textContent = "";
    const stepUpToken = await resolveStepUpToken();
    if (stepUpToken === null) return; // error already shown, nothing disabled yet
    approveBtn.disabled = true;
    denyBtn.disabled = true;
    approveBtn.textContent = "Approving…";
    try {
      await approveLogin(profile.uid, approval.id, currentFingerprint, stepUpToken);
      toast("Login approved. The new device can now access the account.", "success");
    } catch (err) {
      toast(err.message || "Failed to approve login. Try again.", "error");
      approveBtn.disabled = false;
      denyBtn.disabled = false;
      approveBtn.textContent = "Approve";
      return;
    }
    overlay.remove();
  });

  denyBtn.addEventListener("click", async () => {
    errorEl.textContent = "";
    const stepUpToken = await resolveStepUpToken();
    if (stepUpToken === null) return;
    approveBtn.disabled = true;
    denyBtn.disabled = true;
    denyBtn.textContent = "Denying…";
    try {
      await denyLogin(profile.uid, approval.id, currentFingerprint, stepUpToken);
      toast("Login denied. The device has been blocked.", "info");
    } catch (err) {
      toast(err.message || "Failed to deny login. Try again.", "error");
      approveBtn.disabled = false;
      denyBtn.disabled = false;
      denyBtn.textContent = "Deny";
      return;
    }
    overlay.remove();
  });

  overlay.append(modal);
  document.body.appendChild(overlay);
}

export function watchDeviceApprovals(profile) {
  dismissedApprovals.clear();
  let revision = 0;
  const unsubscribe = watchPendingApprovals(profile.uid, (pending = []) => {
    const current = ++revision;
    document.getElementById("jss-approval-modal")?.remove();
    const newest = pending.filter(request => request.expiresAt > Date.now() && !dismissedApprovals.has(request.id))
      .sort((a, b) => (toDate(b.requestedAt)?.getTime() || 0) - (toDate(a.requestedAt)?.getTime() || 0))[0];
    if (newest) void showApprovalModal(newest, profile, () => current === revision);
  }, error => console.warn("Login approval updates unavailable:", error));
  return () => {
    revision++;
    unsubscribe();
    document.getElementById("jss-approval-modal")?.remove();
  };
}
