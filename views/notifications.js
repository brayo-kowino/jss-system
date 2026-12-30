import { canReadGuardians } from "../js/services/school-permissions.js";
import {
  CATEGORIES,
  CHANNELS,
  categoryMeta,
  listNotifications,
  createNotification,
  setNotificationStatus,
  deleteNotification,
  resolveRecipients,
  buildTemplate,
  markNotificationsAsSeen,
} from "../js/services/notification.service.js";
import {
  listNewsletters,
  createNewsletter,
  updateNewsletter,
  setNewsletterStatus,
  deleteNewsletter,
  uploadNewsletterImage,
} from "../js/services/newsletter.service.js";
import {
  NEWSLETTER_LAYOUTS, NEWSLETTER_PAPERS, NEWSLETTER_PHOTO_POSITIONS,
  newsletterLayout, newsletterMessage, newsletterPaper, newsletterPhotoPosition,
} from "../js/services/newsletter-format.js";
import { getSchoolSettings } from "../js/services/settings.service.js";
import { listClasses } from "../js/services/academic.service.js";
import { listStudents } from "../js/services/student.service.js";
import { listParents } from "../js/services/parent.service.js";
import { calculateBalances } from "../js/services/fee.service.js";
import { downloadElementAsPdf, prewarmPdfLibs } from "../js/services/pdf.util.js";
import { openModal } from "../js/components/modal.js";
import { buildNewsletterDocument, printNewsletterDocument } from "../js/components/newsletter-document.js";
import { el, icon, toast, formatDate, busyButton, spinner } from "../js/utils.js";

const CAN_MANAGE = ["admin", "principal", "deputy_principal", "academic_master", "class_teacher", "bursar", "registrar"];

let activeTab = "notifications";
let notifications = [];
let newsletters = [];
let settings = null;
let classes = [];
let students = [];
let parents = [];

/**
 * Contextual help tooltip using dark-slate bubble styling.
 */
function infoTooltip(title, text, align = "center") {
  const alignClass = align === "right" ? " tooltip-bubble--right" : (align === "left" ? " tooltip-bubble--left" : "");
  return el("span", {
    class: "tooltip-wrap tooltip-wrap--inline",
    tabindex: "0",
    role: "button",
    "aria-label": title,
  }, [
    el("span", { class: "tooltip-trigger-icon material-symbols-rounded" }, "help"),
    el("span", { class: `tooltip-bubble tooltip-bubble--wide${alignClass}`, role: "tooltip" }, [
      el("span", { class: "tooltip-bubble__title" }, [
        icon("info"),
        title,
      ]),
      el("span", { class: "tooltip-bubble__text" }, text),
    ]),
  ]);
}

export { buildNotificationsMascotSvg } from "../js/components/mascot.js";

export async function render({ profile }) {
  [notifications, newsletters, settings, classes, students, parents] = await Promise.all([
    listNotifications(),
    listNewsletters(),
    getSchoolSettings(),
    listClasses(),
    listStudents(),
    canReadGuardians(profile.role) ? listParents() : [],
  ]);

  markNotificationsAsSeen(profile.uid);

  const wrap = el("div", { class: "notifications-view-wrap" });

  // Segmented Tabs
  const tabNav = el("div", { class: "page-tabs no-print", style: "margin-bottom:var(--sp-4);" });
  const panelMount = el("div", { id: "notifications-panel-mount" });

  function renderTabs() {
    tabNav.innerHTML = "";
    const tabs = [
      { id: "notifications", label: `Broadcasts (${notifications.length})`, iconName: "notifications" },
      { id: "newsletters", label: `Newsletters (${newsletters.length})`, iconName: "newspaper" },
    ];
    tabs.forEach((tab) => {
      const btn = el(
        "button",
        {
          type: "button",
          class: `profile-tab ${activeTab === tab.id ? "profile-tab--active" : ""}`,
          onClick: () => {
            if (activeTab === tab.id) return;
            activeTab = tab.id;
            renderTabs();
            renderPanel(panelMount, profile);
          },
        },
        [icon(tab.iconName, "text-xs"), tab.label]
      );
      tabNav.append(btn);
    });
  }

  renderTabs();
  wrap.append(tabNav);
  wrap.append(panelMount);

  renderPanel(panelMount, profile);

  return wrap;
}

export function init() {
  prewarmPdfLibs();
}

function renderPanel(panel, profile) {
  panel.innerHTML = "";
  if (activeTab === "notifications") renderNotificationsTab(panel, profile);
  else renderNewslettersTab(panel, profile);
}

