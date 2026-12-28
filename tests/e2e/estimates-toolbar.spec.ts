import AxeBuilder from "@axe-core/playwright";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "./attributed-test";
import { enterEditMode } from "./app-bar";
import { selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { setFilter } from "./filters";
import type { WorkspaceProject } from "../../src/contracts/scope-workspace";
import { detailsToggle as toggle } from "./browser-helpers";

// D-137 / ADR-075 §2 Estimates row (slice 13a): toolbar layout, profile-scoped summary, info note, pane on the
// Calculation tab. Read-only: DEMO-LINE is never written. DEMO-LINE has 25 work packages, 24 with a Direct Hours
// estimate.
async function openEstimates(page: Page) {
  await page.goto("/");
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find(project => project.code === "DEMO-LINE")!.id);
  await expect(page.getByTestId("scope-row").first()).toBeVisible();
  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  await expect(page.getByRole("treegrid", { name: "Estimates", exact: true })).toBeVisible();
  await expect(page.getByLabel("Calculator profile")).toHaveValue("direct_hours");
}
async function setPane(page: Page, open: boolean) {
  if ((await toggle(page).getAttribute("aria-pressed") === "true") !== open) await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", String(open));
}
/** Toolbar geometry: the rows its visible controls occupy, and whether any control leaves the toolbar box. */
const toolbarLayout = (page: Page) => page.locator(".grid-toolbar").evaluate(toolbar => {
  const box = toolbar.getBoundingClientRect();
  const parts = [...toolbar.children].filter(child => child.getBoundingClientRect().width > 0 && child.getBoundingClientRect().height > 0)
    .map(child => ({ name: child.className, rect: child.getBoundingClientRect() }));
  const rows: Array<{ top: number; bottom: number; names: string[] }> = [];
  for (const part of parts) {
    const row = rows.find(candidate => part.rect.top < candidate.bottom && part.rect.bottom > candidate.top);
    if (row) { row.names.push(part.name); row.top = Math.min(row.top, part.rect.top); row.bottom = Math.max(row.bottom, part.rect.bottom); }
    else rows.push({ top: part.rect.top, bottom: part.rect.bottom, names: [part.name] });
  }
  rows.sort((a, b) => a.top - b.top);
  return {
    rows: rows.map(row => row.names),
    outside: parts.filter(part => part.rect.left < box.left - 0.5 || part.rect.right > box.right + 0.5).map(part => part.name),
  };
});

