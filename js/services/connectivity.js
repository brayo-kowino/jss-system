import { waitForConnection } from "./connection-wait.js";

let pending;
let quality = "online";
const SLOW_RESPONSE_MS = 3000;
export const connectionQuality = () => quality;

function setQuality(next) {
  if (quality === next) return;
  quality = next;
  window.dispatchEvent(new Event("connection-quality"));
}

function probeStatus() {
  if (!navigator.onLine) return Promise.resolve(null);
  pending ??= waitForConnection(async signal => {
    const started = performance.now();
    const response = await fetch("/status", { method: "HEAD", cache: "no-store", signal });
    return { response, elapsed: performance.now() - started };
  }).catch(() => null).finally(() => { pending = null; });
  return pending;
}

export async function confirmOnline() {
  return (await probeStatus())?.response?.ok === true;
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
    }, SLOW_RESPONSE_MS);
    const probe = await probeStatus();
    clearTimeout(slow);
    checking = false;
    if (recheck) {
      recheck = false;
      return verify();
    }
    if (started !== generation || !navigator.onLine) return;
    // Waiting notices use measured responses, independent of the monitor's retry state.
    window.dispatchEvent(new CustomEvent("connection-probe-result", {
      detail: { slow: probe?.response?.ok === true && probe.elapsed >= SLOW_RESPONSE_MS },
    }));
    // An HTTP error still confirms reachability. Callers report that service's error.
    if (probe?.response) return connected();

    failures++;
    if (failures >= 3) {
      setQuality("offline");
      if (!disconnected) {
        disconnected = true;
        window.dispatchEvent(new Event("offline"));
      }
    } else {
      setQuality(disconnected ? "reconnecting" : "slow");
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