async function refresh(profile) {
  [notifications, newsletters] = await Promise.all([listNotifications(), listNewsletters()]);
  const panel = document.querySelector("#notifications-panel-mount");
  if (panel) renderPanel(panel, profile);
}

// =========================================================================
// Notifications tab
// =========================================================================

function renderNotificationsTab(panel, profile) {
  const canManage = CAN_MANAGE.includes(profile.role);

  const hasProvider = settings.notificationProviders?.gmail?.configured || settings.notificationProviders?.africasTalking?.configured;

  if (!hasProvider) {
    panel.append(
      el("div", { class: "notice-banner", style: "margin-bottom:var(--sp-4);" }, [
        el("span", { class: "material-symbols-rounded" }, "info"),
        el(
          "span",
          {},
          "No SMS or email provider connected yet. Configure Africa's Talking or Gmail in Settings -> Notifications."
        ),
      ])
    );
  }

  // 1. KPI Metrics Grid
  panel.append(renderNotificationKpis(profile));

  // 2. Clean Quick Templates Toolbar
  if (canManage) {
    const templateBar = el("div", { class: "card", style: "padding:var(--sp-3) var(--sp-4); margin-bottom:var(--sp-4);" }, [
      el("div", { style: "display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;" }, [
        el("div", { style: "display:flex; align-items:center; gap:8px; flex-wrap:wrap;" }, [
          el("span", { style: "font-weight:700; font-size:var(--fs-xs); text-transform:uppercase; letter-spacing:0.04em; color:var(--color-ink-soft); margin-right:4px;" }, "Quick Templates:"),
          ...[
            { category: "fees", label: "Fee Reminder", icon: "payments" },
            { category: "results", label: "Results Published", icon: "grading" },
            { category: "term_closing", label: "Term Closing", icon: "event_busy" },
            { category: "term_opening", label: "Term Opening", icon: "event_available" },
          ].map((t) => {
            const chip = el("button", { type: "button", class: "template-chip" }, [
              el("span", { class: "material-symbols-rounded" }, t.icon),
              t.label,
            ]);
            chip.addEventListener("click", () => openComposeModal(profile, { category: t.category }));
            return chip;
          }),
        ]),
        el("button", {
          type: "button",
          class: "btn btn--primary btn--sm",
          onClick: () => openComposeModal(profile, { category: "general" }),
        }, [icon("campaign"), "Custom Broadcast"]),
      ]),
    ]);
    panel.append(templateBar);
  }

  // 3. Table Card
  const tableCard = el("div", { class: "card", style: "padding:0; overflow:hidden;" });
  const tableHeader = el("div", {
    style: "display:flex; justify-content:space-between; align-items:center; padding:var(--sp-3) var(--sp-4); border-bottom:1px solid var(--color-line);",
  }, [
    el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
      icon("history", "text-primary"),
      el("h3", { style: "margin:0; font-size:var(--fs-sm); font-weight:700; color:var(--color-primary-900);" }, "Broadcast History"),
      el("span", { class: "badge badge--neutral", style: "font-size:11px;" }, `${notifications.length} Sent`),
    ]),
  ]);
  tableCard.append(tableHeader);

  const tableWrap = el("div", { class: "table-wrap table-wrap--responsive" });
  tableCard.append(tableWrap);
  renderNotificationsTable(tableWrap, profile, canManage);
  panel.append(tableCard);
}

function renderNotificationKpis(profile) {
  const total = notifications.length;
  const delivered = notifications.filter((n) => n.status === "delivered").length;
  const queued = notifications.filter((n) => n.status === "queued").length;
  const contactable = parents.filter((p) => p.phone || p.email).length;

  const kpis = [
    { label: "Total Sent", value: total, icon: "send", color: "primary" },
    { label: "Delivered", value: delivered, icon: "mark_email_read", color: "primary" },
    { label: "Queued", value: queued, icon: "schedule", color: "accent" },
    ...(canReadGuardians(profile.role) ? [{ label: "Reachable Parents", value: `${contactable}/${parents.length}`, icon: "contacts", color: "primary" }] : []),
  ];

  const grid = el("div", { class: "md3-kpi-grid module-metrics", style: "margin-bottom:var(--sp-4);" });
  for (const k of kpis) {
    const chip = el("div", { class: `md3-kpi-chip md3-kpi-chip--${k.color}` }, [
      el("div", { class: "md3-kpi-chip__icon" }, [icon(k.icon)]),
      el("div", { class: "md3-kpi-chip__data" }, [
        el("div", { class: "md3-kpi-chip__label" }, k.label),
        el("div", { class: "md3-kpi-chip__value numeric" }, String(k.value)),
      ]),
    ]);
    grid.append(chip);
  }
  return grid;
}

