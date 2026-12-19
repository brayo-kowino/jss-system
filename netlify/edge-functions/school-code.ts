import type { Context } from "https://edge.netlify.com";
import { getAccessToken, getFsDoc, jsonResponse } from "./lib/firestore-rest.ts";
import { checkRateLimit, clientIp, rateLimitedResponse, refundRateLimit } from "./lib/rate-limit.ts";
import { normalizePublicOfficeEmail, normalizePublicOfficePhone } from "../../js/services/public-office-contact.js";

function schoolCodeResponse(body: unknown, status: number) {
  const response = jsonResponse(body, status);
  response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return response;
}

export default async function schoolCode(request: Request, context: Context) {
  if (request.method !== "GET") return schoolCodeResponse({ error: "GET required." }, 405);

  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if ((origin && origin !== url.origin) || fetchSite === "cross-site" || fetchSite === "same-site") {
    return schoolCodeResponse({ error: "Forbidden." }, 403);
  }

  const ip = clientIp(request, context);
  const limit = await checkRateLimit(`school-code:${ip}`, 60, 60);
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);

  const guessKey = `school-code-guesses:${ip}`;
  const guess = await checkRateLimit(guessKey, 6, 300);
  if (!guess.allowed) return rateLimitedResponse(guess.retryAfterSeconds);

  const [slug, ...others] = url.searchParams.getAll("code");
  if (!slug || others.length || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) {
    return schoolCodeResponse({ error: "Invalid school code." }, 400);
  }

  let branding;
  try {
    branding = await getFsDoc(await getAccessToken(), `school_public/${slug}`);
  } catch (error) {
    await refundRateLimit(guessKey, guess.windowStart);
    console.error("School code lookup unavailable", error instanceof Error ? error.name : "unknown");
    return schoolCodeResponse({ error: "School code lookup is temporarily unavailable." }, 503);
  }
  if (branding?.status !== "active") return schoolCodeResponse({ school: null }, 200);

  await refundRateLimit(guessKey, guess.windowStart);
  const fields = ["schoolName", "motto", "logoUrl", "themeColor", "secondaryColor"];
  const display = Object.fromEntries(fields.filter(field => typeof branding[field] === "string")
    .map(field => [field, branding[field]]));
  const publicOfficeEmail = normalizePublicOfficeEmail(branding.publicOfficeEmail);
  const publicOfficePhone = normalizePublicOfficePhone(branding.publicOfficePhone);
  return schoolCodeResponse({ school: {
    slug, ...display,
    ...(publicOfficeEmail && { publicOfficeEmail }),
    ...(publicOfficePhone && { publicOfficePhone }),
  } }, 200);
}

export const config = {
  path: "/api/school-code",
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
