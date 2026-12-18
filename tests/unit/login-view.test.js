import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  login: vi.fn(), reset: vi.fn(), school: vi.fn(), navigate: vi.fn(), persistence: vi.fn(),
}));

vi.mock("../../js/services/auth.service.js", () => ({ login: mocks.login, requestPasswordReset: mocks.reset }));
vi.mock("../../js/components/auth-gate.js", () => ({
  renderApprovalGate: vi.fn(), renderTwoFactorGate: vi.fn(), renderDeviceLimitGate: vi.fn(), renderRegistrationErrorGate: vi.fn(),
}));
vi.mock("../../js/firebase-config.js", () => ({ auth: {} }));
vi.mock("firebase/auth", () => ({
  setPersistence: mocks.persistence, browserLocalPersistence: "local", browserSessionPersistence: "session",
}));
vi.mock("../../js/router.js", () => ({ navigate: mocks.navigate, getDefaultRoute: vi.fn(), routes: {} }));
vi.mock("../../js/services/deep-link.service.js", () => ({ resolvePostLoginDestination: () => "/dashboard" }));
vi.mock("../../js/services/settings.service.js", () => ({
  getSchoolBySlug: mocks.school, SLUG_PREFIX: "ees", slugify: (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40),
}));
vi.mock("../../js/services/branding.service.js", () => ({ applyBranding: vi.fn() }));

import { init, render } from "../../views/login.js";

const select = (selector) => document.querySelector(selector);

async function mount(search = "") {
  history.replaceState(null, "", `/app/${search}#/login`);
  document.body.append(await render());
  init();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true });
  localStorage.clear();
  mocks.school.mockResolvedValue(null);
  mocks.login.mockResolvedValue({ role: "teacher" });
});

afterEach(() => {
  select(".modal__close")?.click();
  document.body.replaceChildren();
  window.dispatchEvent(new Event("online"));
  vi.restoreAllMocks();
});

