// ============================================================================
// Asset & Dependency Preloader
// ============================================================================
// Downloads, decodes, and caches all application assets and heavy modules
// (fonts, Material icons, logos, html2canvas, jsPDF, JSZip, Chart.js, core services)
// at first load during the splash screen so that subsequent actions (PDF downloads,
// icon rendering, charts, and navigation) are instant with zero runtime delay.
// ============================================================================

import { connectionQuality } from "./connectivity.js";

function timeoutPromise(promise, ms, fallbackValue = null) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallbackValue), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export async function waitForTextFonts() {
  if (document.fonts) await timeoutPromise(document.fonts.ready, 1500).catch(() => {});
}

// FontFaceSet.ready also resolves after failed downloads. Require an actual
// loaded face so a fallback text font never paints Material ligature names.
export async function loadIcons() {
  try {
    const faces = await document.fonts.load('24px "Material Symbols Rounded"', "visibility dashboard");
    return faces.some(face => face.status === "loaded");
  } catch {
    return false;
  }
}

export async function preloadFonts() {
  if (typeof document === "undefined" || !document.fonts) return;
  try {
    // 1. Explicitly load font faces with icon ligature text
    const sampleIcons = "dashboard attendance school notifications group schedule calendar_today payments receipt download print search menu edit delete add check close arrow_back person bar_chart description";
    const fontLoads = [
      document.fonts.load('500 14px "Manrope"'),
      document.fonts.load('600 14px "Manrope"'),
      document.fonts.load('700 16px "Manrope"'),
      document.fonts.load('600 18px "Lora"'),
      document.fonts.load('700 18px "Lora"'),
    ];
    await timeoutPromise(Promise.allSettled(fontLoads), 5000);

    // 2. Offscreen rendering warm-up to force browser text rasterizer to compile ligatures into GPU cache
    const testWrap = document.createElement("div");
    testWrap.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;display:flex;";
    for (const iconName of sampleIcons.split(" ")) {
      const span = document.createElement("span");
      span.className = "material-symbols-rounded";
      span.textContent = iconName;
      testWrap.appendChild(span);
    }
    document.body.appendChild(testWrap);
    void testWrap.offsetWidth;
    testWrap.remove();
  } catch {
    // Non-fatal: system fallbacks apply
  }
}

async function preloadImages() {
  if (typeof window === "undefined") return;
  const urls = ["/assets/logo.png", "/assets/eeskia-hero-image.png"];
  const loads = urls.map(
    (src) =>
      new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = src;
      })
  );
  await timeoutPromise(Promise.allSettled(loads), 3000);
}

async function preloadHeavyModules() {
  const loads = [
    import("html2canvas-pro").catch(() => null),
    import("jspdf").catch(() => null),
    import("jszip").catch(() => null),
    import("chart.js").catch(() => null),
    import("xlsx/xlsx.mjs").catch(() => null),
  ];
  await timeoutPromise(Promise.allSettled(loads), 8000);
  try {
    const { prewarmPdfLibs } = await import("./pdf.util.js");
    prewarmPdfLibs();
  } catch {}
}

async function preloadCoreServices() {
  const loads = [
    import("./auth.service.js").catch(() => null),
    import("./settings.service.js").catch(() => null),
    import("./academic.service.js").catch(() => null),
    import("./grading.service.js").catch(() => null),
    import("./fee.service.js").catch(() => null),
    import("../router.js").catch(() => null),
  ];
  await timeoutPromise(Promise.allSettled(loads), 6000);
}

export async function preloadSplashBasics(onProgress) {
  // Step 1: Preload fonts & icon glyphs (avoids icon flashing and raw text names)
  onProgress?.(30, "Loading fonts & icons…");
  await Promise.all([loadIcons(), preloadFonts()]);

  // Step 2: Preload core images & logos
  onProgress?.(60, "Loading graphics & branding…");
  await preloadImages();

  // The service worker already caches essential assets on installation.

  onProgress?.(75, "Loading Eeskia…");
}

let privateEnginesWarmed = false;

export function preloadPrivateEngines() {
  if (privateEnginesWarmed) return;
  const link = navigator.connection;
  if (!navigator.onLine || link?.saveData || /2g|3g/.test(link?.effectiveType) ||
      connectionQuality() !== "online") return;
  privateEnginesWarmed = true;

  const warmup = async () => {
    try {
      await preloadHeavyModules();
      await preloadCoreServices();
    } catch {
      // Non-fatal: modules load on-demand if preheat is interrupted
    }
  };

  if (typeof window !== "undefined" && "requestIdleCallback" in window) {
    window.requestIdleCallback(() => warmup(), { timeout: 4000 });
  } else {
    setTimeout(warmup, 800);
  }
}

export async function preloadAllAppAssets(onProgress) {
  await preloadSplashBasics(onProgress);

  // Step 3: Preload PDF engine & Chart.js
  onProgress?.(85, "Preparing PDF & charting tools…");
  await preloadHeavyModules();

  // Step 4: Preload core app services & router
  onProgress?.(95, "Initializing system services…");
  await preloadCoreServices();

  onProgress?.(100, "Almost ready…");
  // Short micro-delay so the 100% state is visible before transition
  await new Promise((r) => setTimeout(r, 200));
}