function audienceLabel(n) {
  if (!n.audience || n.audience.type === "all") return "All Parents";
  if (n.audience.type === "grade") return n.audience.grade || "Grade";
  return n.audience.label || `${n.recipientCount} selected`;
}

function renderNotificationsTable(container, profile, canManage) {
  container.innerHTML = "";
  if (!notifications.length) {
    container.append(
      el("div", { class: "empty-state" }, [
        el("span", { class: "material-symbols-rounded empty-state__icon" }, "notifications"),
        el("h3", {}, "No broadcasts sent yet"),
        el("p", {}, canManage ? "Use a quick template above or compose a custom announcement." : "No announcements have been broadcast to parents yet."),
      ])
    );
    return;
  }

  const table = el("table", { class: "reports-table" }, [
    el("thead", {}, el("tr", {}, [
      el("th", { style: "min-width:220px;" }, "Title"),
      el("th", { style: "width:140px;" }, "Category"),
      el("th", { style: "width:130px;" }, "Audience"),
      el("th", { class: "numeric", style: "width:100px;" }, "Recipients"),
      el("th", { style: "width:110px;" }, "Channel"),
      el("th", { style: "width:130px;" }, "Sent"),
      el("th", { style: "width:110px;" }, "Status"),
      canManage ? el("th", { class: "col-right", style: "width:90px;" }, "Actions") : "",
    ])),
  ]);
  const tbody = el("tbody", {});

  for (const n of notifications) {
    const meta = categoryMeta(n.category);
    const row = [
      el("td", { "data-label": "Title" }, [
        el("div", { style: "font-weight:600; color:var(--color-primary-900); font-size:var(--fs-sm);" }, n.title),
        el("div", { class: "text-xs text-muted" }, n.body ? `${n.body.slice(0, 60)}${n.body.length > 60 ? "…" : ""}` : ""),
      ]),
      el("td", { "data-label": "Category" }, [
        el("span", { class: "badge badge--muted" }, [
          el("span", { class: "material-symbols-rounded", style: "font-size:14px; vertical-align:-2px;" }, meta.icon),
          ` ${meta.label}`,
        ]),
      ]),
      el("td", { "data-label": "Audience" }, audienceLabel(n)),
      el("td", { class: "numeric", "data-label": "Recipients" }, String(n.recipientCount ?? 0)),
      el("td", { "data-label": "Channel" }, el("span", { class: "badge badge--neutral", style: "font-size:11px;" }, (CHANNELS.find((c) => c.value === n.channel)?.label) || n.channel || "N/A")),
      el("td", { "data-label": "Sent" }, n.createdAt ? formatDate(n.createdAt) : "—"),
      el("td", { "data-label": "Status" }, el("span", { class: `badge badge--${n.status === "delivered" ? "success" : "gold"}` }, n.status === "delivered" ? "Delivered" : "Queued")),
    ];

    if (canManage) {
      const actionsCell = el("td", { class: "col-right", "data-label": "Actions" }, [
        el("div", { style: "display:inline-flex; gap:6px; justify-content:flex-end;" }, [
          el(
            "button",
            {
              class: "btn btn--ghost btn--sm",
              title: n.status === "delivered" ? "Mark as queued" : "Mark as delivered",
              onClick: (ev) => toggleStatus(profile, n, ev.currentTarget),
            },
            [el("span", { class: "material-symbols-rounded", style: "font-size:18px;" }, n.status === "delivered" ? "undo" : "mark_email_read")]
          ),
          el(
            "button",
            { class: "btn btn--ghost btn--sm", title: "Delete", style: "padding:6px; color:var(--color-red); border-color:transparent;", onClick: () => confirmDeleteNotification(profile, n) },
            [el("span", { class: "material-symbols-rounded", style: "font-size:18px;" }, "delete")]
          ),
        ]),
      ]);
      row.push(actionsCell);
    }

    tbody.append(el("tr", {}, row));
  }
  table.append(tbody);
  container.append(table);
}

async function toggleStatus(profile, n, button) {
  const next = n.status === "delivered" ? "queued" : "delivered";
  const restore = busyButton(button);
  try {
    await setNotificationStatus(profile.uid, n.id, next);
    toast(`Marked as ${next}.`, "success");
    await refresh(profile);
  } catch (err) {
    toast(err.message || "Could not update status.", "error");
    restore();
  }
}

