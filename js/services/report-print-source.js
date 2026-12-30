// Use the CSS and images the preview already has. The PDF iframe uses system
// fonts and never waits for a second copy of a remote stylesheet or photo.
function stylesheetText(sheet) {
  if (!sheet || sheet.disabled) return "";
  let rules;
  try {
    rules = [...sheet.cssRules];
  } catch {
    return "";
  }
  const css = rules.map((rule) => {
    if (rule.type === 3) return stylesheetText(rule.styleSheet);
    if (rule.type === 5) return ""; // @font-face
    return rule.cssText.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")]+))\s*\)/gi, (match, quoted, single, bare) => {
      const value = (quoted ?? single ?? bare).trim();
      return /^(data:|#)/i.test(value) ? match : 'url("data:,")';
    });
  }).join("\n");
  const media = sheet.media?.mediaText;
  return media && media !== "all" ? `@media ${media} {\n${css}\n}` : css;
}

function imageData(img) {
  const src = img.currentSrc || img.src;
  if (src?.startsWith("data:")) return src;
  if (!img.complete || !img.naturalWidth || !src) return "";
  try {
    const canvas = img.ownerDocument.createElement("canvas");
    const scale = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    return "";
  }
}

export function preparePrintSource(card, width) {
  const document = card.ownerDocument;
  const css = [...document.styleSheets].map(stylesheetText).join("\n");
  const node = card.cloneNode(true);
  const isReceipt = card.classList.contains("receipt");
  const originals = card.querySelectorAll("img");
  node.querySelectorAll("picture source").forEach(source => source.remove());
  node.querySelectorAll("img").forEach((image, index) => {
    const data = imageData(originals[index]);
    image.removeAttribute("srcset");
    image.removeAttribute("src");
    image.removeAttribute("loading");
    if (data) image.src = data;
    else image.style.visibility = "hidden";
  });
  const sealPlaceholder = isReceipt && node.querySelector(".receipt__logo:not(img), img.receipt__logo:not([src])");
  if (sealPlaceholder) {
    const seal = document.createElement("div");
    seal.className = "receipt__logo";
    seal.style.cssText = "display:flex;align-items:center;justify-content:center;background:var(--color-primary-100);color:var(--color-primary-900);font-weight:700";
    const school = node.querySelector(".receipt__school-name")?.textContent.trim() || "School";
    seal.textContent = school.split(/\s+/, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
    sealPlaceholder.replaceWith(seal);
  }
  // Keep the learner silhouette even when the icon font isn't available.
  node.querySelectorAll(".report-card__photo--placeholder .material-symbols-rounded").forEach((icon) => {
    icon.className = "report-card__pdf-person";
    icon.replaceChildren(document.createElement("i"), document.createElement("i"));
  });
  const remarks = card.querySelectorAll("textarea");
  node.querySelectorAll("textarea").forEach((textarea, index) => { textarea.value = remarks[index].value; });

  const mount = document.createElement("div");
  mount.setAttribute("aria-hidden", "true");
  mount.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;pointer-events:none`;
  mount.append(node);
  (card.parentElement || document.body).append(mount);
  return { node, css, remove: () => mount.remove() };
}

export function applyPrintStyles(clonedDoc, css) {
  const style = clonedDoc.createElement("style");
  style.textContent = css + `
.report-card, .report-card * { font-family: Arial, sans-serif !important; letter-spacing: normal !important; }
.report-card .report-card__cursive-sig { font-family: Georgia, serif !important; font-style: italic; }
.report-card__pdf-person { display:flex; flex-direction:column; align-items:center; gap:4px; color:#74818b; }
.report-card__pdf-person i { display:block; border:2px solid currentColor; }
.report-card__pdf-person i:first-child { width:9px; height:9px; border-radius:50%; }
.report-card__pdf-person i:last-child { width:22px; height:10px; border-radius:11px 11px 3px 3px; }
`;
  clonedDoc.head.append(style);
}
