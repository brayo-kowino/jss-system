import { afterEach, expect, it, vi } from "vitest";
import { loadIcons, waitForTextFonts } from "../../js/services/asset-preloader.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps waiting for both text and icons while connected", async () => {
  vi.useFakeTimers();
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  let finishText;
  const textReady = new Promise(resolve => { finishText = resolve; });
  vi.stubGlobal("document", { fonts: { ready: textReady, load: () => pending } });
  const icons = vi.fn();
  const text = vi.fn();
  const loaded = loadIcons().then(icons);
  const waiting = waitForTextFonts().then(text);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(text).not.toHaveBeenCalled();
  expect(icons).not.toHaveBeenCalled();
  finishText();
  await waiting;
  expect(text).toHaveBeenCalledOnce();
  finish([{ status: "loaded" }]);
  await loaded;
  expect(icons).toHaveBeenCalledWith(true);
});

it("rejects missing and failed icon faces even when fonts.ready resolves", async () => {
  const load = vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("document", { fonts: { ready: Promise.resolve(), load } });
  expect(await loadIcons()).toBe(false);
  expect(await loadIcons()).toBe(false);
});
