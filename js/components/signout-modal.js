import { el, toast } from "../utils.js";
import { offlineState } from "../services/offline-store.js";
import { logout } from "../services/auth.service.js";

/**
 * Displays a centered, non-dismissible modal with a rotating spinner
 * informing the user that their session is being securely ended.
 * Returns a teardown function.
 */
export function showSignoutOverlay() {
  const existing = document.querySelector(".signout-modal-backdrop");
  if (existing) return () => existing.remove();

  const backdrop = el("div", { class: "signout-modal-backdrop" });
  const card = el("div", {
    class: "signout-modal-card",
    role: "alertdialog",
    "aria-modal": "true",
    "aria-busy": "true",
  }, [
    el("div", { class: "spinner" }),
    el("h3", { class: "signout-modal-title" }, "Signing you out…"),
    el("p", { class: "signout-modal-sub" }, "Please wait while we securely end your session."),
  ]);

  backdrop.append(card);

  // Non-dismissible: intercept backdrop clicks and keyboard events
  backdrop.addEventListener("click", (e) => {
    e.stopPropagation();
    e.preventDefault();
  });

  const blockKeys = (e) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("keydown", blockKeys, true);

  document.body.append(backdrop);

  return () => {
    window.removeEventListener("keydown", blockKeys, true);
    backdrop.remove();
  };
}

/**
 * Signs out the user with the non-dismissible loading pop-up and redirects to /login.
 */
export async function signOutWithFeedback() {
  if (offlineState().pending && !window.confirm(
    "Signing out removes unsynced marks and attendance from this device. Cancel to reconnect and sync first. Discard these edits and sign out?"
  )) return;
  // Close any open profile dropdown
  for (const dropdown of document.querySelectorAll(".topbar__profile-dropdown.open")) {
    dropdown.classList.remove("open");
  }

  const removeOverlay = showSignoutOverlay();

  try {
    // Run logout and guarantee at least 700ms so user gets clear visual confirmation
    await Promise.all([
      logout(),
      new Promise((resolve) => setTimeout(resolve, 700)),
    ]);
    location.hash = "/login";
  } catch (err) {
    console.error("Signout error:", err);
    toast("Could not sign out. Please try again.", "error");
  } finally {
    setTimeout(() => removeOverlay(), 350);
  }
}
