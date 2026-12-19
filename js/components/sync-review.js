import { el, toast } from "../utils.js";
import { confirmAction, openModal } from "./modal.js";
import { pendingDrafts, discardDraft, disconnected } from "../services/offline-store.js";
import { refreshSession } from "../services/auth.service.js";
import { getLastKnown, invalidate } from "../services/query-cache.js";

export function reviewDrafts(problem) {
  const body = el("div", { class: "form-stack" });
  if (problem) body.append(el("p", { role: "alert", class: "notice-banner" }, problem));
  const stop = () => close({ immediate: true });
  const close = openModal({ title: "Edits on this device", body,
    onClose: () => window.removeEventListener("shell-closed", stop) });
  window.addEventListener("shell-closed", stop, { once: true });
  for (const { value, revision } of pendingDrafts()) {
    const { kind, changes, schoolId, key } = value;
    const { grade, stream, date, subjectCode, assessmentId } = changes[0].data;
    const students = getLastKnown("students:" + schoolId) || [];
    const names = new Map(students.map(row => [row.id, row.fullName]));
    const exam = getLastKnown("assessments:" + schoolId)?.find(item => item.id === assessmentId);
    const label = kind === "marks" ? [exam?.name || assessmentId, subjectCode].join(" / ") : [grade, stream, date].filter(Boolean).join(" ");
    const details = el("details", {}, [el("summary", {}, label)]);
    const edits = kind === "marks" ? changes.map(({ data }) => [data.studentId, data.score]) : Object.entries(changes[0].data.records);
    for (const [id, status] of edits) {
      details.append(el("p", {}, (names.get(id) || id) + " - " + status));
    }
    const discard = el("button", { type: "button", class: "btn btn--ghost btn--sm" }, "Discard this local draft");
    discard.addEventListener("click", async () => {
      if (!await confirmAction({ title: "Discard edits for " + label + "?", message:
        "This removes the pending edits from this device. Already uploaded records will remain in Firestore.",
        label: "Discard", danger: true })) return;
      try {
        await discardDraft(key, revision);
        invalidate(key);
        close();
        toast("Draft discarded. Reopen the class to load the cloud version.", "info");
      } catch (err) { toast(err.message, "error"); }
    });
    details.append(discard);
    body.append(details);
  }
  if (disconnected()) body.append(el("p", {}, "Edits will retry after you reconnect and your session is verified."));
  else body.append(el("button", { type: "button", class: "btn btn--primary", onClick: async () => {
    close();
    await refreshSession();
  } }, "Retry sync"));
}
