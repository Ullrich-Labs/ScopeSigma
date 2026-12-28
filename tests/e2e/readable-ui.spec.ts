import { expect, test, type Page } from "./attributed-test";
import { createPracticeProject, detailsToggle, openDemoLine, openDemoLineScope, primaryTab } from "./browser-helpers";
import { enterEditMode } from "./app-bar";
import { fieldsBelow, textBelowIn, textBelowMinimum } from "./text-size";

// #764 readable type scale and #768 hidden-column cue and named icon controls, on the read-only DEMO-LINE fixture.

async function openWithPane(page: Page) {
  await openDemoLine(page);
  const toggle = detailsToggle(page);
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
  await expect(page.locator("#details-pane")).toBeVisible();
}
const grid = (page: Page) => page.locator(".scope-grid");

test("the Scope grid keeps 14 rows at 1440×900 with 13 px rows and no text below 12 px", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithPane(page);
  const row = page.getByTestId("scope-row").first();
  await expect(row.locator("[data-column-id=title]")).toHaveCSS("font-size", "13px");
  await expect(page.locator(".status-bar")).toHaveCSS("font-size", "12px");
  const visibleRows = await grid(page).evaluate(node => {
    const box = node.getBoundingClientRect(), heading = node.querySelector(".grid-heading")!.getBoundingClientRect();
    return [...node.querySelectorAll<HTMLElement>("[data-testid=scope-row]")].filter(element => {
      const rect = element.getBoundingClientRect();
      return rect.top >= heading.bottom - 1 && rect.bottom <= box.bottom + 1;
    }).length;
  });
  expect(visibleRows).toBeGreaterThanOrEqual(14);
  // Every visible value in the data rows is at least 13 px (outline code, estimate kind, hours, notes); only the group
  // count badge is a 12 px caption.
  const smallCellText = await grid(page).evaluate(node => {
    const found = new Set<string>();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const element = text.parentElement;
      if (!text.textContent?.trim() || !element?.closest("[data-testid=scope-row]") || element.closest(".sr-only, .group-count")) continue;
      if (!element.checkVisibility({ checkVisibilityCSS: true })) continue;
      const size = parseFloat(getComputedStyle(element).fontSize);
      if (size < 13) found.add(`${element.className} ${size}px "${text.textContent.trim()}"`);
    }
    return [...found];
  });
  expect(smallCellText).toEqual([]);
  expect(await textBelowMinimum(page)).toEqual([]);
});

// #764 criterion 1, surface by surface: grid cells, details-pane rows, table bodies, menus and form fields are 13 px.
// Helper text inside them (secondary <small> lines, column headings, disclosures, notes, status badges, shortcut keys)
// and action buttons (tool-button, not one of the five surfaces) may be 12 px.
const VALUE_SKIP = "small, thead, summary, .group-count, .detail-note, .baseline-entry p, .tool-button, .history-status, .shortcut-hint, .field-help-control__state, .app-menu__hint, .app-menu__heading";
async function expectValues(page: Page, root: string, label: string) {
  expect(await textBelowIn(page, root, 13, VALUE_SKIP), `${label}: text below 13 px`).toEqual([]);
}

test("13 px on every value surface: grids, pane rows, tables, item history, menus and fields", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithPane(page);
  await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
  const pane = page.locator("#details-pane");
  await expect(pane.getByRole("heading", { name: "PLC hardware & network configuration" })).toBeVisible();

  // Details pane: every tab's rows and table bodies.
  for (const tab of ["Overview", "Calculation", "Phases", "Tags & Dimensions", "Resources"]) {
    await pane.getByRole("tab", { name: tab, exact: true }).click();
    const roots = ["#details-pane .detail-list", "#details-pane .detail-table tbody"];
    for (const root of roots) if (await page.locator(root).count()) await expectValues(page, root, `${tab} ${root}`);
  }
  // Item history: revision summaries, the field comparison table and baseline entries.
  await pane.getByRole("tab", { name: "History", exact: true }).click();
  await expect(pane.locator(".history-fields[open] .history-comparison tbody tr").first()).toBeVisible();
  await expectValues(page, "#details-pane .history-comparison tbody", "item history comparison");
  await expectValues(page, "#details-pane .history-entry p", "item history summaries");
  if (await pane.locator(".baseline-entry").count()) await expectValues(page, "#details-pane .baseline-entry", "baseline entries");

  // Menus: Help, Filters and Export.
  for (const name of ["Help", "Filters", "Export"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await expectValues(page, ".app-menu__popup", `${name} menu`);
    await page.keyboard.press("Escape");
  }

  // Form fields and the Columns dialog table body.
  expect(await fieldsBelow(page, "body"), "Scope fields").toEqual([]);
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /^Columns/ });
  await expect(dialog).toBeVisible();
  await expectValues(page, "dialog[open] .detail-table tbody", "Columns dialog table");
  expect(await fieldsBelow(page, "dialog[open]"), "Columns dialog fields").toEqual([]);
  await page.keyboard.press("Escape");

  // Estimates: every grid value (input, component and result buttons) and the profile field.
  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(page.locator(".review-cell").first()).toBeVisible();
  await expectValues(page, ".scope-grid .grid-body", "Estimates grid");
  expect(await fieldsBelow(page, ".grid-toolbar"), "Estimates toolbar fields").toEqual([]);
  await expect(page.getByLabel("Calculator profile")).toHaveCSS("font-size", "13px");
});

