import { expect, it, vi } from "vitest";
import handler from "../../netlify/edge-functions/shared-timetable.ts";
import { cachedWithFallback, clearAll } from "../../js/services/query-cache.js";

const mocks = vi.hoisted(() => ({ share: {}, school: {} }));
vi.mock("../../netlify/edge-functions/lib/firestore-rest.ts", () => ({
  getAccessToken: () => "test", getFsDoc: (_, path) => path.startsWith("schools/") ? mocks.school : mocks.share,
  jsonResponse: (body, status) => Response.json(body, { status }),
}));
vi.mock("../../netlify/edge-functions/lib/rate-limit.ts", () => ({
  clientIp: () => "fixture", checkRateLimit: () => ({ allowed: true }),
}));
it("verifies the PIN before returning only timetable display fields", async () => {
  mocks.share = { schoolId: "school", pin: "1234", createdAt: new Date().toISOString(), teachers: [{ phone: "fixture" }],
    title: "Term schedule", slots: [{ teacherName: "Example", phone: "fixture" }] };
  mocks.school = { status: "active", subscriptionStatus: "active", subscriptionExpiresAt: new Date(Date.now() + 60000) };
  const read = pin => handler(new Request("https://example.test", { method: "POST", body: JSON.stringify({ shareId: "sec_12345678901", pin }) }), {});
  expect(await (await read()).json()).toEqual({ pinRequired: true });
  expect((await read("0000")).status).toBe(403);
  const data = await (await read("1234")).json();
  expect(data.slots).toEqual([{ teacherName: "Example" }]);
  expect(data).not.toHaveProperty("pin");
  expect(data).not.toHaveProperty("teachers");
  mocks.school.status = "suspended";
  expect((await read("1234")).status).toBe(404);
});
it("discards a cached aggregate on an authorization failure", async () => {
  clearAll();
  await cachedWithFallback("fees", async () => 500, 0);
  const fail = code => async () => { throw Object.assign(new Error(code), { code }); };
  expect(await cachedWithFallback("fees", fail("unavailable"), 0)).toEqual({ value: 500, stale: true });
  await expect(cachedWithFallback("fees", fail("permission-denied"), 0)).rejects.toThrow("permission-denied");
  expect(await cachedWithFallback("fees", fail("unavailable"), 0)).toEqual({ value: 0, stale: false });
});
