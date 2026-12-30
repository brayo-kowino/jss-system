// ==========================================================================
// Eeskia service worker - app-shell + asset caching for the /app/ dashboard.
//
// Scope: registered by js/app.js as navigator.serviceWorker.register("/sw.js",
// { scope: "/app/" }) - this file lives at the site root only because that's
// where public/ files land unhashed post-build (see netlify.toml), it never
// controls the marketing site at "/".
//
// Install the versioned login shell before retiring the previous worker.
// Cache the offline workspace bundles separately after sign-in.
const BUILD_ASSETS = [];
const PUBLIC_BUILD_ASSETS = [];
const WORKSPACE_ASSETS = [];
const CACHE_VERSION = "eeskia-v4.0.0";
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const RUNTIME_CACHE = `${CACHE_VERSION}-runtime`;
const ALL_CACHES = [SHELL_CACHE, STATIC_CACHE, RUNTIME_CACHE];

const APP_SHELL_URL = "/app/index.html";

// Core static assets and fonts precached on service worker installation
// so an immediate offline cold start has zero missing fonts, zero broken icons,
// and zero unstyled text flashes (FOUT).
const CORE_PRECACHE_ASSETS = [
  APP_SHELL_URL,
  "/site.webmanifest",
  "/assets/logo.png",
  "/assets/learning-journey.png",
  "/assets/learning-journey-192.png",
  "/assets/learning-journey-maskable.png",
  "/fonts/material-symbols-rounded.woff2",
  "/fonts/material-symbols-rounded-v2.woff2",
  "/fonts/manrope-latin.woff2",
  "/fonts/manrope-latin-ext.woff2",
  "/fonts/lora-latin.woff2",
  "/fonts/lora-latin-ext.woff2",
];

// Hosts this service worker is allowed to cache. Everything else
// cross-origin (Firestore RPCs, auth, App Check token minting, the
// Cloudinary upload proxy, subscription edge functions) passes straight
// through to the network, untouched and uncached - see the header comment
// above for why.
const CACHEABLE_CROSS_ORIGIN_HOSTS = new Set([
  "www.gstatic.com",       // Firebase modular SDK (ESM, versioned URLs)
  "cdn.jsdelivr.net",      // Chart.js, plus html2canvas/jsPDF/JSZip for report card PDF export
  // fonts.googleapis.com / fonts.gstatic.com removed - Material Symbols is
  // self-hosted from /fonts/ now (see css/fonts.css), same as Manrope/Lora
  // already were. Nothing loads from Google Fonts anymore.
]);

async function cacheAssets(cache, files, { bestEffort = false, credentials = "omit" } = {}) {
  const urls = [...new Set(files)];
  // Bound concurrent downloads on mobile connections.
  await Promise.all(Array.from({ length: bestEffort ? 2 : 6 }, async () => {
    while (urls.length) {
      const url = urls.pop();
      try {
        if (await cache.match(url, { ignoreVary: true, ignoreSearch: true })) continue;
        const response = await fetch(url, { cache: "no-cache", credentials, priority: bestEffort ? "low" : "auto" });
        const mime = response.headers.get("content-type") || "";
        if (!response.ok || mime.includes("text/html") || (/\.js$/.test(url) && !mime.includes("javascript"))) {
          throw new Error("Missing offline asset " + url);
        }
        await cache.put(url, response);
      } catch (error) {
        if (!bestEffort) throw error;
        // Keep successful downloads and retry missing files on the next warmup.
      }
    }
  }));
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    const assets = await caches.open(STATIC_CACHE);
    const page = await fetch(APP_SHELL_URL, { cache: "reload", credentials: "omit" });
    if (!page.ok || !page.headers.get("content-type")?.includes("text/html")) throw new Error("Missing app shell");
    const html = await page.clone().text();
    const entry = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    if (BUILD_ASSETS.length && !BUILD_ASSETS.includes(entry)) throw new Error("Shell and assets belong to different releases");
    const urls = [...CORE_PRECACHE_ASSETS, ...BUILD_ASSETS].filter(url => url !== APP_SHELL_URL);
    await cacheAssets(assets, urls);
    await shell.put(APP_SHELL_URL, page);
    await self.skipWaiting();
  })());
});

