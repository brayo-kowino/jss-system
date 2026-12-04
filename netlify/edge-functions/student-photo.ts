import { getAccessToken, getFsDoc, verifyFirebaseIdToken, jsonResponse } from "./lib/firestore-rest.ts";
import { activeSubscription } from "../functions/lib/session-policy.mjs";

export default async function handler(req: Request) {
  if (req.method !== "POST") return jsonResponse({ error: "POST required." }, 405);
  const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") || "");
  const uid = bearer && await verifyFirebaseIdToken(bearer[1]);
  if (!uid) return jsonResponse({ error: "Sign in to view this image." }, 401);
  const body = await req.json().catch(() => null);
  const ref = typeof body?.reference === "string" && body.reference.match(
    /^https:\/\/res\.cloudinary\.com\/xtselsxh\/image\/(?:upload|authenticated)\/v\d+\/(schools\/([\w-]+)\/students\/[\w-]+\/[\w-]+)\.(jpg|jpeg|png|webp)$/i);
  if (!ref) return jsonResponse({ error: "Invalid photo reference." }, 400);
  const token = await getAccessToken();
  const profile = await getFsDoc(token, "users/" + uid);
  const staff = ["admin", "principal", "deputy_principal", "academic_master", "registrar", "class_teacher", "subject_teacher", "bursar"];
  if (profile?.schoolId !== ref[2] || !staff.includes(profile?.role)) return jsonResponse({ error: "Photo access denied." }, 403);
  const school = await getFsDoc(token, "schools/" + ref[2]);
  if (!activeSubscription(school) || !(school?.subscriptionStatus === "trial" || ["growth", "district"].includes(school?.subscriptionPlan))) {
    return jsonResponse({ error: "Photo access denied." }, 403);
  }
  const secret = Netlify.env.get("CLOUDINARY_API_SECRET");
  const apiKey = Netlify.env.get("CLOUDINARY_API_KEY");
  if (!secret || !apiKey) return jsonResponse({ error: "Photo service unavailable." }, 503);
  const now = Math.floor(Date.now() / 1000);
  const params = new URLSearchParams({ expires_at: String(now + 60), format: ref[3], public_id: ref[1], timestamp: String(now), type: "authenticated" });
  const canonical = Array.from(params, ([k, v]) => k + "=" + v).join("&");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical + secret));
  params.set("signature", Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join(""));
  params.set("api_key", apiKey);
  const image = await fetch("https://api.cloudinary.com/v1_1/xtselsxh/image/download?" + params);
  if (!image.ok) return jsonResponse({ error: "Photo unavailable." }, image.status === 404 ? 404 : 502);
  return new Response(image.body, { headers: { "Content-Type": ref[3] === "jpg" ? "image/jpeg" : "image/" + ref[3],
    "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } });
}
export const config = { path: "/api/student-photo" };