describe("Login screen", () => {
  it("shows cached branding during a slow refresh and keeps the same sign-in form", async () => {
    mocks.school.mockResolvedValueOnce({ slug: "ees-sample", schoolName: "Sample Academy", publicOfficePhone: "+254700123456" });
    await mount("?school=ees-sample");
    document.body.replaceChildren();
    let finish;
    mocks.school.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await mount();
    expect(select(".auth-brand__top-name").textContent).toBe("Sample Academy");
    expect(select(".portal-help__contact a")).toBeNull();
    const password = select("#password");
    password.value = "test-value";
    finish({ slug: "ees-sample", schoolName: "Updated Academy" });
    await vi.waitFor(() => expect(select(".auth-brand__top-name").textContent).toBe("Updated Academy"));
    expect(select("#password")).toBe(password);
    expect(password.value).toBe("test-value");
  });

  it("does not show another school's cached brand or apply a late response after navigation", async () => {
    mocks.school.mockResolvedValueOnce({ slug: "ees-first", schoolName: "First Academy" });
    await mount("?school=ees-first");
    document.body.replaceChildren();
    let finish;
    mocks.school.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await mount("?school=ees-other");
    expect(select(".auth-brand__top-name").textContent).toBe("Eeskia");
    expect(select("#login-form button[type=submit]").disabled).toBe(false);
    history.replaceState(null, "", "/app/#/dashboard");
    finish({ slug: "ees-other", schoolName: "Other Academy" });
    await Promise.resolve();
    expect(location.hash).toBe("#/dashboard");
    expect(localStorage.getItem("jss_school_slug")).toBe("ees-first");
  });

  it("restores the school panel and centered welcome while keeping sign-in first", async () => {
    mocks.school.mockResolvedValueOnce({ slug: "ees-example", schoolName: "Example Academy", motto: "Learn with purpose", logoUrl: "/example.png" });
    await mount("?school=ees-example");
    expect(select(".login-screen").firstElementChild.tagName).toBe("MAIN");
    expect(select(".auth-card__header h1").textContent).toBe("Hi, welcome back");
    expect(select(".auth-card__header p").textContent).toBe("Sign in to your Example Academy account");
    expect(select(".auth-card__header img").getAttribute("src")).toBe("/example.png");
    expect(select(".auth-brand__top img").getAttribute("src")).toBe("/example.png");
    expect(select(".school-picker-label").textContent).toBe("Switch school");
    expect(select(".auth-brand__top-name").textContent).toBe("Example Academy");
    expect(select(".auth-brand__top-tag").textContent).toBe("Learn with purpose");
    expect(select("#learner-pupil-l")).not.toBeNull();
    expect(select("#learner-pupil-r")).not.toBeNull();

    expect(select(".auth-brand .portal-help h2").textContent).toBe("School portal help");
    expect(select(".auth-brand .portal-help p").textContent).toContain("Ask your school administrator");
    expect(select(".portal-help__contact a")).toBeNull();
    expect(select(".auth-rotator")).toBeNull();
  });

  it("reveals the single school picker, checks a prefixed code, and returns focus on cancel", async () => {
    await mount();
    expect(select(".auth-brand__top-tag").textContent).toBe("School sign-in");
    const picker = select("#login-school-picker");
    expect(select(".school-picker-label").textContent).toBe("Find your school");
    picker.click();
    expect(select("#school-dialog").open).toBe(true);
    const input = select("#school-code-input");
    expect(document.activeElement).toBe(input);
    expect(picker.getAttribute("aria-expanded")).toBe("true");
    input.value = "ees-green-academy";
    const codeForm = select("#school-code-form");
    codeForm.requestSubmit(codeForm.querySelector('[type="submit"]'));
    await vi.waitFor(() => expect(select("#school-code-error").textContent).toContain("wasn't recognized"));
    expect(mocks.school).toHaveBeenCalledExactlyOnceWith("ees-green-academy");
    input.value = "a".repeat(45);
    codeForm.requestSubmit(codeForm.querySelector('[type="submit"]'));
    await vi.waitFor(() => expect(mocks.school).toHaveBeenLastCalledWith(`ees-${"a".repeat(36)}`));
    select("#school-code-cancel").click();
    expect(select("#school-dialog").open).toBe(false);
    expect(document.activeElement).toBe(picker);
  });

  it("previews the school before confirmation and keeps typed credentials", async () => {
    await mount();
    select("#email").value = "staff@example.test";
    select("#password").value = "typed";
    mocks.school.mockResolvedValue({ slug: "ees-demo", schoolName: "Demo Academy", logoUrl: "/demo.png", publicOfficeEmail: "office@example.test" });
    select("#login-school-picker").click();
    select("#school-code-input").value = "demo";
    select("#school-code-form").requestSubmit();
    await vi.waitFor(() => expect(select("#school-result").hidden).toBe(false));
    expect(select("#school-result p").textContent).toBe("Demo Academy");
    expect(select(".school-dialog__badge img").getAttribute("src")).toBe("/demo.png");
    expect(location.search).toBe("");
    select("#school-code-confirm").click();
    expect(location.search).toBe("?school=ees-demo");
    expect(select("#school-dialog").open).toBe(false);
    expect(select(".auth-brand__top-name").textContent).toBe("Demo Academy");
    expect(select(".auth-brand .portal-help__contact a").getAttribute("href")).toBe("mailto:office@example.test");
    expect(select(".portal-help--mobile .portal-help__contact a").textContent).toBe("Contact the school office");
    expect(select("#email").value).toBe("staff@example.test");
    expect(select("#password").value).toBe("typed");
    select("#login-school-picker").click();
    select("#clear-login-school").click();
    expect(location.search).toBe("");
    expect(select(".auth-brand__top-name").textContent).toBe("Eeskia");
    expect(select(".portal-help__contact a")).toBeNull();
  });

  it("offers a call when a school publishes only a valid office phone", async () => {
    mocks.school.mockResolvedValue({ slug: "ees-example", schoolName: "Example Academy",
      publicOfficeEmail: "office@example.test?bcc=other@example.test", publicOfficePhone: "+254 700 123 456" });
    await mount("?school=ees-example");
    expect(select(".portal-help__contact a").getAttribute("href")).toBe("tel:+254700123456");
  });

  it("ignores a dismissed lookup even if the dialog reopens", async () => {
    await mount();
    let finish;
    mocks.school.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    select("#login-school-picker").click();
    select("#school-code-input").value = "demo";
    select("#school-code-form").requestSubmit();
    expect(select("#school-code-form button[type=submit]").disabled).toBe(true);
    select("#school-dialog").dispatchEvent(new Event("cancel", { cancelable: true }));
    select("#login-school-picker").click();
    finish({ slug: "ees-demo", schoolName: "Old result" });
    await Promise.resolve();
    expect(select("#school-result").hidden).toBe(true);
    expect(select("#school-code-input").readOnly).toBe(false);
    expect(location.search).toBe("");
  });

  it("preserves a shared school link during throttling and keeps sign-in available", async () => {
    mocks.school.mockRejectedValue(Object.assign(new Error("Throttled"), { status: 429, retryAfterSeconds: 241 }));
    await mount("?school=ees-example");
    expect(location.search).toBe("?school=ees-example");
    expect(select("#login-form button[type='submit']").disabled).toBe(false);

    select("#login-school-picker").click();
    select("#school-code-input").value = "ees-example";
    const codeForm = select("#school-code-form");
    codeForm.requestSubmit(codeForm.querySelector('[type="submit"]'));
    await vi.waitFor(() => expect(select("#school-code-error").textContent).toContain("Try again in 5 minutes"));
  });

  it("guides password recovery to the email field and prefills emergency help", async () => {
    await mount();
    const email = select("#email");
    const forgot = select("#forgot-link");
    forgot.click();
    expect(document.activeElement).toBe(email);
    expect(select("#login-error").textContent).toContain("Enter a valid email");
    expect(mocks.reset).not.toHaveBeenCalled();
    email.value = "staff@example.test";
    forgot.click();
    await vi.waitFor(() => expect(mocks.reset).toHaveBeenCalledExactlyOnceWith("staff@example.test"));
    select("#emergency-support-link").click();
    expect(select("#em-email").value).toBe("staff@example.test");
  });

  it("keeps the emergency report on error and confirms a successful retry in the same dialog", async () => {
    await mount();
    const send = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: false, json: async () => ({ error: "Try again later" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ticketId: "AB12345678" }) });
    const opener = select("#emergency-support-link");
    opener.click();
    const dialog = select(".support-dialog");
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(select("#em-school"));
    select("#em-school").value = "Example Academy";
    select("#em-name").value = "Test Teacher";
    select("#em-email").value = "staff@example.test";
    select("#em-phone").value = "0000000000";
    select("#em-details").value = "Locked out";
    const button = dialog.querySelector("button[type=submit]");
    button.click();
    await vi.waitFor(() => expect(select("#em-error").textContent).toBe("Try again later"));
    expect(select("#em-details").value).toBe("Locked out");
    expect(button.disabled).toBe(false);
    button.click();
    await vi.waitFor(() => expect(dialog.textContent).toContain("#AB123456"));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toBe("/emergency-report");
    expect(JSON.parse(send.mock.calls[1][1].body)).toEqual({
      schoolCodeOrName: "Example Academy", reporterName: "Test Teacher",
      email: "staff@example.test", contactPhone: "0000000000", details: "Locked out",
    });
    dialog.querySelector(".btn--primary").click();
    expect(dialog.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it("keeps the password toggle and Remember me sign-in behavior", async () => {
    await mount();
    expect(select("#trust-offline, #login-offline-banner")).toBeNull();
    select("#email").value = "staff@example.test";
    const password = select("#password");
    password.value = "synthetic-password";
    const toggle = select(".field__toggle");
    toggle.click();
    expect(password.type).toBe("text");
    expect(toggle.getAttribute("aria-label")).toBe("Hide password");
    toggle.click();
    expect(password.type).toBe("password");
    select("#remember-me").checked = true;
    const form = select("#login-form");
    form.requestSubmit(form.querySelector('[type="submit"]'));
    await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("/dashboard"));
    expect(mocks.persistence).toHaveBeenCalledWith({}, "local");
    expect(mocks.login).toHaveBeenCalledExactlyOnceWith("staff@example.test", "synthetic-password");
  });
});
