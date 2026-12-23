import { afterEach, expect, it, vi } from "vitest";
import { getStoredErrors, initErrorHandling, renderInlineError, showFatalError } from "../../js/error-handler.js";

vi.mock("../../js/services/connectivity.js", () => ({ startConnectivityMonitor: vi.fn() }));
vi.mock("../../js/firebase-config.js", () => ({ db: {} }));
vi.mock("../../js/services/auth.service.js", () => ({ getCurrentProfile: () => null }));

function rejection(message) {
  return Object.assign(new Event("unhandledrejection", { cancelable: true }), { reason: new Error(message) });
}

afterEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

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

    document.getElementById("app").innerHTML = '<div class="admin-console"></div>';
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    document.head.append(stylesheet);
    stylesheet.dispatchEvent(new Event("error"));
    stylesheet.remove();
    expect(document.querySelector(".admin-console")).toBeTruthy();
    expect(getStoredErrors().at(-1)).toMatchObject({ context: { where: "resource-load" }, severity: "warning" });

    document.getElementById("app").replaceChildren();
    window.dispatchEvent(rejection("Router startup failed"));
    expect(document.querySelector(".error-card--fatal")).toBeTruthy();
    expect(getStoredErrors().at(-1)).toMatchObject({ severity: "critical" });
  } finally {
    Object.assign(console, originalConsole);
    vi.restoreAllMocks();
  }
});

it("explains a startup failure with a recovery action and a support reference", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  document.body.innerHTML = '<div id="app"></div>';
  showFatalError(new Error("private startup details"), { where: "app.boot" });

  const card = document.querySelector(".error-card");
  expect(card.querySelector("h2").textContent).toBe("Eeskia couldn’t start");
  expect(card.querySelector(".error-card__message").textContent).toBe("A problem interrupted startup before the workspace was ready.");
  expect(card.textContent).toContain("Reload app");
  expect(card.textContent).toContain("Support reference");
  expect(card.textContent).not.toContain("private startup details");
  expect(card.textContent).not.toContain("action may not have completed");
});

it("names the blocked page and offers navigation instead of retry for restricted access", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  history.replaceState(null, "", "/app/#/marks");
  const page = document.createElement("main");
  document.body.append(page);
  const onRetry = vi.fn();
  renderInlineError(page, Object.assign(new Error("internal permission details"), { code: "permission-denied" }), {
    pageTitle: "Marks", onRetry,
  });

  expect(page.querySelector("h3").textContent).toBe("Access to Marks is restricted");
  expect(page.querySelector('a[href="#/dashboard"]')).toBeTruthy();
  expect(page.textContent).not.toContain("Try again");
  expect(page.textContent).not.toContain("internal permission details");
  expect(onRetry).not.toHaveBeenCalled();
});

it("explains that an uncached page needs a connection and retries the view on request", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const page = document.createElement("main");
  document.body.append(page);
  const onRetry = vi.fn(() => { page.textContent = "Marks register"; });
  renderInlineError(page, Object.assign(new Error("Network unavailable"), { code: "unavailable" }), {
    pageTitle: "Marks", onRetry, offline: true,
  });

  expect(page.querySelector("h3").textContent).toBe("Marks needs a connection");
  expect(page.textContent).not.toContain("Support reference");
  page.querySelector("button").click();
  expect(onRetry).toHaveBeenCalledOnce();
  expect(page.textContent).toBe("Marks register");
});

it("labels a support note as saved without claiming delivery", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  document.body.innerHTML = '<div id="app"></div><div id="toast-root"></div>';
  showFatalError(new Error("startup details"), { where: "app.boot" });
  const report = [...document.querySelectorAll(".error-card button")].find(button => button.textContent.endsWith("Add support note"));
  report.click();
  await vi.dynamicImportSettled();
  const note = document.querySelector("[role=dialog] textarea");
  expect(note, document.getElementById("toast-root").textContent).toBeTruthy();

  const save = [...document.querySelectorAll("[role=dialog] button")].find(button => button.textContent === "Save note");
  expect(save.disabled).toBe(true);
  note.value = "Opening the dashboard";
  note.dispatchEvent(new Event("input"));
  save.click();
  expect(document.querySelector("#toast-root").textContent).toContain("Support note saved");
  expect(document.querySelector("#toast-root").textContent).not.toContain("sent");
  expect(JSON.parse(localStorage.getItem("jss_error_notes_pending")).at(-1).note).toBe("Opening the dashboard");
});
