import { beforeEach, describe, expect, it, vi } from "vitest";

const firestore = vi.hoisted(() => ({
  docs: new Map(),
  commits: 0,
  failAt: -1,
}));

vi.mock("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js", () => {
  const snapshot = (path) => ({
    id: path.split("/").at(-1), ref: path,
    data: () => firestore.docs.get(path),
  });
  const batch = () => {
    const writes = [];
    return {
      set: (path, data, options) => writes.push(() =>
        firestore.docs.set(path, options?.merge ? { ...firestore.docs.get(path), ...data } : data)),
      delete: (path) => writes.push(() => firestore.docs.delete(path)),
      commit: async () => {
        if (++firestore.commits === firestore.failAt) throw new Error("Interrupted write");
        writes.forEach((write) => write());
      },
    };
  };
  const getDocs = async ({ collection, filters }) => ({
    docs: [...firestore.docs].filter(([path, record]) => path.startsWith(`${collection}/`) &&
      filters.every(([key, value]) => record[key] === value)).map(([path]) => snapshot(path)),
  });
  return {
    collection: (_, name) => name,
    doc: (_, ...segments) => segments.length ? segments.join("/") : { id: "new-period" },
    where: (field, op, value) => [field, value],
    query: (collection, ...filters) => ({ collection, filters }),
    getDocs,
    getDocsFromServer: getDocs,
    getDoc: async (path) => snapshot(path),
    getDocFromServer: async (path) => snapshot(path),
    setDoc: async (path, data) => { firestore.docs.set(path, data); },
    serverTimestamp: () => 1,
    writeBatch: batch,
    runTransaction: async (_, callback) => {
      const transaction = { ...batch(), get: async (path) => snapshot(path) };
      await callback(transaction);
      await transaction.commit();
    },
  };
});

vi.mock("../../js/firebase-config.js", () => ({ db: {} }));
vi.mock("../../js/services/auth.service.js", () => ({ getCurrentSchoolId: () => "school" }));
vi.mock("../../js/services/audit.service.js", () => ({ logAction: vi.fn() }));
vi.mock("../../js/services/academic.service.js", () => ({
  slugify: (value) => value.replace(/\s+/g, "_"),
  listClasses: vi.fn(async () => [{ grade: "Grade 7", streams: ["Blue"] }]),
  listSubjects: vi.fn(async () => [{ code: "MATH", name: "Mathematics" }]),
}));
vi.mock("../../js/services/teacher.service.js", () => ({
  listTeachers: async () => [{
    id: "teacher", fullName: "A. Mwangi",
    teachingAssignments: [{ grade: "Grade 7", stream: "Blue", subjectCode: "MATH" }],
  }],
}));
vi.mock("../../js/services/settings.service.js", () => ({
  getSchoolSettings: async () => ({ schoolName: "Kilimani Junior School" }),
}));
vi.mock("../../js/services/pdf.util.js", async (importOriginal) => ({
  ...await importOriginal(), triggerBlobDownload: vi.fn(),
}));

import {
  assignDoubleSlot, assignSlot, clearBellSchedule, clearClassTimetableSlots, clearDoubleSlot, createSharedTimetable, getMasterTimetable,
  getTeacherTimetable, getTimetableRoomMode, listPeriods, loadTimetableDraftInputs, markSlotFree,
  publishTimetableDraft, setTimetableRoomMode, updatePeriod, addPeriod, deletePeriod, previewPeriodDeletion,
  resetToStandardPeriods, starterBellSchedule,
  DEFAULT_PERIODS, defaultTimetablePlan, seedDefaultPeriodsIfEmpty,
} from "../../js/services/timetable.service.js";
import { listClasses, listSubjects } from "../../js/services/academic.service.js";
import { starterLearningAreas } from "../../js/services/curriculum.js";
import { triggerBlobDownload } from "../../js/services/pdf.util.js";
import * as timetableView from "../../views/timetable.js";

const legacy = {
  schoolId: "school", grade: "Grade 7", stream: "Blue", day: "Monday", periodId: "p1", subjectCode: "ENG",
};
const createDraft = (size, subjectCode) => ({
  slots: Array.from({ length: size }, (_, index) => ({
    grade: `Grade ${index + 7}`, stream: "Blue", day: "Monday", periodId: "p1", subjectCode,
  })),
  issues: [], plan: [],
});

