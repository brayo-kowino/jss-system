import {
  listClasses,
  addClass,
  addStreamToClass,
  renameStream,
  removeStreamFromClass,
  deleteClass,
  seedDefaultsIfEmpty,
} from "../js/services/academic.service.js";
import { listStudents } from "../js/services/student.service.js";
import { getSchoolSettings } from "../js/services/settings.service.js";
import { CURRICULUM_MODES, CURRICULUM_STAGES, curriculumModeFor, stageForGrade } from "../js/services/curriculum.js";
import { internalLink } from "../js/services/deep-link.service.js";
import { openModal } from "../js/components/modal.js";
import { el, icon, toast, busyButton } from "../js/utils.js";

let classes = [];
let students = [];
let searchQuery = "";
let settings = null;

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

export { buildAcademicsMascotSvg } from "../js/components/mascot.js";

/**
 * Determine curriculum cohort badge for Kenya CBC framework.
 */
function getCbcLevel(grade) {
  const stage = stageForGrade(grade);
  if (/^grade\s*(10|11|12)$/i.test(grade)) return { name: "Senior School", badge: "badge--warning" };
  return { name: CURRICULUM_STAGES[stage].label, badge: stage === "junior" ? "badge--primary" : "badge--neutral" };
}

// ------------------------------------------------------------------ Render --

export async function render({ profile }) {
  await seedDefaultsIfEmpty();
  [classes, students, settings] = await Promise.all([
    listClasses(),
    listStudents().catch(() => []),
    getSchoolSettings(),
  ]);

  const wrap = el("div", { class: "academics-view-wrap" });

  const searchInput = el("input", {
    type: "search",
    class: "academics-search-input",
    placeholder: "Search grades or streams…",
    "aria-label": "Search grades or streams",
    value: searchQuery,
  });

  const toolbar = el("div", { class: "academics-toolbar" }, [
    el("div", { class: "academics-search-wrap" }, [
      icon("search"),
      searchInput,
    ]),
    el("button", {
      type: "button",
      class: "btn btn--primary btn--sm",
      id: "new-grade-btn",
      onClick: () => openGradeForm(profile),
    }, [icon("add"), "Add Grade"]),
  ]);
  wrap.append(toolbar);

  // Grid mount point
  const gridWrap = el("div", { id: "academics-grid-wrap" });
  wrap.append(gridWrap);
  renderGrid(gridWrap, profile);

  searchInput.addEventListener("input", (e) => {
    searchQuery = e.target.value.trim().toLowerCase();
    renderGrid(gridWrap, profile);
  });

  return wrap;
}

// ------------------------------------------------------------------ Grid --

