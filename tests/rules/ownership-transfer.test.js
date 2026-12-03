// @vitest-environment node
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getTestEnv, SCHOOL_A_ID, schoolFactory, userFactory } from "./helpers.js";

const supportStore = vi.hoisted(() => vi.fn());
vi.mock("../../netlify/functions/lib/support-store.mjs", () => ({ supportStore }));
import handler from "../../netlify/functions/ownership-invitation.mjs";

const previous = "previous-admin";
const recipient = "invite-recipient";
const operator = "platform-admin";
const email = "recipient@example.test";
let env, app, db, send;

function action(action, actor) {
  return handler(new Request("https://test.invalid/ownership-invitation", {
    method: "POST",
    headers: { Authorization: `Bearer ${actor}`, "Content-Type": "application/json", "X-Firebase-AppCheck": "fixture" },
    body: JSON.stringify({ action, schoolId: SCHOOL_A_ID, invitationId: "transfer" }),
  }));
}

beforeAll(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  env = await getTestEnv();
  app = initializeApp({ projectId: "jss-test-project" }, "ownership-emulator");
  db = getFirestore(app);
});
afterAll(async () => { await env?.cleanup(); if (app) await deleteApp(app); });
afterEach(() => vi.unstubAllGlobals());

beforeEach(async () => {
  await env.clearFirestore();
  const now = new Date();
  await Promise.all([
    db.doc(`users/${previous}`).set(userFactory("admin", SCHOOL_A_ID, { createdAt: now })),
    db.doc(`users/${operator}`).set(userFactory("super_admin", null, { createdAt: now })),
    db.doc(`schools/${SCHOOL_A_ID}`).set({ ...schoolFactory({
      createdAt: now, subscriptionActivatedAt: now, subscriptionExpiresAt: new Date(now.getTime() + 86_400_000),
    }), pendingTransfer: {
      invitationId: "transfer", newAdmin: { email, fullName: "New administrator" },
      requestedAt: Timestamp.fromMillis(Date.now() - 2 * 86_400_000), requestedBy: previous, status: "pending",
    } }),
  ]);
  supportStore.mockReturnValue({
    db,
    appCheck: { verifyToken: async () => ({ appId: "fixture" }) },
    auth: {
      createUser: async () => ({ uid: recipient }),
      verifyIdToken: async uid => uid === operator
        ? { uid, sessionVersion: 2, securityGeneration: 0, deviceApprovedUntilMs: Date.now() + 60_000, firebase: { sign_in_provider: "custom" } }
        : { uid, email, auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "password" } },
    },
  });
  // The Firebase Auth delivery call is the only outbound fetch in this test.
  send = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", send);
});

it("keeps the old administrator through delivery and transfers access once on recipient sign-in", async () => {
  expect((await action("send", operator)).status).toBe(200);
  expect((await db.doc(`users/${previous}`).get()).get("role")).toBe("admin");
  expect((await db.doc(`users/${recipient}`).get()).exists).toBe(false);
  expect((await db.doc(`schools/${SCHOOL_A_ID}`).get()).get("pendingTransfer.status")).toBe("invited");

  const responses = await Promise.all([action("accept", recipient), action("accept", recipient)]);
  expect(responses.map(response => response.status)).toEqual([200, 200]);
  expect((await db.doc(`users/${previous}`).get()).get("status")).toBe("inactive");
  expect((await db.doc(`users/${recipient}`).get()).get("role")).toBe("admin");
  expect((await db.doc(`schools/${SCHOOL_A_ID}`).get()).get("pendingTransfer")).toBeNull();
  expect((await db.collection("audit_logs").where("action", "==", "complete_ownership_transfer").get()).size).toBe(1);
});

it("preserves access after delivery failure and rejects a cancelled invitation", async () => {
  send.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await action("send", operator)).status).toBe(502);
  expect((await db.doc(`schools/${SCHOOL_A_ID}`).get()).get("pendingTransfer.status")).toBe("approved");
  expect((await db.doc(`users/${previous}`).get()).get("status")).toBe("active");
  await db.doc(`ownership_invitations/${recipient}`).update({ lastAttemptAt: Timestamp.fromMillis(Date.now() - 61_000) });
  expect((await action("send", operator)).status).toBe(200);
  await db.doc(`schools/${SCHOOL_A_ID}`).update({ pendingTransfer: null });
  expect((await action("accept", recipient)).status).toBe(409);
  expect((await db.doc(`users/${recipient}`).get()).exists).toBe(false);
  expect((await db.doc(`users/${previous}`).get()).get("role")).toBe("admin");
});