describe("Publishing a timetable draft", () => {
  beforeEach(() => {
    document.body.replaceChildren();
    firestore.docs.clear();
    firestore.docs.set("periods/p1", { schoolId: "school", name: "Period 1", startTime: "08:00", endTime: "08:40" });
    firestore.docs.set("timetable_slots/legacy-slot", legacy);
    firestore.commits = 0;
    firestore.failAt = -1;
  });

  it("keeps the published timetable readable when a staged batch fails", async () => {
    const base = await loadTimetableDraftInputs();
    firestore.failAt = 2;
    await expect(publishTimetableDraft("admin", createDraft(451, "MATH"), base)).rejects.toThrow("Interrupted write");
    expect(await getMasterTimetable(true)).toEqual([{ ...legacy, id: "legacy-slot" }]);
    expect(firestore.docs.size).toBe(2);
  });

  it("enforces morning Maths on manual edits, publication, and bell changes", async () => {
    const late = { schoolId: "school", name: "Afternoon", startTime: "13:00", endTime: "13:40" };
    firestore.docs.set("periods/late", late);
    const invalid = { ...legacy, subjectCode: "MAT", subjectName: "Mathematics", periodId: "late" };
    await expect(assignSlot("admin", invalid)).rejects.toThrow(/morning/);
    await expect(publishTimetableDraft("admin", { slots: [invalid], issues: [], plan: [] },
      await loadTimetableDraftInputs())).rejects.toThrow(/morning/);
    await assignSlot("admin", { ...invalid, periodId: "p1" });
    await expect(updatePeriod("admin", "p1", { ...late, startTime: "14:00", endTime: "14:40" })).rejects.toThrow(/morning/);
    expect(firestore.docs.get("periods/p1").startTime).toBe("08:00");
  });

  it("rejects saving a newly assigned lesson outside the grade's current curriculum", async () => {
    const subject = { code: "SCI", name: "Integrated Science", curriculumStages: ["junior"] };
    const slot = { grade: "Grade 5", day: "Monday", periodId: "p1", subjectCode: subject.code };
    listSubjects.mockResolvedValueOnce([subject]);
    await expect(assignSlot("admin", slot)).rejects.toThrow(/Integrated Science.*Grade 5/);
    const base = await loadTimetableDraftInputs();
    listSubjects.mockResolvedValueOnce([subject]);
    await expect(publishTimetableDraft("admin", { slots: [slot], issues: [], plan: [] }, base))
      .rejects.toThrow(/Integrated Science.*Grade 5/);
    expect(await getMasterTimetable(true)).toEqual([{ ...legacy, id: "legacy-slot" }]);
  });

  it("keeps level schedules separate and rejects cross-level bookings when periods overlap", async () => {
    firestore.docs.delete("timetable_slots/legacy-slot");
    firestore.docs.set("periods/junior", { schoolId: "school", name: "Period 1", startTime: "08:35", endTime: "09:15", curriculumStage: "junior" });
    firestore.docs.set("periods/lower", { schoolId: "school", name: "Period 1", startTime: "08:00", endTime: "08:30", curriculumStage: "lowerPrimary" });
    const lower = { ...legacy, grade: "Grade 2", periodId: "lower", teacherId: "teacher" };
    const junior = { ...legacy, periodId: "junior", teacherId: "teacher" };
    await expect(assignSlot("admin", { ...junior, periodId: "lower" })).rejects.toThrow(/outside the bell schedule/);
    await assignSlot("admin", lower);
    await assignSlot("admin", junior);
    await expect(updatePeriod("admin", "lower", { name: "Period 1", endTime: "08:40" })).rejects.toThrow(/double-booked/);
    expect(firestore.docs.get("periods/lower").endTime).toBe("08:30");
    await expect(resetToStandardPeriods("admin", "prePrimary")).rejects.toThrow("Choose a curriculum level.");
    await resetToStandardPeriods("admin", "upperPrimary");
    const upperStarter = starterBellSchedule("upperPrimary").find(({ name }) => name === "Period 1");
    expect(await listPeriods(true)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "junior", curriculumStage: "junior", endTime: "09:15" }),
      expect.objectContaining({ id: "lower", curriculumStage: "lowerPrimary", endTime: "08:30" }),
      expect.objectContaining({ ...upperStarter, curriculumStage: "upperPrimary" }),
    ]));
  });

  it("clears the selected bell schedule from Period Configuration and keeps other entries and lesson plans", async () => {
    const junior = { schoolId: "school", name: "Junior lesson", startTime: "08:00", endTime: "08:40", curriculumStage: "junior" };
    const plan = [{ code: "MATH", count: 5 }];
    firestore.docs.set("periods/junior", junior);
    firestore.docs.set("timetable_slots/school__timetable_state", { schoolId: "school", plan, savedPlanLevels: ["junior"] });
    firestore.docs.set("timetable_slots/mixed-week", { kind: "class_week", schoolId: "school", grade: "Grade 7", stream: "Green", lessons: [
      { day: "Monday", periodId: "p1", isFree: true },
      { day: "Tuesday", periodId: "junior", subjectCode: "MATH" },
    ] });
    await listPeriods(true);
    document.body.append(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "periods", bell: "" } }));
    const clear = () => [...document.querySelectorAll("#tt-bell-editor button")].find((button) => button.textContent.includes("Clear bell schedule"));
    clear().click();
    expect(document.querySelector(".modal").textContent).toContain("multiple levels that use the shared bell times");
    expect(firestore.docs.has("periods/p1")).toBe(true);
    [...document.querySelectorAll(".modal button")].find((button) => button.textContent === "Clear bell schedule").click();

    await vi.waitFor(() => expect(document.querySelector("#tt-bell-editor").textContent).toContain("Then generate the timetable from Master Timetable"));
    const saved = await loadTimetableDraftInputs();
    expect(await listPeriods(true)).toEqual([{ ...junior, id: "junior", isBreak: false }]);
    expect(saved).toMatchObject({ plan, savedPlanLevels: ["junior"], slots: [{ periodId: "junior", subjectCode: "MATH" }] });
    expect(saved.slots).toHaveLength(1);
    expect(firestore.docs.has("timetable_slots/legacy-slot")).toBe(false);
  });

  it("reviews a single period's entries before deleting it and keeps the other half of a double lesson", async () => {
    const plan = [{ code: "SCI", count: 5, double: true }];
    const science = { day: "Monday", subjectCode: "SCI", subjectName: "Integrated Science", teacherName: "A. Mwangi", isDouble: true };
    firestore.docs.set("timetable_slots/school__timetable_state", { schoolId: "school", plan });
    firestore.docs.set("timetable_slots/legacy-slot", { ...legacy, subjectName: "English" });
    firestore.docs.set("periods/p2", { schoolId: "school", name: "Period 2", startTime: "08:40", endTime: "09:20" });
    firestore.docs.set("timetable_slots/week", { kind: "class_week", schoolId: "school", grade: "Grade 7", stream: "Green", lessons: [
      { ...science, periodId: "p1" }, { ...science, periodId: "p2" }, { day: "Friday", periodId: "p1", isFree: true },
    ] });
    await listPeriods(true);
    document.body.append(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "periods", bell: "" } }));
    const deleteButton = () => [...document.querySelectorAll("#tt-bell-editor button")]
      .find((button) => button.title === 'Delete "Period 1"');
    const openReview = async () => {
      await vi.waitFor(() => expect(deleteButton()?.disabled).toBe(false));
      deleteButton().click();
      await vi.waitFor(() => expect(document.querySelector('[aria-label="Timetable entries to remove"]')).not.toBeNull());
      return document.querySelector(".modal");
    };
    const review = await openReview();
    const rows = [...review.querySelectorAll("tbody tr")].map((row) => [...row.cells].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["Monday", "Grade 7 Blue", "English"],
      ["Monday", "Grade 7 Green", "Integrated ScienceA. Mwangi"],
      ["Friday", "Grade 7 Green", "Free period"],
    ]);
    expect(review.textContent).toContain("Regenerate the timetable from Master Timetable");
    expect((await getMasterTimetable(true))).toHaveLength(4);
    review.querySelector(".modal__close").click();
    expect(firestore.docs.has("periods/p1")).toBe(true);

    const confirmed = await openReview();
    [...confirmed.querySelectorAll("button")].find((button) => button.textContent === "Delete period and entries").click();
    await vi.waitFor(() => expect(deleteButton()).toBeUndefined());
    expect((await listPeriods(true)).map(({ id }) => id)).toEqual(["p2"]);
    expect(await loadTimetableDraftInputs()).toMatchObject({ plan, slots: [{ ...science, periodId: "p2", isDouble: false }] });
    expect(await getMasterTimetable()).toHaveLength(1);
  });

  it("requires a new deletion review when another admin changes the timetable", async () => {
    const preview = await previewPeriodDeletion("p1");
    await expect(deletePeriod("admin", "p1")).rejects.toThrow("Review the affected timetable entries");
    await assignSlot("other-admin", { ...legacy, day: "Tuesday", subjectCode: "MATH" });
    await expect(deletePeriod("admin", "p1", preview)).rejects.toThrow("The timetable changed");
    expect(firestore.docs.has("periods/p1")).toBe(true);
    expect(await getMasterTimetable(true)).toHaveLength(2);
  });

  it("leaves an intentionally cleared schedule empty until the admin loads new periods", async () => {
    await expect(clearBellSchedule("admin")).resolves.toEqual({ periodsCleared: 1, slotsCleared: 1 });
    await seedDefaultPeriodsIfEmpty();
    expect(await getMasterTimetable(true)).toEqual([]);
    expect(await listPeriods(true)).toEqual([]);

    await resetToStandardPeriods("admin");
    expect(await listPeriods(true)).toHaveLength(DEFAULT_PERIODS.length);
    expect(await getMasterTimetable(true)).toEqual([]);
  });

  it("keeps a large legacy schedule active if clearing its bell schedule is interrupted", async () => {
    for (let index = 0; index < 450; index++) {
      firestore.docs.set(`timetable_slots/old-${index}`, { ...legacy, stream: `Stream ${index}` });
    }
    firestore.docs.set("periods/junior", { schoolId: "school", name: "Junior lesson", startTime: "08:00", endTime: "08:40", curriculumStage: "junior" });
    firestore.docs.set("timetable_slots/keep", { ...legacy, periodId: "junior" });
    firestore.failAt = 2;
    await expect(clearBellSchedule("admin")).rejects.toThrow("Interrupted write");
    expect(await getMasterTimetable(true)).toHaveLength(452);
    expect(firestore.docs.has("periods/p1")).toBe(true);

    await expect(clearBellSchedule("admin")).resolves.toEqual({ periodsCleared: 1, slotsCleared: 451 });
    expect(await getMasterTimetable(true)).toMatchObject([{ periodId: "junior", grade: "Grade 7", stream: "Blue" }]);
    expect(firestore.docs.has("periods/p1")).toBe(false);
  });

  it("groups the bell schedules and loads lower-primary times without changing JSS or the shared schedule", async () => {
    listClasses.mockResolvedValueOnce([{ grade: "Grade 3", streams: [] }, { grade: "Grade 7", streams: [] }]);
    firestore.docs.set("periods/upper", { schoolId: "school", name: "Upper lesson", startTime: "08:30", endTime: "09:10", curriculumStage: "upperPrimary" });
    firestore.docs.set("periods/junior", { schoolId: "school", name: "Junior lesson", startTime: "08:00", endTime: "08:40", curriculumStage: "junior" });
    firestore.docs.set("periods/old-pp", { schoolId: "school", name: "Old period", startTime: "07:30", endTime: "08:00", curriculumStage: "prePrimary" });
    await listPeriods(true);
    const context = { profile: { role: "admin", uid: "admin" }, params: { tab: "periods" } };
    document.body.append(await timetableView.render(context));
    const card = stage => document.querySelector(`[data-bell-stage="${stage}"]`);
    const editor = () => document.querySelector("#tt-bell-editor");
    expect(card("upperPrimary").closest('[role="group"]').getAttribute("aria-label")).toBe("Primary");
    expect(card("junior").closest('[role="group"]').getAttribute("aria-label")).toBe("Junior Secondary");
    expect(card("prePrimary")).toBeNull();
    expect(editor().textContent).toContain("Junior lesson");
    card("upperPrimary").click();
    expect(editor().textContent).toContain("Upper lesson");
    expect(editor().textContent).not.toContain("Junior lesson");
    card("lowerPrimary").click();
    expect(editor().textContent).toContain("Using the shared schedule");
    expect(editor().textContent).not.toMatch(/\bnull\b/);
    expect(card("lowerPrimary").textContent).toContain("30 min");
    const button = (label, root = document) => [...root.querySelectorAll("button")]
      .find(el => el.textContent.trim() === label);
    [...editor().querySelectorAll("button")].find(el => el.textContent.includes("Add Custom Period")).click();
    const periodDialog = document.querySelector(".modal");
    expect(periodDialog.textContent).not.toMatch(/\bnull\b/);
    periodDialog.querySelector(".modal__close").click();
    const starter = [...editor().querySelectorAll("button")].find(el => el.textContent.includes("Load starter schedule"));
    starter.click();
    button("Load schedule", document.querySelector(".modal")).click();
    await vi.waitFor(() => expect(card("lowerPrimary").textContent).toContain("8 saved periods"));
    const lower = (await listPeriods(true)).filter(({ curriculumStage }) => curriculumStage === "lowerPrimary");
    expect(lower.find(period => period.name === "Period 1").endTime).toBe("08:30");
    expect(firestore.docs.get("periods/p1").endTime).toBe("08:40");
    expect(firestore.docs.get("periods/junior").name).toBe("Junior lesson");
    expect(firestore.docs.has("periods/old-pp")).toBe(true);
  });

  it("counts the revised teacher workload on manual edits and rejects overloaded drafts", async () => {
    const slots = Array.from({ length: 7 }, (_, i) => {
      const periodId = `lesson-${i}`;
      firestore.docs.set(`periods/${periodId}`, { schoolId: "school", name: periodId,
        startTime: `${i + 9}:00`, endTime: `${i + 9}:40` });
      return { ...legacy, periodId, teacherId: "eng", teacherName: "English teacher" };
    });
    for (const slot of slots.slice(0, 6)) await assignSlot("admin", slot);
    await assignSlot("admin", { ...slots[0], room: "Hall" });
    await expect(assignSlot("admin", slots[6])).rejects.toThrow(/daily limit on Monday/);
    const base = await loadTimetableDraftInputs();
    await expect(publishTimetableDraft("admin", { slots, issues: [], plan: [] }, base)).rejects.toThrow(/daily limit/);
    const week = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].flatMap((day) =>
      slots.slice(0, 6).map((slot) => ({ ...slot, day })));
    await expect(publishTimetableDraft("admin", { slots: week, issues: [], plan: [] }, base)).rejects.toThrow(/weekly limit/);
    expect((await loadTimetableDraftInputs()).revision).toBe(base.revision);
  });

  it("keeps the active timetable when a preview is missing a requested practical double", async () => {
    const base = await loadTimetableDraftInputs();
    const draft = { ...createDraft(1, "SCI"), issues: [{ missingDouble: true, unscheduled: 0 }] };
    await expect(publishTimetableDraft("admin", draft, base)).rejects.toThrow(/requested double/);
    expect(await getMasterTimetable(true)).toEqual([{ ...legacy, id: "legacy-slot" }]);
  });

  it("keeps the extra weekly period on its configured day after saving and sharing", async () => {
    const id = await addPeriod("admin", { name: "Weekly session", weekday: "Friday", startTime: "07:20", endTime: "08:00" });
    const period = (await listPeriods(true)).find((p) => p.id === id);
    const ppi = { ...legacy, periodId: id, subjectCode: "PPI", isActivity: true };
    await expect(assignSlot("admin", ppi)).rejects.toThrow(/available on Monday/);
    await assignSlot("admin", { ...ppi, day: "Friday" });
    const slots = await getMasterTimetable(true);
    const { payload } = await createSharedTimetable("admin", { slots, periods: [period] });
    expect(payload.periods[0].weekday).toBe("Friday");
    expect(payload.slots.find((s) => s.periodId === id)).toMatchObject({ day: "Friday", subjectCode: "PPI" });
  });

  it.each([null, "0042"])("creates a timetable share only after confirming access (%s)", async (pin) => {
    const close = timetableView.openShareTimetableModal({ title: "Master timetable", subTitle: "JSS", profile: { uid: "admin" } });
    const modal = document.querySelector(".modal");
    const create = modal.querySelector('button[type="submit"]');
    const shares = () => [...firestore.docs].filter(([path]) => path.startsWith("shared_timetables/"));
    expect(create.disabled).toBe(true);
    expect(shares()).toEqual([]);
    expect(modal.textContent).not.toContain("Link ready");
    const choice = modal.querySelector(`[name="share-access"][value="${pin ? "pin" : "public"}"]`);
    choice.checked = true;
    choice.dispatchEvent(new Event("change", { bubbles: true }));
    if (pin) {
      const input = modal.querySelector("#share-timetable-pin");
      expect(input.disabled).toBe(false);
      input.value = "123";
      create.click();
      expect(shares()).toEqual([]);
      input.value = pin;
    }
    expect(shares()).toEqual([]);
    create.click();
    await vi.waitFor(() => expect(modal.querySelector('[role="status"]')?.textContent).toBe("Link ready"));
    expect(shares()).toHaveLength(1);
    expect(shares()[0][1]).toMatchObject({ pin, type: "master" });
    expect(modal.querySelector("details").open).toBe(false);
    expect(modal.querySelector('[aria-label="Public timetable link"]').value).toContain(shares()[0][1].id);
    close({ immediate: true });
  });

  it("allows the school to add a morning period to correct a legacy afternoon Maths timetable", async () => {
    firestore.docs.set("periods/late", { schoolId: "school", name: "Afternoon", startTime: "13:00", endTime: "13:40" });
    firestore.docs.set("timetable_slots/legacy-slot", { ...legacy, subjectCode: "MATH", periodId: "late" });
    const id = await addPeriod("admin", { name: "Extra morning session", startTime: "07:20", endTime: "08:00" });
    await assignSlot("admin", { ...legacy, subjectCode: "MATH", periodId: id }, { removePeriodIds: ["late"] });
    expect(await getMasterTimetable(true)).toMatchObject([{ subjectCode: "MATH", periodId: id }]);
  });

  it("switches all batches together and rejects another draft based on the old revision", async () => {
    const base = await loadTimetableDraftInputs();
    await publishTimetableDraft("admin", createDraft(451, "MATH"), base);
    await expect(publishTimetableDraft("admin", createDraft(1, "SCI"), base)).rejects.toThrow("changed while you were working");
    const active = await getMasterTimetable(true);
    expect(active).toHaveLength(451);
    expect(active.every((slot) => slot.subjectCode === "MATH")).toBe(true);
    expect(firestore.docs.size).toBe(453);
  });

  it("stores the approved lessons as one weekly document per stream", async () => {
    const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
    for (let i = 1; i < 8; i++) {
      firestore.docs.set(`periods/p${i + 1}`, { schoolId: "school", name: `Period ${i + 1}`,
        startTime: `${8 + i}:00`, endTime: `${8 + i}:40` });
    }
    const slots = Array.from({ length: 7 }, (_, index) => days.flatMap((day) =>
      Array.from({ length: 8 }, (_, period) => ({
        ...legacy, stream: `Stream ${index + 1}`, day, periodId: `p${period + 1}`,
      })))).flat();
    await publishTimetableDraft("admin", { slots, issues: [], plan: [] }, await loadTimetableDraftInputs());
    const weeks = [...firestore.docs.values()].filter((record) => record.kind === "class_week");
    expect(weeks).toHaveLength(7);
    expect(weeks.every(({ lessons }) => lessons.length === 40 && lessons.every((slot) => !("stream" in slot)))).toBe(true);
    expect(firestore.docs.size).toBe(16);
    const active = await getMasterTimetable(true);
    expect(active).toHaveLength(280);
    expect(new Set(active.map(({ id }) => id)).size).toBe(280);
    expect(active.some((slot) => slot.stream === "Stream 7" && slot.day === "Friday")).toBe(true);
  });

  it("edits legacy generations by migrating just the affected class and keeps double lessons editable", async () => {
    const generation = "existing";
    firestore.docs.set("timetable_slots/school__timetable_state", { schoolId: "school", generation, revision: "before" });
    firestore.docs.set("timetable_slots/legacy-slot", { ...legacy, generation });
    const unrelated = { ...legacy, grade: "Grade 8", generation };
    firestore.docs.set("timetable_slots/unrelated", unrelated);
    firestore.docs.set("periods/p1", { schoolId: "school", name: "Period 1", startTime: "08:00", endTime: "08:40" });
    firestore.docs.set("periods/p2", { schoolId: "school", name: "Period 2", startTime: "08:40", endTime: "09:20" });
    await listPeriods(true);
    expect(await getMasterTimetable(true)).toHaveLength(2);

    await assignDoubleSlot("admin", {
      ...legacy, period1Id: "p1", period2Id: "p2", subjectCode: "SCI", teacherId: "science",
    });
    const week = [...firestore.docs.values()].find((record) => record.kind === "class_week");
    expect(week).toMatchObject({ grade: "Grade 7", stream: "Blue", generation, lessons: [
      { periodId: "p1", isDouble: true }, { periodId: "p2", isDouble: true },
    ] });
    expect(firestore.docs.has("timetable_slots/legacy-slot")).toBe(false);
    expect(firestore.docs.get("timetable_slots/unrelated")).toBe(unrelated);
    expect(Object.keys(await getTeacherTimetable("science"))).toEqual(["Monday_p1", "Monday_p2"]);

    await clearDoubleSlot("admin", "Grade 7", "Blue", "Monday", "p1", "p2");
    expect(await getMasterTimetable()).toEqual([{ ...unrelated, id: "unrelated" }]);
    await clearClassTimetableSlots("admin", "Grade 8", "Blue");
    expect(await getMasterTimetable()).toEqual([]);
  });

  it("automatically opens the lesson plan tooltip once for the admin and school", async () => {
    const context = { profile: { role: "admin", uid: "new-timetable-admin" }, params: { tab: "master" } };
    document.body.append(await timetableView.render(context));
    const generate = [...document.querySelectorAll("button")].find((button) => button.textContent.includes("Generate timetable"));
    const heading = () => document.querySelector(".tt-plan-scope-heading");
    generate.click();
    await vi.waitFor(() => expect(heading()?.hasAttribute("data-tooltip-intro")).toBe(true));

    const modal = heading().closest(".tt-plan-modal");
    modal.querySelector(".modal__close").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(heading().hasAttribute("data-tooltip-intro")).toBe(false);
    modal.querySelector(".modal__close").click();

    generate.click();
    await vi.waitFor(() => expect(heading()).not.toBeNull());
    expect(heading().hasAttribute("data-tooltip-intro")).toBe(false);
    expect(heading().querySelector("button").getAttribute("aria-describedby")).toBe("tt-plan-scope-help");
    heading().closest(".tt-plan-modal").querySelector(".modal__close").click();
  });

  it("previews a draft from the module and replaces the old lessons only on save", async () => {
    firestore.docs.set("periods/p1", { schoolId: "school", name: "Period 1", startTime: "08:00", endTime: "08:40" });
    await getMasterTimetable(true);
    const context = { profile: { role: "admin", uid: "admin" }, params: { tab: "master" } };
    document.body.append(await timetableView.render(context));
    await timetableView.init?.(context);
    const button = (label) => [...document.querySelectorAll("button")].find((node) => node.textContent.includes(label));
    button("Generate timetable").click();
    await vi.waitFor(() => expect(button("Preview timetable")).toBeDefined());
    expect(document.querySelector('input[aria-label="Room for Mathematics"]')).toBeNull();
    const plan = document.querySelector('[aria-label="Weekly lesson allocations"]');
    expect([...plan.querySelectorAll("thead th")].map((header) => header.textContent))
      .toEqual(["Subject", "Periods per week", "Double lesson"]);
    const scope = document.querySelector("#tt-plan-scope");
    const scopeHelp = document.querySelector('[role="tooltip"]');
    expect(scope.getAttribute("aria-describedby").split(" ")).toContain(scopeHelp.id);
    expect(scopeHelp.textContent).toContain("Weekly subject counts can differ by level.");
    expect(scopeHelp.textContent).toContain("Save lesson plan before choosing the next level.");
    const help = document.querySelector('button[aria-describedby="tt-plan-scope-help"]');
    help.click();
    expect(document.activeElement).toBe(help);
    const dismissHelp = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    help.dispatchEvent(dismissHelp);
    expect(dismissHelp.defaultPrevented).toBe(true);
    expect(help.parentElement.hasAttribute("data-tooltip-dismissed")).toBe(true);
    const count = document.querySelector('input[aria-label="Weekly periods for Mathematics"]');
    scope.value = "lowerPrimary";
    scope.dispatchEvent(new Event("change"));
    expect(document.querySelector(".tt-plan-scope-hint").textContent).toContain("No classes are set up for Lower Primary");
    expect(plan.hidden).toBe(true);
    expect(scope.selectedOptions[0].textContent).toBe("Lower Primary · No classes");
    scope.value = "junior";
    scope.dispatchEvent(new Event("change"));
    expect(scope.selectedOptions[0].textContent).toBe("Junior School (JSS) · Needs saving");
    button("Save lesson plan").click();
    await vi.waitFor(() => expect(scope.selectedOptions[0].textContent).toBe("Junior School (JSS) · Saved"));
    expect((await loadTimetableDraftInputs()).levelPlans).toEqual([]);
    scope.value = "0";
    scope.dispatchEvent(new Event("change"));
    const reset = button("Use Junior School (JSS) plan");
    expect(reset.hidden).toBe(true);
    count.value = "4";
    count.dispatchEvent(new Event("input", { bubbles: true }));
    expect(reset.hidden).toBe(false);
    expect(document.querySelector(".tt-plan-allocation").textContent).toContain("4 of 5 weekly periods planned");
    reset.click();
    expect(reset.hidden).toBe(true);
    expect(count.value).toBe("5");
    button("Preview timetable").closest("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(button("Replace saved timetable")).toBeDefined());
    expect(document.querySelector(".tt-draft-chart").textContent).toContain("Mathematics");
    const commits = firestore.commits;
    button("Download draft PDF").click();
    await vi.waitFor(() => expect(triggerBlobDownload).toHaveBeenCalledWith(
      expect.objectContaining({ type: "application/pdf" }), "Draft_Master_Timetable.pdf",
    ));
    expect(firestore.commits).toBe(commits);
    expect((await getMasterTimetable(true))[0].subjectCode).toBe("ENG");
    button("Replace saved timetable").click();
    await vi.waitFor(async () => {
      const active = await getMasterTimetable(true);
      expect(active).toHaveLength(5);
      expect(active.every((slot) => slot.subjectCode === "MATH" && slot.teacherId === "teacher")).toBe(true);
    });
  });

  it("defaults to JSS and scopes the master chart and Excel export to the selected group", async () => {
    listClasses.mockResolvedValueOnce([
      { grade: "PP2", streams: [] }, { grade: "Grade 3", streams: [] },
      { grade: "Grade 6", streams: [] }, { grade: "Grade 7", streams: ["Blue"] },
    ]);
    firestore.docs.set("timetable_slots/primary", { ...legacy, grade: "Grade 6", stream: "", subjectCode: "SCI-TECH" });
    await listPeriods(true);
    await getMasterTimetable(true);
    triggerBlobDownload.mockClear();
    document.body.append(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "master" } }));
    const scope = (label) => [...document.querySelectorAll('[aria-label="Master timetable scope"] button')]
      .find((button) => button.textContent === label);
    const rows = () => [...new Set([...document.querySelectorAll(".tt-chart-class[scope=row]")].map((row) => row.textContent))];
    expect(scope("JSS").getAttribute("aria-pressed")).toBe("true");
    expect(rows()).toEqual(["Grade 7 Blue"]);

    scope("Primary").click();
    expect(rows()).toEqual(["Grade 3", "Grade 6"]);
    [...document.querySelectorAll("button")].find((button) => button.textContent.includes("Export Excel (.xlsx)")).click();
    await vi.waitFor(() => expect(triggerBlobDownload).toHaveBeenCalledWith(expect.any(Blob), expect.stringContaining("Primary")));
    const [blob] = triggerBlobDownload.mock.calls[0];
    const XLSX = await import("xlsx/xlsx.mjs");
    const workbook = XLSX.read(await blob.arrayBuffer());
    const flat = XLSX.utils.sheet_to_json(workbook.Sheets["All Lessons Flat"]);
    expect(flat.map(({ Grade }) => Grade)).toEqual(["Grade 6"]);

    scope("Combined").click();
    expect(rows()).toEqual(["PP2", "Grade 3", "Grade 6", "Grade 7 Blue"]);
  });

  it("takes the user from a 41-of-40 warning to Upper Primary suggestions while preserving the Grade 7 plan", async () => {
    const courses = starterLearningAreas("both");
    const classes = [{ grade: "Grade 7", streams: [] }, { grade: "Grade 5", streams: [] }];
    listClasses.mockResolvedValueOnce(classes);
    listSubjects.mockResolvedValueOnce(courses);
    DEFAULT_PERIODS.forEach((period, i) => firestore.docs.set(`periods/p${i + 1}`, { ...period, schoolId: "school" }));
    await listPeriods(true);
    const shared = defaultTimetablePlan(courses, "Grade 7");
    const upper = defaultTimetablePlan(courses, "Grade 5").map((item) => {
      if (item.code === "UP-CRA") return { ...item, count: 10 };
      if (item.code === "AGR") return { ...item, count: 7, double: true };
      return item;
    });
    firestore.docs.set("timetable_slots/school__timetable_state", {
      schoolId: "school", plan: shared, levelPlans: [{ stage: "upperPrimary", plan: upper }],
      cohortPlans: [{ grade: "Grade 7", plan: shared }],
    });
    document.body.append(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "master" } }));
    const button = (label) => [...document.querySelectorAll("button")].find((n) => n.textContent.includes(label));
    button("Generate timetable").click();
    await vi.waitFor(() => expect(button("Review Upper Primary")).toBeDefined());
    const status = document.querySelector(".tt-plan-allocation");
    expect(status.textContent).toContain("Grade 5 has 41 lessons planned for 40 available periods.");
    expect(status.textContent).toContain("1 lesson won’t fit this week.");
    expect(button("Preview timetable").disabled).toBe(true);
    button("Review Upper Primary").click();
    button("Use Upper Primary suggestions").click();
    expect(status.textContent).toContain("34 of 40 weekly periods planned");
    expect(button("Preview timetable").disabled).toBe(false);
    expect(document.querySelector('[aria-label="Weekly periods for Pre-Technical Studies"]').closest("tr").hidden).toBe(true);
    button("Preview timetable").click();
    await vi.waitFor(() => expect(document.querySelector(".tt-plan-review")?.textContent).toContain("74 of 74 requested lessons placed"));
    expect(firestore.docs.get("timetable_slots/school__timetable_state").plan).toEqual(shared);
  });

  it("saves only the selected lesson plan before previewing and publishing the full timetable", async () => {
    listClasses.mockResolvedValueOnce([
      { grade: "Grade 2", streams: [] }, { grade: "Grade 5", streams: [] },
      { grade: "Grade 6", streams: ["Blue", "Green"] }, { grade: "Grade 7", streams: ["Blue"] },
    ]);
    listSubjects.mockResolvedValueOnce(starterLearningAreas("both").filter(({ code }) => ["MATH", "MATH-ACT"].includes(code)));
    firestore.docs.set("timetable_slots/school__timetable_state", {
      schoolId: "school", plan: ["MATH", "MATH-ACT"].map((code) => ({ code, count: 5, double: false, room: "" })),
      levelPlans: [],
      cohortPlans: [{ grade: "Grade 6", stream: "Blue", plan: [{ code: "MATH", count: 1, double: false, room: "" }] }],
    });
    firestore.docs.set("periods/lower", { schoolId: "school", name: "Period 1",
      startTime: "08:00", endTime: "08:30", curriculumStage: "lowerPrimary" });
    firestore.docs.set("periods/junior", { schoolId: "school", name: "Period 1",
      startTime: "08:40", endTime: "09:20", curriculumStage: "junior" });
    await listPeriods(true);
    document.body.append(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "master" } }));
    const button = label => [...document.querySelectorAll("button")].find(node => node.textContent.includes(label));
    button("Generate timetable").click();
    await vi.waitFor(() => expect(button("Preview timetable")).toBeDefined());
    const picker = document.querySelector("#tt-plan-scope");
    expect(picker.value).toBe("");
    expect(picker.options[0].textContent).toBe("All levels");
    expect(document.querySelector(".tt-plan-scope-hint").textContent).toContain("school-wide defaults");
    expect(document.querySelector(".tt-plan-bell-hint").textContent).toBe(
      "Bell schedules from Period Configuration · Lower Primary · Upper Primary (uses shared bell schedule) · Junior School (JSS)",
    );
    const plans = [
      ["Lower Primary", "Lower Primary", "Mathematical Activities", 2],
      ["Upper Primary", "Shared bell schedule", "Mathematics", 3],
      ["Junior School (JSS)", "Junior School (JSS)", "Mathematics", 4],
    ];
    const select = (name) => {
      const option = [...picker.options].find(node => node.textContent.split(" · ")[0] === name);
      picker.value = option.value;
      picker.dispatchEvent(new Event("change"));
      return option;
    };
    for (const [name, bell, subjectName, count] of plans) {
      expect(select(name).parentElement).toBe(picker);
      expect(document.querySelector(".tt-plan-bell-hint").textContent).toBe(`${bell} · 5 teaching periods per week`);
      const input = document.querySelector(`[aria-label="Weekly periods for ${subjectName}"]`);
      input.value = String(count);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      if (name === "Upper Primary") {
        const saveStatus = document.querySelector('.tt-plan-scope [role="status"]');
        expect(saveStatus.textContent).toBe("Unsaved changes");
        expect(picker.selectedOptions[0].textContent).toBe("Upper Primary · Needs saving");
        firestore.failAt = firestore.commits + 1;
        button("Save lesson plan").click();
        await vi.waitFor(() => expect(document.querySelector(".tt-plan-error").textContent).toBe("Interrupted write"));
        expect(saveStatus.textContent).toBe("Unsaved changes");
        button("Save lesson plan").click();
        await vi.waitFor(() => expect(saveStatus.textContent).toBe("Lesson plan saved"));
        expect(picker.selectedOptions[0].textContent).toBe("Upper Primary · Saved");
        expect([...picker.options].find(({ value }) => value === "lowerPrimary").textContent).toBe("Lower Primary · Needs saving");
        const saved = await loadTimetableDraftInputs();
        expect(saved.savedPlanLevels).toEqual(["upperPrimary"]);
        expect(saved.levelPlans.map(({ stage }) => stage)).toEqual(["upperPrimary"]);
        expect(saved.levelPlans[0].plan.find(({ code }) => code === "MATH").count).toBe(3);
        expect(saved.slots).toEqual([{ ...legacy, id: "legacy-slot" }]);
      }
    }
    expect(select("Grade 6 Blue").parentElement.label).toBe("Class exceptions · Upper Primary");
    const input = document.querySelector('[aria-label="Weekly periods for Mathematics"]');
    expect(input.value).toBe("1");
    expect(button("Use Upper Primary plan").hidden).toBe(false);
    input.value = "2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    button("Save lesson plan").click();
    await vi.waitFor(async () => {
      const saved = await loadTimetableDraftInputs();
      expect(saved.cohortPlans).toHaveLength(1);
      expect(saved.cohortPlans[0]).toMatchObject({ grade: "Grade 6", stream: "Blue" });
      expect(saved.cohortPlans[0].plan.find(({ code }) => code === "MATH").count).toBe(2);
      expect(saved.levelPlans.map(({ stage }) => stage)).toEqual(["upperPrimary"]);
      expect(button("Save lesson plan")).toBeDefined();
    });
    select("Grade 6 Green");
    expect(input.value).toBe("3");
    button("Preview timetable").click();
    await vi.waitFor(() => expect(button("Replace saved timetable")).toBeDefined());
    const previewScope = document.querySelector("#tt-draft-scope");
    previewScope.value = "combined";
    previewScope.dispatchEvent(new Event("change"));
    triggerBlobDownload.mockClear();
    button("Download draft PDF").click();
    await vi.waitFor(() => expect(triggerBlobDownload).toHaveBeenCalledOnce());
    const [draftPdf] = triggerBlobDownload.mock.calls[0];
    expect((await draftPdf.text()).match(/\/Type \/Page\b/g)).toHaveLength(3);
    button("Replace saved timetable").click();
    await vi.waitFor(async () => {
      const slots = await getMasterTimetable(true);
      expect(slots).toHaveLength(14);
      expect(slots.filter(slot => slot.periodId === "lower")).toHaveLength(2);
      expect(slots.filter(slot => slot.periodId === "junior")).toHaveLength(4);
      expect(slots.filter(slot => slot.periodId === "p1" && slot.grade === "Grade 5")).toHaveLength(3);
      expect(slots.filter(slot => slot.periodId === "p1" && slot.stream === "Green")).toHaveLength(3);
      expect(slots.filter(slot => slot.periodId === "p1" && slot.stream === "Blue")).toHaveLength(2);
    });
    const saved = await loadTimetableDraftInputs();
    expect(saved.savedPlanLevels).toEqual(["lowerPrimary", "upperPrimary", "junior"]);
    expect(saved.levelPlans.map(({ stage, plan }) => [stage, plan.map(({ code, count }) => [code, count])])).toEqual([
      ["lowerPrimary", [["MATH-ACT", 2], ["MATH", 5]]],
      ["upperPrimary", [["MATH-ACT", 5], ["MATH", 3]]],
      ["junior", [["MATH-ACT", 5], ["MATH", 4]]],
    ]);
    expect(saved.cohortPlans).toMatchObject([{ grade: "Grade 6", stream: "Blue", plan: [{ code: "MATH", count: 2 }] }]);
    await vi.waitFor(() => expect(button("Combined")).toBeDefined());
    button("Combined").click();
    triggerBlobDownload.mockClear();
    button("Download master PDF").click();
    await vi.waitFor(() => expect(triggerBlobDownload).toHaveBeenCalledOnce());
    const [masterPdf, filename] = triggerBlobDownload.mock.calls[0];
    expect(filename).toContain("Combined");
    expect((await masterPdf.text()).match(/\/Type \/Page\b/g)).toHaveLength(3);
  });

  it("filters manual lesson choices and class plan rows by curriculum", async () => {
    listClasses.mockResolvedValueOnce([{ grade: "Grade 5", streams: [] }, { grade: "Grade 7", streams: ["Blue"] }]);
    listSubjects.mockResolvedValueOnce([
      { code: "SCI-TECH", name: "Science and Technology", curriculumStages: ["upperPrimary"] },
      { code: "SCI", name: "Integrated Science", curriculumStages: ["junior"] },
    ]);
    await listPeriods(true);
    await getMasterTimetable(true);
    document.body.append(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "master" } }));
    const lesson = [...document.querySelectorAll(".tt-chart-cell-button")].find((node) => node.textContent.includes("ENG"));
    lesson.click();
    await vi.waitFor(() => expect(document.querySelector(".tt-slot-modes")).not.toBeNull());
    const editor = document.querySelector(".tt-slot-modes").closest("form");
    const options = [...editor.querySelectorAll("select option")].map(({ value }) => value);
    expect(options).toContain("SCI");
    expect(options).not.toContain("SCI-TECH");
    const overlay = editor.closest(".modal-backdrop");
    overlay.click();

    const button = [...document.querySelectorAll("button")].find((n) => n.textContent.includes("Generate timetable"));
    button.click();
    await vi.waitFor(() => expect(document.querySelector("#tt-plan-scope")).not.toBeNull());
    const scope = document.querySelector("#tt-plan-scope");
    scope.value = "upperPrimary";
    scope.dispatchEvent(new Event("change"));
    const visible = [...document.querySelectorAll(".tt-plan-table tbody tr:not([hidden])")].map((row) =>
      row.querySelector("th").textContent);
    expect(visible).toEqual(["Science and Technology"]);
  });

  it("shows and suggests only the matching starter subjects even for older subject records", async () => {
    listClasses.mockResolvedValueOnce(["Grade 2", "Grade 5", "Grade 7"].map((grade) => ({ grade, streams: [] })));
    listSubjects.mockResolvedValueOnce(starterLearningAreas("both").map(({ code, name }) => ({
      code, name: code === "AGR" ? "Agriculture" : code === "CRA" ? "Creative Arts" : name,
      ...(code === "SCI" ? { curriculumStages: ["upperPrimary", "junior"] } : {}),
    })));
    DEFAULT_PERIODS.forEach((period, index) => firestore.docs.set(`periods/p${index + 1}`, { ...period, schoolId: "school" }));
    await listPeriods(true);
    document.body.append(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "master" } }));
    const button = (label) => [...document.querySelectorAll("button")].find((node) => node.textContent.includes(label));
    button("Generate timetable").click();
    await vi.waitFor(() => expect(button("Preview timetable")).toBeDefined());
    const scope = document.querySelector("#tt-plan-scope");
    const expected = [
      ["lowerPrimary", "Lower Primary", {
        English: 5, Kiswahili: 4, CRE: 3, "Mathematical Activities": 5,
        "Environmental Activities": 4, "Creative Activities": 7,
      }],
      ["upperPrimary", "Upper Primary", {
        English: 5, Kiswahili: 4, CRE: 3, Mathematics: 5, "Science and Technology": 4,
        "Agriculture and Nutrition": 4, "Social Studies": 3, "Creative Arts": 6,
      }],
      ["junior", "Junior School (JSS)", {
        English: 5, Kiswahili: 4, CRE: 4, Mathematics: 5, "Integrated Science": 5,
        "Agriculture and Nutrition": 4, "Social Studies": 4, "Creative Arts and Sports": 5, "Pre-Technical Studies": 4,
      }],
    ];
    for (const [stage, label, counts] of expected) {
      scope.value = stage;
      scope.dispatchEvent(new Event("change"));
      document.querySelector('[aria-label="Weekly periods for English"]').value = "1";
      button(`Use ${label} suggestions`).click();
      const rows = [...document.querySelectorAll(".tt-plan-table tbody tr:not([hidden])")];
      expect(Object.fromEntries(rows.map((row) => [row.querySelector("th").textContent, Number(row.querySelector("input").value)])))
        .toEqual(counts);
    }
    button("Preview timetable").click();
    await vi.waitFor(() => expect(document.querySelector(".tt-plan-review")?.textContent).toContain("102 of 102 requested lessons placed"));
  });

  it("opens the editor without null text and keeps a marked free slot when previewing", async () => {
    firestore.docs.set("periods/p1", { schoolId: "school", name: "Period 1", startTime: "08:00", endTime: "08:40" });
    await listPeriods(true);
    await getMasterTimetable(true);
    document.body.append(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "master" } }));
    const lesson = [...document.querySelectorAll(".tt-chart-cell-button")].find((node) => node.textContent.includes("ENG"));
    lesson.click();
    await vi.waitFor(() => expect(document.querySelector(".tt-slot-modes")).not.toBeNull());
    const editor = document.querySelector(".tt-slot-modes").closest("form");
    expect(editor.textContent).not.toMatch(/\bnull\b/);
    [...editor.querySelectorAll(".tt-slot-modes button")].find((node) => node.textContent.includes("Free period")).click();
    expect(editor.querySelector('button[type="submit"]').textContent).toContain("Mark as free");
    editor.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector(".tt-chart-lesson").textContent).toBe("Free period"));
    expect((await getMasterTimetable(true))[0]).toMatchObject({
      isFree: true, subjectName: "Free period", teacherId: "", room: "", periodId: "p1",
    });

    const button = (label) => [...document.querySelectorAll("button")].find((node) => node.textContent.includes(label));
    button("Generate timetable").click();
    await vi.waitFor(() => expect(button("Preview timetable")).toBeDefined());
    const input = document.querySelector('input[aria-label="Weekly periods for Mathematics"]');
    input.value = "2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(document.querySelector(".tt-plan-allocation").textContent).toContain("2 of 4 weekly periods");
    button("Preview timetable").closest("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector(".tt-draft-chart").textContent).toContain("Free period"));
    expect(document.querySelector(".tt-plan-review").textContent).toContain("2 of 2 requested lessons placed");
    button("Replace saved timetable").click();
    await vi.waitFor(async () => {
      const slots = await getMasterTimetable(true);
      expect(slots).toHaveLength(3);
      expect(slots.find((slot) => slot.day === "Monday").isFree).toBe(true);
    });
  });

  it("reports assigned periods separately from unstaffed lessons and searches scheduled subjects", async () => {
    firestore.docs.set("periods/p1", { schoolId: "school", name: "Period 1", startTime: "08:00", endTime: "08:40" });
    firestore.docs.set("timetable_slots/legacy-slot", { ...legacy, subjectCode: "MATH", teacherId: "teacher" });
    firestore.docs.set("timetable_slots/arts", {
      ...legacy, day: "Tuesday", subjectCode: "CRA", subjectName: "Creative Arts", teacherId: "teacher",
    });
    firestore.docs.set("timetable_slots/unstaffed", { ...legacy, day: "Wednesday" });
    firestore.docs.set("timetable_slots/free", { ...legacy, day: "Thursday", subjectCode: "FREE", isFree: true });
    firestore.docs.set("timetable_slots/study", { ...legacy, day: "Friday", subjectCode: "STUDY" });
    await listPeriods(true);
    await getMasterTimetable(true);
    document.body.append(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "master" } }));
    [...document.querySelectorAll("button")].find((node) => node.textContent.includes("Workload Analytics")).click();

    const modal = document.querySelector(".tt-workload-modal");
    expect([...modal.querySelectorAll(".tt-workload-metrics > div")].map((node) => [
      node.querySelector("dt").textContent, node.querySelector("dd").textContent,
    ])).toEqual([
      ["Assigned periods", "2"], ["Need a teacher", "1"],
      ["Teachers assigned", "1 / 1"], ["Avg per assigned teacher", "2.0"],
    ]);
    expect([...modal.querySelectorAll(".tt-workload-days dd")].map((node) => node.textContent))
      .toEqual(["1", "1", "0", "0", "0"]);

    const search = modal.querySelector("#tt-workload-search");
    search.value = "Creative Arts Grade 7 Blue";
    search.dispatchEvent(new Event("input"));
    expect(modal.querySelector(".tt-workload-card h4").textContent).toBe("A. Mwangi");
    search.value = "Missing teacher";
    search.dispatchEvent(new Event("input"));
    expect(modal.querySelector(".tt-workload-card")).toBeNull();
    expect(modal.querySelector(".tt-workload-empty").hidden).toBe(false);
    modal.querySelector('[aria-label="Close"]').click();
  });

  it("keeps the other half of a double and blocks a double from overwriting a marked free period", async () => {
    firestore.docs.set("periods/p1", { schoolId: "school", name: "Period 1", startTime: "08:00", endTime: "08:40" });
    firestore.docs.set("periods/p2", { schoolId: "school", name: "Period 2", startTime: "08:40", endTime: "09:20" });
    await listPeriods(true);
    const assignment = { grade: legacy.grade, stream: legacy.stream, day: legacy.day, subjectCode: "SCI", subjectName: "Science" };
    const pair = { ...assignment, period1Id: "p1", period2Id: "p2" };
    await assignDoubleSlot("admin", pair);
    await markSlotFree("admin", { ...assignment, periodId: "p2" });
    const slots = await getMasterTimetable(true);
    expect(slots).toMatchObject([
      { periodId: "p1", subjectCode: "SCI", isDouble: false },
      { periodId: "p2", isFree: true, isDouble: false },
    ]);
    await expect(assignDoubleSlot("admin", pair)).rejects.toThrow("The second period is marked free");
    const { payload } = await createSharedTimetable("admin", { slots });
    expect(payload.slots[1]).toMatchObject({ periodId: "p2", isFree: true });
  });

  it("persists the room switch and brings back room names in the master view", async () => {
    firestore.docs.set("periods/p1", { schoolId: "school", name: "Period 1", startTime: "08:00", endTime: "08:40" });
    firestore.docs.set("timetable_slots/legacy-slot", { ...legacy, room: "Science Lab" });
    await getMasterTimetable(true);
    document.body.append(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "periods" } }));
    const toggle = document.querySelector('[role="switch"]');
    expect(toggle.checked).toBe(false);
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await vi.waitFor(async () => {
      expect(toggle.disabled).toBe(false);
      expect(await getTimetableRoomMode()).toBe(true);
    });
    document.querySelector('[data-tab="master"]').click();
    await vi.waitFor(() => expect(document.querySelector(".tt-chart").textContent).toContain("Science Lab"));
    await setTimetableRoomMode("admin", false);
    document.body.replaceChildren(await timetableView.render({ profile: { role: "admin", uid: "admin" }, params: { tab: "master" } }));
    expect(document.querySelector(".tt-chart").textContent).not.toContain("Science Lab");
    expect((await getMasterTimetable())[0].room).toBe("Science Lab");
  });

  it("checks named room bookings only when enabled and preserves rooms during ordinary edits", async () => {
    firestore.docs.set("periods/p1", { schoolId: "school", name: "Period 1", startTime: "08:00", endTime: "08:40" });
    firestore.docs.set("timetable_slots/legacy-slot", { ...legacy, room: "Science Lab" });
    const parallel = { ...legacy, stream: "East", subjectCode: "SCI", room: "Science Lab" };
    await assignSlot("admin", parallel);
    await assignSlot("admin", { ...legacy, teacherId: "english", room: "" });
    const active = await getMasterTimetable(true);
    expect(active.find(({ stream }) => stream === "East").room).toBe("");
    expect(active.find(({ stream }) => stream === "Blue").room).toBe("Science Lab");
    await setTimetableRoomMode("admin", true);
    await expect(assignSlot("admin", parallel)).rejects.toThrow('Room "Science Lab" is already booked');
    await setTimetableRoomMode("admin", false);
  });

  it("takes new share snapshots using the saved room setting", async () => {
    const slots = [{ ...legacy, room: "Science Lab" }];
    const implicit = await createSharedTimetable("admin", { slots });
    expect(implicit.payload.useNamedRooms).toBe(false);
    expect(implicit.payload.slots[0].room).toBe("");
    await setTimetableRoomMode("admin", true);
    const named = await createSharedTimetable("admin", { slots });
    expect(named.payload.useNamedRooms).toBe(true);
    expect(named.payload.slots[0].room).toBe("Science Lab");
    await setTimetableRoomMode("admin", false);
  });
});
