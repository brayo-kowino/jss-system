import { el, icon } from "../utils.js";

const dialogs = [];
let initialOverflow;
let nextId = 0;

export function confirmAction({ title, message, body, label, danger = false, cancelLabel = "Cancel" }) {
  return new Promise(resolve => {
    let accepted = false;
    const cancel = () => close({ immediate: true });
    const close = openModal({
      title, body: body ?? el("p", {}, message), symbol: danger ? "warning" : "help",
      actions: [
        { label: cancelLabel, variant: "ghost" },
        { label, variant: danger ? "danger" : "primary", onClick: () => { accepted = true; } },
      ],
      onClose: () => {
        window.removeEventListener("hashchange", cancel);
        resolve(accepted);
      },
    });
    window.addEventListener("hashchange", cancel);
  });
}

// Keep the submit button inside the form for native validation, Enter and
// event.submitter. Only the fields scroll in long editors.
function pinSubmit(form, submit) {
  const fields = el("div", { class: "modal__fields" });
  fields.append(...[...form.childNodes].filter(node => node !== submit));
  form.classList.add("modal__editor");
  const footer = submit.classList.contains("modal__footer") ? submit : el("div", { class: "modal__footer" }, submit);
  form.replaceChildren(fields, footer);
}

/**
 * Opens a modal with arbitrary content. Returns a close() function.
 * Supports both:
 *   1. openModal(title, bodyNode, extraClass = "")
 *   2. openModal({ title, body, content, extraClass, maxWidth, style, actions })
 *
 * @param {string|Object} titleOrConfig
 * @param {HTMLElement} [bodyNode]
 * @param {string} [extraClass] - e.g. "modal--wide" for a wider desktop cap.
 * @returns {Function} close function to dismiss the modal
 */
