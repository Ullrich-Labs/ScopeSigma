import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./attributed-test";
import { selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";

async function open(page: Page, code = "DEMO-LINE") {
  await page.goto("/");
  const projects: { id: string; code: string }[] = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find(project => project.code === code)!.id);
  await expect(page.getByTestId("matching-count")).toHaveText(code === "PERF-3000" ? "3000 / 3000" : "25 / 25");
  const grid = page.getByRole("treegrid");
  await expect(grid.locator(".data-row").first()).toBeVisible();
  return grid;
}
const active = (page: Page) => page.locator(":focus");
const rowIndex = (page: Page) => active(page).evaluate(element => Number(element.closest('[data-testid="scope-row"]')?.getAttribute("aria-rowindex")));

for (const width of [1440, 1280]) test(`rows then cells, Tab re-entry and pointer ${width}`, width === 1280 ? { tag: "@core" } : {}, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const grid = await open(page), body = grid.locator(".grid-body"), first = body.locator(".data-row").first();
  await first.focus();
  await expect(body.locator('[tabindex="0"]')).toHaveCount(1);
  await expect(body.locator('button:not([tabindex="-1"])')).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  // A collapsed group expands first; an expanded group enters its first cell.
  if (await active(page).getAttribute("role") === "row") await page.keyboard.press("ArrowRight");
  await expect(active(page)).toHaveAttribute("aria-colindex", "1");
  await page.keyboard.press("ArrowRight"); await expect(active(page)).toHaveAttribute("aria-colindex", "2");
  const cell = active(page); const id = await cell.evaluate(element => element.closest(".data-row")!.id);
  await page.keyboard.press("Tab"); await expect(active(page)).not.toHaveAttribute("role", "gridcell");
  await page.keyboard.press("Shift+Tab"); await expect(page.locator(`[id="${id}"] [aria-colindex="2"]`)).toBeFocused();
  await page.keyboard.press("F6"); await page.keyboard.press("Shift+F6");
  await expect(page.locator(`[id="${id}"] [aria-colindex="2"]`)).toBeFocused();
  const index = await rowIndex(page);
  await page.keyboard.press("ArrowDown"); expect(await rowIndex(page)).toBe(index + 1);
  await expect(active(page)).toHaveAttribute("aria-colindex", "2");
  await page.keyboard.press("ArrowUp"); expect(await rowIndex(page)).toBe(index);
  await page.keyboard.press("End");
  await expect(active(page)).toHaveAttribute("data-column-id", "status");
  await expect(active(page)).toHaveAttribute("aria-colindex", (await grid.getAttribute("aria-colcount"))!);
  await page.keyboard.press("Home"); await page.keyboard.press("ArrowLeft"); await expect(first).toBeFocused();
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("Escape"); await expect(first).toBeFocused();
  await first.locator(".item-link").click();
  await expect(first).toHaveAttribute("tabindex", "0");
  await expect(first).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  expect(await active(page).evaluate(element => !!element.closest(".grid-body"))).toBe(false);
  await page.keyboard.press("Tab"); await expect(first).toBeFocused();
  await expect(body.locator('[role="gridcell"][tabindex="0"]')).toHaveCount(0);
});

test("row hierarchy, movement without selection, and cell activation", { tag: "@core" }, async ({ page }) => {
  const grid = await open(page), first = grid.locator(".data-row").first();
  await first.focus();
  if (await first.getAttribute("aria-expanded") === "false") await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft"); await expect(first).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowRight"); await expect(first).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowDown");
  const expandedChild = await active(page).getAttribute("aria-expanded") === "true";
  await page.keyboard.press("ArrowLeft");
  if (expandedChild) { await expect(active(page)).toHaveAttribute("aria-expanded", "false"); await page.keyboard.press("ArrowLeft"); }
  await expect(first).toBeFocused();
  const last = Number(await grid.getAttribute("aria-rowcount"));
  await page.keyboard.press("End"); await expect.poll(() => rowIndex(page)).toBe(last);
  await page.keyboard.press("Home"); await expect(first).toBeFocused();
  await page.keyboard.press("Control+End"); await expect.poll(() => rowIndex(page)).toBe(last);
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown"); const index = await rowIndex(page);
  await page.keyboard.press("ArrowUp"); expect(await rowIndex(page)).toBe(index - 1);
  await expect(grid.locator('[aria-selected="true"]')).toHaveCount(0);
  await page.keyboard.press("Space"); await expect(first).toBeFocused();
  await page.keyboard.press("Enter"); await expect(detailsPane(page).getByRole("tab", { name: "Overview", exact: true })).toBeFocused();
  await page.keyboard.press("Escape"); await first.focus();
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter"); await expect(detailsPane(page).getByRole("tab", { name: "Overview", exact: true })).toBeFocused();
  await page.keyboard.press("Escape"); await first.focus();
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space"); await expect(active(page)).toHaveAttribute("aria-colindex", "3");
  await page.keyboard.press("Enter"); await expect(detailsPane(page).getByRole("tab", { name: "Overview", exact: true })).toBeFocused();
});