function confirmDeleteNotification(profile, n) {
  const body = el("div", {});
  body.append(
    el("p", {}, `Delete "${n.title}"? This only removes it from the history - nothing further will be affected.`),
    el("div", { style: "display:flex; gap:8px; margin-top:16px;" }, [
      el("button", {
        class: "btn btn--danger",
        onClick: async (ev) => {
          const restore = busyButton(ev.currentTarget, "Deleting…");
          try {
            await deleteNotification(profile.uid, n.id);
            toast("Notification deleted.", "success");
            close();
            await refresh(profile);
          } catch (err) {
            toast(err.message || "Could not delete.", "error");
            restore();
          }
        },
      }, "Delete"),
      el("button", { class: "btn btn--ghost", onClick: () => close() }, [icon("close"), "Cancel"]),
    ])
  );
  const close = openModal("Delete Notification", body);
}

// ---------------------------------------------------------- compose modal --

async function computeFeeBalanceAudience(verify = false) {
  if (verify) students = await listStudents(true);
  const active = students.filter(s => s.status === "active" && s.grade);
  const { currentAcademicYear: year, currentTerm: term } = settings;
  if (!year || !term) throw new Error("Set the current year and term before sending fee reminders.");
  const balances = await calculateBalances(active, year, term);
  if (active.some(s => !balances.has(s.id) || (balances.get(s.id).grade && balances.get(s.id).grade !== s.grade))) {
    throw new Error("Fee summaries are incomplete. Ask the bursar to refresh them before sending.");
  }
  return active.filter(s => balances.get(s.id).balance > 0).map(s => s.id).sort();
}

async function openComposeModal(profile, opts = {}) {
  const category = opts.category || "general";
  const isFees = category === "fees";

  let presetStudentIds = null;
  if (isFees) {
    toast("Working out who has a fee balance…", "info", 2000);
    try {
      presetStudentIds = await computeFeeBalanceAudience();
    } catch (error) {
      toast(error.message || "Could not confirm fee balances.", "error");
      return;
    }
  }

  const ctx = {
    term: settings.currentTerm,
    academicYear: settings.currentAcademicYear,
    closingDate: settings.closingDate ? formatDate(settings.closingDate) : "",
    openingDate: settings.openingDate ? formatDate(settings.openingDate) : "",
    grade: opts.grade || (classes[0]?.grade ?? ""),
  };
  const tpl = buildTemplate(category, ctx);

  const body = el("form", {});

  const categorySelect = el(
    "select",
    { id: "n-category" },
    CATEGORIES.map((c) => el("option", { value: c.value, ...(c.value === category ? { selected: "true" } : {}) }, c.label))
  );
  const titleInput = el("input", { id: "n-title", value: tpl.title, placeholder: "e.g. Term 2 Closing Notice" });
  const bodyTextarea = el("textarea", { id: "n-body", rows: "6" }, tpl.body);
  const channelSelect = el(
    "select",
    { id: "n-channel" },
    CHANNELS.map((c) => el("option", { value: c.value }, c.label))
  );

  const initialAudienceType = category === "fees" ? "individual" : category === "results" ? "grade" : "all";
  const audienceOptions = [
    { value: "all", label: "All Parents" },
    { value: "grade", label: "Specific Grade" },
  ];
  if (isFees) audienceOptions.push({ value: "individual", label: `Students with a fee balance (${presetStudentIds.length})` });

  const audienceSelect = el(
    "select",
    { id: "n-audience" },
    audienceOptions.map((o) => el("option", { value: o.value, ...(o.value === initialAudienceType ? { selected: "true" } : {}) }, o.label))
  );
  const gradeSelect = el(
    "select",
    { id: "n-grade" },
    classes.map((c) => el("option", { value: c.grade, ...(c.grade === ctx.grade ? { selected: "true" } : {}) }, c.grade))
  );
  const gradeField = el("div", { class: "field" }, [el("label", {}, "Grade"), gradeSelect]);
  gradeField.style.display = initialAudienceType === "grade" ? "" : "none";

  const recipientPreview = el("p", { class: "text-muted", style: "margin:4px 0 16px;" });

  function currentAudience() {
    const type = audienceSelect.value;
    if (type === "grade") return { type: "grade", grade: gradeSelect.value };
    if (type === "individual") return { type: "individual", studentIds: presetStudentIds || [] };
    return { type: "all" };
  }

  function refreshPreview() {
    gradeField.style.display = audienceSelect.value === "grade" ? "" : "none";
    const recipients = resolveRecipients(currentAudience(), { students, parents });
    recipientPreview.textContent = !canReadGuardians(profile.role) ? "The delivery service will match the selected audience." : `${recipients.length} parent(s) will receive this.`;
  }

  audienceSelect.addEventListener("change", refreshPreview);
  gradeSelect.addEventListener("change", refreshPreview);

  body.append(
    el("div", { class: "field" }, [el("label", {}, "Category"), categorySelect]),
    el("div", { class: "field" }, [el("label", {}, "Title"), titleInput]),
    el("div", { class: "field" }, [el("label", {}, "Message"), bodyTextarea]),
    el("div", { class: "field" }, [el("label", {}, "Audience"), audienceSelect]),
    gradeField,
    recipientPreview,
    el("div", { class: "field" }, [el("label", {}, "Intended channel"), channelSelect]),
    el("button", { type: "submit", class: "btn btn--primary btn--block" }, [icon("send"), "Send Notification"])
  );

  refreshPreview();
  const close = openModal(categoryMeta(category).label, body);

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const restore = busyButton(e.submitter, "Saving…");
    const title = titleInput.value.trim();
    const text = bodyTextarea.value.trim();
    if (!title || !text) {
      toast("Title and message are required.", "error");
      restore();
      return;
    }
    const audience = currentAudience();
    if (isFees && audience.type === "individual") {
      try {
        const verified = await computeFeeBalanceAudience(true);
        if (JSON.stringify(verified) !== JSON.stringify(presetStudentIds)) {
          presetStudentIds = verified;
          audienceSelect.querySelector('option[value="individual"]').textContent =
            `Students with a fee balance (${verified.length})`;
          refreshPreview();
          toast("Balances changed. Review the updated audience before sending.", "info");
          restore();
          return;
        }
      } catch (error) {
        toast(error.message || "Could not verify the recipients.", "error");
        restore();
        return;
      }
    }
    const recipients = resolveRecipients(audience, { students, parents });
    if (canReadGuardians(profile.role) && !recipients.length) {
      toast("No parents match this audience yet.", "error");
      restore();
      return;
    }
    try {
      await createNotification(profile.uid, {
        title,
        body: text,
        category: categorySelect.value,
        channel: channelSelect.value,
        audience: {
          ...audience,
          label: audience.type === "all" ? "All Parents" : audience.type === "grade" ? audience.grade : `${recipients.length} selected parent(s)`,
        },
        recipients,
      });
      toast("Notification recorded and queued.", "success");
      close();
      await refresh(profile);
    } catch (err) {
      toast(err.message || "Could not save notification.", "error");
      restore();
    }
  });
}

