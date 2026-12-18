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

export function dismissWorkspaceLoading(status) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !status.animate) {
    status.remove();
    return;
  }

  status.setAttribute("aria-hidden", "true");
  const fade = status.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 240,
    easing: "cubic-bezier(0.2, 0, 0, 1)",
    fill: "forwards",
  });
  const remove = () => status.remove();
  void fade.finished.then(remove, remove);
}
