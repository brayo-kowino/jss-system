import {
  listSubjects,
  addSubject,
  updateSubject,
  deleteSubject,
  seedDefaultsIfEmpty,
  addStarterLearningAreas,
  listClasses,
  DEPARTMENTS,
} from "../js/services/academic.service.js";
import { getSchoolSettings } from "../js/services/settings.service.js";
import {
  CURRICULUM_MODES, CURRICULUM_STAGES, curriculumModeFor, starterLearningAreas,
  subjectAppliesToGrade, subjectPathwayForStage, subjectStages,
} from "../js/services/curriculum.js";
import { internalLink } from "../js/services/deep-link.service.js";
import { openModal } from "../js/components/modal.js";
import { el, icon, toast, busyButton } from "../js/utils.js";

let subjects = [];
let searchQuery = "";
let selectedDept = "All";
let selectedStage = "";
let mode = "junior";

const DEPT_CONFIG = {
  Sciences: { icon: "science", bg: "color-mix(in srgb, var(--color-green) 12%, transparent)", color: "var(--color-green)" },
  Languages: { icon: "translate", bg: "var(--color-primary-100)", color: "var(--color-primary-700)" },
  Humanities: { icon: "public", bg: "color-mix(in srgb, var(--color-gold) 15%, transparent)", color: "var(--color-gold)" },
  "Technical & Applied": { icon: "build", bg: "color-mix(in srgb, var(--color-red) 10%, transparent)", color: "var(--color-red)" },
  "Creative Arts": { icon: "palette", bg: "color-mix(in srgb, var(--color-primary-900) 8%, transparent)", color: "var(--color-primary-900)" },
};

export { buildSubjectsMascotSvg } from "../js/components/mascot.js";

// ------------------------------------------------------------------ Render --

export async function render({ profile }) {
  await seedDefaultsIfEmpty();
  const [settings, classes, schoolSubjects] = await Promise.all([getSchoolSettings(), listClasses(), listSubjects()]);
  mode = curriculumModeFor(settings, classes);
  subjects = schoolSubjects;
  if (!CURRICULUM_MODES[mode].stages.includes(selectedStage)) selectedStage = "";
  const editable = canEditSubjects(profile);

  const wrap = el("div", { class: "subjects-view-wrap" });

  // Search & Filter Toolbar
  const searchInput = el("input", {
    type: "search",
    class: "subjects-search-input",
    placeholder: "Search code or name…",
    "aria-label": "Search subjects by code or name",
    value: searchQuery,
  });

  const deptFiltersContainer = el("div", { class: "subjects-dept-filters" });

  function renderDeptFilters() {
    deptFiltersContainer.innerHTML = "";
    const options = ["All", ...DEPARTMENTS];
    options.forEach((dept) => {
      const btn = el("button", {
        type: "button",
        class: `subjects-dept-btn ${selectedDept === dept ? "subjects-dept-btn--active" : ""}`,
        onClick: () => {
          selectedDept = dept;
          renderDeptFilters();
          renderTable(tableWrap, profile);
        },
      }, dept);
      deptFiltersContainer.append(btn);
    });
  }
  renderDeptFilters();

  const stageFilter = el("select", {
    class: "subjects-level-filter",
    "aria-label": "Curriculum level",
    onChange: (event) => {
      selectedStage = event.currentTarget.value;
      renderTable(tableWrap, profile);
    },
  }, [
    el("option", { value: "" }, "All levels"),
    ...CURRICULUM_MODES[mode].stages.map((stage) => el("option", { value: stage }, CURRICULUM_STAGES[stage].label)),
  ]);
  stageFilter.value = selectedStage;

  const toolbar = el("div", { class: "subjects-toolbar" }, [
    el("div", { class: "subjects-search-wrap" }, [
      icon("search"),
      searchInput,
    ]),
    deptFiltersContainer,
    stageFilter,
    editable ? el("button", {
      type: "button", class: "btn btn--outline btn--sm",
      onClick: async (event) => {
        const restore = busyButton(event.currentTarget, "Adding…");
        try {
          const count = await addStarterLearningAreas();
          await refresh(profile);
          toast(count ? `Added ${count} starter learning areas.` : "All starter learning areas are already available.", "success");
        } catch (error) {
          toast(error.message || "Could not add starter learning areas.", "error");
        } finally {
          restore();
        }
      },
    }, [icon("library_add"), "Add starter learning areas"]) : null,
    editable ? el("button", {
      type: "button",
      class: "btn btn--primary btn--sm",
      id: "new-subject-btn",
      onClick: () => openSubjectForm(profile),
    }, [icon("add"), "Add Subject"]) : null,
  ]);
  if (profile.role === "admin") wrap.append(
    el("p", { class: "text-sm text-muted" }, [
      CURRICULUM_MODES[mode].label, " · ", internalLink("/settings", { tab: "curriculum" }, "Configure in curriculum settings"),
    ]),
  );
  wrap.append(toolbar);

  // Table Card Container
  const tableWrap = el("div", { class: "subjects-card table-wrap table-wrap--responsive" });
  wrap.append(tableWrap);
  renderTable(tableWrap, profile);

  searchInput.addEventListener("input", (e) => {
    searchQuery = e.target.value.trim().toLowerCase();
    renderTable(tableWrap, profile);
  });

  return wrap;
}

