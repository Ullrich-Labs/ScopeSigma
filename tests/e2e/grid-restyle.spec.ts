import { expect, test, type Locator, type Page } from "./attributed-test";
import { animationFrames, detailsToggle, openDemoLineScope as openLine } from "./browser-helpers";
import { DAILY_COLUMN_WIDTHS_KEY } from "../../src/features/scope/column-widths";

// D-137 / ADR-075 §5 Grid (slice 12): restyled Scope grid and the short-window layout (amendment (e)). Read-only:
// DEMO-LINE is never written.
const rowOf = (page: Page, title: string) => page.getByTestId("scope-row").filter({ has: page.getByRole("button", { name: title, exact: true }) });
/** Scrolls the virtualised grid to its end, where DEMO-LINE's unestimated leaf is rendered. */
async function scrollGridToEnd(page: Page) {
  await page.locator(".scope-grid").evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(rowOf(page, "Customer interface clarification")).toHaveCount(1);
}
const cell = (row: Locator, column: string) => row.locator(`[data-column-id="${column}"]`);

/** WCAG contrast ratio of two computed CSS colours (rgb/rgba strings; alpha ignored). */
function contrastIn(page: Page, pairs: Record<string, [string, string]>) {
  return page.evaluate(input => {
    const rgb = (value: string) => value.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
    const luminance = (value: string) => { const [r, g, b] = rgb(value).map(channel => { const c = channel / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
    const ratio = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
    return Object.fromEntries(Object.entries(input).map(([key, [a, b]]) => [key, ratio(a, b)]));
  }, pairs);
}
/** The colour of a row's 3 px left bar (inset box-shadow on the pinned Outline cell), or null without one. */
const barColour = (row: Locator) => cell(row, "code").evaluate(element => {
  const shadow = getComputedStyle(element).boxShadow;
  return shadow === "none" ? null : shadow.match(/rgba?\([^)]*\)/)![0];
});
const background = (locator: Locator) => locator.evaluate(element => getComputedStyle(element).backgroundColor);

test("grid headers carry units, empty values read Unassigned and the tree shows chevrons, icons and guides", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { scope } = await openLine(page);
  const grid = page.getByRole("treegrid", { name: "Scope" });
  const headers = await grid.getByRole("columnheader").allTextContents();
  expect(headers.slice(0, 5)).toEqual(["Outline", "Scope item", "Estimate", "Expected (h)", "Quoted (h)"]);

  // A user-entered value is shown exactly as entered (D-111).
  const plc = rowOf(page, "PLC hardware & network configuration").first();
  const plcItem = scope.items.find(value => value.title === "PLC hardware & network configuration")!;
  if (plcItem.discipline) await expect(cell(plc, "discipline")).toHaveText(plcItem.discipline);

  // Tree: a group has a chevron button and a folder icon; a leaf has a file icon and one indent guide per level.
  const root = scope.items.find(value => value.parentId === null)!;
  const rootRow = page.locator(`[data-item-id="${root.id}"]`);
  await expect(rootRow.locator(".expand-button")).toBeVisible();
  await expect(rootRow.locator(".node-icon")).toHaveCount(1);
  await expect(rootRow.locator(".indent-guides")).toHaveCount(0);
  await expect(rootRow.locator(".group-count")).toContainText("work packages");
  expect(await plc.getAttribute("aria-level")).toBe("3");
  expect(await plc.locator(".indent-guides").evaluate(element => element.getBoundingClientRect().width)).toBe(32);
  await expect(plc.locator(".node-icon")).toHaveCount(1);
  await expect(plc.locator(".expand-button")).toHaveCount(0);
  // Groups own no allocations or resource demand: their empty Phases/Resources read "Not applicable", not "Unassigned".
  for (const column of ["phases", "resource"]) await expect(cell(rootRow, column).locator(".sr-only")).toHaveText("Not applicable");
  // The count badge is visible against the group row (own surface and border) and its number reads at 4.5:1.
  const badge = await rootRow.locator(".group-count").evaluate(element => { const style = getComputedStyle(element); return { color: style.color, background: style.backgroundColor, border: style.borderTopWidth }; });
  const rowBackground = await background(rootRow);
  expect(badge.background).not.toBe(rowBackground);
  expect(badge.border).toBe("1px");
  expect((await contrastIn(page, { count: [badge.color, badge.background] })).count).toBeGreaterThanOrEqual(4.5);
  // A partial group total carries a warning mark named "Partial total".
  await expect(cell(rootRow, "hours").locator(".partial-mark .sr-only")).toHaveText("Partial total");
  await scrollGridToEnd(page);
  // An unestimated leaf: Estimate None, muted dashes read as "No estimate" (hours) and "Unassigned" (empty fields).
  const missing = rowOf(page, "Customer interface clarification");
  await expect(cell(missing, "type")).toHaveText("None");
  for (const column of ["hours", "quoted"]) {
    await expect(cell(missing, column).locator(".empty-value")).toHaveText("—No estimate");
    await expect(cell(missing, column).locator(".empty-value > [aria-hidden=true]")).toHaveText("—");
    await expect(cell(missing, column).locator(".sr-only")).toHaveText("No estimate");
  }
  const item = scope.items.find(value => value.title === "Customer interface clarification")!;
  expect(item.discipline).toBeNull();
  await expect(cell(missing, "discipline").locator(".sr-only")).toHaveText("Unassigned");
  await expect(cell(missing, "discipline").locator("[aria-hidden=true]")).toHaveText("—");
  // The dash is muted and still reads at 4.5:1 on the row.
  const muted = await cell(missing, "discipline").locator(".empty-value").evaluate(element => getComputedStyle(element).color);
  expect((await contrastIn(page, { dash: [muted, await background(missing)] })).dash).toBeGreaterThanOrEqual(4.5);

});

for (const theme of ["light", "dark"] as const) test(`attention stripe and selection bar repeat text and keep 3:1 in ${theme}`, theme === "light" ? { tag: "@core" } : {}, async ({ page }) => {
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLine(page);
  await scrollGridToEnd(page);
  const missing = rowOf(page, "Customer interface clarification");
  const ready = rowOf(page, "Acceptance test").last();
  // The stripe only appears where Validation already says something needs attention (invariant 20).
  await expect(cell(missing, "validation")).toHaveText("No estimate");
  await expect(cell(ready, "validation")).toHaveText("Ready");
  expect(await barColour(ready)).toBeNull();
  const stripe = await barColour(missing);
  expect(stripe).not.toBeNull();
  expect((await contrastIn(page, { stripe: [stripe!, await background(missing)] })).stripe).toBeGreaterThanOrEqual(3);

  // Selecting a row (pointer) adds the selection bar, repeated by aria-selected and the double-underlined title.
  await cell(ready, "type").click();
  await expect(ready).toHaveAttribute("aria-selected", "true");
  const bar = await barColour(ready);
  expect(bar).not.toBeNull();
  expect(bar).not.toBe(stripe);
  expect(await ready.locator(".item-link").evaluate(element => getComputedStyle(element).textDecorationStyle)).toBe("double");
  expect((await contrastIn(page, { bar: [bar!, await background(ready)] })).bar).toBeGreaterThanOrEqual(3);
  // The selection bar wins on a selected row that also needs attention.
  await cell(missing, "type").click();
  await expect(missing).toHaveAttribute("aria-selected", "true");
  expect(await barColour(missing)).toBe(bar);
  expect(await barColour(ready)).toBeNull();
});

test("short windows keep three grid rows: compact summary, scrolling content column, keyboard focus reveals the grid", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 360 });
  await openLine(page);
  const toggle = detailsToggle(page);
  if (await toggle.getAttribute("aria-pressed") === "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  const column = page.locator("main.workspace");
  const grid = page.getByRole("treegrid", { name: "Scope" });
  // The grid keeps its heading plus at least three 38 px rows; the content column scrolls instead.
  expect((await grid.boundingBox())!.height).toBeGreaterThanOrEqual(38 * 4);
  expect(await column.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  // The summary is one compact line; values that do not fit stay reachable by scrolling it sideways.
  const summary = page.getByRole("group", { name: "Scope summary", exact: true });
  expect((await summary.boundingBox())!.height).toBeLessThanOrEqual(34);
  expect(await summary.evaluate(element => getComputedStyle(element).overflowX)).toBe("auto");
  await expect(page.getByTestId("expected-summary")).toBeVisible();
  await expect(summary.locator(".coverage-bar")).toBeHidden();
  await expect(page.getByTestId("coverage-summary")).toContainText("%");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // Keyboard: Tab from the Details toggle reaches the grid's first Tab stop (a header control or the row); the
  // content column scrolls so the whole grid is in view and three rows are visible below the heading.
  // Before: the grid extends below the scrolled-to-top content column.
  await column.evaluate(element => { element.scrollTop = 0; });
  const [before, area] = await Promise.all([grid.boundingBox(), column.boundingBox()]);
  expect(before!.y + before!.height).toBeGreaterThan(area!.y + area!.height + 1);
  // A pointer click on a grid control (a resize separator) focuses it without moving the content.
  const separator = page.getByRole("separator", { name: "Resize Outline column", exact: true });
  const handle = (await separator.boundingBox())!;
  await page.mouse.click(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await expect(separator).toBeFocused();
  // Focus reveals scroll synchronously or in the next animation frame; after two frames any scroll has happened.
  await animationFrames(page);
  expect(await column.evaluate(element => element.scrollTop)).toBe(0);
  await toggle.focus();
  for (let step = 0; step < 6 && !await page.evaluate(() => !!document.activeElement?.closest('[role="treegrid"]')); step++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="treegrid"]'))).toBe(true);
  await expect.poll(async () => {
    const [frame, area] = await Promise.all([grid.boundingBox(), column.boundingBox()]);
    return frame!.y >= area!.y - 1 && frame!.y + frame!.height <= area!.y + area!.height + 1;
  }).toBe(true);
  const rows = page.getByTestId("scope-row");
  await rows.first().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const focused = page.locator('[data-testid="scope-row"]:focus');
  await expect(focused).toHaveCount(1);
  const [box, frame] = await Promise.all([focused.boundingBox(), grid.boundingBox()]);
  expect(box!.y).toBeGreaterThanOrEqual(frame!.y + 38 - 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(frame!.y + frame!.height + 1);
  const visibleRows = await rows.evaluateAll((elements, bottom) => elements.filter(element => element.getBoundingClientRect().bottom <= bottom + 1 && element.getBoundingClientRect().top >= 0).length, frame!.y + frame!.height);
  expect(visibleRows).toBeGreaterThanOrEqual(3);
});

test("taller windows keep the full summary and a non-scrolling content column", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openLine(page);
  const column = page.locator("main.workspace");
  expect(await column.evaluate(element => getComputedStyle(element).overflowY)).toBe("visible");
  await expect(page.getByRole("group", { name: "Scope summary", exact: true }).locator(".coverage-bar")).toBeVisible();
  expect((await page.getByRole("treegrid", { name: "Scope" }).boundingBox())!.height).toBeGreaterThanOrEqual(120 + 38);
});

test("selection bar and attention stripe stay when saved widths unpin the Outline column", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  // Enlarged saved widths (D-092) beside the pane leave less than 160 px, so nothing stays pinned (ADR-075 amendment (a)).
  await page.addInitScript(([key]) => { try { localStorage.setItem(key!, JSON.stringify({ code: 700, title: 700 })); } catch { /* ignore */ } }, [DAILY_COLUMN_WIDTHS_KEY]);
  const { scope } = await openLine(page);
  await expect(page.locator(".scope-grid")).toHaveAttribute("data-pinned", "none");
  const root = scope.items.find(value => value.parentId === null)!;
  const rootRow = page.locator(`[data-item-id="${root.id}"]`);
  await expect(cell(rootRow, "validation")).toContainText("missing");
  expect(await barColour(rootRow)).not.toBeNull();
  const leaf = rowOf(page, "Sequence control").first();
  await cell(leaf, "code").click();
  await expect(leaf).toHaveAttribute("aria-selected", "true");
  expect(await barColour(leaf)).not.toBeNull();
});

