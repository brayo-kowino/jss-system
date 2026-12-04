import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "../../views/platform-announcements.js";

const service = vi.hoisted(() => ({
  listAllAnnouncements: vi.fn(), createAnnouncement: vi.fn(), updateAnnouncement: vi.fn(),
  setAnnouncementActive: vi.fn(), deleteAnnouncement: vi.fn(),
}));

vi.mock("../../js/services/platform-announcement.service.js", () => {
  const severities = [
    { value: "info", label: "Info", icon: "info", description: "General notice" },
    { value: "warning", label: "Warning", icon: "warning", description: "Requires attention" },
  ];
  return {
    ...service, SEVERITIES: severities,
    severityMeta: value => severities.find(severity => severity.value === value) || severities[0],
    isCurrentlyLive: announcement => announcement.active && (!announcement.expiresAt || new Date(announcement.expiresAt).getTime() > Date.now()),
  };
});
vi.mock("../../js/firebase-config.js", () => ({ auth: {} }));

const profile = { uid: "platform-admin" };
const longMessage = "Dear school teams,\n\n" + "Thank you for your work this term. ".repeat(40) + "\n\nThe Eeskia team";
const records = [
  { id: "live", title: "End-of-term greetings", message: longMessage, active: true, severity: "info", createdAt: new Date() },
  { id: "past", title: "Maintenance complete", message: "Reports are available again.", active: false, severity: "warning", createdAt: new Date() },
  { id: "expired", title: "Trial reminder", message: "A past reminder.", active: true, severity: "info", expiresAt: new Date(Date.now() - 5_000), createdAt: new Date() },
];

function button(element, label) {
  return [...element.querySelectorAll("button")].find(entry => entry.textContent.trim().endsWith(label));
}

beforeEach(() => {
  vi.resetAllMocks();
  service.listAllAnnouncements.mockResolvedValue(structuredClone(records));
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("keeps the full formatted message in the reader and filters live or past broadcasts", async () => {
  const page = await render({ profile });
  document.body.append(page);
  const workspace = page.querySelector(".broadcast-workspace");
  const reader = page.querySelector(".broadcast-detail");
  expect(reader.querySelector(".broadcast-reader__body p").textContent).toBe(longMessage);
  expect(page.querySelectorAll(".broadcast-item")).toHaveLength(3);

  button(page.querySelector(".broadcast-inbox__filters"), "Past").click();
  expect(page.querySelectorAll(".broadcast-item")).toHaveLength(2);
  button(page.querySelector(".broadcast-inbox__filters"), "Live").click();
  expect(page.querySelectorAll(".broadcast-item")).toHaveLength(1);
  page.querySelector(".broadcast-item").click();
  expect(workspace.dataset.detailOpen).toBe("true");
  expect(reader.querySelector("h3").textContent).toBe(records[0].title);

  button(reader, "Back to broadcasts").click();
  expect(workspace.dataset.detailOpen).toBeUndefined();
  const search = page.querySelector('input[type="search"]');
  search.value = "reports are available";
  search.dispatchEvent(new Event("input"));
  expect(page.querySelector(".broadcast-inbox__list").textContent).toContain("No matching broadcasts");
  button(page.querySelector(".broadcast-inbox__filters"), "All").click();
  expect(page.querySelectorAll(".broadcast-item")).toHaveLength(1);
  expect(reader.querySelector("h3").textContent).toBe(records[1].title);
});

it("opens the saved broadcast and sends no email when the option is unchecked", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const posted = { id: "new", title: "Term calendar", message: "See the revised dates.", active: true, severity: "info", createdAt: new Date() };
  service.createAnnouncement.mockResolvedValue(posted.id);
  service.listAllAnnouncements.mockResolvedValueOnce(structuredClone(records)).mockResolvedValue([posted, ...records]);
  const page = await render({ profile });
  document.body.append(page);
  button(page, "New announcement").click();

  const dialog = document.querySelector('[role="dialog"]');
  expect(document.activeElement.id).toBe("a-title");
  dialog.querySelector("#a-title").value = posted.title;
  dialog.querySelector("#a-message").value = posted.message;
  button(dialog, "Post announcement").click();

  await vi.waitFor(() => expect(page.querySelector(".broadcast-reader h3").textContent).toBe(posted.title));
  expect(service.createAnnouncement).toHaveBeenCalledExactlyOnceWith(profile.uid, {
    title: posted.title, message: posted.message, severity: "info", expiresAt: null,
  });
  expect(fetch).not.toHaveBeenCalled();
});
