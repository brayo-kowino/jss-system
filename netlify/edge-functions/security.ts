// ==========================================================================
// Security edge function
// ==========================================================================
// Runs on every request (wired up via `export const config` below — no
// [[edge_functions]] block needed in netlify.toml). Does two things:
//
//   1. MAINTENANCE MODE — when MAINTENANCE_MODE is "true", every visitor
//      gets a 503 maintenance page instead of the app, except whoever has
//      the bypass cookie. See "HOW TO TURN IT ON / OFF" below.
//
//   2. CSP NONCE INJECTION — every other response passes through
//      applyNonceCsp(), which generates a fresh random nonce per request,
//      stamps it onto every <script> tag in the HTML, and rewrites the
//      Content-Security-Policy header's script-src to allow only that
//      nonce. This replaces the old approach of hardcoding a SHA-256 hash
//      per inline script in netlify.toml — that list had to be manually
//      recomputed and updated by hand every time an inline script's
//      content changed, and forgetting to do so silently broke the page
//      (blank sections, dead buttons) with only a browser-console error
//      to explain why. A nonce is generated at request time, so inline
//      <script> content can change freely with no build step required.
//
// HOW TO TURN MAINTENANCE MODE ON / OFF
//   1. Site configuration → Environment variables in the Netlify UI.
//   2. Set MAINTENANCE_MODE to "true" (on) or "false"/unset (off).
//   3. Deploys → Trigger deploy → "Deploy site". No code change or git
//      push needed — but a new deploy IS required, because env vars are
//      snapshotted at deploy time, not read live. This takes well under
//      a minute.
//
// HOW TO GET IN WHILE IT'S ON (e.g. to QA the live site before reopening)
//   1. Set MAINTENANCE_BYPASS_TOKEN to some long random secret (env var,
//      same place as above). Treat it like a password.
//   2. Visit https://site.netlify.app/admin-sign-in/?bypass=<that token>
//   3. That sets a short-lived cookie and redirects you into the real
//      site; reloading keeps working until the cookie expires (12h) or
//      you clear cookies.
//
// The maintenance page itself talks to nothing else — it's a static page
// with its own tight, self-contained CSP, so it works even if the rest of
// the app (or this file's nonce logic) is misconfigured.
// ==========================================================================

import type { Context } from "https://edge.netlify.com";
import publicBuildAssets from "../../dist/workspace-asset-access.json" with { type: "json" };
import { verifyFirebaseIdToken } from "./lib/firestore-rest.ts";

const BYPASS_COOKIE = "jss_maint_bypass";
const BYPASS_MAX_AGE_SECONDS = 60 * 60 * 12; // 12 hours
const WORKSPACE_COOKIE = "__Host-eeskia_workspace";
const WORKSPACE_SESSION_PATH = "/_workspace-session";
const PUBLIC_BUILD_ASSETS = new Set(publicBuildAssets);
const pendingWorkspaceChecks = new Map<string, Promise<string | null>>();

function verifyWorkspaceSession(token: string | null, requiredRole = "") {
  if (!token || token.length > 3800 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null;
  const key = `${requiredRole}:${token}`;
  let check = pendingWorkspaceChecks.get(key);
  if (!check) {
    check = verifyFirebaseIdToken(token, { workspace: true, requiredRole }).finally(() => pendingWorkspaceChecks.delete(key));
    pendingWorkspaceChecks.set(key, check);
  }
  return check;
}

function workspaceResponse(status: number, cookie?: string) {
  const headers = new Headers({ "Cache-Control": "private, no-store", "Netlify-CDN-Cache-Control": "no-store" });
  if (cookie !== undefined) {
    headers.set("Set-Cookie", `${WORKSPACE_COOKIE}=${cookie}; Path=/; HttpOnly; Secure; SameSite=Strict${cookie ? "" : "; Max-Age=0"}`);
  }
  return new Response(null, { status, headers });
}

const STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 150px 24px;
    background: #ffffff;
    color: #333333;
    font: 20px Helvetica, Arial, sans-serif;
  }
  article {
    display: block;
    text-align: left;
    max-width: 650px;
    margin: 0 auto;
  }
  h1 {
    font-size: 50px;
    margin: 0 0 24px;
    color: #333333;
  }
  p {
    line-height: 1.5;
    margin: 0 0 20px;
  }
  #footer {
    color: #7A6200;
    font-size: 14px;
  }
  a {
    color: #164191;
    text-decoration: none;
  }
  a:hover {
    color: #333333;
    text-decoration: none;
  }