// =========================================================================
// Newsletters tab
// =========================================================================

function renderNewslettersTab(panel, profile) {
  const canManage = CAN_MANAGE.includes(profile.role);

  const header = el("div", {
    style: "display:flex; justify-content:space-between; align-items:center; margin-bottom:var(--sp-4); flex-wrap:wrap; gap:8px;",
  }, [
    el("div", { style: "display:flex; align-items:center; gap:8px;" }, [
      icon("newspaper", "text-primary"),
      el("h3", { style: "margin:0; font-size:var(--fs-sm); font-weight:700; color:var(--color-primary-900);" }, "School Newsletters"),
      el("span", { class: "badge badge--neutral", style: "font-size:11px;" }, `${newsletters.filter((issue) => issue.status === "published").length} Published`),
    ]),
    canManage
      ? el("button", { class: "btn btn--primary btn--sm", onClick: () => openNewsletterForm(profile) }, [icon("add"), "New Newsletter"])
      : "",
  ]);
  panel.append(header);

  if (!newsletters.length) {
    panel.append(
      el("div", { class: "card empty-state" }, [
        el("span", { class: "material-symbols-rounded empty-state__icon" }, "newspaper"),
        el("h3", {}, "No newsletters yet"),
        el("p", {}, canManage ? "Click '+ New Newsletter' to draft your first one." : "Nothing has been published yet."),
      ])
    );
    return;
  }

  for (const nl of newsletters) {
    const card = el("div", { class: "newsletter-card" }, [
      el("div", { style: "display:flex; gap:12px; flex:1; min-width:220px; align-items:center;" }, [
        nl.heroImageUrl ? el("img", { class: "newsletter-card__thumb", src: nl.heroImageUrl, alt: "" }) : "",
        el("div", {}, [
          el("div", { class: "newsletter-card__title" }, nl.title),
          el("div", { class: "newsletter-card__meta" }, [
            nl.issue ? `${nl.issue} · ` : "",
            NEWSLETTER_LAYOUTS[newsletterLayout(nl.layout)].label,
            nl.publishedAt ? ` · ${formatDate(nl.publishedAt)}` : "",
          ]),
        ]),
      ]),
      el("div", { style: "display:flex; align-items:center; gap:6px;" }, [
        el("span", { class: `badge badge--${nl.status === "published" ? "success" : "muted"}` }, nl.status === "published" ? "Published" : "Draft"),
        el("button", { class: "btn btn--tonal btn--sm", onClick: () => openNewsletterViewer(panel, profile, nl) }, [icon("visibility"), "View"]),
        canManage
          ? el("button", { class: "btn btn--ghost btn--sm", title: "More actions", style: "padding:6px;", onClick: () => openNewsletterActionsMenu(profile, nl) }, [
              el("span", { class: "material-symbols-rounded", style: "font-size:18px;" }, "more_vert"),
            ])
          : "",
      ]),
    ]);
    panel.append(card);
  }
}

