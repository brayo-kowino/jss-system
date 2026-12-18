import { browserSessionPersistence, setPersistence } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { auth } from "../firebase-config.js";
import { login, requestPasswordReset } from "../services/auth.service.js";
import { SCHOOL_HOME } from "../services/portal-location.js";
import { busyButton, el, icon, toast } from "../utils.js";

export function mountAdminLogin(app, onSignIn) {
  if (app.querySelector(".admin-login")) return;
  const email = el("input", { id: "admin-email", type: "email", name: "email", autocomplete: "username", required: "" });
  const password = el("input", { id: "admin-password", type: "password", name: "password", autocomplete: "current-password", required: "" });
  const toggle = el("button", { type: "button", class: "field__toggle", "aria-label": "Show password" }, icon("visibility"));
  const submit = el("button", { type: "submit", class: "btn btn--primary" }, "Sign in");
  const reset = el("button", { type: "button", class: "admin-login__reset" }, "Forgot password?");
  const message = el("p", { class: "field-error", role: "alert" });
  const form = el("form", {}, [
    el("div", { class: "field" }, [el("label", { for: email.id }, "Email address"), email]),
    el("div", { class: "field" }, [el("label", { for: password.id }, "Password"),
      el("div", { class: "field--password" }, [password, toggle])]),
    message, submit, reset,
  ]);

  toggle.addEventListener("click", () => {
    const show = password.type === "password";
    password.type = show ? "text" : "password";
    toggle.setAttribute("aria-label", show ? "Hide password" : "Show password");
    toggle.replaceChildren(icon(show ? "visibility_off" : "visibility"));
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;
    message.textContent = "";
    const restore = busyButton(submit, "Signing in…");
    try {
      await setPersistence(auth, browserSessionPersistence);
      await login(email.value.trim(), password.value);
      if (form.isConnected) await onSignIn();
    } catch (error) {
      message.textContent = error?.code === "auth/too-many-requests" ? "Too many attempts. Try again later."
        : navigator.onLine ? "Couldn’t sign in. Check your email and password and try again." : "Reconnect to sign in.";
    } finally {
      restore();
    }
  });
  reset.addEventListener("click", async () => {
    if (!email.reportValidity()) return;
    message.textContent = "";
    const restore = busyButton(reset, "Sending…");
    try {
      await requestPasswordReset(email.value.trim());
      toast("If the account exists, you’ll receive a password reset email.", "info");
    } catch {
      message.textContent = "Couldn’t request a password reset. Try again later.";
    } finally {
      restore();
    }
  });

  app.replaceChildren(el("main", { class: "admin-entry admin-login" }, el("section", { class: "admin-login__card" }, [
    el("header", { class: "admin-login__header" }, [
      el("img", { src: "/assets/logo.png", alt: "", width: 42, height: 42 }),
      el("h1", {}, "Eeskia Admin"),
      el("p", {}, "Sign in with your platform administrator account."),
    ]),
    form,
    el("a", { class: "admin-login__return", href: SCHOOL_HOME }, [icon("arrow_back"), "School sign-in"]),
  ])));
}