test("truncated cell opens full value, restores cell focus, and passes axe", { tag: "@core" }, async ({ page }) => {
  const grid = await open(page);
  await grid.getByRole("separator", { name: "Resize Resources / FTE column", exact: true }).focus();
  await page.keyboard.press("Home");
  const row = grid.locator(".data-row").filter({ has: page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }) });
  const cell = row.locator('[data-column-id="resource"]');
  await expect(cell.locator(".cell-value-button")).toBeVisible();
  await row.focus(); await page.keyboard.press("ArrowRight");
  const resourceHeader = grid.getByRole("columnheader", { name: "Resources / FTE", exact: true });
  const resourceIndex = Number(await resourceHeader.getAttribute("aria-colindex"));
  for (let column = 1; column < resourceIndex; column++) await page.keyboard.press("ArrowRight");
  await expect(cell).toBeFocused();
  const ring = await cell.evaluate(element => { const style = getComputedStyle(element); return [style.outlineWidth, style.outlineOffset]; });
  expect(ring).toEqual(["2px", "-2px"]);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog").getByRole("button", { name: "Close full value" })).toBeFocused();
  await page.keyboard.press("Escape"); await expect(cell).toBeFocused();
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
});

test("Estimates cells activate Calculation", async ({ page }) => {
  await open(page); await page.getByRole("button", { name: "Estimates", exact: true }).click();
  const row = page.getByRole("treegrid").locator(".data-row").first();
  await row.focus();
  if (await row.getAttribute("aria-expanded") === "false") await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(detailsPane(page).getByRole("tab", { name: "Calculation", exact: true })).toBeFocused();
});

async function burst(page: Page, key: string, count: number) {
  return page.evaluate(({ key, count }) => {
    let distance = 0;
    const grid = document.querySelector<HTMLElement>('.grid-scroll') ?? document.querySelector<HTMLElement>('[role="treegrid"]')!;
    for (let i = 0; i < count; i++) {
      distance += key.startsWith("Page") ? Math.max(1, Math.floor((grid.scrollTop + grid.clientHeight - 38) / 38) - Math.ceil(grid.scrollTop / 38)) : 1;
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    }
    return distance;
  }, { key, count });
}
async function expectCursor(page: Page, index: number, column: string | null) {
  const body = page.getByRole("treegrid").locator(".grid-body");
  const row = body.locator(`[aria-rowindex="${index}"]`);
  await expect(column ? row.locator(`[data-column-id="${column}"]`) : row).toBeFocused();
  await expect(body.locator('[tabindex="0"]')).toHaveCount(1);
}
async function expectUncovered(page: Page) {
  await expect.poll(() => active(page).evaluate(element => {
    const row = element.closest('.data-row')!.getBoundingClientRect();
    const grid = element.closest('[role="treegrid"]')!;
    return row.top >= grid.querySelector('.grid-heading')!.getBoundingClientRect().bottom - 1 && row.bottom <= grid.getBoundingClientRect().bottom + 1;
  })).toBe(true);
}

