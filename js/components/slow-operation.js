const slowOperations = new Set();
let notice;
const alwaysRelevant = () => true;

function updateNotice(event) {
  if (!notice?.isConnected) return;
  const text = event?.detail?.slow && navigator.onLine !== false
    ? "Still working… The connection to Eeskia is slow."
    : "Still working…";
  if (notice.textContent !== text) notice.textContent = text;
}

export function watchSlowOperation(isRelevant = alwaysRelevant) {
  const operation = {};
  let observer;
  const timer = setTimeout(() => {
    if (!isRelevant() || !globalThis.document?.body) return;
    const first = !slowOperations.size;
    slowOperations.add(operation);
    if (!notice?.isConnected) {
      notice = document.createElement("div");
      notice.className = "slow-operation-notice";
      notice.setAttribute("role", "status");
      document.body.append(notice);
      updateNotice();
    }
    if (first) {
      window.addEventListener("connection-probe-result", updateNotice);
      window.addEventListener("online", updateNotice);
      window.addEventListener("offline", updateNotice);
      window.dispatchEvent(new Event("connection-suspect"));
    }
    if (isRelevant !== alwaysRelevant) {
      observer = new MutationObserver(() => { if (!isRelevant()) done(); });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }, 15000);
  function done() {
    clearTimeout(timer);
    observer?.disconnect();
    if (slowOperations.delete(operation) && !slowOperations.size) {
      window.removeEventListener("connection-probe-result", updateNotice);
      window.removeEventListener("online", updateNotice);
      window.removeEventListener("offline", updateNotice);
      notice?.remove();
    }
  }
  return done;
}

export async function showSlowOperation(run) {
  const done = watchSlowOperation();
  try {
    return await run();
  } finally {
    done();
  }
}
