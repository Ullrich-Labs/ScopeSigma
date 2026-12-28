import { test as playwrightTest, expect } from "@playwright/test";

export * from "@playwright/test";

/**
 * #764 text-size guard for every browser test. An init script watches each document the test opens. On load, on
 * resize and after every DOM change (debounced, only the changed subtrees), it checks the computed font size of
 * every visible text node's element. Text below 12 px is reported to the test, and the test fails at teardown.
 * Screen-reader-only text is skipped; SVG text counts at its rendered size (computed size × screen scale). The customer report page keeps its print typography (ADR-055)
 * and is the only page left out.
 */
const MINIMUM_TEXT_PX = 12;

function textGuard(minimum: number) {
  if (/\/baselines\/report/.test(location.pathname)) return;
  const report = (window as unknown as { __reportSmallText?: (items: string[]) => void }).__reportSmallText;
  if (!report) return;
  const seen = new Set<string>();
  let pending = new Set<Node>(), timer: ReturnType<typeof setTimeout> | null = null;
  const scan = (root: Node) => {
    const found: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const visit = (node: Node) => {
      const text = node.textContent?.trim(), element = node.parentElement;
      if (!text || !element || !element.isConnected || element.closest(".sr-only, script, style, noscript, template, title, desc")) return;
      if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
      const range = document.createRange(); range.selectNodeContents(node);
      if (![...range.getClientRects()].some(rect => rect.width > 1 && rect.height > 1)) return;
      const ctm = element instanceof SVGGraphicsElement ? element.getScreenCTM() : null;
      // SVG text scales with its viewBox: the rendered size is the computed size times the screen scale.
      const size = parseFloat(getComputedStyle(element).fontSize) * (ctm ? Math.hypot(ctm.a, ctm.b) : 1);
      if (size >= minimum) return;
      const key = `${location.pathname} ${element.tagName.toLowerCase()}${element.classList.length ? `.${[...element.classList].join(".")}` : ""} ${size}px "${text.slice(0, 40)}"`;
      if (!seen.has(key)) { seen.add(key); found.push(key); }
    };
    if (root.nodeType === Node.TEXT_NODE) visit(root);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) visit(node);
    if (found.length) report(found);
  };
  const flush = () => {
    timer = null;
    const roots = pending; pending = new Set();
    for (const root of roots) {
      if (!root.isConnected) continue;
      let ancestor = root.parentNode;
      while (ancestor && !roots.has(ancestor)) ancestor = ancestor.parentNode;
      if (!ancestor) scan(root);
    }
  };
  // Coalesce changes for 400 ms. Restart once per observer delivery, even for a table with thousands of changes.
  const schedule = () => { if (timer) clearTimeout(timer); timer = setTimeout(flush, 400); };
  const queue = (node: Node) => { pending.add(node); schedule(); };
  (window as unknown as { __flushTextGuard?: () => void }).__flushTextGuard = () => { if (timer) clearTimeout(timer); flush(); };
  const start = () => {
    queue(document.body);
    new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "childList") record.addedNodes.forEach(node => pending.add(node));
        else pending.add(record.target);
      }
      if (pending.size) schedule();
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open", "aria-expanded", "data-theme"] });
    new MutationObserver(() => queue(document.body)).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    addEventListener("resize", () => queue(document.body));
  };
  if (document.body) start(); else addEventListener("DOMContentLoaded", start, { once: true });
}

export const test = playwrightTest.extend<{ textSizeGuard: void }>({
  textSizeGuard: [async ({ context }, use, testInfo) => {
    const offenders: string[] = [];
    await context.exposeBinding("__reportSmallText", (_source, items: string[]) => { offenders.push(...items); });
    await context.addInitScript(textGuard, MINIMUM_TEXT_PX);
    await use();
    for (const page of context.pages()) {
      if (page.isClosed()) continue;
      await page.evaluate(() => (window as unknown as { __flushTextGuard?: () => void }).__flushTextGuard?.()).catch(() => undefined);
    }
    if (testInfo.status === testInfo.expectedStatus) expect([...new Set(offenders)].slice(0, 30), `text below ${MINIMUM_TEXT_PX} px (#764)`).toEqual([]);
  }, { auto: true }],
});