`;

async function sha256Base64(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

// Random per-request value used as the CSP script-src nonce. 16 bytes
// base64-encoded, same strength as a v4 UUID's random bits.
function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

// Stamps nonce="..." onto every <script> tag (inline or external — it's
// harmless on external ones, and simplest to apply uniformly) and swaps
// the response's script-src directive to allow only that nonce, in place
// of whatever the static netlify.toml header declared (hashes, if any —
// see the netlify.toml comment for why that list is now just a fallback).
// Only rewrites HTML responses; everything else passes through untouched
// with the header still corrected, so non-HTML assets aren't needlessly
// buffered.
async function applyNonceCsp(response: Response, privateDocument = false): Promise<Response> {
  const nonce = generateNonce();
  const headers = new Headers(response.headers);
  if (privateDocument) {
    headers.set("Cache-Control", "private, no-store");
    headers.set("Netlify-CDN-Cache-Control", "no-store");
  }

  const existingCsp = headers.get("Content-Security-Policy");
  if (existingCsp) {
    const nonceCsp = existingCsp.replace(
      /script-src[^;]*/,
      `script-src 'self' https://www.gstatic.com https://cdn.jsdelivr.net https://www.google.com https://challenges.cloudflare.com 'nonce-${nonce}'`,
    );
    headers.set("Content-Security-Policy", nonceCsp);
  }

  const contentType = headers.get("content-type") || "";
  if (!contentType.includes("text/html")) {
    return new Response(response.body, { status: response.status, headers });
  }

  const html = await response.text();
  const withNonce = html.replace(
    /<script(?![^>]*\bnonce=)/g,
    `<script nonce="${nonce}"`,
  );

  return new Response(withNonce, { status: response.status, headers });
}

function isAllowedOriginOrReferer(rawHost: string, currentHost: string): boolean {
  if (!rawHost) return false;
  const host = rawHost.toLowerCase().split(":")[0];
  const current = currentHost.toLowerCase().split(":")[0];
  if (host === current) return true;
  if (host === "localhost" || host === "127.0.0.1") return true;
  if (host.endsWith(".netlify.app") || host.endsWith(".iskify360.tech") || host === "iskify360.tech") return true;
  return false;
}

