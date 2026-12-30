import { el, formatDate } from "../utils.js";
import {
  newsletterLayout, newsletterMessage, newsletterPaper, newsletterPhotoPosition,
} from "../services/newsletter-format.js";

function brandColor(value, fallback) {
  return /^#[0-9a-f]{6}$/i.test(value || "") ? value : fallback;
}

function story({ title, body, imageUrl, photoPosition }, intro = false) {
  return el("section", {
    class: intro ? "nl-message" : `nl-story${imageUrl ? " nl-story--" + newsletterPhotoPosition(photoPosition) : ""}`,
  }, [
    imageUrl ? el("img", { class: "nl-story-photo", src: imageUrl, alt: "", decoding: "async" }) : null,
    el("div", { class: "nl-story-copy" }, [
      title ? el("h2", { class: "nl-story-title" }, title) : null,
      body ? el("p", { class: "nl-copy" }, body) : null,
    ]),
  ]);
}

export function buildNewsletterDocument(issue, school = {}) {
  const layout = newsletterLayout(issue.layout);
  const document = el("article", {
    class: `newsletter-doc nl-layout--${layout} nl-paper--${newsletterPaper(issue.paper)}`,
  });
  document.style.setProperty("--nl-brand", brandColor(school.themeColor, "#14538a"));
  document.style.setProperty("--nl-accent", brandColor(school.secondaryColor, "#ad8449"));

  const contacts = [school.address, school.phone, school.email].filter(Boolean);
  const date = issue.publishedAt ? formatDate(issue.publishedAt) : "";
  const edition = [issue.issue, date].filter(Boolean).join(" · ");
  document.append(el("header", { class: "nl-header" }, [
    el("div", { class: "nl-letterhead" }, [
      el("div", { class: "nl-identity" }, [
        school.logoUrl ? el("img", { class: "nl-logo", src: school.logoUrl, alt: "", decoding: "async" }) : null,
        el("div", {}, [
          el("p", { class: "nl-school-name" }, school.schoolName || school.name || "School Newsletter"),
          school.motto ? el("p", { class: "nl-motto" }, school.motto) : null,
        ]),
      ]),
      contacts.length ? el("ul", { class: "nl-contacts" }, contacts.map((value) => el("li", {}, value))) : null,
    ]),
    el("div", { class: "nl-masthead" }, [
      edition ? el("p", { class: "nl-edition" }, edition) : null,
      el("h1", { class: "nl-title" }, issue.title || "Untitled newsletter"),
    ]),
  ]));

  if (issue.heroImageUrl) document.append(el("img", { class: "nl-cover", src: issue.heroImageUrl, alt: "", decoding: "async" }));
  const message = newsletterMessage(issue);
  if (message) {
    const leadership = school.principalTitle || "Principal";
    const opening = story({
      title: issue.principalMessage ? `From the ${leadership}` : "", body: message,
    }, true);
    if (issue.principalMessage && school.principalName) {
      opening.querySelector(".nl-story-copy").append(el("p", { class: "nl-signoff" }, school.principalName));
    }
    document.append(opening);
  }
  for (const section of issue.sections || []) {
    if (section.title || section.body || section.imageUrl) document.append(story(section));
  }
  document.append(el("footer", { class: "nl-footer" }, [
    school.schoolName || school.name || null,
    issue.issue ? el("span", {}, issue.issue) : null,
  ]));
  return document;
}

export function printNewsletterDocument(document) {
  const body = document.ownerDocument.body;
  const printRoot = el("div", { class: "nl-print-root" }, document.cloneNode(true));
  const cleanup = () => {
    printRoot.remove();
    body.classList.remove("newsletter-printing");
    window.removeEventListener("afterprint", cleanup);
  };
  body.append(printRoot);
  body.classList.add("newsletter-printing");
  window.addEventListener("afterprint", cleanup, { once: true });
  try {
    window.print();
  } catch (error) {
    cleanup();
    throw error;
  }
}