function renderGrid(container, profile) {
  container.innerHTML = "";

  if (!classes.length) {
    container.append(
      el("div", { class: "empty-state", style: "padding:var(--sp-6);" }, [
        icon("school", "text-muted", "style: font-size:48px;"),
        el("h3", { style: "margin:8px 0 4px; color:var(--color-primary-900);" }, "No grades configured yet"),
        el("p", { class: "text-muted text-sm", style: "max-width:380px; margin:0 auto var(--sp-4);" }, "Set up your school's grades and streams to enroll students, generate class attendance registers, and record assessment marks."),
        el("button", {
          type: "button",
          class: "btn btn--primary btn--sm",
          onClick: () => openGradeForm(profile),
        }, [icon("add"), "Add First Grade"]),
      ])
    );
    return;
  }

  const filtered = classes.filter((c) => {
    if (!searchQuery) return true;
    const gMatch = (c.grade || "").toLowerCase().includes(searchQuery);
    const sMatch = (c.streams || []).some((s) => s.toLowerCase().includes(searchQuery));
    return gMatch || sMatch;
  });

  if (!filtered.length) {
    container.append(
      el("div", { class: "empty-state", style: "padding:var(--sp-5);" }, [
        icon("search_off", "text-muted", "style: font-size:40px;"),
        el("h4", { style: "margin:8px 0 4px; color:var(--color-primary-900);" }, "No matching grades or streams"),
        el("p", { class: "text-muted text-sm" }, `No results matched "${searchQuery}". Try a different search term.`),
      ])
    );
    return;
  }

  const grid = el("div", { class: "academics-grid" });

  for (const c of filtered) {
    const gradeStudents = students.filter((s) => s.grade === c.grade && s.status === "active");
    const cbcInfo = getCbcLevel(c.grade);

    const card = el("div", { class: "academics-card" });

    // Card Header
    const cardHeader = el("div", { class: "academics-card__header" }, [
      el("div", { class: "academics-card__title-group" }, [
        el("div", { class: "academics-card__icon-box" }, [icon("school")]),
        el("div", { class: "academics-card__title-meta" }, [
          el("div", { class: "academics-card__title-row" }, [
            el("h3", { class: "academics-card__title" }, c.grade),
            el("span", { class: `badge ${cbcInfo.badge}`, style: "font-size:10px; font-weight:700;" }, cbcInfo.name),
          ]),
          el("span", { class: "academics-card__subtitle" }, [
            icon("groups", "text-xs"),
            `${(c.streams || []).length} stream${(c.streams || []).length === 1 ? "" : "s"} · ${gradeStudents.length} enrolled learner${gradeStudents.length === 1 ? "" : "s"}`,
          ]),
        ]),
      ]),
      el("div", { class: "academics-card__actions" }, [
        el("button", {
          type: "button",
          class: "btn btn--ghost btn--xs",
          style: "color:var(--color-danger);",
          title: `Delete ${c.grade}`,
          onClick: () => openDeleteConfirm(profile, c, gradeStudents.length),
        }, [icon("delete", "text-xs"), "Delete"]),
      ]),
    ]);
    card.append(cardHeader);

    // Streams Header Label
    const streamLabel = el("div", { class: "academics-streams-label" }, [
      el("span", {}, "Streams & Sections"),
      el("span", { style: "font-variant-numeric:tabular-nums;" }, `${(c.streams || []).length} configured`),
    ]);
    card.append(streamLabel);

    // Interactive Stream Chips List
    const streamList = el("div", { class: "academics-stream-list" });

    for (const stream of c.streams || []) {
      const streamStudentCount = gradeStudents.filter((s) => s.stream === stream).length;

      const chip = el("div", { class: "academics-stream-chip" }, [
        el("span", { class: "academics-stream-dot" }),
        el("span", {
          class: "academics-stream-name",
          title: `Click to rename stream "${stream}"`,
          onClick: () => openRenameStream(profile, c, stream, streamStudentCount),
        }, [
          stream,
          icon("edit", "text-xs", "style: font-size:12px; opacity:0.6; margin-left:2px;"),
        ]),
        el("span", {
          class: "academics-stream-count",
          title: `${streamStudentCount} enrolled students in ${stream}`,
        }, `${streamStudentCount}`),
        el("button", {
          type: "button",
          class: "academics-stream-remove",
          title: streamStudentCount > 0 ? `Cannot remove: ${streamStudentCount} student(s) enrolled` : `Remove ${stream}`,
          onClick: (ev) => {
            ev.stopPropagation();
            confirmRemoveStream(profile, c, stream, streamStudentCount);
          },
        }, "×"),
      ]);
      streamList.append(chip);
    }

    if (!(c.streams || []).length) {
      streamList.append(
        el("span", { class: "text-muted text-xs", style: "font-style:italic;" }, "No streams configured yet. Add your first stream below.")
      );
    }
    card.append(streamList);

    // Quick stream preset suggestions if low count
    if ((c.streams || []).length < 3) {
      const commonPresets = ["Blue", "Green", "Red", "Yellow", "East", "West"];
      const missingPresets = commonPresets.filter((p) => !(c.streams || []).some((s) => s.toLowerCase() === p.toLowerCase())).slice(0, 3);

      if (missingPresets.length) {
        const presetsRow = el("div", { class: "academics-stream-presets" }, [
          el("span", { style: "color:var(--color-ink-soft); font-weight:600;" }, "Quick Add:"),
          ...missingPresets.map((preset) =>
            el("button", {
              type: "button",
              class: "academics-preset-btn",
              title: `Add ${preset} stream to ${c.grade}`,
              onClick: async (ev) => {
                const restore = busyButton(ev.currentTarget, "+");
                try {
                  await addStreamToClass(profile.uid, c.id, preset);
                  toast(`Stream "${preset}" added to ${c.grade}.`, "success");
                  await refresh(profile);
                } catch (err) {
                  toast(err.message || "Could not add stream.", "error");
                  restore();
                }
              },
            }, `+ ${preset}`)
          ),
        ]);
        card.append(presetsRow);
      }
    }

    // Inline Add Stream Form
    const addStreamForm = el("form", { class: "academics-add-stream-form" });
    const input = el("input", {
      type: "text",
      class: "academics-input-field",
      placeholder: "New stream name (e.g. Yellow, East)...",
    });
    const submitBtn = el("button", {
      type: "submit",
      class: "btn btn--primary btn--sm",
      style: "flex-shrink:0;",
    }, [icon("add", "text-xs"), "Stream"]);

    addStreamForm.append(
      el("div", { class: "academics-input-group" }, [
        el("div", { class: "academics-input-wrap" }, [
          icon("meeting_room"),
          input,
        ]),
        submitBtn,
      ])
    );

    addStreamForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      const restore = busyButton(submitBtn, "Adding…");
      try {
        await addStreamToClass(profile.uid, c.id, name);
        toast(`Stream "${name}" added to ${c.grade}.`, "success");
        input.value = "";
        await refresh(profile);
      } catch (err) {
        toast(err.message || "Could not add stream.", "error");
      } finally {
        restore();
      }
    });

    card.append(addStreamForm);
    grid.append(card);
  }

  container.append(grid);
}

