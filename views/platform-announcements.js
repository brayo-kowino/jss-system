// Platform-level status announcements - super_admin only.
// Compose a banner every signed-in staff member sees, at every school,
// regardless of subscription state - scheduled maintenance, a degraded
// SMS/email provider, a survey, anything the platform operator needs to
// say to everyone at once. Rendered by js/components/announcement-banner.js
// (mounted in shell.js above every page's content); this view is just the
// compose/manage side. See js/services/platform-announcement.service.js
// for the data model and firestore.rules for why this collection isn't
// scoped by schoolId like everything else in this app.
import {
  listAllAnnouncements,
  createAnnouncement,
  updateAnnouncement,
  setAnnouncementActive,
  deleteAnnouncement,
  severityMeta,
  isCurrentlyLive,
  SEVERITIES,
} from "../js/services/platform-announcement.service.js";
   import { openRecordModal, recordEmpty, recordField } from "../js/components/records-workspace.js";
import { el, icon, toast, busyButton, toDate } from "../js/utils.js";
import { auth } from "../js/firebase-config.js";

const FILTERS = [["all", "All"], ["live", "Live"], ["past", "Past"]];
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const fullDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export async function render({ profile }) {
  let announcements = await listAllAnnouncements();
  let selectedId = announcements[0]?.id;
  let filter = "all";

  const search = el("input", { type: "search", placeholder: "Search announcements", "aria-label": "Search announcements" });
  const filterButtons = FILTERS.map(([value, label]) => el("button", { type: "button", onClick: () => {
    filter = value;
    update();
  } }, label));
  const count = el("p", { class: "broadcast-inbox__count", role: "status" });
  const list = el("div", { class: "broadcast-inbox__list" });
  const inbox = el("section", { class: "platform-admin__surface broadcast-inbox", "aria-labelledby": "broadcast-list-heading" }, [
    el("div", { class: "broadcast-inbox__header" }, [
      el("div", { class: "broadcast-inbox__heading" }, [el("h3", { id: "broadcast-list-heading" }, "Broadcasts"), count]),
      el("div", { class: "broadcast-inbox__search" }, [icon("search", { "aria-hidden": "true" }), search]),
      el("div", { class: "broadcast-inbox__filters", role: "group", "aria-label": "Filter announcements by status" }, filterButtons),
    ]),
    list,
  ]);
  const back = el("button", { type: "button", class: "btn btn--ghost broadcast-detail__back", onClick: () => {
    delete workspace.dataset.detailOpen;
    list.querySelector('[aria-pressed="true"]')?.focus();
  } }, [icon("arrow_back", { "aria-hidden": "true" }), "Back to broadcasts"]);
  const reader = el("div", {});
  const detail = el("section", { id: "broadcast-detail", class: "platform-admin__surface broadcast-detail", "aria-label": "Selected announcement" }, [back, reader]);
  const workspace = el("div", { class: "broadcast-workspace" }, [inbox, detail]);
  const compose = el("button", { type: "button", class: "btn broadcast-hero__compose", "aria-haspopup": "dialog", onClick: () => openComposeModal(profile, null, refresh) }, [
    icon("add", { "aria-hidden": "true" }), "New announcement",
  ]);
  const page = el("div", { class: "platform-admin broadcast-center" }, [
    el("header", { class: "broadcast-hero" }, [
      el("div", {}, [el("h2", {}, "School announcements"), el("p", {}, "Publish updates and service notices to school staff.")]),
      compose,
    ]),
    workspace,
  ]);

  function update({ focusSelection = false } = {}) {
    filterButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(FILTERS[index][0] === filter)));
    const query = search.value.trim().toLowerCase();
    const visible = announcements.filter(announcement => {
      const live = isCurrentlyLive(announcement);
      return (filter === "all" || live === (filter === "live"))
        && `${announcement.title || ""} ${announcement.message || ""}`.toLowerCase().includes(query);
    });
    const selected = visible.find(announcement => announcement.id === selectedId) || visible[0];
    selectedId = selected?.id;
    workspace.classList.toggle("broadcast-workspace--empty", announcements.length === 0);
    count.textContent = String(visible.length);
    const items = visible.map(announcement => announcementItem(announcement, announcement.id === selectedId, () => {
      selectedId = announcement.id;
      workspace.dataset.detailOpen = "true";
      update({ focusSelection: true });
    }));
    list.replaceChildren(items.length ? el("ul", {}, items) : recordEmpty("campaign", announcements.length ? "No matching broadcasts" : "No broadcasts yet",
      announcements.length ? "Try another filter or search." : "Create an announcement to reach school staff."));
    reader.replaceChildren(selected ? announcementDetail(profile, selected, refresh) : recordEmpty("description", "No broadcast selected", "Select a broadcast to read the full message."));
    if (!selected) delete workspace.dataset.detailOpen;
    if (focusSelection && selected) {
      if (back.getClientRects().length) back.focus();
      else list.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  }

  async function refresh(id, isNew = false) {
    try {
      announcements = await listAllAnnouncements();
    } catch {
      toast("Your changes were saved. Refresh the page to reload the broadcasts.", "warning");
      return;
    }
    selectedId = id;
    if (isNew) {
      filter = "all";
      search.value = "";
      workspace.dataset.detailOpen = "true";
    }
    update({ focusSelection: true });
    if (!selectedId) (announcements.length ? search : compose).focus();
  }

  search.addEventListener("input", () => update());
  update();
  return page;
}