function canEditSubjects(profile) {
  return ["admin", "academic_master"].includes(profile.role);
}

// ------------------------------------------------------------------ Table --

function renderTable(container, profile) {
  container.innerHTML = "";

  if (!subjects.length) {
    container.append(
      el("div", { class: "empty-state", style: "padding:var(--sp-6);" }, [
        icon("menu_book", "text-muted", "style: font-size:44px;"),
        el("h4", { style: "margin:8px 0 4px; color:var(--color-primary-900);" }, "No subjects configured"),
        canEditSubjects(profile) ? el("button", {
          type: "button",
          class: "btn btn--primary btn--sm",
          style: "margin-top:var(--sp-3);",
          onClick: () => openSubjectForm(profile),
        }, [icon("add"), "Add First Subject"]) : null,
      ])
    );
    return;
  }

  const filtered = subjects.filter((s) => {
    const matchesSearch = !searchQuery ||
      (s.code || "").toLowerCase().includes(searchQuery) ||
      (s.name || "").toLowerCase().includes(searchQuery);
    const matchesDept = selectedDept === "All" || s.department === selectedDept;
    const matchesStage = !selectedStage || subjectAppliesToGrade(s, CURRICULUM_STAGES[selectedStage].grades[0]);
    return matchesSearch && matchesDept && matchesStage;
  });

  if (!filtered.length) {
    container.append(
      el("div", { class: "empty-state", style: "padding:var(--sp-5);" }, [
        icon("search_off", "text-muted", "style: font-size:36px;"),
        el("p", { class: "text-muted text-sm", style: "margin:6px 0 0 0;" }, "No matching subjects found."),
      ])
    );
    return;
  }

  const table = el("table", { class: "subjects-table" }, [
    el("thead", {}, el("tr", {}, [
      el("th", { style: "width:110px;" }, "Code"),
      el("th", { style: "min-width:180px;" }, "Name"),
      el("th", { style: "width:180px;" }, "Department"),
      el("th", {}, "Levels"),
      el("th", {}, "Pathway groups"),
      canEditSubjects(profile) ? el("th", { class: "col-right", style: "width:140px;" }, "Actions") : null,
    ])),
  ]);

  const tbody = el("tbody", {});
  for (const s of filtered) {
    const deptConf = DEPT_CONFIG[s.department] || { icon: "corporate_fare", bg: "var(--color-cream-dim)", color: "var(--color-ink-soft)" };
    const stages = subjectStages(s);
    const groups = (selectedStage ? [selectedStage] : stages.length ? stages : Object.keys(CURRICULUM_STAGES))
      .map((stage) => ({ stage, pathway: subjectPathwayForStage(s, stage) }))
      .filter(({ pathway }) => pathway);
    const groupNames = [...new Set(groups.map(({ pathway }) => pathway))];

    tbody.append(el("tr", {}, [
      el("td", { "data-label": "Code" }, [
        el("span", { class: "subjects-code-badge" }, s.code),
      ]),
      el("td", { "data-label": "Name" }, [
        el("strong", { style: "color:var(--color-primary-900);" }, s.name),
      ]),
      el("td", { "data-label": "Department" }, [
        s.department
          ? el("span", {
              class: "subjects-dept-chip",
              style: `background:${deptConf.bg}; color:${deptConf.color};`,
            }, [
              icon(deptConf.icon, "text-xs"),
              s.department,
            ])
          : el("span", { class: "text-muted text-xs" }, "—"),
      ]),
      el("td", { "data-label": "Levels" }, stages.map((stage) => CURRICULUM_STAGES[stage]?.label).join(", ") || "All levels"),
      el("td", { "data-label": "Pathway groups" }, groupNames.join(", ") || "—"),
      canEditSubjects(profile) ? el("td", { class: "col-right", "data-label": "Actions" }, [
        el("div", { style: "display:inline-flex; gap:6px; justify-content:flex-end;" }, [
          el("button", {
            type: "button",
            class: "btn btn--ghost btn--xs",
            title: `Edit ${s.name}`,
            onClick: () => openSubjectForm(profile, s),
          }, [icon("edit", "text-xs"), "Edit"]),
          el("button", {
            type: "button",
            class: "btn btn--ghost btn--xs",
            style: "color:var(--color-danger);",
            title: `Delete ${s.name}`,
            onClick: () => confirmDelete(profile, s),
          }, [icon("delete", "text-xs"), "Delete"]),
        ]),
      ]) : null,
    ]));
  }

  table.append(tbody);
  container.append(table);
}