test("13 px on tag chips, identifiers and the fields of History, Baselines and Plan", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { scope } = await openDemoLineScope(page);
  const toggle = detailsToggle(page);
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
  // A tagged item: its tag chips and the outline code in the pane header are values.
  const tagged = scope.items.find(item => item.tags.length);
  expect(tagged, "DEMO-LINE has a tagged item").toBeTruthy();
  await page.getByRole("button", { name: "Expand all", exact: true }).click();
  await page.locator(`#scope-row-${tagged!.id}`).getByRole("button", { name: tagged!.title, exact: true }).click();
  const pane = page.locator("#details-pane");
  await pane.getByRole("tab", { name: "Tags & Dimensions", exact: true }).click();
  await expect(pane.locator(".tag-chip").first()).toBeVisible();
  for (const chip of await pane.locator(".tag-chip").all()) await expect(chip).toHaveCSS("font-size", "13px");
  await expectValues(page, "#details-pane .details-pane__scroll section", "Tags & Dimensions sections");
  await expect(pane.locator(".details-code").first()).toHaveCSS("font-size", "13px");

  // Form fields on the other tabs (filters, baseline and delta pickers) are 13 px.
  for (const tab of ["Baselines", "Plan", "History"]) {
    await primaryTab(page, tab).click();
    await page.waitForLoadState("networkidle");
    expect(await fieldsBelow(page, "body"), `${tab} fields`).toEqual([]);
  }
});

test("hidden columns show an edge cue, a one-column scroll and an in-view count", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithPane(page);
  const scroller = grid(page), start = page.getByTestId("grid-edge-start"), end = page.getByTestId("grid-edge-end");
  const status = page.getByTestId("status-columns-in-view");
  await scroller.evaluate(node => { node.scrollLeft = 0; });
  await expect(end).toBeVisible();
  await expect(start).toHaveCount(0);
  const total = Number(await scroller.getAttribute("aria-colcount"));
  await expect(status).toHaveText(new RegExp(` · \\d+ of ${total} columns in view$`));
  const before = Number((await status.textContent())!.match(/(\d+) of/)![1]);
  expect(before).toBeLessThan(total);

  // One click brings exactly the next column fully into view at the right edge.
  await end.getByRole("button", { name: "Scroll right one column", exact: true }).click();
  await expect.poll(() => scroller.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  const aligned = await scroller.evaluate(node => {
    const right = node.getBoundingClientRect().left + node.clientLeft + node.clientWidth;
    return [...node.querySelectorAll<HTMLElement>(".grid-heading [role=columnheader]")].some(cell => Math.abs(cell.getBoundingClientRect().right - right) <= 1);
  });
  expect(aligned).toBe(true);
  await expect(start).toBeVisible();

  // At the end of the range the end cue disappears; one step back brings it back.
  await scroller.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  await expect(end).toHaveCount(0);
  await start.getByRole("button", { name: "Scroll left one column", exact: true }).click();
  await expect(end).toBeVisible();

  // The buttons are pointer shortcuts: they take no Tab stop.
  await expect(page.getByRole("button", { name: "Scroll left one column", exact: true })).toHaveAttribute("tabindex", "-1");

  // Closing the pane gives the grid more room: more columns are in view, or all of them and the count goes away.
  await detailsToggle(page).click();
  await expect.poll(async () => await status.count() === 0 ? total : Number((await status.textContent())!.match(/(\d+) of/)![1])).toBeGreaterThan(before);
});

const tipControls = (page: Page) => [
  page.getByRole("button", { name: "Expand all", exact: true }),
  page.getByRole("button", { name: "Collapse all", exact: true }),
  page.getByRole("button", { name: "Help", exact: true }),
  page.getByRole("button", { name: "Narrow details pane", exact: true }),
  page.getByRole("button", { name: "Widen details pane", exact: true }),
  page.getByRole("button", { name: "Close details", exact: true }),
];

