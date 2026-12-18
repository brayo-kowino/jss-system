import { el } from "../utils.js";

export function showWorkspaceLoading(app) {
  const logo = app.querySelector(".login-formside .seal__img");
  const status = el("div", { class: "workspace-loading", role: "status" }, [
    logo ? el("span", { class: "workspace-loading__brand", "aria-hidden": "true" }, logo) : null,
    el("p", { class: "workspace-loading__message" }, "Loading your workspace…"),
    el("div", { class: "workspace-loading__track", "aria-hidden": "true" }),
  ]);
  app.replaceChildren(status);
}
