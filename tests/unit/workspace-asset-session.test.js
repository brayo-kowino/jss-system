import { afterEach, beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ currentUser: null }));
vi.mock("../../js/firebase-config.js", () => ({ auth }));
vi.mock("../../js/services/offline-store.js", () => ({ disconnected: () => false }));

const fetchRequest = vi.fn();
let ensureWorkspaceAssetSession;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv("PROD", true);
  vi.stubGlobal("fetch", fetchRequest);
  auth.currentUser = { getIdToken: vi.fn().mockResolvedValue("verified-token") };
  ({ ensureWorkspaceAssetSession } = await import("../../js/services/workspace-asset-session.js"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchRequest.mockReset();
});

it("shares one retry across concurrent callers when verification is temporarily unavailable", async () => {
  fetchRequest.mockResolvedValueOnce({ status: 503 }).mockResolvedValueOnce({ status: 204 });
  const navigation = Promise.all([ensureWorkspaceAssetSession(), ensureWorkspaceAssetSession()]);
  await vi.advanceTimersByTimeAsync(750);
  await navigation;
  await ensureWorkspaceAssetSession();

  expect(fetchRequest).toHaveBeenCalledTimes(2);
  expect(fetchRequest).toHaveBeenLastCalledWith("/_workspace-session", expect.objectContaining({
    method: "POST", headers: { Authorization: "Bearer verified-token" },
  }));
});

it("does not retry a server denial", async () => {
  fetchRequest.mockResolvedValueOnce({ status: 401 });
  await expect(ensureWorkspaceAssetSession()).rejects.toMatchObject({ code: "auth/requires-recent-login" });
  expect(fetchRequest).toHaveBeenCalledOnce();
});

it("bounds a stalled Firebase token request", async () => {
  auth.currentUser.getIdToken.mockReturnValue(new Promise(() => {}));
  const result = expect(ensureWorkspaceAssetSession()).rejects.toMatchObject({ code: "deadline-exceeded" });
  await vi.advanceTimersByTimeAsync(15_000);
  await result;
  expect(fetchRequest).not.toHaveBeenCalled();
});