function openNewsletterViewer(panel, profile, nl) {
  panel.innerHTML = "";
  const document = buildNewsletterDocument(nl, settings);

  const bar = el("div", { class: "newsletter-viewer-bar no-print" }, [
    el("button", { class: "btn btn--ghost btn--sm", onClick: () => renderPanel(panel, profile) }, [icon("arrow_back"), "Back to list"]),
    el("div", { style: "display:flex; gap:8px;" }, [
      el("button", { class: "btn btn--ghost btn--sm", onClick: () => printNewsletterDocument(document) }, [icon("print"), "Print"]),
      el("button", { class: "btn btn--primary btn--sm", onClick: (e) => handleDownload(e.currentTarget, document, nl.title) }, [icon("download"), "Download PDF"]),
    ]),
  ]);
  panel.append(bar, document);
}

async function handleDownload(button, document, title) {
  const restore = busyButton(button, "Preparing…");
  try {
    await downloadElementAsPdf(document, `${(title || "Newsletter").trim()}.pdf`, { scale: 2 });
  } catch {
    toast("Could not generate PDF - check your connection and try again.", "error");
  } finally {
    restore();
  }
}

function actionMenuItem({ icon: iconName, label, desc, danger = false, onClick }) {
  return el(
    "button",
    { class: `action-menu__item${danger ? " action-menu__item--danger" : ""}`, onClick },
    [
      el("span", { class: "material-symbols-rounded" }, iconName),
      el("div", { class: "action-menu__item-text" }, [
        el("div", { class: "action-menu__item-label" }, label),
        desc ? el("div", { class: "action-menu__item-desc" }, desc) : "",
      ]),
    ]
  );
}

function openNewsletterActionsMenu(profile, nl) {
  const menu = el("div", { class: "action-menu" }, [
    actionMenuItem({
      icon: "edit",
      label: "Edit",
      desc: "Update the layout, issue details or stories.",
      onClick: () => {
        close();
        openNewsletterForm(profile, nl);
      },
    }),
    actionMenuItem({
      icon: nl.status === "published" ? "unpublish" : "publish",
      label: nl.status === "published" ? "Unpublish" : "Publish",
      desc: nl.status === "published" ? "Move back to draft." : "Make this visible as published.",
      onClick: async () => {
        close();
        try {
          await setNewsletterStatus(profile.uid, nl.id, nl.status === "published" ? "draft" : "published");
          toast(nl.status === "published" ? "Moved back to draft." : "Newsletter published.", "success");
          await refresh(profile);
        } catch (err) {
          toast(err.message || "Could not update newsletter.", "error");
        }
      },
    }),
    el("div", { class: "action-menu__divider" }),
    actionMenuItem({
      icon: "delete",
      label: "Delete newsletter",
      desc: "This can't be undone.",
      danger: true,
      onClick: () => {
        close();
        confirmDeleteNewsletter(profile, nl);
      },
    }),
  ]);
  const close = openModal(nl.title, menu);
}

function confirmDeleteNewsletter(profile, nl) {
  const body = el("div", {});
  body.append(
    el("p", {}, `Delete "${nl.title}"? This can't be undone.`),
    el("div", { style: "display:flex; gap:8px; margin-top:16px;" }, [
      el("button", {
        class: "btn btn--danger",
        onClick: async (ev) => {
          const restore = busyButton(ev.currentTarget, "Deleting…");
          try {
            await deleteNewsletter(profile.uid, nl.id);
            toast("Newsletter deleted.", "success");
            close();
            await refresh(profile);
          } catch (err) {
            toast(err.message || "Could not delete.", "error");
            restore();
          }
        },
      }, "Delete"),
      el("button", { class: "btn btn--ghost", onClick: () => close() }, [icon("close"), "Cancel"]),
    ])
  );
  const close = openModal("Delete Newsletter", body);
}

