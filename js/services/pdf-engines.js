const engineTimeout = 18_000;

export function withPdfDeadline(promise, ms, message, code = "pdf-timeout") {
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(message), { code })), ms);
  });
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer));
}

async function reloadEngine(name, attempt) {
  const response = await fetch("/version.json", {
    cache: "no-store",
    signal: AbortSignal.timeout(engineTimeout),
  });
  if (!response.ok) throw new Error("Could not load the PDF engine’s build information.");
  const { buildId, pdfEngines } = await response.json();
  if (buildId !== __APP_BUILD_ID__) {
    throw Object.assign(new Error("Eeskia has been updated since this tab was opened."), { code: "pdf-build-changed" });
  }
  const path = pdfEngines?.[name];
  if (!new RegExp(`^/assets/build/vendor-${name}-[\\w-]+\\.js$`).test(path || "")) {
    throw new Error("The PDF engine is missing from this build.");
  }
  // A new module URL lets the browser retry a failed import in the same tab.
  return import(/* @vite-ignore */ `${path}?pdfRetry=${attempt}`);
}

function selectEngine(module, exportedName) {
  // Vite exposes each library's namespace under a generated export name in
  // the built vendor chunk. A direct retry import sees that outer namespace.
  const namespace = [module, ...Object.values(module)]
    .find((value) => value && Object.hasOwn(value, exportedName) && typeof value[exportedName] === "function");
  const engine = namespace?.[exportedName] ?? (Object.hasOwn(module, "default") ? module.default : undefined);
  if (typeof engine !== "function") throw new Error("The PDF engine export is unavailable.");
  return engine;
}

function engineLoader(name, load, exportedName) {
  let pending;
  let failedAttempts = 0;
  return () => {
    if (!pending) {
      const request = failedAttempts && import.meta.env.PROD ? reloadEngine(name, failedAttempts) : load();
      pending = withPdfDeadline(request.then((module) => selectEngine(module, exportedName)),
        engineTimeout, "The PDF tools took too long to load.", "pdf-engine-load")
        .catch((error) => {
          failedAttempts++;
          pending = null;
          if (error?.code === "pdf-build-changed" || error?.code === "pdf-engine-load") throw error;
          throw Object.assign(new Error("Could not load the PDF tools.", { cause: error }), { code: "pdf-engine-load" });
        });
    }
    return pending;
  };
}

export const loadPdfCanvas = engineLoader("html2canvas", () => import("html2canvas-pro"), "html2canvas");
export const loadJsPDF = engineLoader("jspdf", () => import("jspdf"), "jsPDF");