export function openModal(titleOrConfig, bodyNode, extraClass = "") {
  let title = titleOrConfig;
  let body = bodyNode;
  let cls = extraClass || "";
  let customStyle = "";
  let actions = null;
  let onClose;
  let symbol;

  if (titleOrConfig && typeof titleOrConfig === "object" && !(titleOrConfig instanceof HTMLElement)) {
    title = titleOrConfig.title || "";
    body = titleOrConfig.body || titleOrConfig.content || null;
    cls = titleOrConfig.extraClass || titleOrConfig.class || "";
    if (titleOrConfig.maxWidth) {
      customStyle += `max-width:${titleOrConfig.maxWidth}; width:100%;`;
    }
    if (titleOrConfig.style) {
      customStyle += titleOrConfig.style;
    }
    actions = titleOrConfig.actions || null;
    onClose = titleOrConfig.onClose;
    symbol = titleOrConfig.symbol;
  }

  const trigger = document.activeElement;
  const previousDialog = dialogs.at(-1);
  const titleId = `dialog-title-${++nextId}`;
  const backdrop = el("div", { class: "modal-backdrop" });
  const specialized = /\b(tt-plan-modal|tt-workload-modal|modal--signature|modal--marks-import|records-dialog)\b/.test(cls);
  const modalAttrs = {
    class: `modal ${cls}${specialized ? "" : " modal--standard"}`,
    role: "dialog", "aria-modal": "true", "aria-labelledby": titleId,
  };
  if (customStyle) {
    modalAttrs.style = customStyle;
  }
  const modal = el("div", modalAttrs);

  const danger = actions?.some(action => action.variant === "danger") ||
    (body?.querySelector?.(".btn--danger") && !body.querySelector(".btn--primary"));
  const badge = symbol || (danger ? "warning" : body?.tagName === "FORM" ? "edit" : "info");
  const closeButton = el("button", {
    type: "button", class: "modal__close", "aria-label": "Close", onClick: () => close(),
  }, icon("close"));
  const header = el("div", { class: "modal__header" }, [
    specialized ? null : el("span", { class: "modal__badge" + (danger ? " modal__badge--danger" : ""), "aria-hidden": "true" }, icon(badge)),
    el("h3", { id: titleId, class: "modal__title" }, title),
    closeButton,
  ]);
  modal.append(header);

  if (body) {
    if (!specialized && body instanceof HTMLElement) {
      body.classList.add("modal__content");
      if (body.tagName === "FORM" && body.lastElementChild?.matches('button[type="submit"], .modal__footer')) {
        pinSubmit(body, body.lastElementChild);
      } else if (body.tagName === "P") {
        body.id ||= `${titleId}-description`;
        modal.setAttribute("aria-describedby", body.id);
      }
    }
    modal.append(body);
  }

  if (Array.isArray(actions) && actions.length > 0) {
    const footer = el("div", {
      class: "modal__footer",
    }, actions.map((act) => {
      const btnVariant = act.variant ? `btn--${act.variant}` : "btn--secondary";
      return el("button", {
        type: "button",
        class: `btn btn--sm ${btnVariant}`,
        onClick: (e) => {
          if (typeof act.onClick === "function") {
            const res = act.onClick(e);
            if (res && typeof res.then === "function") {
              res.then((r) => { if (r !== false) close(); });
            } else if (res !== false) {
              close();
            }
          } else {
            close();
          }
        },
      }, act.label);
    }));
    modal.append(footer);
  }

  // Keep covered dialogs out of the tab order and accessibility tree.
  if (!dialogs.length) initialOverflow = document.body.style.overflow;
  if (previousDialog) previousDialog.inert = true;
  dialogs.push(backdrop);
  document.body.style.overflow = "hidden";

  // Close on Escape key
  const handleKeydown = (e) => {
    if (e.defaultPrevented || dialogs.at(-1) !== backdrop) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      const controls = [...modal.querySelectorAll("a[href],button,input,select,textarea,summary,[tabindex],[contenteditable=true]")]
        .filter(node => node.tabIndex >= 0 && !node.matches(":disabled") && !node.closest("[hidden],[inert]") &&
          node.getClientRects().length && !["hidden", "collapse"].includes(getComputedStyle(node).visibility));
      if (controls.length && !modal.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? controls.at(-1) : controls[0]).focus();
      } else if (controls.length && document.activeElement === (e.shiftKey ? controls[0] : controls.at(-1))) {
        e.preventDefault();
        (e.shiftKey ? controls.at(-1) : controls[0]).focus();
      }
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", handleKeydown);
  }

  backdrop.append(modal);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop && dialogs.at(-1) === backdrop) close();
  });
  document.body.append(backdrop);
  const initialControls = [
    ...modal.querySelectorAll("[autofocus]"),
    ...(body?.tagName === "FORM" ? body.querySelectorAll("input:not([type='hidden']), select, textarea") : []),
    modal.querySelector(".modal__footer .btn--ghost"),
    closeButton,
  ];
  for (const control of initialControls) {
    if (!control || control.matches(":disabled") || control.closest("[hidden],[inert]")) continue;
    control.focus({ preventScroll: true });
    if (document.activeElement === control) break;
  }

  let isClosing = false;
  function close(options = {}) {
    if (isClosing) return;
    isClosing = true;

    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", handleKeydown);
    }

    const wasTop = dialogs.at(-1) === backdrop;
    dialogs.splice(dialogs.indexOf(backdrop), 1);
    backdrop.inert = true;
    const top = dialogs.at(-1);
    if (!top) document.body.style.overflow = initialOverflow;
    if (wasTop) {
      if (top) top.inert = false;
      if (trigger?.isConnected && !trigger.closest("[inert]") && (!top || top.contains(trigger))) {
        trigger.focus({ preventScroll: true });
      }
      if (top && !top.contains(document.activeElement)) top.querySelector(".modal__close").focus({ preventScroll: true });
    }

    const isTest = typeof process !== "undefined" && process.env?.NODE_ENV === "test";
    const prefersReducedMotion = typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

    if (isTest || prefersReducedMotion || options.immediate) {
      backdrop.remove();
      onClose?.();
      return;
    }

    backdrop.classList.add("modal-backdrop--closing");
    modal.classList.add("modal--closing");
    onClose?.();

    setTimeout(() => {
      backdrop.remove();
    }, 180);
  }

  return close;
}
