import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./attributed-test";
import { selectProject } from "./project-switcher";
import { detailsToggle, paneSplitter } from "./browser-helpers";
import { detailsPane } from "./details-pane";

async function open(page: Page, activity: string) {
  await page.goto("/");
  const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find(p => p.code === "DEMO-LINE")!.id);
  await expect(page.getByTestId("scope-row").first()).toBeVisible();
  if (activity === "Estimates") {
    await page.getByRole("button", { name: activity, exact: true }).click();
    await page.getByRole("button", { name: "All", exact: true }).click();
  }
  await expect(page.getByRole("treegrid", { name: activity, exact: true })).toBeVisible();
}
async function axe(page: Page, selector: string) {
  expect((await new AxeBuilder({ page }).include(selector).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
}
async function geometry(page: Page) {
  const result = await page.locator('.grid-heading').evaluate(heading => {
    const errors: string[] = [];
    if (heading.getBoundingClientRect().height !== 38) errors.push('header height');
    for (const kind of heading.querySelectorAll<HTMLElement>('.review-kind')) {
      const box = kind.getBoundingClientRect(), cell = kind.parentElement!.getBoundingClientRect();
      if (box.top < cell.top || box.bottom > cell.bottom) errors.push('kind clipped');
    }
    const boxes = [...heading.querySelectorAll<HTMLElement>('.field-help-trigger, .column-filter, .column-resizer')].map(node => ({ node, box: node.getBoundingClientRect() }));
    const intersects = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) > Math.max(a.left, b.left) + .1 && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + .1;
    for (const [index, { node, box }] of boxes.entries()) {
      if (!box.width || !box.height) continue;
      if (node.matches('.field-help-trigger') && (box.width < 24 || box.height < 24)) errors.push('help size');
      if (node.matches('.column-filter') && (box.width < 24 || box.height < 24)) errors.push('funnel size');
      for (const other of boxes.slice(index + 1)) if (intersects(box, other.box)) errors.push('overlap');
    }
    return { errors, help: boxes.filter(b => b.node.matches('.field-help-trigger')).length };
  });
  expect(result.help).toBeGreaterThan(0);
  expect(result.errors).toEqual([]);
}
for (const activity of ["Scope", "Estimates"]) {
  test(`${activity}: header geometry and click/keyboard width alternatives`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await open(page, activity);
    await geometry(page);
    const separator = page.getByRole('separator', { name: 'Resize Outline column', exact: true });
    const width = Number(await separator.getAttribute('aria-valuenow'));
    const trigger = page.getByRole('button', { name: 'Columns', exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: `Columns · ${activity}` });
    await expect(dialog).toBeVisible();
    await axe(page, 'dialog[open]');
    const rowHeader = dialog.getByRole('rowheader').first();
    await expect(rowHeader).toHaveCSS('font-size', '13px');
    await expect(rowHeader).toHaveCSS('font-weight', '400');
    await expect(dialog.getByRole('columnheader', { name: 'Adjust', exact: true })).toHaveCSS('text-align', 'left');
    await expect(dialog.locator('td .column-widths-actions').first()).toHaveCSS('display', 'flex');
    if (activity === 'Estimates') {
      await expect(dialog.getByRole('rowheader', { name: 'Input: Commercial mode', exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Wider: Input: Commercial mode', exact: true })).toBeVisible();
    }
    const bounds = await dialog.boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(720);
    for (const button of await dialog.getByRole('button').all()) {
      const box = await button.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(24); expect(box!.height).toBeGreaterThanOrEqual(24);
    }
    await dialog.getByRole('button', { name: 'Wider: Outline', exact: true }).click();
    await expect(separator).toHaveAttribute('aria-valuenow', String(width + 16));
    await expect(dialog.getByRole('status')).toHaveText(`Wider Outline: ${width + 16} px`);
    await dialog.getByRole('button', { name: 'Narrower: Outline', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(separator).toHaveAttribute('aria-valuenow', String(width));
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(trigger).toBeFocused();
    await separator.focus(); await separator.press('Home');
    await trigger.focus(); await trigger.press('Enter');
    const narrower = dialog.getByRole('button', { name: 'Narrower: Outline', exact: true });
    await expect(narrower).toHaveAttribute('aria-disabled', 'true');
    await expect(narrower).toHaveAccessibleDescription('Minimum width');
    await narrower.focus(); await expect(narrower).toBeFocused();
    await narrower.click({ force: true }); await expect(separator).toHaveAttribute('aria-valuenow', '56');
    await dialog.press('Escape'); await expect(trigger).toBeFocused();
    await separator.focus(); await separator.press('End');
    await trigger.click();
    await expect(dialog.getByRole('button', { name: 'Wider: Outline', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await dialog.getByRole('button', { name: 'Fit Outline', exact: true }).click();
    const fitted = await separator.getAttribute('aria-valuenow');
    await expect(dialog.getByRole('status')).toHaveText(`Fit Outline: ${fitted} px`);
    await dialog.getByRole('status').evaluate(node => {
      (window as typeof window & { widthAnnouncements?: string[] }).widthAnnouncements = [];
      new MutationObserver(() => { (window as typeof window & { widthAnnouncements: string[] }).widthAnnouncements.push(node.textContent ?? ''); }).observe(node, { childList: true, subtree: true, characterData: true });
    });
    await dialog.getByRole('button', { name: 'Fit Outline', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as typeof window & { widthAnnouncements: string[] }).widthAnnouncements)).toContain('');
    await expect(dialog.getByRole('status')).toHaveText(`Fit Outline: ${fitted} px`);
    expect(Number(fitted)).toBeLessThan(800);
    await dialog.press('Escape'); await page.reload(); await open(page, activity);
    await expect(separator).toHaveAttribute('aria-valuenow', fitted!);
    await trigger.click(); await dialog.getByRole('button', { name: 'Reset all widths' }).click();
    await expect(separator).toHaveAttribute('aria-valuenow', String(width));
    await expect(dialog.getByRole('status')).toHaveText('All column widths reset to defaults.');
    await dialog.press('Escape');
    if (activity === 'Scope') {
      const filterSeparator = page.getByRole('separator', { name: 'Resize Estimate column', exact: true });
      await filterSeparator.focus(); await filterSeparator.press('Home');
      await expect(filterSeparator).toHaveAttribute('aria-valuenow', '56');
    } else {
      // Estimates intentionally has no header funnels (ADR-075 §6).
      await expect(page.locator('.column-filter')).toHaveCount(0);
      const helped = page.locator('.grid-heading [role=columnheader]').filter({ has: page.locator('.field-help-trigger') }).first();
      const helpedSeparator = helped.getByRole('separator');
      await helpedSeparator.focus(); await helpedSeparator.press('Home');
      await expect(helpedSeparator).toHaveAttribute('aria-valuenow', '56');
      await expect(helped.locator('.field-help-trigger')).toBeVisible();
    }
    await geometry(page);
  });
  test(`${activity}: pane width buttons persist, clamp and hide in full width`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, activity);
    const splitter = paneSplitter(page);
    const narrow = page.getByRole('button', { name: 'Narrow details pane', exact: true });
    const widen = page.getByRole('button', { name: 'Widen details pane', exact: true });
    const initial = Number(await splitter.getAttribute('aria-valuenow'));
    await widen.click(); await expect(splitter).toHaveAttribute('aria-valuenow', String(initial + 64));
    await page.reload(); await open(page, activity); await expect(splitter).toHaveAttribute('aria-valuenow', String(initial + 64));
    await narrow.click(); await expect(splitter).toHaveAttribute('aria-valuenow', String(initial));
    await splitter.focus(); await splitter.press('Home');
    await expect(narrow).toHaveAttribute('aria-disabled', 'true');
    await expect(narrow).toHaveAccessibleDescription('Minimum width for this activity');
    await narrow.click({ force: true }); await expect(splitter).toHaveAttribute('aria-valuenow', await splitter.getAttribute('aria-valuemin') ?? '');
    await splitter.press('End'); await expect(widen).toHaveAttribute('aria-disabled', 'true');
    await axe(page, '.details-pane__bar');
    for (const button of [narrow, widen]) { const box = await button.boundingBox(); expect(box!.width).toBe(26); expect(box!.height).toBe(26); }
    await page.setViewportSize({ width: 800, height: 720 });
    await detailsToggle(page).click();
    await expect(page.locator('#details-pane')).toHaveAttribute('data-full', 'true');
    await expect(page.getByRole('button', { name: 'Back to grid', exact: true })).toBeVisible();
    await expect(narrow).toHaveCount(0); await expect(widen).toHaveCount(0);
  });
}

test('Columns is unavailable without rows and never queues a dialog', async ({ page }) => {
  await open(page, 'Scope');
  const search = page.getByRole('textbox', { name: 'Search scope', exact: true });
  const trigger = page.getByRole('button', { name: 'Columns', exact: true });
  await search.fill('no-such-work-package-124');
  await expect(page.getByRole('heading', { name: 'No matching work packages' })).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-disabled', 'true');
  // The reason is the visible tip on focus (#768), not a native title.
  await expect(trigger).not.toHaveAttribute('title');
  await expect(trigger).toHaveAccessibleDescription('No columns to show or size');
  await trigger.focus();
  await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
  await expect(trigger.locator('.control-tip')).toBeVisible();
  await expect(trigger.locator('.control-tip')).toHaveText('Columns · no columns to show or size');
  await trigger.click({ force: true });
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(page.getByRole('treegrid', { name: 'Scope', exact: true })).toBeVisible();
  await expect(search).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // A refetch that empties the project while the dialog is open (real input only): start Refresh, hold its
  // response, open the dialog, then release an empty response.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/projects/*/scope', async route => {
    const response = await route.fetch();
    const body = await response.json();
    await held;
    await route.fulfill({ response, json: { ...body, items: [] } });
  }, { times: 1 });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await trigger.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  release();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-disabled', 'true');
  // Rows return with the next real refresh; the dialog never reopens by itself.
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('treegrid', { name: 'Scope', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a width announcement survives an unrelated grid re-render before delivery', async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, 'Scope');
  if (await detailsPane(page).count()) await detailsToggle(page).click();
  await expect(page.locator('.scope-grid')).toHaveAttribute('data-pinned', 'code-title');
  await page.getByRole('button', { name: 'Columns', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Columns · Scope', exact: true });
  await expect(dialog).toBeVisible();
  // Freeze timers so the 50 ms delivery is still pending when the grid re-renders.
  await page.clock.pauseAt(Date.now() + 60_000);
  await dialog.getByRole('button', { name: 'Wider: Expected (h)', exact: true }).click();
  // A narrower window switches the pinned columns, which re-renders the grid (and the dialog's columns) underneath.
  await page.setViewportSize({ width: 560, height: 900 });
  await expect.poll(() => page.locator('.scope-grid').getAttribute('data-pinned')).not.toBe('code-title');
  await page.clock.runFor(200);
  await expect(dialog.getByRole('status')).toHaveText(/^Wider Expected \(h\): \d+ px$/);
});
