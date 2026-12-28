import { enterEditMode } from "./app-bar";
import { expect, test } from "./attributed-test";
import { changeSetChooser, createChangeSet, expectWorkingChangeSet, paneEditor } from "./change-set";
import { detailsPane } from "./details-pane";
import { selectProject } from "./project-switcher";
import { createEmptyScopeProject, savedNotice } from "./browser-helpers";

/**
 * D-137 slice 8 (ADR-075 §2, §3.5): an empty project's Add and New actions in Edit. It creates a project, so it runs
 * in the project-creating Playwright project after the directory and backup checks (config/playwright.config.ts).
 */


test("an empty project offers Add and New actions; a new Change Set returns to the empty state with Add enabled", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const code = `EMPTY-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const { projectId } = await createEmptyScopeProject(page, code, "Synthetic empty pane project");
  await page.reload();
  await selectProject(page, projectId);
  await expect(page.getByRole("heading", { name: "This project has no scope yet" })).toBeVisible();
  await expect(page.getByText("Start with a group: it becomes the project root, and work packages go inside it.")).toBeVisible();
  // Viewing offers the next step as one button (#767); it is checked end to end in the test below.
  await expect(page.getByRole("group", { name: "Add scope", exact: true }).getByRole("button")).toHaveText(["Add first group"]);
  await enterEditMode(page);
  const actions = page.getByRole("group", { name: "Add scope", exact: true });
  // Viewing also shows an always-enabled Add first group: wait for the Editing state before checking readiness.
  await expect(actions).toContainText("Create a root group first");
  await expect(actions.getByRole("button", { name: "Add first group", exact: true })).toBeEnabled();
  await expect(actions.getByRole("button", { name: "Add work package", exact: true })).toBeDisabled();
  const projectActions = page.getByRole("group", { name: "Project actions", exact: true });
  await expect(projectActions.getByRole("button", { name: "New project…", exact: true })).toBeEnabled();
  await expect(projectActions.getByRole("button", { name: "Import project…", exact: true })).toBeEnabled();
  // Add group without a Change Set opens the chooser; a Change Set created there resumes Add group (ADR-075 §3.5).
  await actions.getByRole("button", { name: "Add first group", exact: true }).click();
  await expect(changeSetChooser(page)).toContainText("Then: Add group.");
  const changeSetCode = `START-${Date.now().toString(36).toUpperCase()}`;
  await createChangeSet(page, { code: changeSetCode, internal: "First scope for the empty project" });
  await expectWorkingChangeSet(page, changeSetCode);
  const resumed = paneEditor(page, "Add group");
  await expect(resumed.getByLabel("Title", { exact: true })).toBeFocused();
  // Cancel returns to the empty state, now with the working Change Set and Add group enabled.
  await resumed.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(resumed).toBeHidden();
  await expect(page.getByRole("heading", { name: "This project has no scope yet" })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Add first group", exact: true })).toBeEnabled();
  await expect(actions.getByRole("button", { name: "Add first group", exact: true })).toBeFocused();
  // Add group opens the item editor directly; the new group opens on Overview.
  await actions.getByRole("button", { name: "Add first group", exact: true }).click();
  const editor = paneEditor(page, "Add group");
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel("Title", { exact: true })).toBeFocused();
  await editor.getByLabel("Title", { exact: true }).fill("Machine scope");
  await editor.getByRole("button", { name: "Create item", exact: true }).click();
  await expect(savedNotice(page)).toBeVisible();
  await expect(detailsPane(page).getByRole("heading", { name: "Machine scope", exact: true })).toBeVisible();
  await expect(detailsPane(page).getByRole("tab", { name: "Overview", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("Add first group in Viewing switches to Editing and opens Add group (#767)", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const code = `EMPTY-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const { projectId } = await createEmptyScopeProject(page, code, "Synthetic first group project");
  await page.reload();
  await selectProject(page, projectId);
  await expect(page.getByRole("heading", { name: "This project has no scope yet.", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add first group", exact: true }).click();
  // Edit is on, and Add group waits behind the Change Set chooser (ADR-075 §3.5).
  await expect(page.getByTestId("editing-bar")).toBeVisible();
  await expect(changeSetChooser(page)).toContainText("Then: Add group.");
  await createChangeSet(page, { code: "FIRST-GROUP", internal: "Check focus after the first group editor" });
  const editor = paneEditor(page, "Add group");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByRole("button", { name: "Add first group", exact: true })).toBeFocused();
});
