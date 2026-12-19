import { afterEach, expect, it, vi } from "vitest";
import { loadIcons, waitForTextFonts } from "../../js/services/asset-preloader.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("bounds the text wait without releasing a pending icon load", async () => {
  vi.useFakeTimers();
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  vi.stubGlobal("document", { fonts: { ready: new Promise(() => {}), load: () => pending } });
  const icons = vi.fn();
  const text = vi.fn();
  const loaded = loadIcons().then(icons);
  waitForTextFonts().then(text);
  await vi.advanceTimersByTimeAsync(1499);
  expect(text).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(text).toHaveBeenCalledOnce();
  expect(icons).not.toHaveBeenCalled();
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
