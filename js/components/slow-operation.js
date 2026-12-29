const slowOperations = new Set();
let notice;
const alwaysRelevant = () => true;

export function watchSlowOperation(isRelevant = alwaysRelevant) {
  const operation = {};
  let observer;
  const timer = setTimeout(() => {
    if (!isRelevant() || !globalThis.document?.body) return;
    if (!slowOperations.size) globalThis.window?.dispatchEvent?.(new Event("connection-suspect"));
    slowOperations.add(operation);
    if (!notice?.isConnected) {
      notice = document.createElement("div");
      notice.className = "slow-operation-notice";
      notice.setAttribute("role", "status");
      document.body.append(notice);
    }
    if (!notice.textContent) notice.textContent = "Still working. A slow connection can make this take longer.";
    if (isRelevant !== alwaysRelevant) {
      observer = new MutationObserver(() => { if (!isRelevant()) done(); });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }, 4000);
  function done() {
    clearTimeout(timer);
    observer?.disconnect();
    if (slowOperations.delete(operation) && !slowOperations.size) notice?.remove();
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
