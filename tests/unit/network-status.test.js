import { afterEach, expect, it, vi } from "vitest";
import { mountNetworkStatus } from "../../js/components/network-status.js";

const fixture = vi.hoisted(() => ({
  local: { pending: 0, problem: "" },
  disconnected: false,
  subscriber: null,
  unsubscribe: vi.fn(),
  checkSync: vi.fn(async () => ({ success: true })),
  reviewDrafts: vi.fn(),
}));

vi.mock("../../js/services/auth.service.js", () => ({ refreshSession: vi.fn() }));
vi.mock("../../js/services/offline-store.js", () => ({
  offlineState: () => fixture.local,
  disconnected: () => fixture.disconnected,
}));
vi.mock("../../js/services/network-health.service.js", () => ({
  getOfflineDurationInfo: () => ({ readableDuration: "8m" }),
  subscribeNetworkHealth: (callback) => {
    fixture.subscriber = callback;
    callback({ status: "online", lastSyncedAt: Date.now() });
    return fixture.unsubscribe;
  },
  triggerSyncCheck: fixture.checkSync,
}));
vi.mock("../../js/components/sync-review.js", () => ({ reviewDrafts: fixture.reviewDrafts }));

let controller;
function mount() {
  controller = new AbortController();
  const wrap = document.body.appendChild(mountNetworkStatus(controller.signal));
  return {
    trigger: wrap.querySelector("button"),
    panel: wrap.querySelector("section"),
    action: wrap.querySelector("section button"),
  };
}

afterEach(() => {
  controller?.abort();
  document.body.replaceChildren();
  fixture.local = { pending: 0, problem: "" };
  fixture.disconnected = false;
  vi.clearAllMocks();
});

it("opens on click, shows the last sync, and keeps checking sync as a separate action", async () => {
  const { trigger, panel, action } = mount();
  expect(panel.hidden).toBe(true);
  trigger.click();
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(panel.textContent).toContain("Last confirmed sync");
  expect(fixture.checkSync).not.toHaveBeenCalled();
  action.click();
  await Promise.resolve();
  expect(fixture.checkSync).toHaveBeenCalledOnce();
  action.focus();
  action.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(panel.hidden).toBe(true);
  expect(document.activeElement).toBe(trigger);
  trigger.click();
  document.body.click();
  expect(panel.hidden).toBe(true);
});

it("updates the open panel and lets offline users review pending drafts", async () => {
  const { trigger, panel, action } = mount();
  trigger.click();
  fixture.disconnected = true;
  fixture.local = { pending: 2, problem: "Retry needed" };
  fixture.subscriber({ ...fixture.local, status: "offline", trusted: true });
  expect(panel.textContent).toContain("2 pending drafts");
  expect(panel.textContent).toContain("Offline for 8m");
  expect(action.textContent).toBe("Review edits");
  action.click();
  await vi.dynamicImportSettled();
  expect(fixture.reviewDrafts).toHaveBeenCalledWith("Retry needed");
  expect(panel.hidden).toBe(true);
  expect(fixture.checkSync).not.toHaveBeenCalled();
  controller.abort();
  expect(fixture.unsubscribe).toHaveBeenCalledOnce();
});
