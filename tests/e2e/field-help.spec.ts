import { chooseChangeSet, paneEditor } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { enterEditMode, fieldHelpToggle, setFieldHelp, setTheme } from "./app-bar";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "./attributed-test";
import { selectProject } from "./project-switcher";
import { editingSnapshot } from "./browser-helpers";

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  for (const theme of ["light", "dark"] as const) {
    test(`field help interactions and persistence at ${viewport.width} ${theme}`, async ({ page, context }) => {
      await page.clock.install();
      await page.setViewportSize(viewport);
      const runtimeErrors: string[] = [];
      page.on("pageerror", error => runtimeErrors.push(error.message));
      page.on("console", message => { if (["error", "warning"].includes(message.type())) runtimeErrors.push(message.text()); });
      await page.goto("/");
      const projects = await (await page.request.get("/api/projects")).json();
      const project = projects.find((row: { code: string }) => row.code === "DEMO-LINE");
      await selectProject(page, project.id);
      await setTheme(page, theme);
      const control = await fieldHelpToggle(page);
      await expect(control).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
      const directory = process.env.FIELD_HELP_SCREENSHOTS ?? process.env.BROWSER_EVIDENCE_DIR;
      const capture = async (name: string) => {
        if (directory) { await mkdir(directory, { recursive: true }); await page.screenshot({ path: path.join(directory, `field-help-${viewport.width}-${theme}-${name}.png`) }); }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      };
      const grid = page.getByRole("treegrid", { name: "Scope", exact: true });
      const header = grid.getByRole("columnheader", { name: "Expected (h)", exact: true });
      const width = await header.evaluate(element => element.getBoundingClientRect().width);
      await header.getByRole("button", { name: "Help: Expected (h)", exact: true }).click();
      await expect(page.getByRole("tooltip")).toContainText("before commercial buffer");
      expect(await header.evaluate(element => element.getBoundingClientRect().width)).toBe(width);
      await capture("grid");
      await page.keyboard.press("Escape"); await expect(page.getByRole("tooltip")).toHaveCount(0);

      await enterEditMode(page);
      const editing = await editingSnapshot(page, project.id);
      await chooseChangeSet(page, editing.changeSets[0]!.id);
      await addScopeItem(page, "Work package", "at top level");
      const dialog = paneEditor(page, "Add work package");
      const trigger = dialog.getByRole("button", { name: "Help: Outline code", exact: true });
      await trigger.hover();
      const bubble = page.getByRole("tooltip");
      await expect(bubble).toContainText("What it is"); await expect(bubble).toContainText("An optional display code for this item");
      await expect(bubble).toContainText("Expected input"); await expect(bubble).toContainText("Enter a code or leave blank");
      await expect(bubble).toContainText("Example"); await expect(bubble).toContainText("1.2");
      expect(await trigger.getAttribute("aria-describedby")).toBe(await bubble.getAttribute("id"));
      const box = (await bubble.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width); expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      // Moving into the tooltip keeps the text readable; leaving closes after grace.
      await bubble.hover(); await expect(bubble).toBeVisible();
      await dialog.getByRole("heading").first().hover(); await expect(bubble).toHaveCount(0);
      await trigger.focus(); await expect(bubble).toBeVisible();
      // Leave the trigger with the mouse so its close timer is pending, then run
      // past it: focus on the trigger must keep the help open.
      await trigger.hover(); await dialog.getByRole("heading").first().hover();
      await page.clock.fastForward(250);
      await expect(trigger).toBeFocused(); await expect(bubble).toBeVisible();
      await capture("editor");
      await page.keyboard.press("Escape"); await expect(bubble).toHaveCount(0);
      await expect(trigger).toBeFocused(); await expect(dialog).toBeVisible();
      // Label text must still focus its input instead of activating the help button.
      await dialog.locator("label").filter({ hasText: /^Outline code$/ }).click();
      await expect(dialog.getByLabel("Outline code", { exact: true })).toBeFocused();
      await expect(bubble).toHaveCount(0);
      // Hover opens help while focus stays in the editor input; Escape consumes
      // only help, and a second Escape still reaches the pane editor.
      await trigger.hover(); await expect(bubble).toBeVisible();
      await expect(dialog.getByLabel("Outline code", { exact: true })).toBeFocused();
      // #126: the full axe audit focuses Cancel while pointer-opened help is
      // still present. The first Escape belongs to help even from the footer.
      await dialog.getByRole("button", { name: "Cancel", exact: true }).focus();
      await expect(bubble).toBeVisible();
      await page.keyboard.press("Escape"); await expect(bubble).toHaveCount(0);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
      await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Add", exact: true })).toBeFocused();
      await addScopeItem(page, "Work package", "at top level");
      // The editor focuses its first field after mounting; on a loaded host that lands after a click on the help
      // trigger and blurs it (closing the bubble mid-dblclick). Wait for the editor to settle before opening help.
      await expect(dialog.getByLabel("Title", { exact: true })).toBeFocused();
      await trigger.click(); await expect(bubble).toBeVisible();
      // Clicking/selecting text inside the bubble must survive trigger blur.
      await bubble.getByText("What it is", { exact: true }).dblclick();
      await expect(bubble).toBeVisible();
      expect(await page.evaluate(() => window.getSelection()?.toString().length)).toBeGreaterThan(0);
      await dialog.getByLabel("Title", { exact: true }).click(); await expect(bubble).toHaveCount(0);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await setFieldHelp(page, false);
      await expect(page.getByRole("button", { name: /^Help: / })).toHaveCount(0);
      await addScopeItem(page, "Work package", "at top level");
      await expect(page.getByRole("button", { name: /^Help: / })).toHaveCount(0);
      await capture("off");
      await paneEditor(page, "Add work package").getByRole("button", { name: "Cancel", exact: true }).click();
      await page.reload(); await expect(await fieldHelpToggle(page)).toHaveAttribute("aria-pressed", "false");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: /^Help: / })).toHaveCount(0);
      // Real cross-tab storage events update both the header and rendered triggers.
      const second = await context.newPage(); await second.goto("/");
      const secondControl = await fieldHelpToggle(second);
      await expect(secondControl).toHaveAttribute("aria-pressed", "false");
      await secondControl.click(); await second.keyboard.press("Escape");
      await expect(await fieldHelpToggle(page)).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: /^Help: / }).first()).toBeVisible();
      await second.close();
      expect(runtimeErrors).toEqual([]);
    });
  }
}

