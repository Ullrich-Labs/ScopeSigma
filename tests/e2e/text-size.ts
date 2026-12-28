import type { Page } from "@playwright/test";

// #764: no visible text below 12 px. Every visible, non-empty text node is checked by its parent's computed
// font size (SVG text: times its screen scale); screen-reader-only text is skipped. The customer report keeps its own
// print sizes (ADR-055), so callers leave that page out.
export async function textBelowMinimum(target: Page, minimum = 12) {
  return target.evaluate(min => {
    const found = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim(), element = node.parentElement;
      if (!text || !element || element.closest(".sr-only, script, style, noscript, template, title, desc")) continue;
      if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      if (![...range.getClientRects()].some(rect => rect.width > 1 && rect.height > 1)) continue;
      const ctm = element instanceof SVGGraphicsElement ? element.getScreenCTM() : null;
      // SVG text scales with its viewBox: the rendered size is the computed size times the screen scale.
      const size = parseFloat(getComputedStyle(element).fontSize) * (ctm ? Math.hypot(ctm.a, ctm.b) : 1);
      if (size < min) found.add(`${element.tagName.toLowerCase()}${element.classList.length ? `.${[...element.classList].join(".")}` : ""} ${size}px "${text.slice(0, 40)}"`);
    }
    return [...found].slice(0, 25);
  }, minimum);
}

/** Visible text inside `root` below `minimum` px, skipping elements inside `skip` (helper text allowed at 12 px). */
export async function textBelowIn(target: Page, root: string, minimum: number, skip = "") {
  return target.evaluate(({ root, minimum, skip }) => {
    const found = new Set<string>();
    const roots = [...document.querySelectorAll(root)];
    if (!roots.length) return [`no element matches ${root}`];
    for (const container of roots) {
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent?.trim(), element = node.parentElement;
        if (!text || !element || element.closest(`.sr-only, title, desc${skip ? `, ${skip}` : ""}`)) continue;
        if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        const ctm = element instanceof SVGGraphicsElement ? element.getScreenCTM() : null;
        // SVG text scales with its viewBox: the rendered size is the computed size times the screen scale.
        const size = parseFloat(getComputedStyle(element).fontSize) * (ctm ? Math.hypot(ctm.a, ctm.b) : 1);
        if (size < minimum) found.add(`${element.tagName.toLowerCase()}.${[...element.classList].join(".")} ${size}px "${text.slice(0, 40)}"`);
      }
    }
    return [...found].slice(0, 25);
  }, { root, minimum, skip });
}

/** Visible form fields (input, select, textarea) inside `root` whose text is below `minimum` px. */
export async function fieldsBelow(target: Page, root: string, minimum = 13) {
  return target.locator(root).evaluateAll((containers, min) => containers.flatMap(container =>
    [...container.querySelectorAll<HTMLElement>("input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select, textarea")]
      .filter(field => field.checkVisibility({ checkVisibilityCSS: true }))
      .filter(field => parseFloat(getComputedStyle(field).fontSize) < min)
      .map(field => `${field.tagName.toLowerCase()}[${field.getAttribute("aria-label") ?? field.getAttribute("name") ?? ""}] ${getComputedStyle(field).fontSize}`)), minimum);
}
