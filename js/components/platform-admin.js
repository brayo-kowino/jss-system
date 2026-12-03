import { el } from "../utils.js";

export function platformIntro(description, actions = []) {
  return el("div", { class: "platform-admin__intro" }, [
    el("p", {}, description),
    actions.length ? el("div", { class: "platform-admin__actions" }, actions) : null,
  ]);
}
