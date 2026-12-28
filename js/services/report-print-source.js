// Reuse the stylesheets that already styled the preview. The renderer's
// iframe can otherwise request them again and stall before onclone runs.
// Cross-origin sheets (e.g. Google Fonts) can't be read, so their URLs are
// collected in `external` and linked into the iframe instead.
function stylesheetText(sheet, documentUrl, external) {
  if (!sheet || sheet.disabled) return "";
  let rules;
  try {
    rules = [...sheet.cssRules];
  } catch {
    if (sheet.href) external.push({ href: sheet.href, media: sheet.media?.mediaText });
    return "";
  }
  const base = sheet.href || documentUrl;
  const css = rules.map(rule => {
    if (rule.type === 3) return stylesheetText(rule.styleSheet, base, external);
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
  const external = [];
  const css = [...document.styleSheets].map(sheet => stylesheetText(sheet, document.baseURI, external)).join("\n");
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
  return { node, styles: { css, external }, remove: () => mount.remove() };
}

export async function applyReportPrintStyles(clonedDoc, card, { css, external }, timeout) {
  const linksLoaded = external.map(({ href, media }) => new Promise(resolve => {
    const link = clonedDoc.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    if (media) link.media = media;
    link.onload = link.onerror = resolve;
    clonedDoc.head.append(link);
  }));
  const style = clonedDoc.createElement("style");
  style.textContent = css;
  clonedDoc.head.append(style);
  // Arial is installed on the system, so the iframe (which measures the text)
  // and the app's canvas (which paints it) cannot end up with different fonts.
  const safeFont = clonedDoc.createElement("style");
  // Icon fonts are excluded, otherwise icon names such as "person" print as text.
  safeFont.textContent = "*:not([class*='material-']){font-family:Arial,sans-serif!important;letter-spacing:normal!important}";
  clonedDoc.head.append(safeFont);
  console.info("PDF export: Arial safe-font build is running");
  if (!clonedDoc.fonts || timeout <= 0) return;

  // The iframe measures the text but the app's canvas paints it, so the
  // report's fonts must be loaded in both documents.
  const loadFonts = async () => {
    await Promise.all(linksLoaded);
    const used = new Set([card, ...card.querySelectorAll("*")].map(el => {
      const s = clonedDoc.defaultView.getComputedStyle(el);
      return `${s.fontStyle} ${s.fontWeight} 16px ${s.fontFamily}`;
    }));
    await Promise.allSettled([...used].flatMap(font => [
      clonedDoc.fonts.load(font),
      globalThis.document.fonts.load(font),
    ]));
    await clonedDoc.fonts.ready;
  };

  let timer;
  try {
    await Promise.race([
      loadFonts(),
      new Promise(resolve => { timer = setTimeout(resolve, timeout); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}