test("an Estimates row with a warned estimate states it in words, also on a collapsed group", { tag: "@core" }, async ({ page }) => {
  let warned = "";
  await page.route("**/api/projects/*/scope", async route => {
    const response = await route.fetch(); const snapshot = await response.json();
    const item = snapshot.items.find((value: { estimate: unknown; title: string }) => value.estimate && value.title === "Sequence control");
    // Only DEMO-LINE has this item; other projects' snapshots pass through unchanged.
    if (item) { item.estimate.warnings = [{ code: "SYNTHETIC_WARNING", message: "Review this example" }]; warned = item.parentId; }
    await route.fulfill({ response, json: snapshot });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLine(page);
  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  const grid = page.getByRole("treegrid", { name: "Estimates", exact: true });
  await expect(grid).toBeVisible();
  const leaf = grid.getByTestId("scope-row").filter({ has: page.getByRole("button", { name: "Sequence control", exact: true }) }).first();
  await expect(cell(leaf, "title").locator(".attention-note")).toHaveText("1 warning");
  expect(await barColour(leaf)).not.toBeNull();
  const group = grid.locator(`[data-item-id="${warned}"]`);
  await group.locator(".expand-button").click();
  await expect(group).toHaveAttribute("aria-expanded", "false");
  // The stripe on the collapsed group repeats visible text in the same row (invariant 20).
  await expect(cell(group, "title").locator(".attention-note")).toHaveText("1 warning");
  await expect(cell(group, "title")).toContainText("1 warning");
  expect(await barColour(group)).not.toBeNull();
  // A group without warned estimates has neither.
  const other = grid.getByTestId("scope-row").filter({ has: page.getByRole("button", { name: "Packing cell", exact: true }) });
  await expect(other.locator(".attention-note")).toHaveCount(0);
  expect(await barColour(other)).toBeNull();
});

for (const theme of ["light", "dark"] as const) test(`group rows keep stronger fixed contrast and WCAG AA legibility in ${theme} (#1039)`, { tag: "@core" }, async ({ page }) => {
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1440, height: 900 });
  const { scope } = await openLine(page);
  const root = scope.items.find(value => value.parentId === null)!;
  const groupRow = page.locator(`[data-item-id="${root.id}"]`);
  const leafRow = rowOf(page, "Sequence control").first();

  const [groupBg, leafBg] = await Promise.all([background(groupRow), background(leafRow)]);
  expect(groupBg).not.toBe(leafBg);
  // Group rows keep non-colour cues (weight 600, chevron, folder icon) and WCAG AA contrast on text/icons/stripe.
  expect(await groupRow.evaluate(element => Number(getComputedStyle(element).fontWeight))).toBeGreaterThanOrEqual(600);
  const colors = await groupRow.evaluate(element => ({
    text: getComputedStyle(element).color,
    icon: getComputedStyle(element.querySelector(".expand-button")!).color,
    muted: getComputedStyle(element.querySelector(".node-icon")!).color,
    validation: getComputedStyle(element.querySelector('[data-column-id="validation"] .validation-state')!).color,
  }));
  const stripe = await barColour(groupRow);
  const ratios = await contrastIn(page, {
    text: [colors.text, groupBg],
    icon: [colors.icon, groupBg],
    muted: [colors.muted, groupBg],
    validation: [colors.validation, groupBg],
    ...(stripe ? { stripe: [stripe, groupBg] } : {}),
  });
  expect(ratios.text).toBeGreaterThanOrEqual(4.5);
  expect(ratios.icon).toBeGreaterThanOrEqual(4.5);
  expect(ratios.muted).toBeGreaterThanOrEqual(4.5);
  expect(ratios.validation).toBeGreaterThanOrEqual(4.5);
  if (ratios.stripe !== undefined) expect(ratios.stripe).toBeGreaterThanOrEqual(3);

  // Hovered group row stays visibly distinct from resting group surface (luminance ratio >= 1.07 in both themes).
  await cell(groupRow, "code").hover();
  const hoverBg = await background(groupRow);
  expect((await contrastIn(page, { hover: [hoverBg, groupBg] })).hover).toBeGreaterThanOrEqual(1.07);

  // Selected group row changes background and stays distinguishable from default group fill.
  await cell(groupRow, "code").click();
  await expect(groupRow).toHaveAttribute("aria-selected", "true");
  expect(await background(groupRow)).not.toBe(groupBg);
});
