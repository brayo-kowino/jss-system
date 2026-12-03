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
import { openModal } from "../js/components/modal.js";
import { platformIntro } from "../js/components/platform-admin.js";
import { recordEmpty } from "../js/components/records-workspace.js";
import { el, icon, toast, formatDateTime, busyButton, toDate } from "../js/utils.js";
import { auth } from "../js/firebase-config.js";

export async function render({ profile }) {
  const announcements = await listAllAnnouncements();
  const wrap = el("div", { class: "platform-admin" }, platformIntro("Send maintenance and service updates to school staff.", [
    el("button", { type: "button", class: "btn btn--primary", onClick: () => openComposeModal(profile) }, [icon("campaign"), "New announcement"]),
  ]));
  const history = el("section", { class: "platform-admin__surface", "aria-labelledby": "platform-broadcast-heading" },
    el("div", { class: "platform-admin__section-head" }, el("h2", { id: "platform-broadcast-heading" }, "Broadcast history")));
  wrap.append(history);

  if (!announcements.length) {
    history.append(recordEmpty("campaign", "No announcements yet", "Create an announcement when you have an update for schools."));
    return wrap;
  }

  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive platform-admin__table" });
  const table = el("table", {}, [
    el("thead", {}, el("tr", {}, [
      el("th", {}, "Announcement"), el("th", {}, "Severity"), el("th", {}, "Status"), el("th", {}, "Posted"), el("th", {}, ""),
    ])),
  ]);
  const tbody = el("tbody");
  for (const a of announcements) {
    const live = isCurrentlyLive(a);
    const meta = severityMeta(a.severity);
    tbody.append(
      el("tr", {}, [
        el("td", { "data-label": "Announcement" }, el("div", { class: "platform-admin__announcement" }, [
          el("strong", {}, a.title),
          el("div", { class: "text-sm text-muted" }, a.message),
        ])),
        el("td", { "data-label": "Severity" }, el("span", { class: `badge badge--${severityBadgeTone(a.severity)}` }, meta.label)),
        el("td", { "data-label": "Status" }, statusCell(a, live)),
        el("td", { "data-label": "Posted" }, a.createdAt ? formatDateTime(a.createdAt) : "N/A"),
        el("td", { class: "row-actions", "data-label": "Actions" }, el("div", { class: "platform-admin__actions platform-admin__row-actions" }, [
          el("button", { class: "btn btn--sm btn--ghost", onClick: () => openComposeModal(profile, a) }, [icon("edit"), "Edit"]),
          el("button", {
            class: "btn btn--sm btn--ghost",
            onClick: (e) => toggleActive(profile, a, e.currentTarget),
          }, [icon(a.active ? "pause_circle" : "play_circle"), a.active ? "End" : "Resume"]),
          el("button", {
            class: "btn btn--sm btn--danger",
            onClick: (e) => confirmDelete(profile, a, e.currentTarget),
          }, [icon("delete"), "Delete"]),
        ])),
      ])
    );
  }
  table.append(tbody);
  tableWrap.append(table);
  history.append(tableWrap);

  return wrap;
}

function severityBadgeTone(severity) {
  if (severity === "critical") return "danger";
  if (severity === "warning") return "warning";
  return "muted";
}

function statusCell(a, live) {
  if (live) {
    const expiry = a.expiresAt ? el("div", { class: "text-xs text-muted" }, `Expires ${formatDateTime(a.expiresAt)}`) : null;
    return el("div", {}, [el("span", { class: "badge badge--success" }, "Live"), expiry]);
  }
  if (a.active && a.expiresAt) return el("span", { class: "badge badge--muted" }, "Expired");
  return el("span", { class: "badge badge--muted" }, "Ended");
}

async function toggleActive(profile, a, button) {
  const restore = busyButton(button, a.active ? "Ending…" : "Resuming…");
  try {
    await setAnnouncementActive(profile.uid, a.id, !a.active);
    toast(a.active ? "Announcement ended - it will no longer show for anyone." : "Announcement resumed.", "success");
    const { renderRoute } = await import("../js/router.js");
    renderRoute();
  } catch (err) {
    toast(err.message || "Couldn't update that announcement.", "error");
    restore();
  }
}

async function confirmDelete(profile, a, button) {
  if (!confirm(`Delete "${a.title}" permanently? This can't be undone - if you just want to stop showing it, use End instead.`)) return;
  const restore = busyButton(button, "Deleting…");
  try {
    await deleteAnnouncement(profile.uid, a.id);
    toast("Announcement deleted.", "success");
    const { renderRoute } = await import("../js/router.js");
    renderRoute();
  } catch (err) {
    toast(err.message || "Couldn't delete that announcement.", "error");
    restore();
  }
}

