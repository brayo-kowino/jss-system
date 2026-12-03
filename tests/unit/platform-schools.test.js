import { render } from "../../views/schools.js";

const listSchools = vi.hoisted(() => vi.fn());
vi.mock("../../js/services/school.service.js", () => ({
  listSchools, createSchool: vi.fn(), setSchoolStatus: vi.fn(), saveSchoolArrears: vi.fn(),
}));
vi.mock("../../js/services/recovery.service.js", () => ({ openAccountRecoveryModal: vi.fn() }));
vi.mock("../../js/firebase-config.js", () => ({ db: {}, auth: {} }));

it("counts operational subscriptions and trials across expiry and suspension", async () => {
  const future = new Date(Date.now() + 86_400_000);
  const past = new Date(Date.now() - 86_400_000);
  listSchools.mockResolvedValue([
    { id: "paid", schoolName: "Paid", status: "active", subscriptionStatus: "active", subscriptionExpiresAt: future },
    { id: "expired", schoolName: "Expired", status: "active", subscriptionStatus: "active", subscriptionExpiresAt: past },
    { id: "suspended", schoolName: "Suspended", status: "suspended", subscriptionStatus: "active", subscriptionExpiresAt: future },
    { id: "trial", schoolName: "Trial", status: "active", subscriptionStatus: "trial", trialExpiresAt: future },
    { id: "trial-expired", schoolName: "Trial expired", status: "active", subscriptionStatus: "trial", trialExpiresAt: past },
    { id: "trial-suspended", schoolName: "Suspended trial", status: "suspended", subscriptionStatus: "trial", trialExpiresAt: future },
  ]);
  const dashboard = await render({ profile: { uid: "platform-admin" } });
  const totals = Object.fromEntries([...dashboard.querySelectorAll(".platform-admin__metrics dt")]
    .map(label => [label.textContent, label.nextElementSibling.textContent]));
  expect(totals).toEqual({ "Total schools": "6", "Active subscriptions": "1", "On trial": "1", Suspended: "2" });

  const accounts = [...dashboard.querySelectorAll('td[data-label="Account"]')].map(cell => cell.textContent);
  expect(accounts).toEqual(["Active", "Locked", "Suspended", "Active", "Locked", "Suspended"]);
});

it("combines school search with the access filter and explains an empty result", async () => {
  listSchools.mockResolvedValue([
    { id: "a", schoolName: "Junction", status: "suspended", slug: "junction-a" },
    { id: "b", schoolName: "Junction", status: "active", slug: "junction-b", adminEmail: "acting@example.test" },
  ]);
  const dashboard = await render({ profile: { uid: "platform-admin" } });
  const search = dashboard.querySelector("#platform-school-search");
  const filter = dashboard.querySelector("#platform-school-filter");
  search.value = "acting@";
  search.dispatchEvent(new Event("input"));
  expect(dashboard.querySelector("tbody").textContent).toContain("junction-b");
  expect(dashboard.querySelector("tbody").textContent).not.toContain("junction-a");

  filter.value = "suspended";
  filter.dispatchEvent(new Event("change"));
  expect(dashboard.querySelector(".platform-admin__table").hidden).toBe(true);
  expect(dashboard.querySelector(".records-empty").hidden).toBe(false);
  search.value = "junction-a";
  search.dispatchEvent(new Event("input"));
  expect(dashboard.querySelector("tbody").textContent).toContain("junction-a");
  expect(dashboard.querySelector(".records-empty").hidden).toBe(true);
});
