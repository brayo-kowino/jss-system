import { beforeEach, expect, it, vi } from "vitest";
import lookup from "../../netlify/edge-functions/school-code.ts";

const mocks = vi.hoisted(() => ({ getAccessToken: vi.fn(), getFsDoc: vi.fn(), checkRateLimit: vi.fn() }));
vi.mock("../../netlify/edge-functions/lib/firestore-rest.ts", () => ({
  getAccessToken: mocks.getAccessToken,
  getFsDoc: mocks.getFsDoc,
  jsonResponse: (body, status) => Response.json(body, { status }),
}));
vi.mock("../../netlify/edge-functions/lib/rate-limit.ts", async importOriginal => ({
  ...await importOriginal(),
  checkRateLimit: mocks.checkRateLimit,
}));

function findSchool(code) {
  return lookup(new Request(`https://example.test/api/school-code?${new URLSearchParams({ code })}`), { ip: "192.0.2.1" });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.checkRateLimit.mockResolvedValue({ allowed: true });
  mocks.getAccessToken.mockResolvedValue("test-token");
});

it("returns active school branding for a visitor before sign-in", async () => {
  mocks.getFsDoc.mockResolvedValue({ status: "active", schoolId: "private-id", schoolName: "Example Academy", motto: "Learn", extra: "private" });
  const response = await findSchool("ees-example");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ school: { slug: "ees-example", schoolName: "Example Academy", motto: "Learn" } });
  expect(mocks.getFsDoc).toHaveBeenCalledWith("test-token", "school_public/ees-example");
});

it("uses the same public result for unknown and inactive schools", async () => {
  mocks.getFsDoc.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: "suspended" });
  expect(await (await findSchool("unknown")).json()).toEqual({ school: null });
  expect(await (await findSchool("inactive")).json()).toEqual({ school: null });
});

it("throttles requests by client IP before contacting Firestore", async () => {
  mocks.checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 42 });
  const response = await findSchool("ees-example");
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("42");
  expect(mocks.checkRateLimit).toHaveBeenCalledWith("school-code:192.0.2.1", 60, 60);
  expect(mocks.getAccessToken).not.toHaveBeenCalled();
});

it("rejects malformed codes without a Firestore call", async () => {
  expect((await findSchool("two/segments")).status).toBe(400);
  expect(mocks.getAccessToken).not.toHaveBeenCalled();
});
