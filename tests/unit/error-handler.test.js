import { expect, it, vi } from "vitest";
import { getStoredErrors, initErrorHandling } from "../../js/error-handler.js";

vi.mock("../../js/services/connectivity.js", () => ({ startConnectivityMonitor: vi.fn() }));
vi.mock("../../js/firebase-config.js", () => ({ db: {} }));
vi.mock("../../js/services/auth.service.js", () => ({ getCurrentProfile: () => null }));

function rejection(message) {
  return Object.assign(new Event("unhandledrejection", { cancelable: true }), { reason: new Error(message) });
}

it("keeps the sign-in gate mounted when reCAPTCHA times out and still reports real startup failures", () => {
  const originalConsole = { warn: console.warn, error: console.error };
  document.body.innerHTML = '<div id="app"><div class="approval-wait">Waiting for approval</div></div>';
  localStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    initErrorHandling();
    const timeout = rejection("reCAPTCHA Timeout (23)");
    window.dispatchEvent(timeout);
    expect(timeout.defaultPrevented).toBe(true);
    expect(document.querySelector(".approval-wait")).toBeTruthy();
    expect(document.querySelector(".error-screen")).toBeNull();
    expect(getStoredErrors().at(-1)).toMatchObject({ kind: "timeout", severity: "warning" });

    window.dispatchEvent(rejection("Router startup failed"));
    expect(document.querySelector(".error-card--fatal")).toBeTruthy();
    expect(getStoredErrors().at(-1)).toMatchObject({ severity: "critical" });
  } finally {
    Object.assign(console, originalConsole);
    vi.restoreAllMocks();
  }
});
