import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  profile: vi.fn(), school: vi.fn(), refreshSchool: vi.fn(), gate: vi.fn(), mountShell: vi.fn(),
  supportView: vi.fn(), dashboardView: vi.fn(), dashboardInit: vi.fn(), fatalError: vi.fn(),
  assetSession: vi.fn(), inlineError: vi.fn(), reportError: vi.fn(),
  reportRenderer: vi.fn(),
  reportMode: "midterm",
  reportScore: 74,
}));

vi.mock("../../js/services/auth.service.js", () => ({
  getCurrentProfile: state.profile,
  getCurrentSchool: state.school,
  refreshCurrentSchool: state.refreshSchool,
  getAuthGateStatus: state.gate,
}));
vi.mock("../../js/components/shell.js", () => ({ renderShell: state.mountShell, stopIdleTimeoutWatcher: vi.fn(), stopShellListeners: vi.fn() }));
vi.mock("../../js/components/auth-gate.js", () => ({
  renderApprovalGate: vi.fn(), renderTwoFactorGate: vi.fn(), renderDeviceLimitGate: vi.fn(), renderRegistrationErrorGate: vi.fn(),
}));
vi.mock("../../js/services/subscription.service.js", () => ({
  getSubscriptionState: () => ({ active: true }),
  isStarterPlan: () => true,
}));
vi.mock("../../js/services/student-photo.js", () => ({ loadStudentPhoto: vi.fn() }));
vi.mock("../../js/services/academic.service.js", () => ({
  listClasses: async () => [{ grade: "Grade 7", streams: [] }],
}));
vi.mock("../../js/services/settings.service.js", () => ({
  getSchoolSettings: async () => ({
    schoolName: "Example Academy", currentAcademicYear: "2027", currentTerm: "Term 1",
    closingDate: "2027-04-02", openingDate: "2027-04-12",
  }),
}));
vi.mock("../../js/services/teacher.service.js", () => ({ listTeachers: async () => [] }));
vi.mock("../../js/services/grading.service.js", () => ({
  REPORT_MODES: ["midterm", "endterm", "average"],
  listResultsByPeriod: async () => [{
    fullName: "Sample Learner", studentId: "learner", admissionNumber: "008", grade: "Grade 7",
    term: "Term 1", academicYear: "2027", reportMode: state.reportMode, overallPosition: 1, classSize: 1,
    computedAt: "2027-02-12",
    meanMarks: state.reportScore, meanGrade: "ME1", totalMarks: state.reportScore, totalOutOf: 100, totalPoints: 6,
    subjects: [{ code: "MATH", name: "Mathematics", average: state.reportScore, grade: "ME1", points: 6, position: 1 }],
  }],
  listResultsForStudent: async () => [],
  listReportHistories: async (ids) => ids.map(() => []),
  summarizeSavedModes: () => [{ reportMode: state.reportMode, count: 1, latestComputedAt: 0 }],
  reportModeLabel: mode => mode.toUpperCase(),
  positionScopeLabel: () => "Overall Position",
}));
vi.mock("../../js/services/workspace-asset-session.js", () => ({ ensureWorkspaceAssetSession: state.assetSession }));
vi.mock("../../js/error-handler.js", () => ({
  showFatalError: state.fatalError, renderInlineError: state.inlineError, reportError: state.reportError,
}));
vi.mock("../../views/login.js", () => ({ render: () => document.createElement("form") }));
vi.mock("../../views/support.js", () => ({ render: state.supportView, init: undefined }));
vi.mock("../../views/dashboard.js", () => ({ render: state.dashboardView, init: state.dashboardInit }));
vi.mock("html2canvas-pro", () => ({
  default: state.reportRenderer,
}));

import { renderRoute } from "../../js/router.js";
import { renderRegistrationErrorGate } from "../../js/components/auth-gate.js";
import { stopShellListeners } from "../../js/components/shell.js";