export default async (request: Request, context: Context) => {
  const url = new URL(request.url);
  // Classify the decoded path so URL encoding cannot change the access check.
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return workspaceResponse(400);
  }
  const isWorkspaceAsset = /^\/assets\/(?:build\/|.*\.(?:js|mjs|css|map)$)/i.test(pathname)
    && !PUBLIC_BUILD_ASSETS.has(pathname);
  const normalizedPath = new URL(url.origin + pathname.replace(/\\/g, "/").replace(/\/{2,}/g, "/")).pathname;
  const isAdmin = /^\/admin(?:\/|\.html$|$)/i.test(normalizedPath);
  const isAdminSignIn = /^\/admin-sign-in\/?$/i.test(normalizedPath);
  if (isAdmin) {
    try {
      if (!await verifyWorkspaceSession(getCookie(request, WORKSPACE_COOKIE), "super_admin")) {
        return workspaceResponse(404);
      }
    } catch {
      return workspaceResponse(503);
    }
  }

  // --------------------------------------------------------------------------
  // Browser hotlink protection. Workspace authentication runs before the
  // static response is served, independently of these request headers.
  // --------------------------------------------------------------------------
  if (pathname.startsWith("/assets/")) {
    const secFetchSite = (request.headers.get("sec-fetch-site") || "").toLowerCase();
    const origin = request.headers.get("origin");
    const referer = request.headers.get("referer");

    // 1. Explicit cross-site fetch (browser metadata)
    if (secFetchSite === "cross-site") {
      return new Response("Forbidden: Cross-site asset access is not permitted.", {
        status: 403,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    // 2. Foreign Origin header (e.g. cross-origin fetch/script)
    if (origin) {
      try {
        const originHost = new URL(origin).host;
        if (!isAllowedOriginOrReferer(originHost, url.host)) {
          return new Response("Forbidden: Unauthorized origin.", {
            status: 403,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
      } catch {
        return new Response("Forbidden: Malformed origin header.", {
          status: 403,
          headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
    }

    // 3. Foreign Referer header (external site embedding or hotlinking)
    if (referer) {
      try {
        const refererHost = new URL(referer).host;
        if (!isAllowedOriginOrReferer(refererHost, url.host)) {
          return new Response("Forbidden: Hotlinking from external sites is prohibited.", {
            status: 403,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
      } catch {
        // Ignore unparseable referer
      }
    }

    // 4. Block direct address-bar navigation to JavaScript chunk bundles
    const secFetchDest = (request.headers.get("sec-fetch-dest") || "").toLowerCase();
    const secFetchMode = (request.headers.get("sec-fetch-mode") || "").toLowerCase();
    if (/\.(?:js|mjs)$/i.test(pathname) && (secFetchDest === "document" || secFetchMode === "navigate")) {
      return new Response("Forbidden: Direct browser navigation to code assets is disabled.", {
        status: 403,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
  }

  const maintenanceOn =
    (Netlify.env.get("MAINTENANCE_MODE") || "").toLowerCase() === "true";

  if (maintenanceOn) {
    const bypassToken = Netlify.env.get("MAINTENANCE_BYPASS_TOKEN") || "";

    // Admin visiting with ?bypass=<token>: set the cookie, redirect to the
    // clean URL so the token doesn't linger in browser history / logs.
    const queryToken = url.searchParams.get("bypass");
    if (bypassToken && queryToken && queryToken === bypassToken) {
      url.searchParams.delete("bypass");
      const redirect = new Response(null, {
        status: 302,
        headers: {
          Location: url.toString(),
          "Set-Cookie": `${BYPASS_COOKIE}=${bypassToken}; Path=/; Max-Age=${BYPASS_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Lax`,
        },
      });
      return redirect;
    }

    // Already-bypassed visitor: let them through to the real site (still
    // gets the nonce treatment below, same as any other visitor).
    const cookieToken = getCookie(request, BYPASS_COOKIE);
    const isBypassed = bypassToken && cookieToken === bypassToken;

    // Only apply the 503 maintenance block to the authenticated portals and
    // internal edge functions. The public marketing site, /results/ lookup, 
    // and all their static assets remain accessible.
    const isApp = isAdmin || isAdminSignIn || pathname === "/app" || pathname.startsWith("/app/");
    const isApi = url.pathname.startsWith("/media-upload") || url.pathname.startsWith("/subscription-") || url.pathname.startsWith("/school-status")
      || pathname === WORKSPACE_SESSION_PATH || isWorkspaceAsset;

    if (!isBypassed && (isApp || isApi)) {
      const styleHash = await sha256Base64(STYLE);

  const html = `<!DOCTYPE html>
      <html lang="en">
      <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>Eeskia - Site Maintenance</title>
      <style>${STYLE}</style>
      </head>
      <body>
        <article>
          <h1>We&rsquo;ll be back soon!</h1>
          <p>Sorry for the inconvenience but we&rsquo;re performing some maintenance at the moment. If you need to you can always <a href="mailto:iskify360.tech@gmail.com">contact us</a>, otherwise we&rsquo;ll be back online shortly!</p>
          <p id="footer">&mdash; Eeskia</p>
        </article>
      </body>
      </html>`;

      return new Response(html, {
        status: 503,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Retry-After": "1800",
          "Cache-Control": "no-store",
          "Content-Security-Policy": `default-src 'none'; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none';`,
          "X-Frame-Options": "DENY",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "strict-origin-when-cross-origin",
        },
      });
    }
  }

  if (pathname === WORKSPACE_SESSION_PATH || isWorkspaceAsset) {
    try {
      if (pathname === WORKSPACE_SESSION_PATH) {
        if (request.method !== "POST" && request.method !== "DELETE") return workspaceResponse(405);
        if (request.headers.get("Origin") !== url.origin) return workspaceResponse(403);
        if (request.method === "DELETE") return workspaceResponse(204, "");
        const bearer = /^Bearer (\S+)$/.exec(request.headers.get("Authorization") || "")?.[1];
        if (!bearer || !await verifyWorkspaceSession(bearer)) return workspaceResponse(401);
        return workspaceResponse(204, bearer);
      }

      if (!await verifyWorkspaceSession(getCookie(request, WORKSPACE_COOKIE))) return workspaceResponse(401);
      const response = await context.next();
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "private, no-store");
      headers.set("CDN-Cache-Control", "no-store");
      headers.set("Netlify-CDN-Cache-Control", "no-store");
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return workspaceResponse(503);
    }
  }
  const response = await context.next();
  return applyNonceCsp(response, isAdmin || isAdminSignIn);
};

export const config = {
  path: "/*",
  // Blunt, site-wide backstop against scraping/bot floods. Deliberately
  // generous - a real visitor's initial SPA load fetches index.html plus
  // a couple dozen JS/CSS/view files, and normal navigation lazy-loads a
  // few more per route change, so this is sized to never bother a human
  // and only bite sustained scripted hammering from one IP. Firestore
  // reads/writes are NOT covered by this (they never touch Netlify - see
  // App Check in firebase-config.js for that side).
  rateLimit: {
    windowLimit: 400,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
