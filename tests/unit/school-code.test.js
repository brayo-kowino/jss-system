// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import lookup from "../../netlify/edge-functions/school-code.ts";

const mocks = vi.hoisted(() => ({ getAccessToken: vi.fn(), getFsDoc: vi.fn(), blobs: new Map(), revision: 0 }));
vi.mock("../../netlify/edge-functions/lib/firestore-rest.ts", () => ({
  getAccessToken: mocks.getAccessToken,
  getFsDoc: mocks.getFsDoc,
  jsonResponse: (body, status) => Response.json(body, { status }),
}));
vi.mock("@netlify/blobs", () => ({
  getStore: () => ({
    getWithMetadata: async key => mocks.blobs.get(key) ?? null,
    setJSON: async (key, data, condition) => {
      const entry = mocks.blobs.get(key);
      if (condition.onlyIfNew ? entry : entry?.etag !== condition.onlyIfMatch) return { modified: false };
      mocks.blobs.set(key, { data, etag: String(++mocks.revision) });
      return { modified: true };
    },
  }),
}));

function findSchool(code, ip = "192.0.2.1") {
  return lookup(new Request(`https://example.test/api/school-code?${new URLSearchParams({ code })}`), { ip });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.blobs.clear();
  mocks.getAccessToken.mockResolvedValue("test-token");
});

it("returns active school branding for a visitor before sign-in", async () => {
  mocks.getFsDoc.mockResolvedValue({ status: "active", schoolId: "private-id", schoolName: "Example Academy", motto: "Learn",
    email: "internal@example.test", phone: "123456789", extra: "private" });
  const response = await findSchool("ees-example");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ school: { slug: "ees-example", schoolName: "Example Academy", motto: "Learn" } });
  expect(mocks.getFsDoc).toHaveBeenCalledWith("test-token", "school_public/ees-example");
});

it("returns only validated public contacts for an active school", async () => {
  mocks.getFsDoc.mockResolvedValueOnce({ status: "active", publicOfficeEmail: "office@example.test", publicOfficePhone: "+254700123456" })
    .mockResolvedValueOnce({ status: "active", publicOfficeEmail: "office@example.test?subject=inject", publicOfficePhone: "javascript:example" });
  const valid = await findSchool("ees-example");
  expect(valid.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
  expect(await valid.json()).toEqual({ school: { slug: "ees-example", publicOfficeEmail: "office@example.test", publicOfficePhone: "+254700123456" } });
  expect(await (await findSchool("ees-example")).json()).toEqual({ school: { slug: "ees-example" } });
});

it("rejects foreign browser origins before looking up school data", async () => {
  const url = "https://example.test/api/school-code?code=ees-example";
  const context = { ip: "192.0.2.1" };
  expect((await lookup(new Request(url, { headers: { "Sec-Fetch-Site": "cross-site" } }), context)).status).toBe(403);
  expect((await lookup(new Request(url, { headers: { Origin: "https://other.test" } }), context)).status).toBe(403);
  expect(mocks.getFsDoc).not.toHaveBeenCalled();
});

it("uses the same public result for unknown and inactive schools", async () => {
  mocks.getFsDoc.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: "suspended", publicOfficeEmail: "office@example.test" });
  expect(await (await findSchool("unknown")).json()).toEqual({ school: null });
  expect(await (await findSchool("inactive")).json()).toEqual({ school: null });
});

it("stops repeated misses per IP before even checking Firestore", async () => {
  mocks.getFsDoc.mockResolvedValue(null);
  for (let attempt = 0; attempt < 6; attempt++) {
    expect((await findSchool(`unknown-${attempt}`)).status).toBe(200);
  }
  const response = await findSchool("another-unknown");
  expect(response.status).toBe(429);
  expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(mocks.getFsDoc).toHaveBeenCalledTimes(6);
  expect((await findSchool("another-unknown", "192.0.2.2")).status).toBe(200);
});

it("keeps the guessing allowance available when people share a valid link", async () => {
  mocks.getFsDoc.mockResolvedValue({ status: "active", schoolName: "Example Academy" });
  for (let visitor = 0; visitor < 8; visitor++) {
    expect((await findSchool("ees-example")).status).toBe(200);
  }
  expect(mocks.blobs.get("rl:school-code-guesses:192.0.2.1").data.count).toBe(0);
  expect(mocks.blobs.get("rl:school-code:192.0.2.1").data.count).toBe(8);
});

it("does not count an upstream outage as a bad guess", async () => {
  mocks.getFsDoc.mockRejectedValueOnce(new Error("Unavailable"));
  expect((await findSchool("ees-example")).status).toBe(503);
  expect(mocks.blobs.get("rl:school-code-guesses:192.0.2.1").data.count).toBe(0);
});

it("rejects malformed codes without a Firestore call", async () => {
  expect((await findSchool("two/segments")).status).toBe(400);
  expect(mocks.getAccessToken).not.toHaveBeenCalled();
});