test("virtual navigation and exact zero-delay bursts in both modes", { tag: "@core" }, async ({ page }) => {
  const grid = await open(page, "PERF-3000");
  for (const cellMode of [false, true]) {
    await grid.locator('.data-row[aria-rowindex="7"]').focus();
    if (cellMode) {
      await page.keyboard.press("ArrowRight");
      if (await active(page).getAttribute("role") === "row") await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
    }
    const column = cellMode ? "title" : null;
    await burst(page, "ArrowDown", 40); await expectCursor(page, 47, column);
    await burst(page, "ArrowUp", 40); await expectCursor(page, 7, column);
    const down = await burst(page, "PageDown", 5); await expectCursor(page, 7 + down, column);
    const up = await burst(page, "PageUp", 5); await expectCursor(page, Math.max(2, 7 + down - up), column);
    await page.keyboard.press("Control+End"); await expectCursor(page, Number(await grid.getAttribute("aria-rowcount")), column);
    await page.keyboard.press("PageUp"); await expectUncovered(page);
    // Start at the top fully visible row and move up under the sticky heading.
    const topIndex = await grid.evaluate(element => {
      const top = element.querySelector('.grid-heading')!.getBoundingClientRect().bottom;
      return [...element.querySelectorAll<HTMLElement>('.data-row')].find(row => row.getBoundingClientRect().top >= top)?.getAttribute('aria-rowindex');
    });
    const top = grid.locator(`.data-row[aria-rowindex="${topIndex}"]`);
    await (cellMode ? top.locator('[data-column-id="title"]') : top).focus();
    await page.keyboard.press("ArrowUp"); await expectUncovered(page);
    await page.keyboard.press("Control+Home"); await expectCursor(page, 2, column); await expectUncovered(page);
    await page.keyboard.press("Escape");
  }
});

test("filter and collapse removal fall back, wheel scrolling retains the cursor", { tag: "@core" }, async ({ page }) => {
  const grid = await open(page);
  await grid.locator(".data-row").last().focus(); await page.keyboard.press("ArrowRight");
  await page.getByLabel("Search scope", { exact: true }).fill("PLC hardware");
  await expect(grid.locator('.grid-body [tabindex="0"]')).toHaveCount(1);
  await expect(grid.locator('.data-row').first()).toHaveAttribute("tabindex", "0");
  await open(page);
  const first = grid.locator('.data-row').first();
  await first.focus();
  if (await first.getAttribute('aria-expanded') === 'false') await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Tab');
  // Collapse through the pointer control while focus is away, then re-enter.
  await first.locator('.expand-button').evaluate((button: HTMLButtonElement) => button.click());
  await page.getByLabel('Search scope', { exact: true }).focus(); await page.keyboard.press('F6');
  await expect(first).toBeFocused();
  for (const cellMode of [false, true]) {
    await open(page, "PERF-3000"); await grid.locator('.data-row[aria-rowindex="7"]').focus();
    if (cellMode) { await page.keyboard.press('ArrowRight'); if (await active(page).getAttribute('role') === 'row') await page.keyboard.press('ArrowRight'); }
    const column = cellMode ? 'code' : null;
    await grid.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expectCursor(page, 7, column);
    expect(await grid.evaluate(element => element.scrollTop)).toBeGreaterThan(10000);
    await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab'); await expectCursor(page, 7, column);
    await page.keyboard.press('F6'); await page.keyboard.press('Shift+F6'); await expectCursor(page, 7, column);
  }
});

test("missing column restores the same row in row mode", async ({ page }) => {
  const grid = await open(page);
  await grid.locator('.data-row[aria-rowindex="7"]').focus();
  await page.keyboard.press('ArrowRight');
  if (await active(page).getAttribute('role') === 'row') await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End'); await expect(active(page)).toHaveAttribute('data-column-id', 'status');
  const id = await active(page).evaluate(element => element.closest('.data-row')!.id);
  await page.getByRole('button', { name: 'Estimates', exact: true }).click();
  await page.getByLabel('Search scope', { exact: true }).focus(); await page.keyboard.press('F6');
  await expect(page.locator(`[id="${id}"]`)).toBeFocused();
  await expect(grid.locator('.grid-body [tabindex="0"]')).toHaveCount(1);
});

test("pointer cells reset row mode and pinned cells reveal horizontally", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const grid = await open(page), first = grid.locator('.data-row').first();
  await first.focus();
  if (await first.getAttribute('aria-expanded') === 'false') await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  await grid.evaluate(element => { element.scrollLeft = 300; });
  await page.keyboard.press('ArrowRight');
  await expect(active(page)).toHaveAttribute('data-column-id', 'type');
  await expect.poll(() => active(page).evaluate(element => element.getBoundingClientRect().left >= element.closest('.data-row')!.querySelector('[data-column-id="title"]')!.getBoundingClientRect().right)).toBe(true);
  await first.locator('[data-column-id="type"]').click(); await expect(first).toBeFocused();
  await page.keyboard.press('ArrowLeft'); await expect(first).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  // WebKit can click a button without focusing it; a drag can focus a bare cell.
  await first.locator('[data-column-id="title"]').evaluate(cell => {
    cell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    (cell as HTMLElement).focus();
  });
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await first.locator('.item-link').click(); await expect(first).toBeFocused();
  await page.keyboard.press('ArrowLeft'); await expect(first).toHaveAttribute('aria-expanded', 'false');
});