test("Estimates transfer menus keep their accessible names on hover", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEstimates(page);
  await setPane(page, false);
  await enterEditMode(page);

  const toolbar = page.locator(".grid-toolbar--estimates");
  await expect(toolbar.getByRole("button", { name: "Phases", exact: true })).toBeEnabled();
  for (const [name, selector] of [["Import", ".import-menu"], ["Export", ".export-menu"]] as const) {
    const trigger = toolbar.getByRole("button", { name, exact: true });
    await trigger.hover();
    await expect(trigger).toHaveAccessibleName(name);
    if (name === "Import") await expect(trigger.locator(".control-tip")).toBeVisible();
    const { violations } = await new AxeBuilder({ page })
      .include(`.grid-toolbar--estimates ${selector}`)
      .withRules(["label-content-name-mismatch"])
      .analyze();
    expect.soft(violations, `${name} on hover`).toEqual([]);
  }
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`Estimates toolbar, summary and note fit at ${viewport.width}×${viewport.height} with the pane open and closed`, viewport.width === 1280 ? { tag: "@core" } : {}, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openEstimates(page);
    // Same toolbar plus Profile and Inputs/Components/Results/All.
    const modes = page.getByRole("group", { name: "Review display", exact: true });
    for (const mode of ["Inputs", "Components", "Results", "All"]) await expect(modes.getByRole("button", { name: mode, exact: true })).toBeVisible();
    await expect(modes.getByRole("button", { name: "Results", exact: true })).toHaveAttribute("aria-pressed", "true");

    const toolbar = page.locator(".grid-toolbar--estimates");
    for (const name of ["Columns", "Refresh"]) {
      const button = toolbar.getByRole("button", { name, exact: true });
      const label = button.locator(".icon-button__label");
      await expect(button).toHaveAccessibleName(name);
      if (viewport.width === 1440) {
        await expect(label).toBeVisible();
        await expect(label).toHaveText(name);
        await button.hover();
        await expect(button.locator(".control-tip")).toBeVisible();
        const { violations } = await new AxeBuilder({ page })
          .include(".grid-toolbar--estimates")
          .withRules(["label-content-name-mismatch"])
          .analyze();
        expect.soft(violations, `${name} with its label and tip visible`).toEqual([]);
      } else {
        await expect(label).toBeHidden();
        const tip = button.locator(".control-tip");
        await button.hover();
        await expect(tip).toBeVisible();
        await expect(tip).toHaveText(name);
        await modes.getByRole("button", { name: "Results", exact: true }).hover();
        await expect(tip).toBeHidden();
        // Tab from the preceding toolbar control to show the keyboard-focus tip.
        if (name === "Columns") await toolbar.getByRole("button", { name: "Filters", exact: true }).focus();
        else await toolbar.getByRole("button", { name: "Columns", exact: true }).focus();
        await page.keyboard.press("Tab");
        await expect(button).toBeFocused();
        await expect(tip).toBeVisible();
      }
    }

    for (const open of [true, false]) {
      await setPane(page, open);
      const layout = await toolbarLayout(page);
      expect(layout.outside).toEqual([]);
      expect(layout.rows).toHaveLength(open ? 2 : 1);
      if (open) {
        expect(layout.rows[0]).toEqual(expect.arrayContaining(["search-box", "review-profile", "review-modes"]));
        expect(layout.rows[1]![0]).toContain("filters-menu");
        expect(layout.rows[1]).toEqual(expect.arrayContaining(["grid-toolbar__end"]));
      }

      // Profile-scoped summary on one line: no sideways scrolling, no Scope-only coverage tile.
      const summary = page.getByRole("group", { name: "Estimates summary", exact: true });
      expect(await summary.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await expect(summary.getByText("Work packages with Direct Hours", { exact: true })).toBeVisible();
      await expect(page.getByTestId("matching-count")).toHaveText("24 / 25");
      await expect(summary.getByText("Expected effort · Direct Hours", { exact: true })).toBeVisible();
      await expect(summary.getByText("Quoted effort · Direct Hours", { exact: true })).toBeVisible();
      await expect(page.getByTestId("coverage-summary")).toHaveCount(0);
      await expect(page.getByRole("contentinfo", { name: "Status bar" })).toContainText(/\d+ rows · Direct Hours(?! · filtered)/);

      // Info note: one whole line, not clipped by the short-window message cap.
      const note = page.locator(".estimates-note");
      await expect(note).toHaveText("Group rows add up only Direct Hours estimates. Click a value to see how it was calculated.");
      const text = note.locator(".message-bar__text");
      expect((await text.boundingBox())!.height).toBeLessThanOrEqual(19);
      expect(await page.locator(".message-stack__scroll").evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);

      // The grid keeps a usable body.
      expect((await page.getByRole("treegrid", { name: "Estimates", exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(120 + 38);
    }
  });
}

test("Estimates summary says filtered only for the user's own filters; exports keep their headers", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEstimates(page);
  await setFilter(page, "Department/Expertise", ["PLC"]);
  const summary = page.getByRole("group", { name: "Estimates summary", exact: true });
  await expect(summary.getByText("Matching work packages with Direct Hours", { exact: true })).toBeVisible();
  await expect(summary.getByText("Filtered expected effort · Direct Hours", { exact: true })).toBeVisible();
  await expect(summary.getByText("Filtered quoted effort · Direct Hours", { exact: true })).toBeVisible();
  await expect(page.getByRole("contentinfo", { name: "Status bar" })).toContainText(/\d+ rows · Direct Hours · filtered/);
  // Grid headers show "(h)"; the Visible rows CSV keeps its stored " · h" headers (exports unchanged).
  const grid = page.getByRole("treegrid", { name: "Estimates", exact: true });
  await expect(grid.getByRole("columnheader", { name: "Result: Expected (h)", exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Visible rows (.csv)", exact: true }).click();
  const csv = await readFile((await (await download).path())!, "utf8");
  expect(csv.split("\n")[0]).toContain('"result: Expected · h"');
  expect(csv.split("\n")[0]).not.toContain("(h)");
});

test("an Estimates row opens the pane on the Calculation tab, by pointer and by keyboard", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEstimates(page);
  const grid = page.getByRole("treegrid", { name: "Estimates", exact: true });
  const row = grid.getByRole("row", { name: /Sequence control$/ }).first();
  // Pointer: a click on the row (not on a value cell) opens Calculation and keeps focus in the grid.
  await row.locator('[data-column-id="code"]').click();
  const calculation = detailsPane(page).getByRole("tab", { name: "Calculation", exact: true });
  await expect(calculation).toHaveAttribute("aria-selected", "true");
  await expect(row).toBeFocused();
  // Keyboard: Enter on another row opens Calculation and moves focus to it.
  // ArrowDown moves focus on the next frame; Enter goes to the newly focused row.
  await page.keyboard.press("ArrowDown");
  const next = grid.getByRole("row", { name: /Safety & interlocks$/ }).first();
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(detailsPane(page).getByRole("heading", { name: "Safety & interlocks", exact: true })).toBeVisible();
  await expect(calculation).toHaveAttribute("aria-selected", "true");
  await expect(calculation).toBeFocused();
});

for (const viewport of [{ width: 320, height: 640 }, { width: 425, height: 800 }]) {
  test(`phone width ${viewport.width}×${viewport.height}: Estimates keeps three grid rows without page overflow`, viewport.width === 320 ? { tag: "@core" } : {}, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openEstimates(page);
    await setPane(page, false);
    const grid = page.getByRole("treegrid", { name: "Estimates", exact: true });
    // ADR-075 amendment (e), extended in slice 13a: the content column scrolls instead of squeezing the grid.
    expect((await grid.boundingBox())!.height).toBeGreaterThanOrEqual(38 * 4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const layout = await toolbarLayout(page);
    expect(layout.outside).toEqual([]);
    // Narrow columns wrap freely, but no row starts with a divider (review O2).
    for (const row of layout.rows) expect(row[0]).not.toContain("grid-toolbar__divider");
    await expect(page.locator(".estimates-note")).toContainText("Group rows add up only Direct Hours estimates.");
  });
}

/** Opens a toolbar menu and checks that every item lies inside the viewport and is visible when reached by keyboard. */
async function expectMenuInside(page: Page, trigger: string, group: string) {
  await page.getByRole("button", { name: trigger, exact: true }).click();
  const menu = page.getByRole("group", { name: group, exact: true });
  await expect(menu).toBeVisible();
  const viewport = page.viewportSize()!;
  const items = menu.getByRole("button");
  const count = await items.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index++) {
    const item = items.nth(index);
    if (index) await page.keyboard.press("ArrowDown");
    if (await item.isEnabled()) await expect(item).toBeFocused();
    const box = (await item.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    // Not clipped by a scrolling ancestor: the item's centre hit-tests to the item itself.
    expect(await item.evaluate(element => { const rect = element.getBoundingClientRect(); const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2); return !!hit && element.contains(hit); })).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole("button", { name: trigger, exact: true })).toBeFocused();
}

for (const [width, height, tab, pane] of [[1280, 720, "Estimates", true], [1440, 900, "Estimates", true], [640, 360, "Scope", false], [640, 360, "Estimates", false], [320, 640, "Estimates", false]] as const) {
  test(`toolbar menus open inside the viewport at ${width}×${height} on ${tab}${pane ? " with the pane" : ""} (review A1)`, width === 1280 ? { tag: "@core" } : {}, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openEstimates(page);
    if (tab === "Scope") await page.getByRole("button", { name: "Scope", exact: true }).click();
    await setPane(page, pane);
    // Filters ▾ starts toolbar row 2 beside the pane; its popup used to open past the window's left edge.
    await expectMenuInside(page, "Filters", "Filters");
    await expectMenuInside(page, "Export", "Export");
  });
}

/** The focused element's bounds lie inside the viewport and it is the topmost element at its centre. */
async function expectFocusedVisible(page: Page) {
  const state = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return null;
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, hit: !!hit && element.contains(hit), width: innerWidth, height: innerHeight };
  });
  expect(state).not.toBeNull();
  expect(state!.top).toBeGreaterThanOrEqual(0);
  expect(state!.left).toBeGreaterThanOrEqual(0);
  expect(state!.bottom).toBeLessThanOrEqual(state!.height);
  expect(state!.right).toBeLessThanOrEqual(state!.width);
  expect(state!.hit).toBe(true);
}