beforeEach(() => {
  vi.resetAllMocks();
  state.reportMode = "midterm";
  state.reportScore = 74;
  state.reportRenderer.mockImplementation(async () => ({
    width: 2520,
    height: 3300,
    toBlob: done => done(new Blob(["canvas image"], { type: "image/jpeg" })),
  }));
  history.replaceState(null, "", "/app/#/support");
  document.body.innerHTML = '<div id="app"></div>';
  state.profile.mockReturnValue({ uid: "staff", role: "admin", schoolId: "school" });
  state.gate.mockResolvedValue(null);
  state.assetSession.mockResolvedValue(undefined);
  state.mountShell.mockImplementation((app, profile, path, initialContent) => {
    const main = document.createElement("main");
    if (initialContent) main.append(initialContent);
    const shell = document.createElement("div");
    shell.className = "shell";
    shell.append(main);
    app.replaceChildren(shell);
    return main;
  });
  state.supportView.mockImplementation(() => {
    const content = document.createElement("section");
    content.textContent = "Support tickets";
    return content;
  });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Routing during startup", () => {
  it("keeps a slow view pending with a status message past the old render deadline", async () => {
    vi.useFakeTimers();
    state.school.mockReturnValue({ id: "school" });
    let finish;
    state.supportView.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const rendering = renderRoute();
    await vi.waitFor(() => expect(state.supportView).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(120_000);
    expect(document.querySelector(".slow-operation-notice").textContent).toContain("connection is slow");
    expect(state.inlineError).not.toHaveBeenCalled();

    const content = document.createElement("section");
    content.textContent = "Support tickets";
    finish(content);
    await rendering;
    expect(document.querySelector("main").textContent).toBe("Support tickets");
    expect(document.querySelector(".slow-operation-notice")).toBeNull();
  });

  it.each(["midterm", "endterm"])("opens a %s report with the matching calendar and downloads its PDF", async (mode) => {
    state.reportMode = mode;
    state.school.mockReturnValue({ id: "school" });
    history.replaceState(null, "", "/app/#/reports");
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:report");
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    await renderRoute();
    expect(state.inlineError).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(document.querySelector(".reports-table tbody")?.textContent).toContain("Sample Learner"));
    document.querySelector(".reports-table tbody button").click();
    await vi.waitFor(() => expect(document.querySelector(".report-card")?.textContent).toContain("Example Academy"));
    const card = document.querySelector(".report-card");
    if (mode === "midterm") {
      expect(card.querySelector(".report-card__dates")).toBeNull();
      expect(card.querySelector(".report-card__sign-line").textContent).toContain("12 Feb 2027");
      [...document.querySelectorAll(".single-card-view button")]
        .find(button => button.textContent.includes("Auto-Generate Remarks")).click();
      const remarks = [...card.querySelectorAll("textarea")].map((field) => field.value).join(" ");
      expect(remarks).not.toMatch(/next term|last term|holiday/i);
    } else {
      expect(card.querySelector(".report-card__dates").textContent).toContain("School Closes On: 02 Apr 2027");
      expect(card.querySelector(".report-card__dates").textContent).toContain("Next Term Begins: 12 Apr 2027");
    }
    [...document.querySelectorAll(".single-card-view button")]
      .find(button => button.textContent.includes("Download PDF")).click();
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce(), { timeout: 8000 });
    const bytes = await createUrl.mock.calls[0][0].arrayBuffer();
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  });

  it("re-enables the PDF action after a render failure and downloads on retry", async () => {
    state.school.mockReturnValue({ id: "school" });
    state.reportRenderer.mockRejectedValueOnce(new Error("The document renderer timed out."));
    history.replaceState(null, "", "/app/#/reports");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:report");
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    await renderRoute();
    await vi.waitFor(() => expect(document.querySelector(".reports-table tbody button")).toBeTruthy());
    document.querySelector(".reports-table tbody button").click();
    await vi.waitFor(() => expect(document.querySelector(".report-card")).toBeTruthy());
    const button = [...document.querySelectorAll(".single-card-view button")]
      .find((element) => element.textContent.includes("Download PDF"));
    button.click();
    expect(button.disabled).toBe(true);
    await vi.waitFor(() => expect(document.querySelector(".report-card-download-status").textContent).toContain("retry"));
    expect(button.disabled).toBe(false);
    expect(document.querySelectorAll(".report-card")).toHaveLength(1);
    expect(download).not.toHaveBeenCalled();

    button.click();
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce(), { timeout: 8000 });
    expect(button.disabled).toBe(false);
    expect(document.querySelector(".report-card-download-status").textContent).toBe("");
    expect(state.reportRenderer).toHaveBeenCalledTimes(2);
  });

  it("checks for a correction before printing an open card and keeps the remark draft", async () => {
    state.school.mockReturnValue({ id: "school" });
    history.replaceState(null, "", "/app/#/reports");
    const print = vi.fn(() => {
      const card = document.querySelector(".report-card");
      expect(card.textContent).toContain("89.00%");
      expect(card.querySelector("textarea").value).toBe("Draft teacher remark");
    });
    vi.stubGlobal("print", print);

    await renderRoute();
    await vi.waitFor(() => expect(document.querySelector(".reports-table tbody button")).toBeTruthy());
    document.querySelector(".reports-table tbody button").click();
    await vi.waitFor(() => expect(document.querySelector(".report-card")?.textContent).toContain("74.00%"));
    document.querySelector(".report-card textarea").value = "Draft teacher remark";
    state.reportScore = 89;
    [...document.querySelectorAll(".single-card-view button")]
      .find(button => button.textContent.endsWith("Print")).click();
    await vi.waitFor(() => expect(print).toHaveBeenCalledOnce());
    expect(print.mock.results[0].type).toBe("return");
  });

  it("restores the ZIP icon element after downloading the class reports", async () => {
    state.school.mockReturnValue({ id: "school" });
    history.replaceState(null, "", "/app/#/reports");
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:zip");
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await renderRoute();
    const findZip = () => [...document.querySelectorAll("button")].find((item) => item.textContent.endsWith("Download All (ZIP)"));
    await vi.waitFor(() => expect(findZip()).toBeTruthy());
    const button = findZip();
    button.click();
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce(), { timeout: 8000 });
    expect(createUrl.mock.calls[0][0].type).toBe("application/zip");
    expect(button.querySelector(".material-symbols-rounded")?.textContent).toBe("folder_zip");
    expect(button.disabled).toBe(false);
  });

  it("forwards a legacy platform ticket link without mounting the school shell", async () => {
    const redirect = vi.spyOn(location, "replace").mockImplementation(() => {});
    history.replaceState(null, "", "/app/#/platform-tickets?ticket=case-42");
    await renderRoute();
    expect(redirect).toHaveBeenCalledWith("/admin/#/platform-tickets?ticket=case-42");
    expect(state.mountShell).not.toHaveBeenCalled();
  });

  it("stops authenticated shell listeners when showing login", async () => {
    state.school.mockReturnValue({ id: "school" });
    await renderRoute();
    expect(state.mountShell).toHaveBeenCalledOnce();
    state.mountShell.mockClear();
    state.profile.mockReturnValue(null);
    history.replaceState(null, "", "/app/#/login");
    await renderRoute();
    expect(stopShellListeners).toHaveBeenCalledOnce();
    expect(state.mountShell).not.toHaveBeenCalled();
  });
  it("replaces login immediately and reveals the destination without a fade for reduced motion", async () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true });
    const app = document.getElementById("app");
    app.innerHTML = '<div class="login-formside"><img class="seal__img"><form id="login-form"></form></div>';
    const logo = app.querySelector("img");
    state.school.mockReturnValue({ id: "school" });
    const render = renderRoute();
    expect(app.querySelector("#login-form")).toBeNull();
    const status = app.querySelector('[role="status"]');
    status.animate = vi.fn();
    expect(status.querySelector("h1").textContent).toBe("Preparing your workspace");
    expect(status.querySelector("p").textContent).toBe("Please wait.");
    expect(app.querySelector(".workspace-loading__brand img")).toBe(logo);
    expect(app.querySelectorAll('.workspace-loading__dots[aria-hidden="true"] span')).toHaveLength(3);
    await render;
    expect(app.textContent).toBe("Support tickets");
    expect(app.querySelector(".workspace-loading")).toBeNull();
    expect(status.animate).not.toHaveBeenCalled();
  });

  it("keeps the loading screen through dashboard rendering and fades it after initialization", async () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false });
    history.replaceState(null, "", "/app/#/dashboard");
    const app = document.getElementById("app");
    app.innerHTML = '<form id="login-form"></form>';
    state.school.mockReturnValue({ id: "school" });
    let finishView, finishInit, finishFade;
    state.dashboardView.mockImplementation(() => new Promise(resolve => { finishView = resolve; }));
    state.dashboardInit.mockImplementation(() => new Promise(resolve => { finishInit = resolve; }));
    const render = renderRoute();
    const status = app.querySelector(".workspace-loading");
    status.animate = vi.fn(() => ({ finished: new Promise(resolve => { finishFade = resolve; }) }));

    await vi.waitFor(() => expect(finishView).toBeTypeOf("function"));
    expect(status.isConnected).toBe(true);
    expect(status.animate).not.toHaveBeenCalled();
    const dashboard = document.createElement("section");
    finishView(dashboard);
    await vi.waitFor(() => expect(finishInit).toBeTypeOf("function"));
    expect(document.querySelector("main").firstElementChild).toBe(dashboard);
    expect(document.querySelector(".shell").inert).toBe(true);
    expect(status.animate).not.toHaveBeenCalled();

    finishInit();
    await render;
    expect(document.querySelector(".shell").inert).toBe(false);
    expect(status.getAttribute("aria-hidden")).toBe("true");
    expect(status.animate).toHaveBeenCalledWith([{ opacity: 1 }, { opacity: 0 }], expect.objectContaining({ duration: 240 }));
    expect(status.isConnected).toBe(true);
    finishFade();
    await vi.waitFor(() => expect(status.isConnected).toBe(false));
  });

  it("shows the sign-in recovery gate before rendering a protected view", async () => {
    const gate = { type: "registration_error", needsSignIn: true };
    state.gate.mockResolvedValue(gate);
    await renderRoute();
    expect(renderRegistrationErrorGate).toHaveBeenCalledExactlyOnceWith(gate);
    expect(state.mountShell).not.toHaveBeenCalled();
  });

  it("mounts the shell with a loading state while the view renders", async () => {
    state.school.mockReturnValue({ id: "school" });
    let finishView;
    state.supportView.mockImplementation(() => new Promise((resolve) => { finishView = resolve; }));

    const render = renderRoute();
    await vi.waitFor(() => expect(finishView).toBeTypeOf("function"));
    const loading = state.mountShell.mock.calls[0][3];
    expect(document.querySelector("main").firstElementChild).toBe(loading);
    expect(loading.classList.contains("skeleton-page")).toBe(true);

    const content = document.createElement("section");
    finishView(content);
    await render;
    expect(document.querySelector("main").firstElementChild).toBe(content);
  });

  it("keeps the school shell and retries the destination after an asset verification timeout", async () => {
    state.school.mockReturnValue({ id: "school" });
    await renderRoute();
    const main = document.querySelector(".shell main");
    const error = Object.assign(new Error("Verification timed out"), { code: "deadline-exceeded" });
    state.assetSession.mockRejectedValueOnce(error);
    history.replaceState(null, "", "/app/#/dashboard");
    state.dashboardView.mockReturnValue(document.createElement("section"));

    await renderRoute();

    expect(main.isConnected).toBe(true);
    expect(state.inlineError).toHaveBeenCalledWith(main, error, expect.objectContaining({ onRetry: renderRoute }));
    expect(state.dashboardView).not.toHaveBeenCalled();
    expect(state.fatalError).not.toHaveBeenCalled();

    await state.inlineError.mock.calls[0][2].onRetry();
    expect(state.inlineError).toHaveBeenCalledOnce();
    expect(state.fatalError).not.toHaveBeenCalled();
    expect(state.mountShell.mock.lastCall?.[2]).toBe("/dashboard");
    expect(document.querySelector(".shell main").firstElementChild).toBe(state.dashboardView.mock.results[0]?.value);
  });

  it("removes the workspace and requests sign-in when the server rejects the asset session", async () => {
    const error = Object.assign(new Error("Sign in again"), { code: "auth/requires-recent-login" });
    state.assetSession.mockRejectedValue(error);
    await renderRoute();

    expect(renderRegistrationErrorGate).toHaveBeenCalledWith({ uid: "staff", needsSignIn: true });
    expect(state.mountShell).not.toHaveBeenCalled();
    expect(state.inlineError).not.toHaveBeenCalled();
  });

  it("keeps the completed Support view when an older school lookup finishes last", async () => {
    const school = { id: "school" };
    state.school.mockReturnValueOnce(null).mockReturnValue(school);
    let finishSchool;
    state.refreshSchool.mockImplementation(() => new Promise((resolve) => { finishSchool = resolve; }));

    const olderRender = renderRoute();
    await vi.waitFor(() => expect(finishSchool).toBeTypeOf("function"));
    await renderRoute();
    expect(document.querySelector("main").textContent).toBe("Support tickets");

    finishSchool(school);
    await olderRender;
    expect(document.querySelector("main").textContent).toBe("Support tickets");
    expect(state.mountShell).toHaveBeenCalledTimes(1);
  });
});