test("field help stays open after a touch tap and closes on an outside tap", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  const project = projects.find((row: { code: string }) => row.code === "DEMO-LINE");
  await selectProject(page, project.id);
  await page.getByRole("button", { name: "Help: Expected (h)", exact: true }).tap();
  const bubble = page.getByRole("tooltip");
  await expect(bubble).toContainText("What it is");
  // Advance past the mouse's 160ms close timer: touch help must survive it.
  await page.clock.fastForward(250);
  await expect(bubble).toBeVisible();
  await page.locator(".summary-bar").getByText("Work packages", { exact: true }).tap();
  await expect(bubble).toHaveCount(0);
  await context.close();
});


test("field help falls back when the Popover API is unavailable", async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(HTMLElement.prototype, "showPopover", { value: undefined, configurable: true }); });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Help: Expected (h)", exact: true }).click();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("multi-value dimension keeps its legend name separate from help", async ({ page }) => {
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  const project = projects.find((row: { code: string }) => row.code === "DEMO-LINE");
  await selectProject(page, project.id);
  const editing = await editingSnapshot(page, project.id);
  const dimension = editing.dimensions[0]!;
  expect(dimension).toBeDefined();
  dimension.isMultiValue = true;
  await page.route(`**/api/projects/${project.id}/editing`, async route => {
    if (route.request().method() === "GET") await route.fulfill({ json: editing });
    else await route.continue();
  });
  await enterEditMode(page);
  await chooseChangeSet(page, editing.changeSets[0]!.id);
  await addScopeItem(page, "Work package", "at top level");
  const fieldset = page.getByRole("group", { name: dimension.name, exact: true });
  await expect(fieldset).toBeVisible();
  await expect(fieldset.locator("legend")).toHaveText(dimension.name);
  await fieldset.getByRole("button", { name: `Help: ${dimension.name}`, exact: true }).focus();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await expect(fieldset.locator("legend button, legend div, legend dl")).toHaveCount(0);
  await expect(fieldset).toHaveAccessibleName(dimension.name);
});
