import { describe, it, expect, vi } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

describe("PWA Offline Assets & Service Worker Precache", () => {
  const swPath = resolve(process.cwd(), "public/sw.js");
  const manifestPath = resolve(process.cwd(), "public/site.webmanifest");

  it("ensures public/sw.js exists and is readable", () => {
    expect(existsSync(swPath)).toBe(true);
    const content = readFileSync(swPath, "utf8");
    expect(content.length).toBeGreaterThan(100);
  });

  it("precaches all essential self-hosted fonts and branding assets during install", () => {
    const content = readFileSync(swPath, "utf8");
    
    // Core fonts must be precached
    expect(content).toContain("/fonts/material-symbols-rounded.woff2");
    expect(content).toContain("/fonts/manrope-latin.woff2");
    expect(content).toContain("/fonts/lora-latin.woff2");

    // Core icons and branding assets must be precached
    expect(content).toContain("/assets/logo.png");
    expect(content).toContain("/assets/learning-journey.png");
    expect(content).toContain("/assets/learning-journey-192.png");
    expect(content).toContain("/site.webmanifest");
    expect(content).toContain("/waving-hand.png");
  });

  it("contains graceful offline fallback SVGs for broken or offline images & avatars", () => {
    const content = readFileSync(swPath, "utf8");

    // Detection logic
    expect(content).toContain("isImageRequest");
    expect(content).toContain("isAvatarRequest");

    // Offline fallback handlers
    expect(content).toContain("offlineAvatarFallbackResponse");
    expect(content).toContain("offlineImageFallbackResponse");
    expect(content).toContain('"Content-Type": "image/svg+xml"');

    // Avatar SVG structure
    expect(content).toContain("<svg");
    expect(content).toContain("viewBox");
  });

  it("keeps private media outside the CDN runtime cache", () => {
    const content = readFileSync(swPath, "utf8");
    const hosts = content.split("CACHEABLE_CROSS_ORIGIN_HOSTS = new Set([")[1].split("]);")[0];
    expect(hosts).not.toContain("res.cloudinary.com");
    expect(content).toContain('fetch(request, { cache: "no-store" })');
    expect(content).toContain("www.gstatic.com");
    expect(content).toContain("cdn.jsdelivr.net");
  });

  function loadFetch(request, fetch, cache) {
    const origin = "https://eeskia.test";
    const handlers = new Map();
    runInNewContext(readFileSync(swPath, "utf8"), {
      self: {
        location: { origin },
        addEventListener: (type, handler) => handlers.set(type, handler),
      },
      caches: { open: async () => cache },
      fetch, URL, Response,
    });
    const event = {
      request,
      respondWith: vi.fn(),
      waitUntil: vi.fn(),
    };
    handlers.get("fetch")(event);
    return event;
  }

  function loadProtectedAsset(fetch, cache) {
    return loadFetch(new Request("https://eeskia.test/assets/build/dashboard-fixture.js"), fetch, cache);
  }

  it("keeps waiting for a slow app navigation and uses the cached shell on a failed request", async () => {
    vi.useFakeTimers();
    try {
      let respond;
      const fetch = vi.fn(() => new Promise(resolve => { respond = resolve; }));
      const cache = { match: vi.fn(async () => new Response("cached shell")) };
      const request = new Request("https://eeskia.test/app/", { headers: { accept: "text/html" } });
      const result = loadFetch(request, fetch, cache).respondWith.mock.calls[0][0];
      await vi.advanceTimersByTimeAsync(60_000);
      expect(cache.match).not.toHaveBeenCalled();
      respond(new Response("network shell"));
      expect(await (await result).text()).toBe("network shell");

      fetch.mockRejectedValueOnce(new TypeError("Network disconnected"));
      const fallback = loadFetch(request, fetch, cache).respondWith.mock.calls[0][0];
      expect(await (await fallback).text()).toBe("cached shell");
    } finally {
      vi.useRealTimers();
    }
  });

  function cloudinaryImage(path) {
    const request = new Request("https://res.cloudinary.com/xtselsxh/image/" + path);
    Object.defineProperty(request, "destination", { value: "image" });
    return request;
  }

  it("reuses a public school logo until its versioned URL changes", async () => {
    const images = new Map();
    const cache = {
      match: async (request) => images.get(request.url),
      put: async (request, response) => images.set(request.url, response),
    };
    const fetch = vi.fn(async () => new Response("logo", { headers: { "content-type": "image/png" } }));
    const original = cloudinaryImage("upload/v123/schools/S/logo/seal.png");
    const first = loadFetch(original, fetch, cache);
    await first.respondWith.mock.calls[0][0];
    await first.waitUntil.mock.calls[0][0];

    const repeat = loadFetch(original, fetch, cache);
    await repeat.respondWith.mock.calls[0][0];
    expect(fetch).toHaveBeenCalledOnce();

    const replacement = cloudinaryImage("upload/v124/schools/S/logo/seal.png");
    const updated = loadFetch(replacement, fetch, cache);
    await updated.respondWith.mock.calls[0][0];
    expect(fetch).toHaveBeenLastCalledWith(replacement, expect.objectContaining({ credentials: "omit" }));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not store Cloudinary student photos", async () => {
    const cache = { match: vi.fn(), put: vi.fn() };
    const fetch = vi.fn(async () => new Response("image", { headers: { "content-type": "image/jpeg" } }));
    const photo = cloudinaryImage("authenticated/v123/schools/S/students/learner/photo.jpg");
    await loadFetch(photo, fetch, cache).respondWith.mock.calls[0][0];
    expect(fetch).toHaveBeenCalledWith(photo, { cache: "no-store" });
    expect(cache.put).not.toHaveBeenCalled();
  });

  it("returns a fetched asset even if writing the browser cache fails", async () => {
    const request = new Request("https://eeskia.test/assets/logo.png");
    const fetch = vi.fn(async () => new Response("logo", { headers: { "content-type": "image/png" } }));
    const cache = { match: vi.fn(), put: vi.fn().mockRejectedValue(new Error("Cache write failed")) };
    const event = loadFetch(request, fetch, cache);
    const response = await event.respondWith.mock.calls[0][0];
    await expect(event.waitUntil.mock.calls[0][0]).resolves.toBeUndefined();
    expect(await response.text()).toBe("logo");
  });

  it("revalidates a fixed-name image and serves its latest cached copy offline", async () => {
    const request = new Request("https://eeskia.test/assets/learning-journey.png");
    let cached = new Response("old image");
    const cache = {
      match: vi.fn(async () => cached),
      put: vi.fn(async (_request, response) => { cached = response; }),
    };
    const fetch = vi.fn(async () => new Response("updated image", { headers: { "content-type": "image/png" } }));
    const online = loadFetch(request, fetch, cache);
    expect(await (await online.respondWith.mock.calls[0][0]).text()).toBe("updated image");
    await online.waitUntil.mock.calls[0][0];
    expect(fetch).toHaveBeenCalledWith(request, { cache: "no-cache" });
    expect(cache.match).not.toHaveBeenCalled();

    fetch.mockRejectedValueOnce(new TypeError("Offline"));
    const offline = loadFetch(request, fetch, cache);
    expect(await (await offline.respondWith.mock.calls[0][0]).text()).toBe("updated image");
  });

  it("retries a temporary protected asset failure before returning the module", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response("export const dashboard = true;"));
    const cache = { put: vi.fn() };
    const event = loadProtectedAsset(fetch, cache);
    const response = await event.respondWith.mock.calls[0][0];
    await event.waitUntil.mock.calls[0][0];

    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(cache.put).toHaveBeenCalledOnce();
  });

  it("returns an access denial without loading a cached workspace asset", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
    const cache = { match: vi.fn(), put: vi.fn() };
    const event = loadProtectedAsset(fetch, cache);
    const response = await event.respondWith.mock.calls[0][0];

    expect(response.status).toBe(401);
    expect(fetch).toHaveBeenCalledOnce();
    expect(cache.match).not.toHaveBeenCalled();
  });

  it("validates site.webmanifest configuration for standalone PWA installation", () => {
    expect(existsSync(manifestPath)).toBe(true);
    const raw = readFileSync(manifestPath, "utf8");
    const manifest = JSON.parse(raw);

    expect(manifest.name).toBe("Eeskia");
    expect(manifest.short_name).toBe("Eeskia");
    expect(manifest.start_url).toBe("/app/");
    expect(manifest.scope).toBe("/app/");
    expect(manifest.display).toBe("standalone");
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);

    const sizes = manifest.icons.map((i) => i.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
  });
});
