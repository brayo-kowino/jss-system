import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { confirmOnline, connectionQuality, startConnectivityMonitor } from "../../js/services/connectivity.js";
import { watchSlowOperation } from "../../js/components/slow-operation.js";

let stop;
const recovered = vi.fn();
const advance = ms => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  vi.stubGlobal("fetch", vi.fn());
  recovered.mockClear();
  stop = startConnectivityMonitor(recovered);
});

it("pauses while physically offline and verifies a reconnect exactly once", async () => {
  const online = vi.spyOn(navigator, "onLine", "get");
  const restored = vi.fn();
  window.addEventListener("actually-online", restored);
  online.mockReturnValue(false);
  window.dispatchEvent(new Event("offline"));
  expect(connectionQuality()).toBe("offline");
  await advance(60000);
  expect(fetch).not.toHaveBeenCalled();
  online.mockReturnValue(true);
  fetch.mockResolvedValue({ ok: true });
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("online"));
  expect(connectionQuality()).toBe("reconnecting");
  await advance(60000);
  expect(connectionQuality()).toBe("online");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(restored).toHaveBeenCalledTimes(1);
  window.removeEventListener("actually-online", restored);
});

afterEach(() => {
  window.dispatchEvent(new Event("version-reachable"));
  stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("skips the boot probe when the version check succeeds", async () => {
  window.dispatchEvent(new Event("version-reachable"));
  await advance(60000);
  expect(fetch).not.toHaveBeenCalled();
});

it("shares one slow request and accepts a response after a minute", async () => {
  fetch.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ ok: true }), 60000)));
  await advance(3000);
  const check = confirmOnline();
  await advance(55000);
  expect(connectionQuality()).toBe("slow");
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
  await advance(5000);
  expect(await check).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(connectionQuality()).toBe("online");
  expect(recovered).not.toHaveBeenCalled();
});

it("backs off, announces offline once after three failures and stops on recovery", async () => {
  const offline = vi.fn();
  window.addEventListener("offline", offline);
  fetch.mockRejectedValue(new Error("network"));
  await advance(3000);
  expect(connectionQuality()).toBe("slow");
  await advance(5000);
  expect(connectionQuality()).toBe("slow");
  expect(offline).not.toHaveBeenCalled();
  await advance(10000);
  expect(connectionQuality()).toBe("offline");
  for (const delay of [20000, 40000, 60000]) {
    const count = fetch.mock.calls.length;
    await advance(delay - 1);
    expect(fetch).toHaveBeenCalledTimes(count);
    await advance(1);
    expect(fetch).toHaveBeenCalledTimes(count + 1);
  }
  expect(offline).toHaveBeenCalledTimes(1);
  window.removeEventListener("offline", offline);
  fetch.mockResolvedValue({ ok: true });
  await advance(180000);
  expect(recovered).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(7);
});

it("ignores a late probe failure after a successful version response", async () => {
  let fail;
  fetch.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
  await advance(6000);
  window.dispatchEvent(new Event("version-reachable"));
  fail(new TypeError("Failed to fetch"));
  await advance(60000);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(connectionQuality()).toBe("online");
});

it("treats an HTTP failure as a reachable server", async () => {
  fetch.mockResolvedValue({ ok: false, status: 503 });
  await advance(3000);
  expect(connectionQuality()).toBe("online");
  await expect(confirmOnline()).resolves.toBe(false);
  await advance(180000);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([
  { latency: 50, response: { ok: true }, slow: false },
  { latency: 3500, response: { ok: false, status: 503 }, slow: false },
  { latency: 3500, response: { ok: true }, slow: true },
])("labels a waiting operation using the completed $latency ms probe (slow: $slow)", async ({ latency, response, slow }) => {
  window.dispatchEvent(new Event("version-reachable"));
  fetch.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(response), latency)));
  const done = watchSlowOperation();
  const notice = () => document.querySelector(".slow-operation-notice");
  try {
    await advance(7999);
    expect(notice()).toBeNull();
    await advance(1);
    expect(notice().textContent).toBe("Still working…");
    await advance(latency - 1);
    expect(notice().textContent).toBe("Still working…");
    await advance(1);
    expect(notice().textContent).toBe(slow ? "Still working… The connection to Eeskia is slow." : "Still working…");
  } finally {
    done();
  }
  expect(notice()).toBeNull();
});
