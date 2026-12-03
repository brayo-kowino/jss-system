// ==========================================================================
// Activate a subscription token - the caller's own school's admin only.
// ==========================================================================
// Called from views/school-settings.js's Subscription tab
// (js/services/subscription.service.js's activateSubscription()). Re-verifies
// the token's signature, confirms it belongs to the caller's own school,
// confirms it hasn't already been consumed, marks it consumed, and writes
// the subscription fields onto schools/{schoolId} - all with the same
// privileged service-account credential subscription-issue.ts uses, which
// is the only thing that can ever write those fields (firestore.rules'
// touchesSubscriptionFields() carve-out blocks a normal client write, even
// from that school's own admin, on purpose).
//
// REQUIRED SETUP: see lib/firestore-rest.ts (GOOGLE_SERVICE_ACCOUNT_KEY) and
// lib/subscription-tokens.ts (SUBSCRIPTION_TOKEN_SECRET).
// ==========================================================================

import type { Context } from "https://edge.netlify.com";
import { getAccessToken, getFsDoc, commitFsDocs, syncSubscriptionClaims, verifyFirebaseIdToken, jsonResponse } from "./lib/firestore-rest.ts";
import { verifySubscriptionToken } from "./lib/subscription-tokens.ts";
import { checkRateLimit, rateLimitedResponse, clientIp } from "./lib/rate-limit.ts";

export default async (request: Request, context: Context) => {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }

  // Guessable-input surface (a token forgery/guessing attempt) - same
  // reasoning results-lookup.ts uses for its lower limit.
  const rl = await checkRateLimit(`subscription-activate:${clientIp(request, context)}`, 10, 60);
  if (!rl.allowed) {
    return rateLimitedResponse(rl.retryAfterSeconds);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Malformed request." }, 400);
  }

  const rawToken = String(body?.token || "").trim();
  if (!rawToken) return jsonResponse({ error: "Paste the token you were given first." }, 400);

  const authHeader = request.headers.get("authorization") || "";
  const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  const uid = await verifyFirebaseIdToken(idToken);
  if (!uid) return jsonResponse({ error: "You must be signed in." }, 401);

  const tokenSecret = Netlify.env.get("SUBSCRIPTION_TOKEN_SECRET");
  if (!tokenSecret) {
    console.error("subscription-activate: SUBSCRIPTION_TOKEN_SECRET not set");
    return jsonResponse({ error: "Subscription service is temporarily unavailable." }, 500);
  }

  const payload = await verifySubscriptionToken(tokenSecret, rawToken);
  if (!payload) return jsonResponse({ error: "That token isn't valid. Check you copied it in full." }, 400);

  let accessToken: string;
  try {
    accessToken = await getAccessToken();
  } catch (err) {
    console.error("subscription-activate: service account auth failed", err);
    return jsonResponse({ error: "Subscription service is temporarily unavailable." }, 500);
  }

  // Confirm the caller is genuinely this school's admin - never trust a
  // schoolId claim from the browser, this is looked up fresh from their
  // own profile doc. Matches the /settings route gate (admin only).
  let caller: Record<string, any> | null;
  try {
    caller = await getFsDoc(accessToken, `users/${uid}`);
  } catch (err) {
    console.error("subscription-activate: caller lookup failed", err);
    return jsonResponse({ error: "Subscription service is temporarily unavailable." }, 500);
  }
  if (!caller || ["suspended", "inactive"].includes(caller.status) || caller.role !== "admin" || !caller.schoolId) {
    return jsonResponse({ error: "Only an active school administrator can activate a subscription." }, 403);
  }
  if (caller.schoolId !== payload.sid) {
    return jsonResponse({ error: "This token was issued for a different school." }, 403);
  }

  const tokenPath = `subscription_tokens/${payload.jti}`;
  const schoolPath = `schools/${payload.sid}`;
  const expiry = new Date(payload.exp);
  const receipt = {
    subscriptionStatus: "active",
    subscriptionPlan: payload.p,
    subscriptionExpiresAt: payload.exp,
  };

  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const [tokenDoc, schoolDoc] = await Promise.all([
        getFsDoc(accessToken, tokenPath), getFsDoc(accessToken, schoolPath),
      ]);
      if (!tokenDoc) return jsonResponse({ error: "That token isn't recognized. Ask the platform administrator for a new one." }, 400);
      if (!schoolDoc) return jsonResponse({ error: "That school doesn't exist." }, 404);

      const now = new Date();
      if (tokenDoc.consumedAt) {
        if (schoolDoc.subscriptionTokenId === payload.jti && schoolDoc.subscriptionStatus === "active" && expiry > now) {
          return jsonResponse(receipt, 200);
        }
        return jsonResponse({ error: "That token has already been used. Contact the platform administrator if your subscription did not update." }, 409);
      }
      if (!(expiry > now)) {
        return jsonResponse({ error: "This token has already expired. Ask the platform administrator for a new one." }, 400);
      }

      const schoolUpdates = {
        ...receipt,
        subscriptionExpiresAt: expiry,
        subscriptionActivatedAt: now,
        subscriptionActivatedBy: uid,
        subscriptionTokenId: payload.jti,
        ...(schoolDoc.subscriptionStatus === "trial" && { trialEndedAt: now, trialEndReason: "converted" }),
      };
      const committed = await commitFsDocs(accessToken, [
        { path: tokenPath, fields: { consumedAt: now, consumedBy: uid }, currentDocument: { updateTime: tokenDoc._updateTime } },
        { path: schoolPath, fields: schoolUpdates, currentDocument: { updateTime: schoolDoc._updateTime } },
        {
          path: `audit_logs/${crypto.randomUUID()}`,
          fields: { schoolId: payload.sid, userId: uid, action: "activate_subscription", entity: "schools", entityId: payload.sid, timestamp: now },
          currentDocument: { exists: false },
        },
      ]);
      if (!committed) continue;

      // Firestore rules already see the new school record. Refresh claims for any remaining consumers.
      try {
        await syncSubscriptionClaims(accessToken, payload.sid);
      } catch (err) {
        console.error("subscription-activate: claim sync failed", err);
      }
      return jsonResponse(receipt, 200);
    }
    return jsonResponse({ error: "The subscription changed during activation. Please try again." }, 409);
  } catch (err) {
    console.error("subscription-activate: write failed", err);
    return jsonResponse({ error: "Couldn't activate that token. Please try again." }, 500);
  }
};

export const config = {
  path: "/subscription-activate",
  // Rate limiting is enforced in-code now (see lib/rate-limit.ts) rather
  // than declared here - see the comment at the top of that file for why.
};
