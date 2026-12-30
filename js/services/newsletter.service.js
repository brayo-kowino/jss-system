// Newsletters collection.
// newsletters/{id}: { schoolId, title, issue, body, heroImageUrl,
//   principalMessage, layout, paper, sections: [{ title, body, imageUrl, photoPosition }],
//   status: "draft"|"published", createdBy, createdAt, publishedAt }
//

import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  serverTimestamp,
} from "./firestore.js";
import { confirmedRows, releaseReads } from "./navigation-reads.js";
import { db } from "../firebase-config.js";
import { logAction } from "./audit.service.js";
import { getCurrentSchoolId } from "./auth.service.js";
import { uploadToCloudinary } from "./cloudinary.service.js";
import { newsletterLayout, newsletterPaper } from "./newsletter-format.js";

export async function listNewsletters() {
  const rows = await confirmedRows("newsletters", [], query(collection(db, "newsletters"), where("schoolId", "==", getCurrentSchoolId())));
  return rows.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
}

export async function createNewsletter(userId, { title, issue, body, heroImageUrl, principalMessage, sections, layout, paper }) {
  const ref_ = await addDoc(collection(db, "newsletters"), {
    schoolId: getCurrentSchoolId(),
    title,
    issue: issue || "",
    body: body || "",
    heroImageUrl: heroImageUrl || "",
    principalMessage: principalMessage || "",
    sections: sections || [],
    layout: newsletterLayout(layout),
    paper: newsletterPaper(paper),
    status: "draft",
    createdBy: userId,
    createdAt: serverTimestamp(),
    publishedAt: null,
  });
  releaseReads("newsletters");
  await logAction(userId, "create_newsletter", "newsletters", ref_.id);
  return ref_.id;
}

export async function updateNewsletter(userId, id, { title, issue, body, heroImageUrl, principalMessage, sections, layout, paper }) {
  await updateDoc(doc(db, "newsletters", id), {
    title,
    issue: issue || "",
    body: body || "",
    heroImageUrl: heroImageUrl || "",
    principalMessage: principalMessage || "",
    sections: sections || [],
    ...(layout === undefined ? {} : { layout: newsletterLayout(layout) }),
    ...(paper === undefined ? {} : { paper: newsletterPaper(paper) }),
  });
  releaseReads("newsletters");
  await logAction(userId, "update_newsletter", "newsletters", id);
}

// Uploads an image (hero photo or a section photo) for a newsletter and
// returns its hosted URL.
export function uploadNewsletterImage(file) {
  return uploadToCloudinary(file, `schools/${getCurrentSchoolId()}/newsletters`);
}

export async function setNewsletterStatus(userId, id, status) {
  await updateDoc(doc(db, "newsletters", id), {
    status,
    publishedAt: status === "published" ? serverTimestamp() : null,
  });
  releaseReads("newsletters");
  await logAction(userId, status === "published" ? "publish_newsletter" : "unpublish_newsletter", "newsletters", id);
}

export async function deleteNewsletter(userId, id) {
  await deleteDoc(doc(db, "newsletters", id));
  releaseReads("newsletters");
  await logAction(userId, "delete_newsletter", "newsletters", id);
}
