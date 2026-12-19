import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), recovery: vi.fn() }));
vi.mock("../../js/services/support.service.js", () => ({ lookupSupportAccount: mocks.lookup }));
vi.mock("../../js/services/recovery.service.js", () => ({ openAccountRecoveryModal: mocks.recovery }));

import { createSupportAccountLookup } from "../../js/components/support-account-lookup.js";

afterEach(() => { document.body.replaceChildren(); mocks.lookup.mockReset(); mocks.recovery.mockReset(); });

describe("live support account lookup", () => {
  it("shows the account snapshot and gates recovery tools on caller verification", async () => {
    mocks.lookup.mockResolvedValue({
      school: { id: "school-1", schoolName: "Example Academy", slug: "ees-example", status: "active", adminEmail: "admin@example.test" },
      counts: { students: 120, teachers: 10, staff: 13, fees: 100, payments: 80, tickets: 2, openTickets: 1, errors: 0 },
      admins: [{ uid: "admin-1", fullName: "School Admin", email: "admin@example.test", status: "active", twoFactorEnabled: true }],
      recentTickets: [{ id: "ticket-1", subject: "Export help", status: "open", raisedAt: new Date().toISOString() }], recentErrors: [], recentActivity: [],
    });
    const profile = { uid: "platform", role: "super_admin" };
    const onOpenTicket = vi.fn();
    const lookup = createSupportAccountLookup({ profile, onOpenTicket });
    document.body.append(lookup.element);
    lookup.search("ees-example");
    await vi.waitFor(() => expect(lookup.element.textContent).toContain("120"));
    expect(mocks.lookup).toHaveBeenCalledWith("ees-example");
    const recovery = [...lookup.element.querySelectorAll("button")].find((button) => button.textContent.includes("Recovery tools"));
    expect(recovery.disabled).toBe(true);
    lookup.element.querySelector("#support-caller-verified").click();
    expect(recovery.disabled).toBe(false);
    recovery.click();
    expect(mocks.recovery).toHaveBeenCalledWith("school-1", "admin-1", profile);
    [...lookup.element.querySelectorAll("button")].find((button) => button.textContent.includes("Open ticket")).click();
    expect(onOpenTicket).toHaveBeenCalledWith("ticket-1");
  });
});
