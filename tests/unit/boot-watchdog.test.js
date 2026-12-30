import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const html = readFileSync("app/index.html", "utf8");
const watchdogScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .find(([, script]) => script.includes("window.__jssBootFailed = bootFailed"))[1];
const recoveryMarkup = html.match(/<section class="boot-recovery"[\s\S]*?<\/section>/)[0];

function startWatchdog({ online = true, href = "https://example.test/app/?school=test#/login" } = {}) {
  document.body.innerHTML = '<main id="app"></main><div id="splash-connection-status" hidden></div>' + recoveryMarkup;
  const browser = new EventTarget();
  const location = { href, replace: vi.fn() };
  const history = { state: null, replaceState: vi.fn() };
  const navigator = { onLine: online };
  runInNewContext(watchdogScript, {
    window: browser, document, location, history, navigator, URL, Event, setTimeout, clearTimeout,
  });
  return { browser, location, history, navigator, screen: document.getElementById("boot-recovery") };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("Startup watchdog", () => {
  it("retries after increasing delays and preserves the school and route between loads", () => {
    let href;
    for (const [index, delay] of [1000, 3000, 7000].entries()) {
      const page = startWatchdog({ href });
      page.browser.__jssBootFailed();
      expect(page.screen.textContent).toContain("Reconnecting to Eeskia");
      vi.advanceTimersByTime(delay - 1);
      expect(page.location.replace).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(page.location.replace).toHaveBeenCalledOnce();
      [href] = page.location.replace.mock.calls[0];
      const next = new URL(href);
      expect(next.searchParams.get("_boot_retry")).toBe(String(index + 1));
      expect(next.searchParams.get("school")).toBe("test");
      expect(next.hash).toBe("#/login");
    }

    const exhausted = startWatchdog({ href });
    exhausted.browser.__jssBootFailed();
    vi.advanceTimersByTime(90_000);
    expect(exhausted.screen.querySelector("h2").textContent).toBe("Eeskia couldn’t load");
    expect(exhausted.location.replace).not.toHaveBeenCalled();
    exhausted.screen.querySelector("button").click();
    expect(new URL(exhausted.location.replace.mock.calls[0][0]).searchParams.get("_boot_retry")).toBe("0");
  });

  it("shows a waiting message and keeps booting beyond the former deadline", () => {
    const page = startWatchdog();
    vi.advanceTimersByTime(180_000);
    expect(document.getElementById("splash-connection-status").textContent).toBe("Still working…");
    expect(page.screen.hidden).toBe(true);
    expect(page.location.replace).not.toHaveBeenCalled();
    page.browser.__jssBootOk();
    expect(document.getElementById("app").hidden).toBe(false);
  });

  it("waits eight seconds and only names a slow connection after a confirmed probe result", () => {
    const { browser, navigator } = startWatchdog();
    const status = document.getElementById("splash-connection-status");
    const check = vi.fn();
    browser.addEventListener("connection-suspect", check);
    vi.advanceTimersByTime(7999);
    expect(status.hidden).toBe(true);
    expect(check).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(check).toHaveBeenCalledOnce();
    expect(status.textContent).toBe("Still working…");

    browser.dispatchEvent(new CustomEvent("connection-probe-result", { detail: { slow: true } }));
    expect(status.textContent).toContain("connection to Eeskia is slow");
    navigator.onLine = false;
    browser.dispatchEvent(new Event("offline"));
    expect(status.textContent).toContain("Connection lost");
    navigator.onLine = true;
    browser.dispatchEvent(new Event("online"));
    expect(status.textContent).toBe("Still working…");
  });

  it("waits for connectivity before spending a retry", () => {
    const { browser, location, navigator, screen } = startWatchdog({ online: false });
    browser.__jssBootFailed();
    vi.advanceTimersByTime(90_000);
    expect(location.replace).not.toHaveBeenCalled();
    expect(screen.querySelector("h2").textContent).toBe("Waiting for a connection");

    navigator.onLine = true;
    browser.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(1000);
    expect(location.replace).toHaveBeenCalledOnce();
  });

  it("cancels recovery and cleans the URL when boot finishes", () => {
    const page = startWatchdog({ href: "https://example.test/app/?school=test&_boot_retry=1&_v=new#/login" });
    page.browser.__jssBootFailed();
    page.browser.__jssBootOk();
    vi.advanceTimersByTime(90_000);
    expect(page.location.replace).not.toHaveBeenCalled();
    expect(page.screen.hidden).toBe(true);
    expect(document.getElementById("app").hidden).toBe(false);
    expect(String(page.history.replaceState.mock.calls[0][2])).toBe("https://example.test/app/?school=test#/login");
    expect(page.browser.__jssBootFailed()).toBe(false);
  });
});
