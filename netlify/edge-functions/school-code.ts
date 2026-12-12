import type { Context } from "https://edge.netlify.com";
import { getAccessToken, getFsDoc, jsonResponse } from "./lib/firestore-rest.ts";
import { checkRateLimit, clientIp, rateLimitedResponse, refundRateLimit } from "./lib/rate-limit.ts";

export default async function schoolCode(request: Request, context: Context) {
  if (request.method !== "GET") return jsonResponse({ error: "GET required." }, 405);

  const ip = clientIp(request, context);
  const limit = await checkRateLimit(`school-code:${ip}`, 60, 60);
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);

  const guessKey = `school-code-guesses:${ip}`;
  const guess = await checkRateLimit(guessKey, 6, 300);
  if (!guess.allowed) return rateLimitedResponse(guess.retryAfterSeconds);

  const slug = new URL(request.url).searchParams.get("code");
  if (!slug || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) {
    return jsonResponse({ error: "Invalid school code." }, 400);
  }

  let branding;
  try {
    branding = await getFsDoc(await getAccessToken(), `school_public/${slug}`);
  } catch (error) {
    await refundRateLimit(guessKey, guess.windowStart);
    console.error("School code lookup unavailable", error instanceof Error ? error.name : "unknown");
    return jsonResponse({ error: "School code lookup is temporarily unavailable." }, 503);
  }
  if (branding?.status !== "active") return jsonResponse({ school: null }, 200);

  await refundRateLimit(guessKey, guess.windowStart);
  const fields = ["schoolName", "motto", "logoUrl", "themeColor", "secondaryColor"];
  const display = Object.fromEntries(fields.filter(field => typeof branding[field] === "string")
    .map(field => [field, branding[field]]));
  return jsonResponse({ school: { slug, ...display } }, 200);
}

export const config = {
  path: "/api/school-code",
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