function openNewsletterForm(profile, existing = null) {
  const isEdit = Boolean(existing);
  const makePhoto = (url = "") => ({ url, file: null, localUrl: "" });
  const hero = makePhoto(existing?.heroImageUrl);
  const sections = (existing?.sections || []).map((section) => ({
    title: section.title || "", body: section.body || "",
    photoPosition: newsletterPhotoPosition(section.photoPosition), photo: makePhoto(section.imageUrl),
  }));
  const objectUrls = new Set();
  const photoUrl = (photo) => photo.localUrl || photo.url;
  function releasePhoto(photo) {
    if (!photo.localUrl) return;
    URL.revokeObjectURL(photo.localUrl);
    objectUrls.delete(photo.localUrl);
    photo.localUrl = "";
  }

  function field(label, control) {
    return el("div", { class: "field" }, [el("label", { for: control.id }, label), control]);
  }

  function select(id, options, value) {
    const control = el("select", { id }, Object.entries(options).map(([key, label]) => el("option", { value: key }, label)));
    control.value = value;
    return control;
  }

  function photoField(id, label, photo, placement = null) {
    const input = el("input", { id, type: "file", accept: "image/*" });
    const thumb = el("div", {});
    const remove = el("button", {
      type: "button", class: "btn btn--ghost btn--sm", "aria-label": "Remove " + label.toLowerCase(),
      onClick: () => {
        releasePhoto(photo);
        photo.url = "";
        photo.file = null;
        input.value = "";
        renderPhoto();
        input.focus();
      },
    }, "Remove photo");
    const renderPhoto = () => {
      const url = photoUrl(photo);
      thumb.replaceChildren();
      if (url) thumb.append(el("img", { class: "newsletter-form__thumb", src: url, alt: "" }), remove);
      if (placement) placement.hidden = !url;
    };
    input.addEventListener("change", () => {
      const file = input.files[0];
      if (!file) return;
      releasePhoto(photo);
      photo.file = file;
      photo.localUrl = URL.createObjectURL(file);
      objectUrls.add(photo.localUrl);
      renderPhoto();
    });
    renderPhoto();
    return el("div", {}, [field(label, input), thumb, placement]);
  }

  const title = el("input", { id: "nl-title", required: "", value: existing?.title || "", placeholder: "e.g. Mid-Term Highlights" });
  const issue = el("input", { id: "nl-issue", value: existing?.issue || "", placeholder: "e.g. Term 2 2026" });
  const message = el("textarea", { id: "nl-message", rows: "5" }, existing ? newsletterMessage(existing) : "");
  const paper = select("nl-paper", NEWSLETTER_PAPERS, newsletterPaper(existing?.paper));
  const layouts = el("fieldset", { class: "newsletter-layout-options" }, [
    el("legend", {}, "Layout"),
    el("div", { class: "newsletter-layout-grid" }, Object.entries(NEWSLETTER_LAYOUTS).map(([value, option]) =>
      el("label", { class: "newsletter-layout-option" }, [
        el("input", { type: "radio", name: "newsletter-layout", value, checked: value === newsletterLayout(existing?.layout) ? "" : null }),
        el("span", { class: "newsletter-layout-card" }, [
          el("span", { class: "newsletter-layout-sample newsletter-layout-sample--" + value, "aria-hidden": "true" }, [
            el("i"), el("i"), el("i"), el("i"),
          ]),
          el("strong", {}, option.label), el("small", {}, option.description),
        ]),
      ]))),
  ]);
  const stories = el("div", {});
  const add = el("button", {
    type: "button", class: "btn btn--tonal btn--sm",
    onClick: () => {
      sections.push({ title: "", body: "", photoPosition: "left", photo: makePhoto() });
      renderSections();
      stories.lastElementChild.querySelector("input").focus();
    },
  }, [icon("add"), "Add story"]);

  function renderSections() {
    stories.replaceChildren(...sections.map((section, index) => {
      const name = "Story " + (index + 1);
      const heading = el("input", {
        id: "nl-story-title-" + index, value: section.title,
        onInput: (event) => { section.title = event.target.value; },
      });
      const copy = el("textarea", {
        id: "nl-story-copy-" + index, rows: "4", onInput: (event) => { section.body = event.target.value; },
      }, section.body);
      const position = select("nl-story-photo-position-" + index, NEWSLETTER_PHOTO_POSITIONS, section.photoPosition);
      position.addEventListener("change", () => { section.photoPosition = position.value; });
      function move(delta) {
        const next = index + delta;
        [sections[index], sections[next]] = [sections[next], sections[index]];
        renderSections();
        stories.children[next].querySelector("input").focus();
      }
      const action = (symbol, label, run, disabled = false) => el("button", {
        type: "button", class: "btn btn--ghost btn--sm", title: label, "aria-label": label,
        disabled: disabled ? "" : null, onClick: run,
      }, icon(symbol));
      return el("section", { class: "newsletter-form__section" }, [
        el("div", { class: "newsletter-section-bar" }, [
          el("strong", {}, name),
          el("div", { class: "newsletter-section-actions" }, [
            action("arrow_upward", "Move " + name + " up", () => move(-1), index === 0),
            action("arrow_downward", "Move " + name + " down", () => move(1), index === sections.length - 1),
            action("close", "Remove " + name, () => {
              releasePhoto(section.photo);
              sections.splice(index, 1);
              renderSections();
              (stories.children[index]?.querySelector("input") || add).focus();
            }),
          ]),
        ]),
        field("Heading", heading),
        field("Story text", copy),
        photoField("nl-story-photo-" + index, "Story photo", section.photo, field("Photo placement", position)),
      ]);
    }));
  }
  renderSections();

  const content = el("fieldset", { class: "newsletter-editor-fields" }, [
    field("Title", title), field("Issue / edition (optional)", issue), layouts, field("Paper size", paper),
    photoField("nl-hero-photo", "Cover photo (optional)", hero),
    field("Principal's message", message), stories, add,
  ]);

  function readDraft() {
    const principalMessage = message.value.trim();
    return {
      title: title.value.trim(), issue: issue.value.trim(), body: principalMessage, principalMessage,
      layout: layouts.querySelector(":checked").value, paper: paper.value, heroImageUrl: photoUrl(hero),
      sections: sections.map((section) => ({
        title: section.title.trim(), body: section.body.trim(),
        imageUrl: photoUrl(section.photo), photoPosition: section.photoPosition,
      })).filter((section) => section.title || section.body || section.imageUrl),
      publishedAt: existing?.publishedAt,
    };
  }

  const preview = el("button", {
    type: "button", class: "btn btn--tonal",
    onClick: () => openModal({
      title: "Newsletter preview", body: el("div", {}, buildNewsletterDocument(readDraft(), settings)), maxWidth: "880px",
    }),
  }, [icon("visibility"), "Preview"]);
  const submit = el("button", { type: "submit", class: "btn btn--primary" }, [
    icon("save"), isEdit ? "Save changes" : "Save as draft",
  ]);
  const form = el("form", {}, [
    content, el("div", { class: "modal__footer" }, [preview, submit]),
  ]);
  const close = openModal({
    title: isEdit ? "Edit newsletter" : "New newsletter", body: form, symbol: "article", maxWidth: "730px",
    onClose: () => objectUrls.forEach((url) => URL.revokeObjectURL(url)),
  });

  async function uploadPhoto(photo) {
    if (!photo.file) return;
    photo.url = await uploadNewsletterImage(photo.file);
    photo.file = null;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const { title, principalMessage, sections: stories } = readDraft();
    if (!title || (!principalMessage && !stories.length)) {
      toast("Enter a title and add a principal's message or a story.", "error");
      return;
    }
    const restore = busyButton(submit, "Saving…");
    content.disabled = preview.disabled = true;
    try {
      await uploadPhoto(hero);
      for (const { photo } of sections) await uploadPhoto(photo);
      const { publishedAt, ...payload } = readDraft();
      payload.heroImageUrl = hero.url;
      payload.sections = sections.map(({ title, body, photo, photoPosition }) => ({
        title: title.trim(), body: body.trim(), imageUrl: photo.url, photoPosition,
      })).filter((story) => story.title || story.body || story.imageUrl);
      if (isEdit) {
        await updateNewsletter(profile.uid, existing.id, payload);
      } else {
        await createNewsletter(profile.uid, payload);
      }
      toast(isEdit ? "Newsletter updated." : "Newsletter saved as draft.", "success");
      close();
      await refresh(profile);
    } catch (error) {
      toast(error.message || "Could not save newsletter.", "error");
    } finally {
      restore();
      content.disabled = preview.disabled = false;
    }
  });
}