let workspaceWarmup;
self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
  if (event.data?.type === "PRECACHE_ASSETS" && Array.isArray(event.data?.urls)) {
    event.waitUntil(
      caches.open(STATIC_CACHE).then((cache) =>
        Promise.allSettled(event.data.urls.filter(u => CORE_PRECACHE_ASSETS.includes(u) || u === "/assets/eeskia-hero-image.png").map(u => cache.add(u)))
      )
    );
  }
  if (event.data?.type === "PRECACHE_WORKSPACE" && WORKSPACE_ASSETS.length) {
    workspaceWarmup ??= caches.open(STATIC_CACHE)
      .then(cache => cacheAssets(cache, WORKSPACE_ASSETS, { bestEffort: true, credentials: "same-origin" }))
      .finally(() => { workspaceWarmup = null; });
    event.waitUntil(workspaceWarmup);
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter(name => /^eeskia-.*-(shell|static|runtime)$/.test(name) && !ALL_CACHES.includes(name)).map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

function isNavigationRequest(request) {
  return request.mode === "navigate" || (request.method === "GET" && request.headers.get("accept")?.includes("text/html"));
}

async function networkFirst(request, cacheName) {
  try {
    const response = await fetch(request);
    if (response.status < 500) return response;
  } catch {
    // A network outage must never replace or evict the last complete build.
  }
  const cache = await caches.open(cacheName);
  return (await cache.match(APP_SHELL_URL, { ignoreVary: true })) || offlineFirstVisitResponse();
}

function isImageRequest(request, url) {
  if (request.destination === "image") return true;
  return /\.(png|jpe?g|svg|webp|gif|ico)(\?.*)?$/i.test(url.pathname) || url.hostname === "res.cloudinary.com";
}

function isAvatarRequest(url) {
  return /avatar|profile|student_photos|users?|teachers?|parents?|photo/i.test(url.pathname + url.search);
}

function offlineAvatarFallbackResponse() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
  <rect width="100%" height="100%" fill="#E2E8F0"/>
  <circle cx="50" cy="38" r="20" fill="#94A3B8"/>
  <path d="M 20 86 C 20 68, 34 58, 50 58 C 66 58, 80 68, 80 86 Z" fill="#94A3B8"/>
</svg>`;
  return new Response(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "no-store",
    },
  });
}

function offlineImageFallbackResponse() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">
  <rect width="100%" height="100%" rx="16" fill="#F1F5F9" stroke="#CBD5E1" stroke-width="2"/>
  <path d="M60 28 L95 48 L25 48 Z M30 54 L38 54 L38 82 L30 82 Z M46 54 L54 54 L54 82 L46 82 Z M66 54 L74 54 L74 82 L66 82 Z M82 54 L90 54 L90 82 L82 82 Z M20 86 L100 86 L100 94 L20 94 Z" fill="#94A3B8"/>
</svg>`;
  return new Response(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "no-store",
    },
  });
}

async function cacheFirst(event, cacheName) {
  const { request } = event;
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreVary: true, ignoreSearch: true });
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response?.ok) event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
    return response;
  } catch (err) {
    const url = new URL(request.url);
    if (isImageRequest(request, url)) {
      return isAvatarRequest(url)
        ? offlineAvatarFallbackResponse()
        : offlineImageFallbackResponse();
    }
    throw err;
  }
}

async function revalidateImage(event, url, cacheName) {
  const { request } = event;
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response.ok && response.headers.get("content-type")?.startsWith("image/")) {
      const copy = response.clone();
      event.waitUntil(caches.open(cacheName).then(cache => cache.put(request, copy)).catch(() => {}));
      return response;
    }
    if (response.status >= 400 && response.status < 500) return response;
  } catch {
    // Reuse the last image when the network is unavailable.
  }
  const cached = await caches.open(cacheName).then(cache => cache.match(request)).catch(() => null);
  return cached || (isAvatarRequest(url) ? offlineAvatarFallbackResponse() : offlineImageFallbackResponse());
}

// Only versioned public school logos qualify. The upload service returns a
// new URL when a logo changes, so a new logo never matches an old cache entry.
function isPublicSchoolLogo(request, url) {
  return request.destination === "image" && !url.search &&
    /^\/xtselsxh\/image\/upload\/v\d+\/schools\/[\w-]+\/logo\/[\w-]+\.(png|jpe?g|webp|gif|svg|avif|ico)$/i.test(url.pathname);
}

async function schoolLogo(event) {
  const { request } = event;
  const cache = await caches.open(RUNTIME_CACHE).catch(() => null);
  const cached = await cache?.match(request).catch(() => null);
  if (cached) return cached;
  try {
    // CORS lets us check the response before storing it, even when the image
    // element made a no-cors request.
    const response = await fetch(request, { mode: "cors", credentials: "omit", redirect: "error" });
    if (cache && response.ok && response.headers.get("content-type")?.startsWith("image/")) {
      event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
    }
    return response;
  } catch {
    return fetch(request, { cache: "no-store" }).catch(offlineImageFallbackResponse);
  }
}

async function workspaceAsset(event) {
  const { request } = event;
  // A server denial must take precedence over a cached offline copy.
  let response;
  try {
    response = await fetch(request, { cache: "no-store" });
  } catch {
    const cache = await caches.open(STATIC_CACHE);
    return (await cache.match(request)) || Response.error();
  }
  if ([502, 503, 504].includes(response.status)) {
    // Retry transient edge failures before the browser records a failed module import.
    response = await fetch(request, { cache: "no-store" }).catch(() => response);
  }
  if (response.status === 200) {
    const copy = response.clone();
    event.waitUntil(caches.open(STATIC_CACHE).then(cache => cache.put(request, copy)).catch(() => {}));
  }
  return response;
}

