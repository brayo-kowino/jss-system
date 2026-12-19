import { describe, expect, it, vi } from "vitest";

const commit = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock("../../netlify/edge-functions/lib/firestore-rest.ts", () => ({ commitFsDocs: commit, addFsDoc: vi.fn() }));

import { createCriticalSupportTicket } from "../../netlify/edge-functions/lib/critical-support.ts";

describe("critical support incidents", () => {
  it("creates the ticket and pending admin alert in one commit", async () => {
    const id = await createCriticalSupportTicket("token", { schoolId: "school-1", subject: "Account compromised", priority: "critical" });
    const [token, writes] = commit.mock.calls.at(-1);
    expect(token).toBe("token");
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({ path: `support_tickets/${id}`, fields: { priority: "critical", raisedAt: expect.any(Date) }, currentDocument: { exists: false } });
    expect(writes[1]).toMatchObject({ path: `support_delivery/${id}_critical-received`, fields: {
      ticketId: id, schoolId: "school-1", platform: true, status: "pending", nextAttemptAt: expect.any(Date),
    }, currentDocument: { exists: false } });
  });
});
