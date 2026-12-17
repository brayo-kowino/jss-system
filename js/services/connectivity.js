let pending;
let quality = "online";
export const connectionQuality = () => quality;

function setQuality(next) {
  if (quality === next) return;
  quality = next;
  window.dispatchEvent(new Event("connection-quality"));
}

export function confirmOnline() {
  if (!navigator.onLine) return Promise.resolve(false);
  if (pending) return pending;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  pending = fetch("/status", {
    method: "HEAD", cache: "no-store", signal: controller.signal,
  }).then(response => response.ok, () => false).finally(() => {
    clearTimeout(timer);
    pending = null;
  });
  return pending;
}

export function startConnectivityMonitor(onRecovery) {
  let failures = 0;
  let disconnected = !navigator.onLine;
  let retry;
  let checking = false;
  let recheck = false;
  let generation = 0;

  function connected() {
    if (!navigator.onLine) return;
    generation++;
    recheck = false;
    clearTimeout(retry);
    failures = 0;
    setQuality("online");
    if (disconnected) {
      disconnected = false;
      onRecovery();
      window.dispatchEvent(new Event("actually-online"));
    }
  }

  async function verify() {
    if (checking || !navigator.onLine) return;
    checking = true;
    const started = generation;
    const slow = setTimeout(() => {
      if (started === generation && !failures && !disconnected) setQuality("slow");
    }, 3000);
    const ok = await confirmOnline();
    clearTimeout(slow);
    checking = false;
    if (recheck) {
      recheck = false;
      return verify();
    }
    if (started !== generation || !navigator.onLine) return;
    if (ok) return connected();

    failures++;
    if (failures >= 3) {
      setQuality("offline");
      if (!disconnected) {
        disconnected = true;
        window.dispatchEvent(new Event("offline"));
      }
    } else {
      setQuality(disconnected || failures > 1 ? "reconnecting" : "slow");
    }
    retry = setTimeout(verify, Math.min(60_000, 5000 * 2 ** (failures - 1)));
  }

  function offline() {
    if (navigator.onLine) return; // Ignore our own inferred offline event.
    generation++;
    clearTimeout(retry);
    disconnected = true;
    failures = 0;
    setQuality("offline");
  }

  function online() {
    if (checking && quality !== "offline") return;
    clearTimeout(retry);
    setQuality("reconnecting");
    // A request from before a physical disconnect may still be settling.
    if (checking) recheck = true;
    else verify();
  }

  const suspect = () => {
    if (!checking && !failures && !disconnected && navigator.onLine) {
      clearTimeout(retry);
      void verify();
    }
  };
  window.addEventListener("connection-suspect", suspect);
  window.addEventListener("offline", offline);
  window.addEventListener("online", online);
  window.addEventListener("version-reachable", connected);
  // Give the existing uncached boot version request first chance to succeed.
  if (navigator.onLine) retry = setTimeout(verify, 3000);
  else offline();
  return () => {
    generation++;
    clearTimeout(retry);
    window.removeEventListener("connection-suspect", suspect);
    window.removeEventListener("offline", offline);
    window.removeEventListener("online", online);
    window.removeEventListener("version-reachable", connected);
  };
}