test("icon controls show their name on hover and on keyboard focus, and Escape hides it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithPane(page);
  for (const control of tipControls(page)) {
    const tip = control.locator(".control-tip");
    const name = await control.getAttribute("aria-label");
    await expect(control).not.toHaveAttribute("title");
    await control.hover();
    await expect(tip).toBeVisible();
    await expect(tip).toHaveText(name === "Narrow details pane" || name === "Widen details pane" ? /details pane|width/ : name!);
    await page.mouse.move(0, 450);
    await expect(tip).toBeHidden();
  }
  // Keyboard focus: Tab from the search box reaches Expand all, whose tip shows; Escape hides it and keeps focus.
  await page.getByRole("textbox", { name: "Search scope", exact: true }).focus();
  await page.keyboard.press("Tab");
  const expand = page.getByRole("button", { name: "Expand all", exact: true });
  await expect(expand).toBeFocused();
  await expect(expand.locator(".control-tip")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(expand.locator(".control-tip")).toBeHidden();
  await expect(expand).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Collapse all", exact: true }).locator(".control-tip")).toBeVisible();
});

test("Columns and Refresh show names from 1280 px on Scope and 1440 px on Estimates and keep their tips", async ({ page }) => {
  for (const [width, labelled] of [[1280, true], [1279, false], [1440, true]] as const) {
    await page.setViewportSize({ width, height: 800 });
    await openDemoLine(page);
    for (const name of ["Columns", "Refresh"]) {
      const control = page.getByRole("button", { name, exact: true });
      const label = control.locator(".icon-button__label");
      if (labelled) {
        await expect(label).toBeVisible();
        // The label sits inside its button: icon, gap and text fit without spilling into the next control.
        expect(await control.evaluate(button => button.scrollWidth <= button.clientWidth)).toBe(true);
      } else await expect(label).toBeHidden();
      // The tip shows on hover and on keyboard focus, with or without the label (#768 review).
      await control.hover();
      await expect(control.locator(".control-tip")).toBeVisible();
      await page.mouse.move(0, 400);
      await expect(control.locator(".control-tip")).toBeHidden();
      await control.focus(); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab");
      await expect(control).toBeFocused();
      await expect(control.locator(".control-tip")).toBeVisible();
    }
  }
  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  for (const [width, labelled] of [[1280, false], [1439, false], [1440, true]] as const) {
    await page.setViewportSize({ width, height: 800 });
    for (const name of ["Columns", "Refresh"]) {
      const control = page.getByRole("button", { name, exact: true });
      const label = control.locator(".icon-button__label");
      if (labelled) await expect(label).toBeVisible();
      else await expect(label).toBeHidden();
      await control.hover();
      await expect(control.locator(".control-tip")).toBeVisible();
      await page.mouse.move(0, 400);
    }
  }
});

test("in Scope Edit mode at 1280×720 Columns and Refresh keep their labels and the toolbar stays inside its box", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await createPracticeProject(page);
  await enterEditMode(page);
  await expect(page.getByRole("group", { name: "Editing tools" })).toBeVisible();
  for (const name of ["Columns", "Refresh"]) await expect(page.getByRole("button", { name, exact: true }).locator(".icon-button__label")).toBeVisible();
  const layout = await page.locator(".grid-toolbar").evaluate(toolbar => {
    const box = toolbar.getBoundingClientRect();
    const parts = [...toolbar.querySelectorAll<HTMLElement>(":scope > *, .grid-toolbar__end > *")].filter(part => part.getBoundingClientRect().width > 0);
    return { outside: parts.filter(part => part.getBoundingClientRect().left < box.left - 0.5 || part.getBoundingClientRect().right > box.right + 0.5).map(part => part.className),
      overflow: toolbar.scrollWidth > toolbar.clientWidth + 1 };
  });
  // Beside the pane the end group (Edit tools, Columns, Refresh, Export, Details) wraps inside itself; nothing overflows.
  expect(layout.outside).toEqual([]);
  expect(layout.overflow).toBe(false);
  // The grid keeps a usable body in Edit mode.
  expect((await page.getByRole("treegrid").boundingBox())!.height).toBeGreaterThanOrEqual(120 + 38);
});

test("a disabled icon control's tip names the control and the reason", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithPane(page);
  await page.getByRole("separator", { name: "Resize details pane", exact: true }).press("Home");
  const narrow = page.getByRole("button", { name: "Narrow details pane", exact: true });
  await expect(narrow).toHaveAttribute("aria-disabled", "true");
  await narrow.hover();
  await expect(narrow.locator(".control-tip")).toHaveText("Narrow details pane · minimum width for this activity");
  await page.getByRole("separator", { name: "Resize details pane", exact: true }).press("End");
  const widen = page.getByRole("button", { name: "Widen details pane", exact: true });
  await widen.hover();
  await expect(widen.locator(".control-tip")).toHaveText("Widen details pane · maximum width");
});