function openComposeModal(profile, existing = null) {
  const body = el("form", {});

  const severitySelect = el(
    "select",
    { id: "a-severity" },
    SEVERITIES.map((s) => el("option", { value: s.value, ...(existing?.severity === s.value ? { selected: "true" } : {}) }, s.label))
  );
  const severityHint = el("p", { class: "text-sm text-muted", style: "margin: 4px 0 0;" });
  function refreshHint() {
    severityHint.textContent = severityMeta(severitySelect.value).description;
  }
  severitySelect.addEventListener("change", refreshHint);

  const titleInput = el("input", {
    id: "a-title",
    value: existing?.title || "",
    placeholder: "e.g. End of Term Congratulations & Happy Holidays",
  });
  const messageTextarea = el(
    "textarea",
    {
      id: "a-message",
      rows: "6",
      placeholder: "Compose your announcement or letter to school administrators and staff...",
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
    style: "width:18px; height:18px; cursor:pointer;",
    onChange: (e) => {
      const optWrap = document.getElementById("a-email-style-wrap");
      if (optWrap) optWrap.style.display = e.target.checked ? "block" : "none";
    },
  });

  const emailStyleSelect = el("select", {
    id: "a-email-style",
    style: "font-size:12px; padding:6px 10px; border-radius:6px; width:100%;",
  }, [
    el("option", { value: "letter", selected: "true" }, "Clean Executive Letter (Editorial typography, no tables or pills)"),
    el("option", { value: "status_report" }, "System Service Report (Includes status pill & server table)"),
  ]);

  body.append(
    el("div", { class: "field" }, [el("label", {}, "Severity"), severitySelect, severityHint]),
    el("div", { class: "field" }, [el("label", {}, "Title"), titleInput]),
    el("div", { class: "field" }, [el("label", {}, "Message"), messageTextarea]),
    el("div", { class: "field" }, [
      el("label", {}, "Auto-hide at (optional)"),
      expiresInput,
      el("p", { class: "text-sm text-muted", style: "margin: 4px 0 0;" }, "Leave blank to keep it up until you End it yourself."),
    ]),
    el("div", {
      class: "field",
      style: "margin: 12px 0 20px; padding: 14px; background: var(--color-surface-soft); border-radius: var(--radius-md); border: 1px solid var(--color-line); display:flex; flex-direction:column; gap:10px;",
    }, [
      el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
        emailCheckbox,
        el("label", { for: "a-email-broadcast", style: "margin:0; cursor:pointer; font-weight:600; font-size:var(--fs-sm); color:var(--color-ink);" }, [
          icon("mail", "text-xs", "style: vertical-align:middle; margin-right:4px; color:var(--color-primary-700);"),
          "Also email notification to all School Administrators",
        ]),
      ]),
      el("div", { id: "a-email-style-wrap", style: "display:none; padding-left:26px;" }, [
        el("label", { style: "display:block; font-size:12px; color:var(--color-ink-muted); margin-bottom:4px;" }, "Email Presentation Format:"),
        emailStyleSelect,
      ]),
    ]),
    el("button", { type: "submit", class: "btn btn--primary btn--block" }, [
      icon(existing ? "save" : "campaign"),
      existing ? "Save Changes" : "Post Announcement",
    ])
  );
  refreshHint();

  const close = openModal(existing ? "Edit Announcement" : "New Announcement", body);

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Saving…");
    const payload = {
      title: titleInput.value.trim(),
      message: messageTextarea.value.trim(),
      severity: severitySelect.value,
      expiresAt: expiresInput.value || null,
    };
    try {
      if (existing) {
        await updateAnnouncement(profile.uid, existing.id, payload);
        toast("Announcement updated.", "success");
      } else {
        await createAnnouncement(profile.uid, payload);
        toast("Announcement posted - it'll show up for staff on their next page load.", "success");
      }

      if (document.getElementById("a-email-broadcast")?.checked) {
        const style = document.getElementById("a-email-style")?.value || "letter";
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
              emailStyle: style,
              headline: payload.title,
              message: payload.message,
              summary: payload.message,
            }),
          });
          if (res.ok) {
            const data = await res.json();
            if (data.broadcastCount > 0) {
              toast(`Email letter dispatched to ${data.broadcastCount} school administrator(s).`, "success");
            } else if (data.error) {
              toast(`Email notice: ${data.error}`, "warning");
            }
          }
        } catch (mailErr) {
          console.warn("Email broadcast error:", mailErr);
        }
      }
      close();
      const { renderRoute } = await import("../js/router.js");
      renderRoute();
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
