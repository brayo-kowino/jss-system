import { logout } from "../services/auth.service.js";
import { offlineState } from "../services/offline-store.js";
import { el } from "../utils.js";

let idleWarningTimer = null;
let idleLogoutTimer = null;
let isIdleModalOpen = false;
let showMascot = true;

// 30 minutes total idle time. Warn at 28 mins, logout 2 mins after.
const IDLE_WARNING_MS = 28 * 60 * 1000;
const IDLE_LOGOUT_MS = 2 * 60 * 1000;

function resetIdleTimer() {
  if (isIdleModalOpen) return;
  clearTimeout(idleWarningTimer);
  clearTimeout(idleLogoutTimer);
  idleWarningTimer = setTimeout(showIdleWarning, IDLE_WARNING_MS);
}

function showIdleWarning() {
  const existing = document.getElementById("idle-warning-overlay");
  if (existing) existing.remove();

  isIdleModalOpen = true;
  
  const overlay = el("div", { id: "idle-warning-overlay", class: "approval-modal-overlay", style: "z-index: 9999;" });

  idleLogoutTimer = setTimeout(() => {
    overlay.remove();
    isIdleModalOpen = false;
    void logout({ idle: true }).catch(() => location.reload());
  }, IDLE_LOGOUT_MS);
  const modal = el("div", { class: "approval-modal", style: "text-align: center; max-width: 320px;" });
  
  const mascotWrap = el("div", { style: "margin: -48px auto 16px; width: 80px; height: 80px; border-radius: 50%; background: var(--color-surface); padding: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.1);" });
  mascotWrap.innerHTML = `
    <svg viewBox="0 0 100 100" width="100%" height="100%">
      <path d="M 20 80 Q 20 30 50 30 Q 80 30 80 80" fill="var(--color-primary-700)" />
      <circle cx="35" cy="55" r="12" fill="white" />
      <circle cx="65" cy="55" r="12" fill="white" />
      <circle cx="32" cy="55" r="5" fill="var(--color-ink)" />
      <circle cx="62" cy="55" r="5" fill="var(--color-ink)" />
      <polygon points="45,65 55,65 50,75" fill="var(--color-gold)" />
    </svg>
  `;
  
  modal.append(
    showMascot ? mascotWrap : null,
    el("h3", { style: "margin-bottom: 8px; color: var(--color-ink);" }, "Are you still there?"),
    el("p", { style: "color: var(--color-ink-soft); font-size: var(--fs-sm); margin-bottom: 24px; line-height: 1.5;" }, offlineState().pending
      ? "In 2 minutes your drafts will lock. Sign back in online with the same account to recover them before they expire."
      : "For your security, you will be logged out in 2 minutes due to inactivity."),
    el("button", {
      class: "btn btn--primary",
      style: "width: 100%; justify-content: center;",
      onClick: () => {
        overlay.remove();
        isIdleModalOpen = false;
        resetIdleTimer();
      }
    }, "I'm still here!")
  );
  
  overlay.append(modal);
  document.body.appendChild(overlay);
}

let throttleTimeout = null;
function handleUserActivity() {
  if (throttleTimeout) return;
  throttleTimeout = setTimeout(() => {
    resetIdleTimer();
    throttleTimeout = null;
  }, 1000);
}

let idleListenersAttached = false;
export function startIdleTimeoutWatcher({ mascot = true } = {}) {
  showMascot = mascot;
  if (idleListenersAttached) {
    resetIdleTimer(); // Re-trigger just in case
    return;
  }
  idleListenersAttached = true;
  const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];
  events.forEach(e => document.addEventListener(e, handleUserActivity, { passive: true }));
  resetIdleTimer();
}


export function stopIdleTimeoutWatcher() {
  clearTimeout(throttleTimeout);
  throttleTimeout = null;
  clearTimeout(idleWarningTimer);
  clearTimeout(idleLogoutTimer);
  idleWarningTimer = null;
  idleLogoutTimer = null;
  isIdleModalOpen = false;
  const existing = document.getElementById("idle-warning-overlay");
  if (existing) existing.remove();
  if (idleListenersAttached) {
    const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];
    events.forEach(e => document.removeEventListener(e, handleUserActivity, { passive: true }));
    idleListenersAttached = false;
  }
}