/** The menu and the trigger scroll the focused item into view asynchronously; poll the same visibility assertion instead of reading it once (#526). */
async function expectFocusedVisibleSoon(page: Page) {
  await expect.poll(async () => { try { await expectFocusedVisible(page); return true; } catch { return false; } }).toBe(true);
}

test("an open menu stays inside the viewport while the content column scrolls and the window shrinks; Escape returns focus to a visible trigger (R3 review)", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 360 });
  await openEstimates(page);
  await page.getByRole("button", { name: "Scope", exact: true }).click();
  await setPane(page, false);
  const column = page.locator("main.workspace");
  await column.evaluate(element => { element.scrollTop = 0; });
  const trigger = page.getByRole("button", { name: "Filters", exact: true });
  await trigger.click();
  const menu = page.getByRole("group", { name: "Filters", exact: true });
  await expect(menu).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("button", { name: /^Department\/Expertise/ })).toBeFocused();
  // Scroll the content column so the toolbar (and the trigger) leave its visible area.
  const scrolled = await column.evaluate(element => { element.scrollTop = element.scrollHeight; return element.scrollTop; });
  expect(scrolled).toBeGreaterThan(0);
  const triggerHidden = await trigger.evaluate(element => {
    const rect = element.getBoundingClientRect(), box = document.querySelector("main.workspace")!.getBoundingClientRect();
    return rect.bottom <= box.top || rect.top >= box.bottom;
  });
  expect(triggerHidden).toBe(true);
  await expect(menu).toBeVisible();
  await expectFocusedVisible(page);
  // Shrink the window under the open menu.
  await page.setViewportSize({ width: 600, height: 260 });
  await expect(menu).toBeVisible();
  await expectFocusedVisibleSoon(page);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expectFocusedVisibleSoon(page);
  // Escape closes the menu and returns focus to its trigger, scrolled back into view (never an off-screen focus).
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expectFocusedVisibleSoon(page);
});

test("a press outside an open top-layer menu closes it and leaves focus on the pressed control (R3 review)", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEstimates(page);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const menu = page.getByRole("group", { name: "Export", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("button").first()).toBeFocused();
  const row = page.getByRole("treegrid", { name: "Estimates", exact: true }).getByRole("row", { name: /Sequence control$/ }).first();
  await row.locator('[data-column-id="code"]').click();
  await expect(menu).toHaveCount(0);
  await expect(row).toBeFocused();
  await expect(page.getByRole("button", { name: "Export", exact: true })).toHaveAttribute("aria-expanded", "false");
});