// ----------------------------------------------------------------- Refresh --

async function refresh(profile) {
  [classes, students] = await Promise.all([
    listClasses(true),
    listStudents(true).catch(() => []),
  ]);
  const container = document.getElementById("academics-grid-wrap");
  if (container) renderGrid(container, profile);
}

// ------------------------------------------------------------------ Modals --

function openGradeForm(profile) {
  const body = el("form", {});
  const streamsPreview = el("div", { class: "chip-list", style: "margin-bottom:12px; min-height:32px;" });
  const pendingStreams = [];

  function redrawPreview() {
    streamsPreview.innerHTML = "";
    if (!pendingStreams.length) {
      streamsPreview.append(el("span", { class: "text-muted text-xs", style: "font-style:italic;" }, "No streams added yet."));
      return;
    }
    pendingStreams.forEach((s, idx) => {
      streamsPreview.append(
        el("span", { class: "academics-stream-chip" }, [
          el("span", { class: "academics-stream-dot" }),
          s,
          el("button", {
            type: "button",
            class: "academics-stream-remove",
            title: `Remove ${s}`,
            onClick: () => {
              pendingStreams.splice(idx, 1);
              redrawPreview();
            },
          }, "×"),
        ])
      );
    });
  }
  redrawPreview();

  const mode = curriculumModeFor(settings, classes);
  const stages = settings.curriculumMode ? CURRICULUM_MODES[mode].stages : CURRICULUM_MODES.both.stages;
  const gradePresets = stages.flatMap((stage) => CURRICULUM_STAGES[stage].grades);
  const streamPresets = ["Blue", "Green", "Red", "Yellow", "East", "West", "North", "South"];

  const gradeInput = el("input", {
    id: "g-grade",
    placeholder: `e.g. ${gradePresets[0]}`,
    autocomplete: "off",
  });

  const gradePresetPicker = el("div", { class: "preset-tag-picker" }, [
    el("span", { class: "text-muted text-xs", style: "align-self:center; margin-right:4px;" }, "Quick Select:"),
    ...gradePresets.map((gp) =>
      el("button", {
        type: "button",
        class: "preset-tag-pill",
        onClick: () => { gradeInput.value = gp; },
      }, gp)
    ),
  ]);

  const streamInput = el("input", {
    id: "g-stream-input",
    placeholder: "e.g. Blue, Green",
    style: "flex:1;",
  });

  const streamPresetPicker = el("div", { class: "preset-tag-picker" }, [
    el("span", { class: "text-muted text-xs", style: "align-self:center; margin-right:4px;" }, "Quick Add Stream:"),
    ...streamPresets.map((sp) =>
      el("button", {
        type: "button",
        class: "preset-tag-pill",
        onClick: () => {
          if (!pendingStreams.includes(sp)) {
            pendingStreams.push(sp);
            redrawPreview();
          }
        },
      }, `+ ${sp}`)
    ),
  ]);

  body.append(
    el("div", { class: "field" }, [
      el("label", {}, "Grade Name"),
      gradeInput,
      gradePresetPicker,
      profile.role === "admin" ? internalLink("/settings", { tab: "curriculum" }, "School curriculum settings") : null,
    ]),
    el("div", { class: "field" }, [
      el("label", { for: "g-stream-input" }, "Streams & Sections (optional)"),
      streamsPreview,
      el("div", { style: "display:flex; gap:8px;" }, [
        streamInput,
        el("button", {
          type: "button",
          class: "btn btn--ghost btn--sm",
          onClick: () => {
            const v = streamInput.value.trim();
            if (!v) return;
            if (!pendingStreams.includes(v)) {
              pendingStreams.push(v);
              streamInput.value = "";
              redrawPreview();
            }
          },
        }, [icon("add"), "Add"]),
      ]),
      streamPresetPicker,
    ]),
    el("button", {
      type: "submit",
      class: "btn btn--primary btn--block",
      style: "margin-top:var(--sp-2);",
    }, [icon("add_circle"), "Create Grade Cohort"])
  );

  const close = openModal("Add New Grade", body);

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const grade = gradeInput.value.trim();
    if (!grade) return toast("Grade name is required.", "error");

    const pendingInput = streamInput.value.trim();
    if (pendingInput && !pendingStreams.includes(pendingInput)) {
      pendingStreams.push(pendingInput);
    }

    const restore = busyButton(e.submitter, "Creating…");
    try {
      await addClass(profile.uid, grade, pendingStreams);
      toast(`${grade} created successfully.`, "success");
      close();
      await refresh(profile);
    } catch (err) {
      toast(err.message || "Could not create grade.", "error");
      restore();
    }
  });
}

