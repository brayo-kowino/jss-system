import { readFileSync } from "node:fs";
import { beforeAll, expect, it, vi } from "vitest";

const find = selector => document.querySelector(selector);

beforeAll(async () => {
  const page = readFileSync("support.html", "utf8");
  document.body.innerHTML = page.split("<body>")[1].split("</body>")[0];
  await import("../../js/support-centre.js");
});

it("finds common support queries and exposes a focused, clearable result state", () => {
  const input = find("#search");
  const query = value => {
    input.value = value;
    input.dispatchEvent(new Event("input"));
  };
  expect(find("#searchForm").hidden).toBe(false);
  query("  RESET my password ");
  expect(find("#reset-password").hidden).toBe(false);
  query("can't log in");
  expect(find("#reset-password").hidden).toBe(false);
  query("fee receipts PDF");
  expect(find("#fee-receipt").hidden).toBe(false);
  query("fee PDF is not downloading");
  expect(find("#fee-receipt").hidden).toBe(false);
  find("#searchForm").dispatchEvent(new Event("submit", { cancelable: true }));
  expect(document.activeElement).toBe(find("#answers-title"));
  expect(find("#fee-receipt").open).toBe(true);

  query("inexistent query");
  expect(find("#empty").hidden).toBe(false);
  find('a[href="#check-results"]').click();
  expect(find("#check-results").open).toBe(true);
  expect(find("#parents").hidden).toBe(false);
  expect(input.value).toBe("");

  query("school code");
  expect(find("#check-results").hidden).toBe(false);
  find("#clear-search").click();
  expect(document.activeElement).toBe(input);
  expect(find("#empty").hidden).toBe(true);
});

it("keeps the support request on failure and clears it only after acknowledgement", async () => {
  const fetch = vi.fn().mockResolvedValueOnce({ ok: false, status: 503 }).mockResolvedValueOnce({ ok: true });
  vi.stubGlobal("fetch", fetch);
  const form = find("#supportForm");
  const fields = { name: "Example staff", email: "staff@example.test", topic: "Technical help", message: "Example request" };
  for (const [name, value] of Object.entries(fields)) form.elements.namedItem(name).value = value;
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
  try {
    submit();
    await vi.waitFor(() => expect(find("#feedback").dataset.state).toBe("error"));
    expect(form.elements.namedItem("message").value).toBe(fields.message);
    expect(fetch.mock.calls[0][1].body.get("form-name")).toBe("support-request");
    submit();
    await vi.waitFor(() => expect(find("#feedback").dataset.state).toBe("success"));
    expect(form.elements.namedItem("message").value).toBe("");
  } finally {
    vi.unstubAllGlobals();
  }
});
