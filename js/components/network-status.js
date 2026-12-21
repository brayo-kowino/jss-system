import { refreshSession } from "../services/auth.service.js";
import { disconnected, offlineState } from "../services/offline-store.js";
import { getOfflineDurationInfo, subscribeNetworkHealth, triggerSyncCheck } from "../services/network-health.service.js";
import { el, icon, toast } from "../utils.js";

function statusCopy(state) {
  const status = state.status === "online" && state.problem ? "pending" : state.status;
  switch (status) {
    case "offline": {
      const { readableDuration } = getOfflineDurationInfo(state.lastOnlineAt);
      return ["wifi_off", "Offline", `Offline for ${readableDuration}. ${state.trusted
        ? "Marks and attendance saved on this device will sync after you reconnect."
        : "Reconnect to save changes."}`];
    }
    case "slow":
      return ["wifi", "Slow connection", "Loading and syncing may take longer than usual."];
    case "reconnecting":
      return ["sync", "Reconnecting…", "Checking your connection."];
    case "syncing":
      return ["sync", "Syncing…", "Waiting for the server to confirm changes."];
    case "pending":
      return ["cloud_off", "Sync needs attention", state.problem ||
        (state.pending ? "Review the edits saved on this device." : "Run a sync check to try again.")];
    default:
      return ["cloud_done", "Connected", "Eeskia can reach the server."];
  }
}

export function mountNetworkStatus(signal) {
  const symbol = el("span", { class: "network-pill__icon-slot" });
  const indicator = el("span", { class: "network-pill-text", "aria-hidden": "true" });
  const toggle = el("button", {
    type: "button", class: "topbar__network-pill",
    "aria-controls": "school-network-status", "aria-expanded": "false",
  }, [symbol, indicator]);
  const heading = el("h2", { id: "school-network-status-title" }, "Connection & Sync Status");
  const status = el("strong", { role: "status" });
  const description = el("p");
  const pending = el("p");
  const lastSync = el("p");
  const action = el("button", { type: "button", class: "btn btn--outline btn--sm" });
  const panel = el("section", {
    class: "network-status-panel", id: "school-network-status", hidden: "",
    "aria-labelledby": heading.id,
  }, [heading, status, description, pending, lastSync, action]);
  const wrap = el("div", { class: "topbar__network-pill-wrap", "data-tour": "topbar-sync" }, [toggle, panel]);

  let state = { status: "online" };
  let checking = false;
  let durationTimer;

  function render() {
    const [glyph, label, detail] = statusCopy(state);
    const inProgress = glyph === "sync";
    const online = glyph === "cloud_done";
    toggle.classList.toggle("topbar__network-pill--warning", !online && !inProgress);
    toggle.setAttribute("aria-label", `Connection and Sync Status · ${label}`);
    toggle.title = label;
    symbol.replaceChildren(icon(glyph, inProgress ? "icon-spin" : ""));
    indicator.textContent = label;
    indicator.hidden = online;
    if (status.textContent !== label) status.textContent = label;
    description.textContent = detail;
    pending.hidden = !state.pending;
    pending.textContent = state.pending === 1 ? "1 pending draft" : `${state.pending} pending drafts`;
    lastSync.hidden = !state.lastSyncedAt;
    lastSync.textContent = state.lastSyncedAt ? `Last confirmed sync: ${new Date(state.lastSyncedAt).toLocaleString()}` : "";
    action.textContent = state.pending ? "Review edits" : checking || inProgress ? "Checking sync…" : "Check sync";
    action.hidden = state.status === "offline" && !state.pending;
    action.setAttribute("aria-disabled", String(checking || (inProgress && !state.pending)));
  }

  function setOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  }

  toggle.addEventListener("click", () => setOpen(panel.hidden));
  document.addEventListener("click", event => {
    if (!panel.hidden && !wrap.contains(event.target)) setOpen(false);
  }, { signal });
  wrap.addEventListener("focusout", event => {
    if (event.relatedTarget && !wrap.contains(event.relatedTarget)) setOpen(false);
  });
  wrap.addEventListener("keydown", event => {
    if (event.key !== "Escape" || panel.hidden) return;
    event.preventDefault();
    setOpen(false);
    toggle.focus();
  });
  action.addEventListener("click", async () => {
    if (action.hidden || action.getAttribute("aria-disabled") === "true") return;
    checking = true;
    render();
    try {
      const local = offlineState();
      if (local.pending) {
        const { reviewDrafts } = await import("./sync-review.js");
        if (signal.aborted) return;
        setOpen(false);
        toggle.focus();
        reviewDrafts(local.problem);
      } else if (!disconnected()) {
        if (local.suspended) await refreshSession();
        if (!disconnected()) await triggerSyncCheck();
      } else {
        toast("Reconnect to check sync.", "info");
      }
    } catch {
      if (!signal.aborted) toast("Couldn’t check sync. Try again.", "error");
    } finally {
      checking = false;
      if (!signal.aborted) render();
    }
  });

  render();
  const unsubscribe = subscribeNetworkHealth(next => {
    state = next;
    render();
    clearInterval(durationTimer);
    if (state.status === "offline") durationTimer = setInterval(render, 60_000);
  });
  signal.addEventListener("abort", () => {
    unsubscribe();
    clearInterval(durationTimer);
  }, { once: true });

  return wrap;
}