function openRenameStream(profile, cls, streamName, enrolledCount = 0) {
  const body = el("form", {});
  const nameInput = el("input", { id: "rs-name", value: streamName, required: "true" });

  if (enrolledCount > 0) {
    body.append(
      el("div", {
        class: "callout callout--warning",
        style: "margin-bottom:var(--sp-3); padding:10px 14px; font-size:var(--fs-xs);",
      }, [
        icon("warning", "text-amber", "style: font-size:16px;"),
        el("span", {}, `Notice: ${enrolledCount} active student(s) are currently enrolled in ${cls.grade} ${streamName}. In order to rename a stream, enrolled students must first be re-assigned.`),
      ])
    );
  }

  body.append(
    el("div", { class: "field" }, [
      el("label", {}, `Stream Name in ${cls.grade}`),
      nameInput,
    ]),
    el("button", {
      type: "submit",
      class: "btn btn--primary btn--block",
      disabled: enrolledCount > 0 ? "true" : undefined,
    }, [icon("save"), "Save Changes"])
  );

  const close = openModal(`Rename Stream: ${cls.grade} ${streamName}`, body);

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const newName = nameInput.value.trim();
    if (!newName || newName === streamName) return close();
    const restore = busyButton(e.submitter, "Saving…");
    try {
      await renameStream(profile.uid, cls.id, streamName, newName);
      toast(`Stream renamed to "${newName}".`, "success");
      close();
      await refresh(profile);
    } catch (err) {
      toast(err.message || "Could not rename stream.", "error");
      restore();
    }
  });
}

