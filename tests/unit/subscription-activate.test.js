// @vitest-environment node
import activate from "../../netlify/edge-functions/subscription-activate.ts";
import { signSubscriptionToken } from "../../netlify/edge-functions/lib/subscription-tokens.ts";

const firestore = vi.hoisted(() => ({ getFsDoc: vi.fn(), commitFsDocs: vi.fn(), syncSubscriptionClaims: vi.fn() }));
vi.mock("../../netlify/edge-functions/lib/firestore-rest.ts", () => ({
  ...firestore,
  getAccessToken: async () => "fixture",
  verifyFirebaseIdToken: async () => "admin",
  jsonResponse: (body, status) => Response.json(body, { status }),
}));
vi.mock("../../netlify/edge-functions/lib/rate-limit.ts", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  rateLimitedResponse: vi.fn(),
  clientIp: () => "test",
}));

const secret = "test-subscription-signing-key";
let payload, documents;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("Netlify", { env: { get: () => secret } });
  payload = { sid: "school", p: "starter", exp: new Date(Date.now() + 86_400_000).toISOString(), jti: "token" };
  documents = {
    "users/admin": { role: "admin", schoolId: "school", status: "active" },
    "schools/school": { status: "active", subscriptionStatus: "trial", _updateTime: "school-version" },
    "subscription_tokens/token": { consumedAt: null, _updateTime: "token-version" },
  };
  firestore.getFsDoc.mockImplementation(async (_, path) => documents[path]);
});
afterEach(() => vi.unstubAllGlobals());

async function redeem() {
  return activate(new Request("https://test.invalid/subscription-activate", {
    method: "POST", headers: { Authorization: "Bearer fixture" },
    body: JSON.stringify({ token: await signSubscriptionToken(secret, payload) }),
  }));
}

it("commits the token, school and audit together with both document versions", async () => {
  firestore.commitFsDocs.mockResolvedValue(true);
  expect((await redeem()).status).toBe(200);
  expect(firestore.commitFsDocs).toHaveBeenCalledOnce();
  const [, writes] = firestore.commitFsDocs.mock.calls[0];
  expect(writes).toHaveLength(3);
  expect(writes[0]).toMatchObject({ path: "subscription_tokens/token", currentDocument: { updateTime: "token-version" } });
  expect(writes[1]).toMatchObject({ path: "schools/school", fields: { trialEndReason: "converted", subscriptionTokenId: "token" }, currentDocument: { updateTime: "school-version" } });
  expect(writes[2]).toMatchObject({ fields: { action: "activate_subscription" }, currentDocument: { exists: false } });
});

it("returns the recorded activation when a concurrent request commits first", async () => {
  firestore.commitFsDocs.mockImplementationOnce(async () => {
    documents["subscription_tokens/token"].consumedAt = new Date().toISOString();
    Object.assign(documents["schools/school"], { subscriptionStatus: "active", subscriptionTokenId: "token" });
    return false;
  });
  expect(await (await redeem()).json()).toMatchObject({ subscriptionStatus: "active", subscriptionExpiresAt: payload.exp });
  expect(firestore.commitFsDocs).toHaveBeenCalledOnce();
});

it("preserves a newer renewal when an old consumed token is retried", async () => {
  documents["subscription_tokens/token"].consumedAt = new Date().toISOString();
  documents["schools/school"].subscriptionTokenId = "newer-token";
  expect((await redeem()).status).toBe(409);
  expect(firestore.commitFsDocs).not.toHaveBeenCalled();
});
