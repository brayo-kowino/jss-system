import { describe, it, expect, beforeEach, vi } from "vitest";
import { openModal, confirmAction } from "../../js/components/modal.js";
import { el } from "../../js/utils.js";

describe("Modal Component (js/components/modal.js)", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("opens modal with standard positional arguments (title, bodyNode, extraClass)", () => {
    const bodyNode = el("div", { class: "custom-body" }, "Hello Modal");
    const close = openModal("Test Modal Title", bodyNode, "modal--custom");

    const modal = document.querySelector(".modal");
    expect(modal).not.toBeNull();
    expect(modal.classList.contains("modal--custom")).toBe(true);

    const titleEl = modal.querySelector(".modal__header h3");
    expect(titleEl.textContent).toBe("Test Modal Title");

    const contentEl = modal.querySelector(".custom-body");
    expect(contentEl).not.toBeNull();
    expect(contentEl.textContent).toBe("Hello Modal");

    close();
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });

  it("opens modal with config object ({ title, body, maxWidth })", () => {
    const bodyNode = el("div", { id: "receipt-content" }, "Receipt Card");
    const close = openModal({
      title: "Payment Receipt: Brian Omondi",
      body: bodyNode,
      maxWidth: "480px",
    });

    const modal = document.querySelector(".modal");
    expect(modal).not.toBeNull();
    expect(modal.style.maxWidth).toBe("480px");

    const titleEl = modal.querySelector(".modal__header h3");
    expect(titleEl.textContent).toBe("Payment Receipt: Brian Omondi");
    // Must NOT be "[object Object]"
    expect(titleEl.textContent).not.toContain("[object Object]");

    const bodyEl = modal.querySelector("#receipt-content");
    expect(bodyEl).not.toBeNull();
    expect(bodyEl.textContent).toBe("Receipt Card");

    close();
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });

  it("supports config object with content alias and action buttons ({ title, content, actions })", async () => {
    const contentNode = el("div", { id: "workload-content" }, "Workload Table");
    const exportSpy = vi.fn();

    const close = openModal({
      title: "Faculty Workload & Lesson Distribution",
      content: contentNode,
      actions: [
        {
          label: "Export Excel (.xlsx)",
          variant: "ghost",
          onClick: exportSpy,
        },
        {
          label: "Close",
          variant: "secondary",
        },
      ],
    });

    const modal = document.querySelector(".modal");
    expect(modal).not.toBeNull();

    const titleEl = modal.querySelector(".modal__header h3");
    expect(titleEl.textContent).toBe("Faculty Workload & Lesson Distribution");

    const contentEl = modal.querySelector("#workload-content");
    expect(contentEl).not.toBeNull();

    const footer = modal.querySelector(".modal__footer");
    expect(footer).not.toBeNull();

    const buttons = footer.querySelectorAll("button");
    expect(buttons.length).toBe(2);
    expect(buttons[0].textContent).toBe("Export Excel (.xlsx)");

    buttons[0].click();
    expect(exportSpy).toHaveBeenCalledTimes(1);

    // Modal was closed by the action button
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });

  it("keeps a pinned submit button attached to the form and restores focus", () => {
    const trigger = el("button");
    document.body.append(trigger);
    trigger.focus();
    const submit = el("button", { type: "submit" }, "Save");
    const form = el("form", {}, [el("input"), submit]);
    form.append("\n");
    const close = openModal("Edit", form);
    expect(document.activeElement).toBe(form.querySelector("input"));
    expect(form.querySelector(".modal__footer button")).toBe(submit);
    expect(submit.form).toBe(form);
    expect(form.querySelector(".modal__fields input")).toBeTruthy();
    close();
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps keyboard focus inside the top dialog", () => {
    const outside = el("button", {}, "Outside");
    document.body.append(outside);
    const form = el("form", {}, [el("input"), el("button", { type: "submit" }, "Save")]);
    const close = openModal("Edit", form);
    const controls = [...document.querySelectorAll(".modal button, .modal input")];
    controls.forEach(control => { control.getClientRects = () => [{}]; });
    outside.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(controls[0]);
    controls.at(-1).focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(controls[0]);
    close();
  });

  it("dismisses only the top confirmation and requires an explicit yes", async () => {
    const close = openModal("Parent", el("div"));
    const ask = () => confirmAction({ title: "Delete?", message: "Test", danger: true, label: "Delete" });
    const canceled = ask();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(await canceled).toBe(false);
    expect(document.querySelectorAll(".modal")).toHaveLength(1);
    expect(document.body.style.overflow).toBe("hidden");
    const accepted = ask();
    document.querySelector(".modal__footer .btn--danger").click();
    expect(await accepted).toBe(true);
    close();
  });

  it("makes a covered dialog inert and restores focus when the top dialog closes", () => {
    const opener = el("button", {}, "Continue");
    const closeParent = openModal("Parent", el("div", {}, opener));
    const parent = document.querySelector(".modal-backdrop");
    opener.focus();
    const closeChild = openModal("Child", el("p", {}, "Review this first."));
    const child = document.querySelector(".modal-backdrop:last-child .modal");
    expect(parent.inert).toBe(true);
    expect(child.getAttribute("aria-describedby")).toBe(child.querySelector("p").id);
    expect(document.activeElement).toBe(child.querySelector(".modal__close"));
    closeChild();
    expect(parent.inert).toBe(false);
    expect(document.activeElement).toBe(opener);
    closeParent();
  });

  it("closes modal when clicking the close (X) button", () => {
    const body = el("p", {}, "Dismiss me");
    openModal("Dismissable Modal", body);

    const closeBtn = document.querySelector(".modal__close");
    expect(closeBtn).not.toBeNull();

    closeBtn.click();
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });

  it("closes modal when clicking the backdrop", () => {
    const body = el("p", {}, "Backdrop test");
    openModal("Backdrop Modal", body);

    const backdrop = document.querySelector(".modal-backdrop");
    expect(backdrop).not.toBeNull();

    backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });

  it("closes modal when pressing the Escape key", () => {
    const body = el("p", {}, "Escape key test");
    openModal("Escape Modal", body);

    expect(document.querySelector(".modal-backdrop")).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });

  it("locks document.body scroll while open and restores it upon closing", () => {
    document.body.style.overflow = "auto";
    const body = el("p", {}, "Scroll lock test");
    const close = openModal("Scroll Modal", body);

    expect(document.body.style.overflow).toBe("hidden");
    close();
    expect(document.body.style.overflow).toBe("auto");
  });
});
