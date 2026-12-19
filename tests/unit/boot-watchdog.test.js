import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const html = readFileSync("app/index.html", "utf8");
const watchdogScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .find(([, script]) => script.includes("window.__jssBootPing = armTimer"))[1];
const TIMEOUT_MS = 90_000;

function startWatchdog({ online = true, storage = sessionStorage } = {}) {
  document.body.innerHTML = '<main id="app"></main><p id="splash-status"></p>';
  const browser = new EventTarget();
  browser.caches = { keys: vi.fn().mockResolvedValue([]) };
  const location = { reload: vi.fn() };
  const navigator = { onLine: online };
  runInNewContext(watchdogScript, {
    window: browser, document, location, navigator, sessionStorage: storage, setTimeout, clearTimeout,
  });
  return { browser, location, navigator };
}

beforeEach(() => {
  sessionStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("Startup watchdog", () => {
  it("reloads once per failed startup and shows a working manual retry after a second timeout", () => {
    const first = startWatchdog();
    vi.advanceTimersByTime(TIMEOUT_MS);
    expect(first.location.reload).toHaveBeenCalledOnce();
    expect(first.browser.caches.keys).not.toHaveBeenCalled();
    // A late completion from the abandoned page must not reset the retry limit.
    first.browser.__jssBootOk();

    const second = startWatchdog();
    vi.advanceTimersByTime(TIMEOUT_MS);
    expect(second.location.reload).not.toHaveBeenCalled();
    expect(document.querySelector("#app h2").textContent).toBe("Eeskia couldn't start");
    expect(document.querySelector("#app").textContent).not.toContain("Your data is safe");
    document.querySelector("#app button").click();
    expect(second.location.reload).toHaveBeenCalledOnce();
  });

  it("allows another automatic retry after a later page starts successfully", () => {
    const first = startWatchdog();
    vi.advanceTimersByTime(TIMEOUT_MS);
    expect(first.location.reload).toHaveBeenCalledOnce();

    const recovered = startWatchdog();
    recovered.browser.__jssBootOk();
    vi.advanceTimersByTime(TIMEOUT_MS);
    expect(recovered.location.reload).not.toHaveBeenCalled();

    const next = startWatchdog();
    vi.advanceTimersByTime(TIMEOUT_MS);
    expect(next.location.reload).toHaveBeenCalledOnce();
  });

  it("waits for connectivity before spending the automatic retry", () => {
    const { browser, location, navigator } = startWatchdog({ online: false });
    vi.advanceTimersByTime(TIMEOUT_MS);
    expect(location.reload).not.toHaveBeenCalled();
    expect(document.querySelector("#app h2").textContent).toBe("Waiting for a connection");

    navigator.onLine = true;
    browser.dispatchEvent(new Event("online"));
    browser.dispatchEvent(new Event("online"));
    expect(location.reload).toHaveBeenCalledOnce();
  });

  it("uses manual recovery when retry storage is blocked", () => {
    const storage = { setItem: vi.fn(() => { throw new Error("Storage blocked"); }), getItem: () => null };
    const { location } = startWatchdog({ storage });
    vi.advanceTimersByTime(TIMEOUT_MS);
    expect(location.reload).not.toHaveBeenCalled();
    expect(document.querySelector("#app button").textContent).toBe("Reload page");
  });
});
