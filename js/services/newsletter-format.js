export const NEWSLETTER_LAYOUTS = {
  letterhead: { label: "Letterhead", description: "A formal school masthead and full-width stories." },
  magazine: { label: "Magazine", description: "A prominent cover photo and editorial headlines." },
  bulletin: { label: "Bulletin", description: "A compact header and a digest of school updates." },
};

export const NEWSLETTER_PAPERS = { a4: "A4", letter: "US Letter" };
export const NEWSLETTER_PHOTO_POSITIONS = { left: "Photo left", right: "Photo right", wide: "Full-width photo" };

export function newsletterLayout(value) {
  return Object.hasOwn(NEWSLETTER_LAYOUTS, value) ? value : "letterhead";
}

export function newsletterPaper(value) {
  return Object.hasOwn(NEWSLETTER_PAPERS, value) ? value : "a4";
}

export function newsletterPhotoPosition(value) {
  return Object.hasOwn(NEWSLETTER_PHOTO_POSITIONS, value) ? value : "left";
}

export function newsletterMessage(issue) {
  return issue.principalMessage || (!issue.sections?.length ? issue.body : "") || "";
}
