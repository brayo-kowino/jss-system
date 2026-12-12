// ==========================================================================
// Rate limiter backed by Netlify Blobs (fixed windows, shared across
// isolates/regions) - this MUST use a shared store, not in-memory state.
// Edge functions run as many independent isolates across edge locations;
// a plain in-memory Map is scoped to a single isolate, so two requests
// from the same caller can land on different isolates (or a freshly
// cold-started one) and each see their own empty counter, letting
// callers blow past the intended limit. That matters most here because
// several of these limits guard brute-force-sensitive endpoints
// (2FA verify, login-approval-approve, etc.) - see call sites.
// ==========================================================================

import { getStore } from "@netlify/blobs";

interface RateLimitRecord {
  count: number;
  windowStart: number; // epoch ms
}

export type RateLimitResult =
  | { allowed: true; retryAfterSeconds: 0; windowStart: number }
  | { allowed: false; retryAfterSeconds: number };

function store() {
  // "rate-limits" is a dedicated blob store; consistency: "strong" so a
  // read immediately after a write on the same key doesn't see stale data,
  // which matters for a counter that's read-then-written on every request.
  return getStore({ name: "rate-limits", consistency: "strong" });
}

export async function checkRateLimit(
  key: string,
  windowLimit: number,
  windowSizeSeconds: number,
): Promise<RateLimitResult> {
  const now = Date.now();
  const windowMs = windowSizeSeconds * 1000;
  const blobKey = `rl:${key}`;
  try {
    const blobs = store();
    for (let attempt = 0; attempt < 4; attempt++) {
      const entry = await blobs.getWithMetadata(blobKey, { type: "json" });
      const previous = entry?.data as RateLimitRecord | undefined;
      const record = previous && now < previous.windowStart + windowMs ? previous : { count: 0, windowStart: now };
      if (record.count >= windowLimit) {
        return { allowed: false, retryAfterSeconds: Math.ceil((record.windowStart + windowMs - now) / 1000) };
      }
      const condition = entry?.etag ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
      const result = await blobs.setJSON(blobKey, { ...record, count: record.count + 1 }, condition);
      if (result.modified) return { allowed: true, retryAfterSeconds: 0, windowStart: record.windowStart };
    }
  } catch (err) {
    console.error("Rate limit store unavailable", err instanceof Error ? err.name : "unknown");
  }
  return { allowed: false, retryAfterSeconds: 5 };
}

// Release a reserved attempt after a successful check. The window and ETag
// keep a slow response from refunding a different window or a concurrent write.
export async function refundRateLimit(key: string, windowStart: number): Promise<void> {
  const blobKey = `rl:${key}`;
  try {
    const blobs = store();
    for (let attempt = 0; attempt < 4; attempt++) {
      const entry = await blobs.getWithMetadata(blobKey, { type: "json" });
      const record = entry?.data as RateLimitRecord | undefined;
      if (!entry?.etag || !record || record.windowStart !== windowStart || record.count <= 0) return;
      const result = await blobs.setJSON(blobKey, { ...record, count: record.count - 1 }, { onlyIfMatch: entry.etag });
      if (result.modified) return;
    }
  } catch (err) {
    console.error("Rate limit refund unavailable", err instanceof Error ? err.name : "unknown");
  }
}

export function rateLimitedResponse(retryAfterSeconds: number): Response {
  return new Response(JSON.stringify({ error: "Too many requests. Please try again later." }), {
    status: 429,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Retry-After": String(retryAfterSeconds),
    },
  });
}

// Resolves a client IP the same way every one of these functions already
// resolved it individually (context.ip, falling back to the client-IP
// header Netlify sets), so callers don't have to duplicate this fallback.
export function clientIp(request: Request, context: { ip?: string }): string {
  return context.ip || request.headers.get("x-nf-client-connection-ip") || "unknown";
}