function statusLabel(announcement) {
  if (isCurrentlyLive(announcement)) return "Live";
  return announcement.active && announcement.expiresAt ? "Expired" : "Ended";
}

function broadcastStatus(announcement) {
  const label = statusLabel(announcement);
  return el("span", { class: `broadcast-status${label === "Live" ? " broadcast-status--live" : ""}` }, label);
}

function broadcastDate(timestamp, formatter = fullDate) {
  const date = toDate(timestamp);
  return date ? el("time", { datetime: date.toISOString() }, formatter.format(date)) : null;
}

function announcementItem(announcement, selected, onSelect) {
  const meta = severityMeta(announcement.severity);
  return el("li", {}, el("button", {
    type: "button", class: "broadcast-item", "aria-label": `${announcement.title}, ${statusLabel(announcement)}`,
    "aria-pressed": String(selected), "aria-controls": "broadcast-detail", onClick: onSelect,
  }, [
    el("span", { class: `broadcast-mark broadcast-mark--${meta.value}`, "aria-hidden": "true" }, icon(meta.icon)),
    el("span", { class: "broadcast-item__main" }, [
      el("span", { class: "broadcast-item__meta" }, [broadcastStatus(announcement), broadcastDate(announcement.createdAt, shortDate)]),
      el("strong", { class: "broadcast-item__title" }, announcement.title),
      el("span", { class: "broadcast-item__excerpt" }, announcement.message),
    ]),
  ]));
}

function announcementDetail(profile, announcement, refresh) {
  const meta = severityMeta(announcement.severity);
  const expiry = broadcastDate(announcement.expiresAt);
  const edit = el("button", { type: "button", class: "btn btn--sm btn--outline", "aria-haspopup": "dialog",
    onClick: () => openComposeModal(profile, announcement, refresh) }, [icon("edit", { "aria-hidden": "true" }), "Edit"]);
  const toggle = el("button", { type: "button", class: "btn btn--sm btn--ghost", onClick: async (event) => {
    const active = !announcement.active;
    const restore = busyButton(event.currentTarget, active ? "Resuming…" : "Ending…");
    try {
      await setAnnouncementActive(profile.uid, announcement.id, active);
      const expiredOnResume = active && !isCurrentlyLive({ ...announcement, active });
      toast(expiredOnResume ? "Update the expiry to make this announcement visible." : active ? "Announcement resumed." : "Announcement ended.",
        expiredOnResume ? "warning" : "success");
      await refresh(announcement.id);
    } catch (err) {
      toast(err.message || "Couldn't update that announcement.", "error");
    } finally {
      restore();
    }
  } }, [icon(announcement.active ? "pause_circle" : "play_circle", { "aria-hidden": "true" }), announcement.active ? "End" : "Resume"]);
  const menuTrigger = el("summary", { class: "btn btn--sm btn--ghost", "aria-label": "More announcement actions" },
    icon("more_horiz", { "aria-hidden": "true" }));
  const more = el("details", { class: "broadcast-detail__more", onKeydown: event => {
    if (event.key === "Escape" && more.open) {
      more.open = false;
      menuTrigger.focus();
    }
  } }, [menuTrigger, el("div", { class: "broadcast-detail__menu" }, el("button", { type: "button", class: "btn btn--ghost btn--sm",
    onClick: () => {
      more.open = false;
      menuTrigger.focus();
      confirmDelete(profile, announcement, refresh);
    } }, [icon("delete", { "aria-hidden": "true" }), "Delete announcement"]))]);

  return el("article", { class: "broadcast-reader" }, [
    el("header", { class: "broadcast-reader__header" }, [
      el("div", { class: "broadcast-reader__labels" }, [
        broadcastStatus(announcement),
        el("span", { class: `broadcast-severity broadcast-mark--${meta.value}` }, [icon(meta.icon, { "aria-hidden": "true" }), meta.label]),
      ]),
      el("div", { class: "broadcast-reader__actions" }, [edit, toggle, more]),
      el("h3", {}, announcement.title),
      el("div", { class: "broadcast-reader__metadata" }, [
        el("span", {}, ["Posted ", broadcastDate(announcement.createdAt) || "—"]),
        expiry ? el("span", {}, [statusLabel(announcement) === "Expired" ? "Expired " : "Auto-hide ", expiry]) : null,
      ]),
    ]),
    el("div", { class: "broadcast-reader__body" }, el("p", {}, announcement.message)),
  ]);
}