async function staleWhileRevalidate(event, cacheName) {
  const { request } = event;
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreVary: true, ignoreSearch: true });
  const networkPromise = fetch(request)
    .then((response) => {
      if (response?.ok) event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
      return response;
    })
    .catch(() => null);

  if (cached) {
    event.waitUntil(networkPromise);
    return cached;
  }
  const networkResponse = await networkPromise;
  if (networkResponse) return networkResponse;

  const url = new URL(request.url);
  if (isImageRequest(request, url)) {
    return isAvatarRequest(url)
      ? offlineAvatarFallbackResponse()
      : offlineImageFallbackResponse();
  }

  return Response.error();
}

// Shown only when someone opens the app for the very first time ever with
// no connection at all, so there's genuinely nothing cached yet to fall
// back to. Every other offline scenario (already used the app at least
// once online) is served from cache instead and never reaches this.
function offlineFirstVisitResponse() {
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Eeskia</title>
    <style>
      body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#FAF6F0;font-family:Arial,Helvetica,sans-serif;color:#21262B;padding:32px;box-sizing:border-box;}
      .card{max-width:420px;width:100%;background:#FFFFFF;border:1px solid #DCE3E8;border-radius:8px;box-shadow:0 12px 32px rgba(11,37,69,0.16);padding:40px 32px;text-align:center;}
      h2{color:#0B2545;margin:0 0 8px;font-family:Georgia,serif;}
      p{color:#5C6A73;line-height:1.5;margin:0 0 12px;}
      button{background:#14538A;color:#fff;border:none;border-radius:6px;padding:10px 20px;font-size:14px;cursor:pointer;}
    </style></head>
    <body><div class="card">
      <h2>Connect once to get started</h2>
      <p>Eeskia needs an internet connection the first time it opens on this device. After that, it'll keep working even without one.</p>
      <button onclick="location.reload()">Try again</button>
    </div></body></html>`;
  return new Response(html, { status: 200, headers: { "Content-Type": "text/html" } });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return; // never intercept writes/uploads

  const url = new URL(request.url);

  // Cross-origin: only ever touch the small allowlist of CDN hosts the app
  // itself imports from; everything else (Firestore, Auth, App Check,
  // Cloudinary, subscription functions) goes straight to the network.
  if (url.origin !== self.location.origin) {
    if (url.hostname === "res.cloudinary.com") {
      event.respondWith(isPublicSchoolLogo(request, url)
        ? schoolLogo(event)
        : fetch(request, { cache: "no-store" }).catch(offlineAvatarFallbackResponse));
      return;
    }
    if (BUILD_ASSETS.includes(url.href)) {
      event.respondWith(cacheFirst(event, STATIC_CACHE));
      return;
    }
    if (CACHEABLE_CROSS_ORIGIN_HOSTS.has(url.hostname) && (url.pathname.startsWith("/firebasejs/") || url.pathname.startsWith("/npm/"))) {
      event.respondWith(staleWhileRevalidate(event, RUNTIME_CACHE));
    }
    return;
  }

  // Same-origin, but outside this SW's own scope (e.g. the marketing site,
  // /results/ lookup page) - leave those to the network untouched.
  const isManagedSameOriginPath =
    url.pathname.startsWith("/app/") ||
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/fonts/") ||
    url.pathname === "/site.webmanifest" ||
    url.pathname === "/waving-hand.png" ||
    url.pathname === "/waving-hand.svg" ||
    url.pathname.startsWith("/favicon");

  if (!isManagedSameOriginPath) {
    return;
  }

  // Never intercept direct browser address-bar navigation to assets;
  // let Netlify's edge function security interceptor handle and block it.
  if (url.pathname.startsWith("/assets/") && isNavigationRequest(request)) {
    return;
  }

  if (isNavigationRequest(request) && url.pathname.startsWith("/app/")) {
    event.respondWith(networkFirst(request, SHELL_CACHE));
    return;
  }

  if (url.pathname.startsWith("/app/")) return;
  if (/^\/assets\/(?:build\/|.*\.(?:js|mjs|css|map)$)/i.test(url.pathname) && !PUBLIC_BUILD_ASSETS.includes(url.pathname)) {
    event.respondWith(workspaceAsset(event));
    return;
  }
  const hashedAsset = url.pathname.startsWith("/assets/build/");
  if (isImageRequest(request, url) && !hashedAsset && !BUILD_ASSETS.includes(url.pathname)) {
    const cacheName = CORE_PRECACHE_ASSETS.includes(url.pathname) ? STATIC_CACHE : RUNTIME_CACHE;
    event.respondWith(revalidateImage(event, url, cacheName));
    return;
  }

  // Content-hashed build output and precached non-image assets.
  if (
    CORE_PRECACHE_ASSETS.includes(url.pathname) || BUILD_ASSETS.includes(url.pathname) || WORKSPACE_ASSETS.includes(url.pathname) ||
    hashedAsset ||
    url.pathname.startsWith("/fonts/")
  ) {
    event.respondWith(cacheFirst(event, STATIC_CACHE));
    return;
  }

  // Refresh other managed assets in the background.
  event.respondWith(staleWhileRevalidate(event, RUNTIME_CACHE));
});
