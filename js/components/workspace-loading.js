import { el } from "../utils.js";

export function showWorkspaceLoading(app) {
  const logo = app.querySelector(".login-formside .seal__img");
  const status = el("div", { class: "workspace-loading", role: "status" }, [
    logo ? el("span", { class: "workspace-loading__brand", "aria-hidden": "true" }, logo) : null,
    el("div", { class: "workspace-loading__copy" }, [
      el("h1", { class: "workspace-loading__message" }, "Preparing your workspace"),
      el("p", { class: "workspace-loading__detail" }, "Please wait."),
    ]),
    el("div", { class: "workspace-loading__dots", "aria-hidden": "true" }, [el("span"), el("span"), el("span")]),
  ]);
  app.replaceChildren(status);
}
