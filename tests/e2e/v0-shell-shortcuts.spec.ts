import { expect, test, type Page } from "./attributed-test";
import { test as plainTest } from "./base-test";
import { appMenuButton, chooseMenuItem, expectMode, modeMenu, openAppMenu } from "./app-bar";
import { changeSetChooser, paneEditor, pickChangeSet } from "./change-set";
import { selectProject, chooseProjectAction } from "./project-switcher";
import { createEmptyScopeProject, editingSnapshot } from "./browser-helpers";
import { startTour, tourStorageKey } from "../../src/features/tour/tour-state";
import { mkdir } from "node:fs/promises";

const toggle = (page: Page, state = "Viewing") => page.getByRole("button", { name: `${state}: switch to ${state === "Editing" ? "Viewing" : "Editing"}`, exact: true });
async function demo(page: Page) {
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find((project: { code: string }) => project.code === "DEMO-LINE").id);
  await expect(toggle(page)).toBeEnabled();
}
async function capture(page: Page, name: string) {
  if (!process.env.BROWSER_EVIDENCE_DIR) return;
  await mkdir(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/v0-shell-${name}.png` });
}
// Width-independent keyboard/state workflows run at the compact laptop width only. The launcher
// workflow keeps both widths: its focus return differs between the docked and full-width pane.
for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }]) {
  if (viewport.width === 1280) test(`split mode toggle, scoped M, help and persisted off switch at ${viewport.width}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize(viewport); await demo(page);
    await expect(page).toHaveTitle("ScopeΣ");
    await expect(page.getByRole("group", { name: "Mode control", exact: true })).toBeVisible();
    await toggle(page).click(); await expectMode(page, "Editing"); await expect(toggle(page, "Editing")).toBeFocused();
    await toggle(page, "Editing").click(); await expectMode(page, "Viewing");
    await toggle(page).press("ArrowDown");
    await expect(page.getByRole("group", { name: "Mode", exact: true })).toBeVisible();
    await page.keyboard.press("m"); await expectMode(page, "Viewing");
    await page.keyboard.press("Escape"); await expect(modeMenu(page)).toBeFocused();
    await modeMenu(page).click(); await expect(page.getByRole("group", { name: "Mode", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    const search = page.getByRole("textbox", { name: "Search scope", exact: true });
    await search.focus(); await page.keyboard.press("m"); await expectMode(page, "Viewing"); await expect(search).toHaveValue("m");
    await search.fill("");
    const scope = page.getByRole("button", { name: "Scope", exact: true });
    await scope.focus(); await page.keyboard.press("m"); await expectMode(page, "Editing"); await expect(scope).toBeFocused();
    await page.getByRole("button", { name: "Baselines", exact: true }).click();
    await expectMode(page, "Editing"); await page.keyboard.press("m"); await expectMode(page, "Viewing");
    await page.keyboard.press("m"); await expectMode(page, "Editing");
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    await expectMode(page, "Editing paused"); await page.keyboard.press("m"); await expectMode(page, "Editing paused");
    // #110 authoring participates in named Edit mode, including the scoped M toggle.
    await page.getByRole("button", { name: "Calculators", exact: true }).click(); await expectMode(page, "Editing");
    await page.keyboard.press("m"); await expectMode(page, "Viewing");
    await page.keyboard.press("m"); await expectMode(page, "Editing");
    await scope.click(); await expectMode(page, "Editing");
    await scope.focus(); await page.keyboard.press("?");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true });
    await expect(help).toBeVisible(); await expect(help.getByRole("table")).toHaveCount(6);
    await expect(help.getByRole("heading", { name: "Scope grid, row mode", exact: true })).toBeVisible();
    await expect(help.getByRole("heading", { name: "Scope grid, cell mode", exact: true })).toBeVisible();
    // #125 (a11y audit F-9): a keyboard-opened dialog focuses its checkbox, not the scrolling body.
    await expect(help.getByRole("checkbox", { name: "Single-key shortcuts", exact: true })).toBeFocused();
    await capture(page, `help-${viewport.width}`);
    await page.keyboard.press("Escape"); await expect(scope).toBeFocused();
    await chooseMenuItem(page, "Help", "Keyboard shortcuts"); await expect(help).toBeVisible();
    await help.getByRole("checkbox", { name: "Single-key shortcuts", exact: true }).uncheck();
    await help.getByRole("button", { name: "Close", exact: true }).click(); await expect(appMenuButton(page, "Help")).toBeFocused();
    await expect(toggle(page, "Editing")).not.toHaveAttribute("aria-keyshortcuts");
    await expect(toggle(page, "Editing")).not.toHaveAttribute("title");
    expect(await page.evaluate(() => localStorage.getItem("scopesigma.shortcuts.v1"))).toBe("off");
    await page.keyboard.press("m"); await expectMode(page, "Editing");
    await page.keyboard.press("?"); await expect(help).toBeHidden();
    const menu = await openAppMenu(page, "Help"); await expect(menu.locator("kbd")).toHaveCount(0);
    await menu.getByRole("button", { name: "Keyboard shortcuts", exact: true }).click();
    await help.getByRole("checkbox", { name: "Single-key shortcuts", exact: true }).check();
    await page.keyboard.press("Escape");
    await expect(toggle(page, "Editing")).toHaveAttribute("aria-keyshortcuts", "M");
    await capture(page, `split-mode-${viewport.width}`);
    expect(errors).toEqual([]);
  });

  test(`G W E I launchers use selection, chooser and focus return at ${viewport.width}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport); await demo(page);
    const { projectId, bootstrapChangeSetId } = await createEmptyScopeProject(page,
      `DEMO-EDIT-KEYS-${viewport.width}-${crypto.randomUUID()}`, "Synthetic shortcuts");
    await page.reload(); await selectProject(page, projectId);
    const scope = page.getByRole("button", { name: "Scope", exact: true }); await scope.focus();
    for (const key of ["g", "G", "w", "W", "e", "i"]) await page.keyboard.press(key);
    await expect(page.locator(".pane-editor")).toHaveCount(0);
    await page.keyboard.press("m");
    // Viewing also shows an always-enabled Add first group (#767): wait for the Editing state before checking readiness.
    await expect(page.getByText("Create a root group first", { exact: true })).toBeVisible();
    const add = page.getByRole("button", { name: "Add first group", exact: true }); await expect(add).toBeEnabled();
    await expect(add).toHaveAttribute("aria-keyshortcuts", "G");
    await scope.focus(); await page.keyboard.press("Shift+W"); await expect(changeSetChooser(page)).toBeHidden();
    await add.focus(); await page.keyboard.press("g");
    await expect(changeSetChooser(page)).toBeVisible();
    await changeSetChooser(page).getByRole("button", { name: "Cancel", exact: true }).click(); await expect(add).toBeFocused();
    await page.keyboard.press("g"); await pickChangeSet(page, bootstrapChangeSetId);
    const group = paneEditor(page, "Add group"); await expect(group.getByLabel("Title", { exact: true })).toBeFocused();
    await group.getByRole("button", { name: "Cancel", exact: true }).focus(); await page.keyboard.press("m"); await expectMode(page, "Editing");
    await expect(group).toBeVisible();
    for (const key of ["g", "G", "w", "W", "e", "i", "?"]) { await page.keyboard.press(key); await expect(group).toBeVisible(); }
    await group.getByLabel("Title", { exact: true }).fill("Keyboard root"); await group.getByRole("button", { name: "Create item", exact: true }).click();
    await expect(page.getByRole("button", { name: "Edit item", exact: true })).toBeEnabled();
    // Post-save focus is outside text entry; the next launcher works without a click.
    await page.keyboard.press("w");
    const work = paneEditor(page, "Add work package"); await expect(work.getByLabel("Title", { exact: true })).toBeFocused();
    await work.getByLabel("Title", { exact: true }).fill("Keyboard work");
    await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
    await work.getByLabel("Department/Expertise", { exact: true }).selectOption({ label: "Engineering" });
    await work.getByRole("button", { name: "Create item", exact: true }).click();
    const estimateButton = page.getByRole("button", { name: "Create estimate", exact: true }); await expect(estimateButton).toBeEnabled();
    await expect(estimateButton).toHaveAttribute("aria-keyshortcuts", "E");
    const overview = page.getByRole("tab", { name: "Overview", exact: true }); await expect(overview).toBeFocused();
    // That tab unmounts while editing: Cancel uses the selected row fallback.
    const origin = page.getByRole("row", { name: /Keyboard work/ }).first();
    await page.keyboard.press("e"); const estimate = paneEditor(page, "Create estimate"); await expect(estimate).toBeVisible();
    await estimate.getByRole("button", { name: "Cancel", exact: true }).click(); await expect(origin).toBeFocused();
    await page.keyboard.press("i"); const item = paneEditor(page, "Edit item"); await expect(item).toBeVisible();
    await item.getByRole("button", { name: "Cancel", exact: true }).click(); await expect(origin).toBeFocused();
    for (const [key, title] of [["g", "Add group"], ["Shift+G", "Add group"], ["w", "Add work package"], ["Shift+W", "Add work package"]]) {
      await page.keyboard.press(key!); const editor = paneEditor(page, title!); await expect(editor).toBeVisible();
      await editor.getByRole("button", { name: "Cancel", exact: true }).click(); await expect(origin).toBeFocused();
    }
    // Focus and selection differ: E continues to target the work package while the root row merely has focus.
    const root = page.getByRole("row", { name: /Keyboard root/ }).first(); await root.focus();
    await page.keyboard.press("e"); await expect(estimate).toContainText("Keyboard work");
    await estimate.getByRole("button", { name: "Cancel", exact: true }).click();
    // Focus return is asynchronous; full-width estimate editing can unmount virtual rows on a laptop, so the
    // selected row is the fallback. Poll until one of the two rows holds focus.
    await expect.poll(() => page.evaluate(() => {
      const active = document.activeElement;
      return active?.getAttribute("role") === "row" && /Keyboard (root|work)/.test(active.textContent ?? "");
    })).toBe(true);
    await capture(page, `launchers-${viewport.width}`);
    const projects = await (await page.request.get("/api/projects")).json();
    const reviewId = projects.find((project: { code: string }) => project.code === "DEMO-REVIEW").id;
    await selectProject(page, reviewId); await toggle(page).click();
    const snapshot = await editingSnapshot(page, reviewId);
    const estimated = snapshot.items.find((row: { estimate: unknown; values: { nodeType: string } }) => row.values.nodeType === "WORK_PACKAGE" && row.estimate)!;
    await page.getByRole("textbox", { name: "Search scope", exact: true }).fill(estimated.values.title);
    await page.getByRole("button", { name: estimated.values.title, exact: true }).click();
    await expect(page.getByRole("button", { name: "Edit estimate", exact: true })).toBeEnabled();
    await scope.focus(); await page.keyboard.press("e"); await pickChangeSet(page, snapshot.changeSets[0]!.id);
    await expect(paneEditor(page, "Edit estimate")).toBeVisible();
    await paneEditor(page, "Edit estimate").getByRole("button", { name: "Cancel", exact: true }).click();

  });

  if (viewport.width === 1280) test(`Create project stays Editing and opens the chooser once with its notice at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport); await demo(page); await toggle(page).click();
    await expect(page.getByRole("button", { name: "Project setup", exact: true })).toBeEnabled();
    await chooseProjectAction(page, "New project…");
    const create = page.getByRole("dialog", { name: "Create project", exact: true });
    await create.getByLabel("Project code").fill(`DEMO-EDIT-CREATE-${viewport.width}-${crypto.randomUUID()}`);
    await create.getByLabel("Project name").fill("Synthetic post-create chooser");
    await create.getByRole("button", { name: "Create project", exact: true }).click();
    await expectMode(page, "Editing"); await expect(changeSetChooser(page)).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Project created." })).toHaveText("Project created. To start editing, choose a Change Set (BOOTSTRAP · Create project is ready), then open Project setup.");
    await capture(page, `created-chooser-${viewport.width}`);
    await changeSetChooser(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(changeSetChooser(page)).toBeHidden();
    await page.getByRole("button", { name: "Scope", exact: true }).focus(); await page.keyboard.press("m"); await page.keyboard.press("m");
    await expect(page.getByRole("button", { name: "Project setup", exact: true })).toBeEnabled(); await expect(changeSetChooser(page)).toBeHidden();
  });

  if (viewport.width === 1280) plainTest(`first keyboard Edit asks for a name and restores its opener at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport); await demo(page);
    await toggle(page).click(); const name = page.getByRole("dialog", { name: "Your name", exact: true }); await expect(name).toBeVisible();
    await name.getByRole("button", { name: "Cancel", exact: true }).click(); await expect(toggle(page)).toBeFocused();
    const scope = page.getByRole("button", { name: "Scope", exact: true }); await scope.focus(); await page.keyboard.press("m"); await expect(name).toBeVisible();
    await name.getByLabel("Your name", { exact: true }).fill("Keyboard author"); await name.getByRole("button", { name: "Save name", exact: true }).click();
    await expectMode(page, "Editing"); await expect(scope).toBeFocused();
  });
}

test("a version-3 tour record is discarded instead of resumed", async ({ page }) => {
  const old = { ...startTour({ projectId: "019cefc2-2280-7000-8000-000000000001", code: "TOUR-20261108-120000" }, Date.now(), { width: 1280, height: 720 }), version: 3, phase: "paused" };
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: tourStorageKey, value: JSON.stringify(old) });
  await demo(page); await chooseMenuItem(page, "Help", "Guided tour");
  await expect(page.getByRole("dialog", { name: "Start guided tour", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Guided tour step", exact: true })).toHaveCount(0);
});
