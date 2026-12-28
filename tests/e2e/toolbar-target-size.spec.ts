import { chooseChangeSet } from "./change-set";
import { enterEditMode, setTheme } from "./app-bar";
import { addScopeItem } from "./grid-toolbar";
import { detailsPane } from "./details-pane";
import { expect, test, type Page } from "./attributed-test";
import { selectProject } from "./project-switcher";
import type { WorkspaceProject } from "../../src/contracts/scope-workspace";
import type { EditingSnapshot } from "../../src/contracts/editing";
import { detailsToggle, editingSnapshot } from "./browser-helpers";

/**
 * #147 (WCAG 2.5.8): the grid toolbar's icon buttons (Expand all, Collapse all, Columns, Refresh) keep at
 * least 24×24 px at every supported width and theme, with the details pane closed, open, or holding a wide editor.
 * Read-only: the Add group editor is opened and cancelled, nothing is saved.
 */
async function iconTargets(page: Page) {
  return page.locator(".grid-toolbar .tool-button.icon-button").evaluateAll(buttons => buttons
    .filter(button => (button as HTMLElement).offsetParent !== null)
    .map(button => { const box = button.getBoundingClientRect(); return { name: button.getAttribute("aria-label"), width: box.width, height: box.height }; }));
}
async function expectTargets(page: Page, state: string) {
  const targets = await iconTargets(page);
  expect(targets.map(target => target.name), `${state}: Expand all and Collapse all are shown`).toEqual(expect.arrayContaining(["Expand all", "Collapse all"]));
  for (const target of targets) {
    expect(target.width, `${state}: ${target.name} width`).toBeGreaterThanOrEqual(24);
    expect(target.height, `${state}: ${target.name} height`).toBeGreaterThanOrEqual(24);
  }
}

for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080]] as const) for (const theme of ["light", "dark"] as const) {
  test(`toolbar icon buttons stay at least 24 px at ${width} ${theme}, pane closed, open and with a wide editor`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.goto("/");
    const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
    const project = projects.find(candidate => candidate.code === "DEMO-EDIT-A11Y")!;
    await selectProject(page, project.id);
    await setTheme(page, theme);
    await expect(page.getByTestId("scope-row").first()).toBeVisible();
    const toggle = detailsToggle(page);
    if (await detailsPane(page).count()) await toggle.click();
    await expect(detailsPane(page)).toHaveCount(0);
    await expectTargets(page, "view, pane closed");
    await toggle.click();
    await expect(detailsPane(page)).toBeVisible();
    await expectTargets(page, "view, pane open");
    const snapshot: EditingSnapshot = await editingSnapshot(page, project.id);
    await enterEditMode(page);
    await chooseChangeSet(page, snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
    await expectTargets(page, "edit, pane open");
    await addScopeItem(page, "Group", "at top level");
    await expect(detailsPane(page).locator(".pane-editor")).toBeVisible();
    await expectTargets(page, "edit, Add group editor open");
    await detailsPane(page).locator(".pane-editor").getByRole("button", { name: "Cancel", exact: true }).click();
  });
}

test("the 1280×720 Edit toolbar with an active filter chip and the pane closed takes at most two rows", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const project = projects.find(candidate => candidate.code === "DEMO-EDIT-A11Y")!;
  await selectProject(page, project.id);
  await expect(page.getByTestId("scope-row").first()).toBeVisible();
  const snapshot: EditingSnapshot = await editingSnapshot(page, project.id);
  await enterEditMode(page);
  await chooseChangeSet(page, snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
  const toggle = detailsToggle(page);
  if (await detailsPane(page).count()) await toggle.click();
  await expect(detailsPane(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Filter Estimate", exact: true }).click();
  const checklist = page.getByRole("dialog", { name: "Filter Estimate", exact: true });
  await checklist.getByRole("checkbox").nth(1).uncheck();
  await checklist.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByRole("group", { name: "Active filters", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Editing tools" })).toBeVisible();
  // Scope retains its Columns and Refresh labels, while Import stays icon-only at 1280 px.
  const toolbar = page.locator(".grid-toolbar");
  for (const name of ["Columns", "Refresh"]) {
    const button = toolbar.getByRole("button", { name, exact: true });
    await expect(button.locator(".icon-button__label")).toBeVisible();
  }
  const importMenu = toolbar.getByRole("button", { name: "Import", exact: true });
  await expect(importMenu).toBeVisible();
  await expect(importMenu.locator(".import-menu__label")).toBeHidden();
  // Rows by vertical overlap: controls of one row differ in height, so their tops differ by a few pixels.
  const rowCount = await page.locator(".grid-toolbar > *").evaluateAll(children => {
    const rows: Array<{ top: number; bottom: number }> = [];
    for (const child of children) {
      const rect = child.getBoundingClientRect();
      if ((child as HTMLElement).offsetParent === null || !rect.width || !rect.height) continue;
      const row = rows.find(candidate => rect.top < candidate.bottom && rect.bottom > candidate.top);
      if (row) { row.top = Math.min(row.top, rect.top); row.bottom = Math.max(row.bottom, rect.bottom); } else rows.push({ top: rect.top, bottom: rect.bottom });
    }
    return rows.length;
  });
  expect(rowCount).toBeLessThanOrEqual(2);
  expect((await page.getByRole("treegrid").boundingBox())!.height).toBeGreaterThanOrEqual(120 + 38);
  await expectTargets(page, "1280 edit, chip, pane closed");
});