test("pending virtual focus yields when focus leaves the grid", async ({ page }) => {
  const grid = await open(page, "PERF-3000");
  await grid.locator(".data-row").first().focus();
  await page.evaluate(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true, cancelable: true }));
    document.querySelector<HTMLInputElement>('input[aria-label="Search scope"]')!.focus();
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByLabel("Search scope", { exact: true })).toBeFocused();
});

test("virtual focus retries when the target mounts several frames late", async ({ page }) => {
  const grid = await open(page, 'PERF-3000');
  await grid.locator('.data-row').first().focus();
  await page.evaluate(() => {
    const original = document.getElementById.bind(document);
    let frames = 0;
    const tick = () => { frames++; if (frames < 4) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    document.getElementById = id => {
      if (id.startsWith('scope-row-') && frames < 3) return null;
      return original(id);
    };
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', ctrlKey: true, bubbles: true, cancelable: true }));
  });
  await expectCursor(page, Number(await grid.getAttribute("aria-rowcount")), null);
});

test("shortcut help labels the two grid modes", async ({ page }) => {
  await open(page);
  await page.keyboard.press('?');
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dialog.getByRole('heading', { name: 'Scope grid, row mode', exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Scope grid, cell mode', exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Moving around', exact: true })).toBeVisible();
});

test("re-entry finds a surviving cursor row by id after a filter moves it beyond the rendered range", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const grid = await open(page, "PERF-3000"), body = grid.locator(".grid-body");
  await body.locator(".data-row").first().focus();
  const focusedLabel = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
  const firstLabel = await focusedLabel();
  await page.keyboard.press("Control+End");
  // Off-screen targets are focused a frame or more later: wait for each move before reading it.
  await expect.poll(focusedLabel).toMatch(/package \d{4}$/);
  expect(await focusedLabel()).not.toBe(firstLabel);
  // A deep package whose number ends in 99: filtering by its first two digits keeps it last of 100 matches.
  for (let step = 0; step < 4 && !/package \d\d99$/.test(await focusedLabel()); step++) {
    const before = await focusedLabel();
    await page.keyboard.press("ArrowUp");
    await expect.poll(focusedLabel).not.toBe(before);
  }
  await expect(active(page)).toHaveAttribute("aria-label", /package \d\d99$/);
  const label = (await active(page).getAttribute("aria-label"))!;
  const term = `Synthetic package ${label.slice(-4, -2)}`;
  const id = await active(page).getAttribute("id");
  // Leave the grid, scroll it back to the top, and filter so the row survives at a much smaller, unrendered index.
  const search = page.getByLabel("Search scope", { exact: true });
  await search.focus();
  await grid.evaluate(element => { element.scrollTop = 0; });
  await search.fill(term);
  await expect(page.getByTestId("matching-count")).not.toHaveText("3000 / 3000");
  await expect.poll(() => page.locator(`[id="${id}"]`).evaluate(row => Number(row.getAttribute("aria-rowindex")))).toBeGreaterThan(40);
  await page.keyboard.press("F6");
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest(".grid-body") ? document.activeElement.id : null)).toBe(id);
  await expect(body.locator('[tabindex="0"]')).toHaveCount(1);
});

test("a pointer press released outside the grid does not turn the next key into pointer focus", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const grid = await open(page), body = grid.locator(".grid-body");
  const row = body.locator(".data-row").nth(2);
  await row.focus();
  await page.keyboard.press("ArrowRight");
  if (await active(page).getAttribute("role") === "row") await page.keyboard.press("ArrowRight");
  // The Outline cell holds plain text: pressing it moves no focus (a button would, and correctly reset row mode).
  await expect(active(page)).toHaveAttribute("aria-colindex", "1");
  const box = (await active(page).boundingBox())!;
  // Press on the already focused cell (no focus event), drag out of the grid and release there: no click, no row focus.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(5, 5, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press("ArrowRight");
  await expect(active(page)).toHaveAttribute("role", "gridcell");
  await expect(active(page)).toHaveAttribute("aria-colindex", "2");
});
