// Reuse the stylesheets that already styled the preview. The renderer's
// iframe can otherwise request them again and stall before onclone runs.
function stylesheetText(sheet, documentUrl) {
  if (!sheet || sheet.disabled) return "";
  let rules;
  try {
    rules = [...sheet.cssRules];
  } catch {
    return "";
  }
  const base = sheet.href || documentUrl;
  const css = rules.map(rule => {
    if (rule.type === 3) return stylesheetText(rule.styleSheet, base);
    return rule.cssText.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")]+))\s*\)/gi, (match, quoted, single, bare) => {
      const value = (quoted ?? single ?? bare).trim();
      if (!value || /^(data:|#)/i.test(value)) return match;
      try {
        return `url(${JSON.stringify(new URL(value, base).href)})`;
      } catch {
        return match;
      }
    });
  }).join("\n");
  const media = sheet.media?.mediaText;
  return media && media !== "all" ? `@media ${media} {\n${css}\n}` : css;
}

function imageData(img) {
  const src = img.currentSrc || img.src;
  if (!img.complete || !img.naturalWidth || !src) return "";
  if (src.startsWith("data:")) return src;
  try {
    const canvas = img.ownerDocument.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d").drawImage(img, 0, 0);
    return canvas.toDataURL("image/png");
  } catch {
    return "";
  }
}

export function prepareReportPrintSource(card) {
  const document = card.ownerDocument;
  const styles = [...document.styleSheets].map(sheet => stylesheetText(sheet, document.baseURI)).join("\n");
  const node = card.cloneNode(true);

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
  const remarks = card.querySelectorAll("textarea");
  node.querySelectorAll("textarea").forEach((textarea, index) => { textarea.value = remarks[index].value; });

  const mount = document.createElement("div");
  mount.setAttribute("aria-hidden", "true");
  mount.style.cssText = "position:fixed;left:-10000px;top:0;width:840px;pointer-events:none";
  mount.append(node);
  (card.parentElement || document.body).append(mount);
  return { node, styles, remove: () => mount.remove() };
}

export async function applyReportPrintStyles(document, card, css, timeout) {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  // Trigger layout before reading the FontFaceSet so it includes the fonts
  // actually used by the report, then cap the time spent waiting for them.
  card.getBoundingClientRect();
  if (!document.fonts || timeout <= 0) return;
  let timer;
  try {
    await Promise.race([
      document.fonts.ready,
      new Promise(resolve => { timer = setTimeout(resolve, timeout); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
