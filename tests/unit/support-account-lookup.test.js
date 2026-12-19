import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ store: vi.fn(), audit: vi.fn(), records: new Map() }));
vi.mock("../../netlify/functions/lib/support-store.mjs", () => ({ supportStore: state.store }));

import handler, { lookupKeys } from "../../netlify/functions/support-account-lookup.mjs";

function collection(name) {
  const filters = [];
  let max = Infinity;
  const api = {
    where(field, op, value) { filters.push((item) => op === "in" ? value.includes(item[field]) : item[field] === value); return api; },
    orderBy() { return api; }, limit(value) { max = value; return api; }, select() { return api; },
    doc(id) { return { get: async () => ({ id, exists: state.records.has(`${name}/${id}`), data: () => state.records.get(`${name}/${id}`) }) }; },
    async get() {
      const docs = [...state.records.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every((test) => test(data)))
        .slice(0, max).map(([path, data]) => ({ id: path.slice(name.length + 1), exists: true, data: () => data }));
      return { docs, size: docs.length };
    },
    count() { return { get: async () => { const snap = await api.get(); return { data: () => ({ count: snap.size }) }; } }; },
    add: state.audit,
  };
  return api;
}

function call(query) {
  return handler(new Request("http://localhost/.netlify/functions/support-account-lookup", {
    method: "POST", headers: { Authorization: "Bearer token" }, body: JSON.stringify({ query }),
  }));
}

beforeEach(() => {
  state.records.clear();
  state.audit.mockReset().mockResolvedValue({ id: "audit-1" });
  state.records.set("users/platform", { role: "super_admin" });
  state.records.set("schools/school-1", { schoolName: "Example Academy", slug: "ees-example", adminEmail: "Admin@Example.test", status: "active" });
  state.records.set("users/admin-1", { role: "admin", schoolId: "school-1", email: "Admin@Example.test", fullName: "School Admin" });
  state.records.set("students/student-1", { schoolId: "school-1" });
  state.records.set("support_tickets/ticket-1", { schoolId: "school-1", status: "open", subject: "Cannot export", raisedAt: new Date() });
  state.store.mockReturnValue({ db: { collection }, auth: { verifyIdToken: async () => ({ uid: "platform", firebase: { sign_in_provider: "custom" },
    sessionVersion: 2, securityGeneration: 0, deviceApprovedUntilMs: Date.now() + 60_000 }) } });
});

describe("support account lookup", () => {
  it("normalizes school codes and validates lookup input", () => {
    expect(lookupKeys("Example")).toMatchObject({ codes: ["example", "ees-example"] });
    expect(lookupKeys("bad input !!!")).toBeNull();
  });

  it("returns a scoped snapshot by school code or administrator email", async () => {
    for (const query of ["ees-example", "Admin@Example.test", "admin@example.test"]) {
      const result = await call(query);
      expect(result.status).toBe(200);
      const body = await result.json();
      expect(body.school).toMatchObject({ id: "school-1", schoolName: "Example Academy" });
      expect(body.counts).toMatchObject({ students: 1, openTickets: 1 });
      expect(body.admins[0]).toMatchObject({ uid: "admin-1", email: "Admin@Example.test" });
      expect(body.recentTickets[0].id).toBe("ticket-1");
    }
    expect(state.audit).toHaveBeenCalledTimes(3);
  });

  it("rejects a caller without platform administrator access", async () => {
    state.records.set("users/platform", { role: "admin", schoolId: "school-1" });
    const result = await call("ees-example");
    expect(result.status).toBe(403);
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("requires an authenticated session", async () => {
    const result = await handler(new Request("http://localhost/.netlify/functions/support-account-lookup", {
      method: "POST", body: JSON.stringify({ query: "ees-example" }),
    }));
    expect(result.status).toBe(401);
    expect(state.audit).not.toHaveBeenCalled();
  });
});