function confirmDelete(profile, announcement, refresh) {
  const cancel = el("button", { type: "button", class: "btn btn--outline", onClick: () => close() }, "Cancel");
  const body = el("div", { class: "broadcast-delete" }, [
    el("p", {}, ["Permanently delete ", el("strong", {}, announcement.title), "?"]),
    el("div", { class: "broadcast-compose__footer" }, [cancel, el("button", { type: "button", class: "btn btn--danger", onClick: async (event) => {
      const restore = busyButton(event.currentTarget, "Deleting…");
      try {
        await deleteAnnouncement(profile.uid, announcement.id);
        toast("Announcement deleted.", "success");
        close();
        await refresh();
      } catch (err) {
        toast(err.message || "Couldn't delete that announcement.", "error");
        restore();
      }
    } }, "Delete announcement")]),
  ]);
  const close = openRecordModal("Delete announcement", body, cancel);
}

function openComposeModal(profile, existing, refresh) {
  const body = el("form", { class: "broadcast-compose" });

  const severitySelect = el(
    "select",
    { id: "a-severity", "aria-describedby": "a-severity-hint" },
    SEVERITIES.map((s) => el("option", { value: s.value, ...(existing?.severity === s.value ? { selected: "true" } : {}) }, s.label))
  );
  const severityHint = el("p", { id: "a-severity-hint", class: "broadcast-compose__hint" });
  function refreshHint() {
    severityHint.textContent = severityMeta(severitySelect.value).description;
  }
  severitySelect.addEventListener("change", refreshHint);

  const titleInput = el("input", {
    id: "a-title",
    required: "",
    value: existing?.title || "",
    placeholder: "Give your announcement a title",
  });
  const messageTextarea = el(
    "textarea",
    {
      id: "a-message",
      required: "",
      rows: "6",
      placeholder: "Write your message to school staff…",
    },
    existing?.message || ""
  );
  const expiresInput = el("input", {
    id: "a-expires",
    type: "datetime-local",
    value: existing?.expiresAt ? toDatetimeLocalValue(existing.expiresAt) : "",
  });

  const emailCheckbox = el("input", {
    type: "checkbox",
    id: "a-email-broadcast",
    "aria-controls": "a-email-style-wrap",
  });

  const emailStyleSelect = el("select", { id: "a-email-style" }, [
    el("option", { value: "letter" }, "Letter"),
    el("option", { value: "status_report" }, "Service status report"),
  ]);
  const emailOptions = el("div", { id: "a-email-style-wrap", hidden: "" }, recordField("Email format", emailStyleSelect));
  emailCheckbox.addEventListener("change", () => { emailOptions.hidden = !emailCheckbox.checked; });
  const severityField = recordField("Severity", severitySelect);
  severityField.append(severityHint);
  const cancel = el("button", { type: "button", class: "btn btn--outline", onClick: () => close() }, "Cancel");

  body.append(
    recordField("Title", titleInput),
    recordField("Message", messageTextarea),
    el("div", { class: "broadcast-compose__options" }, [
      severityField, recordField("Auto-hide at (optional)", expiresInput),
    ]),
    el("div", { class: "broadcast-compose__delivery" }, [
      el("label", { for: emailCheckbox.id }, [emailCheckbox, "Also email school administrators"]),
      emailOptions,
    ]),
    el("div", { class: "broadcast-compose__footer" }, [cancel, el("button", { type: "submit", class: "btn btn--primary" }, [
      icon(existing ? "save" : "campaign", { "aria-hidden": "true" }), existing ? "Save changes" : "Post announcement",
    ])]),
  );
  refreshHint();

  const close = openRecordModal(existing ? "Edit announcement" : "New announcement", body, titleInput);

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, existing ? "Saving…" : "Posting…");
    const payload = {
      title: titleInput.value.trim(),
      message: messageTextarea.value.trim(),
      severity: severitySelect.value,
      expiresAt: expiresInput.value || null,
    };
    const emailStyle = emailCheckbox.checked ? emailStyleSelect.value : null;
    let id = existing?.id;
    try {
      if (existing) {
        await updateAnnouncement(profile.uid, existing.id, payload);
      } else {
        id = await createAnnouncement(profile.uid, payload);
      }
      toast(existing ? "Announcement updated." : "Announcement posted.", "success");
      if (emailStyle) {
        try {
          const idToken = await auth.currentUser?.getIdToken();
          const res = await fetch("/.netlify/functions/broadcast-service-announcement", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(idToken ? { "Authorization": `Bearer ${idToken}` } : {})
            },
            body: JSON.stringify({
              serviceName: "Eeskia Platform Operations",
              emailStyle,
              headline: payload.title,
              message: payload.message,
              summary: payload.message,
            }),
          });
          const data = await res.json().catch(() => null);
          if (res.ok && data?.broadcastCount > 0) {
            toast(`Email sent to ${data.broadcastCount} school administrator${data.broadcastCount === 1 ? "" : "s"}.`, "success");
          } else if (!res.ok || data?.error) {
            toast(data?.error || "The announcement was saved, but the email could not be sent.", "warning");
          }
        } catch {
          toast("The announcement was saved, but the email could not be sent.", "warning");
        }
      }
      close();
      await refresh(id, !existing);
    } catch (err) {
      toast(err.message || "Couldn't save that announcement.", "error");
      restore();
    }
  });
}

function toDatetimeLocalValue(timestamp) {
  const d = toDate(timestamp);
  if (!d) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
