export function offlineError() {
  return Object.assign(new Error("Connection lost. Reconnect to continue."), { code: "unavailable" });
}

// Fetch can be aborted on disconnect. SDK calls and dynamic imports may keep
// settling in the background, so handle their result even after the caller exits.
export async function waitForConnection(run) {
  if (globalThis.navigator?.onLine === false) throw offlineError();
  const target = globalThis.window;
  if (!target?.addEventListener) return run();

  const controller = new AbortController();
  const onOffline = () => controller.abort(offlineError());
  const disconnected = new Promise((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
  });
  target.addEventListener("offline", onOffline, { once: true });
  try {
    const result = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return run(controller.signal);
    });
    return await Promise.race([result, disconnected]);
  } finally {
    target.removeEventListener("offline", onOffline);
  }
}

// Cached assets and local work can still complete when starting offline.
export function waitForAsset(run) {
  return globalThis.navigator?.onLine === false ? run() : waitForConnection(run);
}
