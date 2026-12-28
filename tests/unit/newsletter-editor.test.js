import { expect, it, vi } from "vitest";

const drafts = vi.hoisted(() => ({ list: [], create: vi.fn() }));
vi.mock("../../js/services/newsletter.service.js", () => ({
  listNewsletters: async () => drafts.list, createNewsletter: drafts.create,
  updateNewsletter: vi.fn(), setNewsletterStatus: vi.fn(), deleteNewsletter: vi.fn(), uploadNewsletterImage: vi.fn(),
}));
vi.mock("../../js/services/notification.service.js", () => ({
  CATEGORIES: {}, CHANNELS: {}, categoryMeta: vi.fn(), listNotifications: async () => [],
  createNotification: vi.fn(), setNotificationStatus: vi.fn(), deleteNotification: vi.fn(),
  resolveRecipients: vi.fn(), buildTemplate: vi.fn(), markNotificationsAsSeen: vi.fn(),
}));
vi.mock("../../js/services/settings.service.js", () => ({ getSchoolSettings: async () => ({ schoolName: "Example School" }) }));
vi.mock("../../js/services/academic.service.js", () => ({ listClasses: async () => [] }));
vi.mock("../../js/services/student.service.js", () => ({ listStudents: async () => [] }));
vi.mock("../../js/services/parent.service.js", () => ({ listParents: async () => [] }));
vi.mock("../../js/services/fee.service.js", () => ({ calculateBalances: vi.fn() }));
vi.mock("../../js/services/school-permissions.js", () => ({ canReadGuardians: () => false }));

import { render } from "../../views/notifications.js";

it("previews and saves the selected design and story order, then reopens the saved issue", async () => {
  drafts.create.mockImplementation(async (_userId, draft) => {
    drafts.list = [{ ...draft, id: "test-issue", status: "draft" }];
  });
  const wrap = await render({ profile: { uid: "office", role: "admin" } });
  document.body.append(wrap);
  const press = (label, node = document) => [...node.querySelectorAll("button")]
    .find((button) => button.textContent.endsWith(label)).click();
  const input = (selector, value) => {
    const control = document.querySelector(selector);
    control.value = value;
    control.dispatchEvent(new Event("input"));
  };
  press("Newsletters (0)", wrap);
  press("New Newsletter", wrap);
  input("#nl-title", "School News");
  input("#nl-paper", "letter");
  document.querySelector('[name="newsletter-layout"][value="magazine"]').checked = true;
  press("Add story");
  input("#nl-story-title-0", "Arts showcase");
  press("Add story");
  input("#nl-story-title-1", "Sports day");
  document.querySelector('[aria-label="Move Story 2 up"]').click();
  press("Preview");
  const design = document.querySelector(".newsletter-doc");
  expect(design.matches(".nl-layout--magazine.nl-paper--letter")).toBe(true);
  expect(design.querySelector(".nl-story-title").textContent).toBe("Sports day");
  design.closest('[role="dialog"]').querySelector('[aria-label="Close"]').click();
  press("Save as draft");
  await vi.waitFor(() => expect(wrap.querySelector(".newsletter-card__title")?.textContent).toBe("School News"));
  expect(drafts.create).toHaveBeenCalledWith("office", expect.objectContaining({
    layout: "magazine", paper: "letter",
    sections: [expect.objectContaining({ title: "Sports day" }), expect.objectContaining({ title: "Arts showcase" })],
  }));
  press("View", wrap);
  expect(wrap.querySelector(".newsletter-doc").matches(".nl-layout--magazine.nl-paper--letter")).toBe(true);
});
