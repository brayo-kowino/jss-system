// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const supportStore = vi.hoisted(() => vi.fn());
vi.mock("../../netlify/functions/lib/support-store.mjs", () => ({ supportStore }));

import handler from "../../netlify/functions/ownership-invitation.mjs";

function approve(appCheckToken) {
  const headers = { Authorization: "Bearer fixture", "Content-Type": "application/json" };
  if (appCheckToken) headers["X-Firebase-AppCheck"] = appCheckToken;
  return handler(new Request("https://example.test/ownership-invitation", {
    method: "POST", headers, body: JSON.stringify({ schoolId: "school" }),
  }));
}

beforeEach(() => supportStore.mockReset());
afterEach(() => vi.unstubAllGlobals());

it("requires App Check before starting a transfer", async () => {
  expect((await approve()).status).toBe(401);
  expect(supportStore).not.toHaveBeenCalled();
});

it("forwards App Check to Firebase and leaves the previous administrator in place if delivery fails", async () => {
  const email = "recipient@example.test";
  const users = { doc: () => ({ get: async () => ({ data: () => ({ role: "super_admin" }) }) }) };
  const schools = { doc: () => ({ get: async () => ({ data: () => ({
    pendingTransfer: {
      invitationId: "pending",
      requestedBy: "previous",
      requestedAt: { toMillis: () => Date.now() - 2 * 86400000 },
      newAdmin: { email },
    },
  }) }) }) };
  const runTransaction = vi.fn(async () => 200);
  const createUser = vi.fn(async () => ({ uid: "invite-user" }));
  supportStore.mockReturnValue({
    db: { collection: (name) => ({ users, schools, ownership_invitations: users })[name], runTransaction },
    appCheck: { verifyToken: async () => ({ appId: "fixture" }) },
    auth: {
      verifyIdToken: async () => ({
        uid: "admin", sessionVersion: 2, securityGeneration: 0,
        firebase: { sign_in_provider: "custom" }, deviceApprovedUntilMs: Date.now() + 60000,
      }),
      createUser,
    },
  });
  const send = vi.fn(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", send);

  expect((await approve("test-attestation")).status).toBe(502);
  expect(createUser).toHaveBeenCalledWith(expect.objectContaining({ email }));
  expect(send).toHaveBeenCalledOnce();
  const [url, init] = send.mock.calls[0];
  expect(new URL(url).pathname).toBe("/v1/accounts:sendOobCode");
  expect(new Headers(init.headers).get("X-Firebase-AppCheck")).toBe("test-attestation");
  expect(JSON.parse(init.body)).toEqual({ requestType: "PASSWORD_RESET", email });
  expect(runTransaction).toHaveBeenCalledOnce();
});