function confirmRemoveStream(profile, cls, streamName, enrolledCount = 0) {
  const body = el("div", {});

  if (enrolledCount > 0) {
    body.append(
      el("div", {
        class: "callout callout--danger",
        style: "margin-bottom:var(--sp-4); padding:12px 14px;",
      }, [
        icon("error", "text-red", "style: font-size:18px;"),
        el("div", {}, [
          el("strong", { style: "display:block; margin-bottom:2px;" }, "Cannot Remove Stream"),
          el("p", { class: "text-xs", style: "margin:0;" }, `There are currently ${enrolledCount} active student(s) assigned to ${cls.grade} ${streamName}. Please reassign them to another stream before deleting this stream.`),
        ]),
      ]),
      el("div", { style: "display:flex; justify-content:flex-end; margin-top:16px;" }, [
        el("button", { class: "btn btn--primary btn--sm", onClick: () => close() }, "Understood"),
      ])
    );
  } else {
    body.append(
      el("p", { class: "text-sm", style: "margin-bottom:var(--sp-4);" }, `Are you sure you want to remove the stream "${streamName}" from ${cls.grade}? This stream has no enrolled students.`),
      el("div", { style: "display:flex; justify-content:flex-end; gap:8px;" }, [
        el("button", { class: "btn btn--ghost btn--sm", onClick: () => close() }, "Cancel"),
        el("button", {
          class: "btn btn--danger btn--sm",
          onClick: async (ev) => {
            const restore = busyButton(ev.currentTarget, "Removing…");
            try {
              await removeStreamFromClass(profile.uid, cls.id, streamName);
              toast(`Stream "${streamName}" removed from ${cls.grade}.`, "success");
              close();
              await refresh(profile);
            } catch (err) {
              toast(err.message || "Could not remove stream.", "error");
              restore();
            }
          },
        }, [icon("delete"), "Remove Stream"]),
      ])
    );
  }

  const close = openModal(`Remove Stream: ${cls.grade} ${streamName}`, body);
}

function openDeleteConfirm(profile, cls, enrolledCount = 0) {
  const body = el("div", {});

  if (enrolledCount > 0) {
    body.append(
      el("div", {
        class: "callout callout--danger",
        style: "margin-bottom:var(--sp-4); padding:12px 14px;",
      }, [
        icon("error", "text-red", "style: font-size:18px;"),
        el("div", {}, [
          el("strong", { style: "display:block; margin-bottom:2px;" }, "Cannot Delete Grade"),
          el("p", { class: "text-xs", style: "margin:0;" }, `There are currently ${enrolledCount} active student(s) enrolled in ${cls.grade}. To protect academic records, attendance logs, and fee balances, you must reassign or graduate all students before deleting this grade cohort.`),
        ]),
      ]),
      el("div", { style: "display:flex; justify-content:flex-end; margin-top:16px;" }, [
        el("button", { class: "btn btn--primary btn--sm", onClick: () => close() }, "Understood"),
      ])
    );
  } else {
    body.append(
      el("p", { class: "text-sm", style: "margin-bottom:var(--sp-4);" }, `Are you sure you want to delete ${cls.grade} and all its streams? This action cannot be undone.`),
      el("div", { style: "display:flex; justify-content:flex-end; gap:8px;" }, [
        el("button", { class: "btn btn--ghost btn--sm", onClick: () => close() }, "Cancel"),
        el("button", {
          class: "btn btn--danger btn--sm",
          onClick: async (ev) => {
            const restore = busyButton(ev.currentTarget, "Deleting…");
            try {
              await deleteClass(profile.uid, cls.id);
              toast(`${cls.grade} deleted successfully.`, "success");
              close();
              await refresh(profile);
            } catch (err) {
              toast(err.message || "Could not delete grade.", "error");
              restore();
            }
          },
        }, [icon("delete_forever"), "Delete Grade"]),
      ])
    );
  }

  const close = openModal(`Delete Grade: ${cls.grade}`, body);
}

export function init() {}