// ----------------------------------------------------------------- Refresh --

async function refresh(profile) {
  subjects = await listSubjects(true);
  const tableWrap = document.querySelector(".subjects-card");
  if (tableWrap) renderTable(tableWrap, profile);
}

// ------------------------------------------------------------------ Modals --

function openSubjectForm(profile, existing = null) {
  const isEdit = !!existing;
  const body = el("form", {});

  const codeInput = el("input", {
    id: "sub-code",
    value: existing?.code || "",
    placeholder: "e.g. MATH",
    style: "text-transform:uppercase;",
    ...(isEdit ? { disabled: "true" } : {}),
  });
  codeInput.addEventListener("input", () => {
    codeInput.value = codeInput.value.toUpperCase();
  });

  const nameInput = el("input", {
    id: "sub-name",
    value: existing?.name || "",
    placeholder: "e.g. Mathematics",
  });

  const deptSelect = el("select", { id: "sub-department" }, [
    el("option", { value: "" }, "Select Department"),
    ...DEPARTMENTS.map((d) => el("option", { value: d, ...(d === existing?.department ? { selected: "true" } : {}) }, d)),
  ]);

  const stageEntries = Object.entries(CURRICULUM_STAGES);
  const initialStages = existing ? subjectStages(existing) : selectedStage ? [selectedStage] : CURRICULUM_MODES[mode].stages;
  const levelControls = new Map(stageEntries.map(([stage, { label }]) => {
    const input = el("input", { type: "checkbox", value: stage, checked: initialStages.includes(stage) ? "" : null });
    return [stage, { input, row: el("label", { class: "checklist-item" }, [input, label]) }];
  }));
  const pathwayControls = new Map(stageEntries.map(([stage, { label }]) => {
    const id = `sub-pathway-${stage}`;
    const values = [...new Set(subjects.map((subject) => subjectPathwayForStage(subject, stage)).filter(Boolean))];
    const input = el("input", {
      id, list: `${id}-choices`, maxlength: "80",
      value: existing ? subjectPathwayForStage(existing, stage) : "",
    });
    return [stage, { input, row: el("div", { class: "field" }, [
      el("label", { for: id }, label), input,
      el("datalist", { id: `${id}-choices` }, values.map((value) => el("option", { value }))),
    ]) }];
  }));
  const selectedLevels = () => [...levelControls].filter(([, { input }]) => input.checked).map(([stage]) => stage);
  function updatePathways() {
    const levels = selectedLevels();
    for (const [stage, { row }] of pathwayControls) row.hidden = levels.length > 0 && !levels.includes(stage);
  }
  for (const { input } of levelControls.values()) input.addEventListener("change", updatePathways);
  updatePathways();

  // Quick CBC Presets (only for new subjects)
  let presetsContainer = null;
  if (!isEdit) {
    const unusedPresets = starterLearningAreas(mode).filter((cp) => !subjects.some((s) => s.code.toUpperCase() === cp.code));
    if (unusedPresets.length) {
      presetsContainer = el("div", { class: "preset-tag-picker" }, [
        el("span", { class: "text-muted text-xs", style: "align-self:center; margin-right:4px;" }, "Quick CBC Presets:"),
        ...unusedPresets.map((cp) =>
          el("button", {
            type: "button",
            class: "preset-tag-pill",
            onClick: () => {
              codeInput.value = cp.code;
              nameInput.value = cp.name;
              deptSelect.value = cp.department;
              for (const [stage, { input }] of levelControls) input.checked = cp.curriculumStages.includes(stage);
              for (const [stage, { input }] of pathwayControls) input.value = subjectPathwayForStage(cp, stage);
              updatePathways();
            },
          }, `${cp.code} - ${cp.name}`)
        ),
      ]);
    }
  }

  body.append(
    ...(presetsContainer ? [presetsContainer] : []),
    el("div", { class: "field" }, [el("label", { for: "sub-code" }, "Subject Code"), codeInput]),
    el("div", { class: "field" }, [el("label", { for: "sub-name" }, "Subject Name"), nameInput]),
    el("div", { class: "field" }, [el("label", { for: "sub-department" }, "Department"), deptSelect]),
    el("fieldset", { class: "field" }, [
      el("legend", {}, "Curriculum levels"),
      el("p", { class: "text-muted text-sm" }, "Clear every level to make this subject available to all grades."),
      el("div", { class: "checklist" }, [...levelControls.values()].map(({ row }) => row)),
    ]),
    el("details", { open: [...pathwayControls.values()].some(({ input }) => input.value) ? "" : null }, [
      el("summary", {}, "Pathway groups (optional)"),
      el("p", { class: "text-muted text-sm" }, "Use the same group name on subjects you want to summarize together in reports for each level."),
      ...[...pathwayControls.values()].map(({ row }) => row),
    ]),
    el("button", {
      type: "submit",
      class: "btn btn--primary btn--block",
      style: "margin-top:var(--sp-2);",
    }, [icon(isEdit ? "save" : "add_circle"), isEdit ? "Save Changes" : "Create Subject"])
  );

  const close = openModal(isEdit ? `Edit: ${existing.name}` : "Add Subject", body);

  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = {
      code: codeInput.value.trim().toUpperCase(),
      name: nameInput.value.trim(),
      department: deptSelect.value,
      curriculumStages: selectedLevels(),
      pathwaysByStage: Object.fromEntries([...pathwayControls].map(([stage, { input }]) => [stage, input.value])),
    };
    if (!data.code || !data.name) return toast("Code and name are required.", "error");

    const restore = busyButton(e.submitter, isEdit ? "Saving…" : "Adding…");
    try {
      if (isEdit) {
        await updateSubject(profile.uid, existing.id, data);
        toast(`Subject ${data.name} updated.`, "success");
      } else {
        await addSubject(profile.uid, data);
        toast(`Subject ${data.name} added.`, "success");
      }
      close();
      await refresh(profile);
    } catch (err) {
      toast(err.message || "Could not save subject.", "error");
      restore();
    }
  });
}

function confirmDelete(profile, subject) {
  const body = el("div", {});
  body.append(
    el("p", { class: "text-sm", style: "margin-bottom:var(--sp-4);" }, `Delete ${subject.name} (${subject.code})? This action cannot be undone.`),
    el("div", { style: "display:flex; justify-content:flex-end; gap:8px;" }, [
      el("button", { class: "btn btn--ghost btn--sm", onClick: () => close() }, "Cancel"),
      el("button", {
        class: "btn btn--danger btn--sm",
        onClick: async (ev) => {
          const restore = busyButton(ev.currentTarget, "Deleting…");
          try {
            await deleteSubject(profile.uid, subject.id);
            toast(`${subject.name} deleted.`, "success");
            close();
            await refresh(profile);
          } catch (err) {
            toast(err.message || "Could not delete subject.", "error");
            restore();
          }
        },
      }, [icon("delete"), "Delete Subject"]),
    ])
  );
  const close = openModal(`Delete Subject: ${subject.code}`, body);
}

export function init() {}
