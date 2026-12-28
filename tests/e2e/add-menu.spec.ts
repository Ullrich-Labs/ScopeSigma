import { chooseChangeSet, pickChangeSet, expectWorkingChangeSet, changeSetChooser, paneEditor } from "./change-set";
import { editingBar, enterEditMode, setTheme } from "./app-bar";
import { expect, test, type Page } from "./attributed-test";
import { addMenuItem } from "./grid-toolbar";
import { selectProject } from "./project-switcher";
import type { EditingSnapshot } from "../../src/contracts/editing";
import { editingSnapshot } from "./browser-helpers";

// Add ▾ placement (D-137 slice 5, ADR-075 §2): "under selection" adds to the selected group or to the selected
// work package's group; "top level" ignores the selection and adds directly under the single root group, or
// creates the root group when none exists. A work package can never be the root (ROOT_NOT_GROUP).
// Read-only: every editor is cancelled.
type Item = EditingSnapshot["items"][number];
const label = (item: Item) => `${item.values.outlineCode ? `${item.values.outlineCode} ` : ""}${item.values.title}`;

async function openEdit(page: Page, code: string, choose = true) {
  const projects = await (await page.request.get("/api/projects")).json();
  const project = projects.find((row: { code: string }) => row.code === code);
  const snapshot: EditingSnapshot = await editingSnapshot(page, project.id);
  await page.goto("/");
  await selectProject(page, project.id);
  await enterEditMode(page);
  if (choose) await chooseChangeSet(page, snapshot.changeSets[0]!.id);
  return snapshot;
}

async function chooseAndReadParent(page: Page, kind: "Group" | "Work package", placement: "under selection" | "at top level") {
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await addMenuItem(page, kind, placement).click();
  const dialog = paneEditor(page, kind === "Group" ? "Add group" : "Add work package");
  const parent = await dialog.getByLabel("Parent group", { exact: true }).inputValue();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeFocused();
  return parent;
}

test("Add ▾ names the selected work package's group and top level ignores the selection", { tag: "@core" }, async ({ page }) => {
  const snapshot = await openEdit(page, "DEMO-LINE");
  const root = snapshot.items.find(item => item.values.parentScopeItemId === null)!;
  expect(root.values.nodeType).toBe("GROUP");
  // A work package whose group is not the root, so "under selection" and "top level" differ.
  const leaf = snapshot.items.find(item => item.values.nodeType === "WORK_PACKAGE" && item.values.parentScopeItemId !== root.id)!;
  const group = snapshot.items.find(item => item.id === leaf.values.parentScopeItemId)!;

  // No selection yet: only the top-level items, naming the root.
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(addMenuItem(page, "Group", "under selection")).toHaveCount(0);
  await expect(addMenuItem(page, "Group", "at top level")).toHaveAccessibleName(`Group at top level in ${label(root)}`);
  await expect(addMenuItem(page, "Work package", "at top level")).toHaveAccessibleName(`Work package at top level in ${label(root)}`);
  await page.keyboard.press("Escape");

  // Select the work package (open its details, then close the pane; the selection stays).
  await page.getByRole("button", { name: leaf.values.title, exact: true }).click();
  await page.getByRole("button", { name: "Close details", exact: true }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(addMenuItem(page, "Group", "under selection")).toHaveAccessibleName(`Group under selection in ${label(group)}`);
  await expect(addMenuItem(page, "Work package", "under selection")).toHaveAccessibleName(`Work package under selection in ${label(group)}`);
  await expect(addMenuItem(page, "Work package", "at top level")).toHaveAccessibleName(`Work package at top level in ${label(root)}`);
  await page.keyboard.press("Escape");

  expect(await chooseAndReadParent(page, "Work package", "under selection")).toBe(group.id);
  expect(await chooseAndReadParent(page, "Group", "under selection")).toBe(group.id);
  expect(await chooseAndReadParent(page, "Work package", "at top level")).toBe(root.id);
  expect(await chooseAndReadParent(page, "Group", "at top level")).toBe(root.id);
});

test("Add ▾ in an empty project creates the root group and waits for it before a work package", { tag: "@core" }, async ({ page }) => {
  const snapshot = await openEdit(page, "DEMO-NEW");
  expect(snapshot.items).toHaveLength(0);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(addMenuItem(page, "Group", "under selection")).toHaveCount(0);
  await expect(addMenuItem(page, "Group", "at top level")).toHaveAccessibleName("Group at top level as the project root");
  const workPackage = addMenuItem(page, "Work package", "at top level");
  await expect(workPackage).toHaveAccessibleName("Work package at top level Create a root group first");
  await expect(workPackage).toBeDisabled();
  await page.keyboard.press("Escape");
  // The group editor starts at the project root (an empty Parent group value).
  expect(await chooseAndReadParent(page, "Group", "at top level")).toBe("");
});

for (const action of ["Edit item", "Edit estimate", "Retire item", "Group", "Work package", "Phases", "Project setup"] as const) {
  test(`${action} without a working Change Set opens the chooser and resumes`, async ({ page }) => {
    const snapshot = await openEdit(page, "DEMO-EDIT-A11Y", false);
    const before = snapshot.sequence;
    const adding = action === "Group" || action === "Work package";
    if (["Edit item", "Edit estimate", "Retire item"].includes(action)) {
      await page.getByRole("button", { name: "Control logic", exact: true }).click();
    }
    const launch = async () => {
      if (adding) {
        await page.getByRole("button", { name: "Add", exact: true }).click();
        const entry = addMenuItem(page, action, "at top level");
        await expect(entry).toBeEnabled();
        await entry.click();
      } else {
        const button = page.getByRole("button", { name: action, exact: true });
        await expect(button).toBeEnabled();
        await button.click();
      }
    };
    const launcher = page.getByRole("button", { name: adding ? "Add" : action, exact: true });
    await launch();
    const chooser = changeSetChooser(page);
    await expect(chooser).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(chooser.getByRole("button", { name: "Use and continue", exact: true })).toBeDisabled();
    await chooser.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(chooser).toBeHidden();
    await expect(launcher).toBeFocused();
    await launch();
    const selected = snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!;
    await pickChangeSet(page, selected.id);
    await expectWorkingChangeSet(page, "EDITING-SETUP");
    const title = action === "Group" ? "Add group" : action === "Work package" ? "Add work package"
      : action === "Phases" ? "Project phases" : action === "Retire item" ? "Retire scope" : action;
    // Item, estimate, phase and retirement editors are details-pane activities (D-137 slices 8–10). The phase list
    // focuses its first Edit action and closes with Close; the retirement review focuses its warning.
    // Project setup stays a native modal.
    const editor = action === "Project setup" ? page.getByRole("dialog", { name: title, exact: true }) : paneEditor(page, title);
    await expect(editor).toBeVisible();
    if (action === "Project setup") expect(await editor.evaluate(node => node.matches(":modal"))).toBe(true);
    else await expect(page.getByRole("dialog")).toHaveCount(0);
    if (action === "Phases") await expect(editor.getByRole("button", { name: /^Edit / }).first()).toBeFocused();
    else if (action === "Retire item") await expect(editor.locator(".editing-notice--destructive")).toBeFocused();
    else if (action !== "Project setup") await expect(editor.getByLabel(action === "Edit estimate" ? "Calculator version" : "Title", { exact: true })).toBeFocused();
    await editor.getByRole("button", { name: action === "Phases" ? "Close" : "Cancel", exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(launcher).toBeFocused();
    const after: EditingSnapshot = await editingSnapshot(page, snapshot.project.id);
    expect(after.sequence).toBe(before);
  });
}

test("empty-state Add group preselects the only open Change Set and resumes without saving", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const snapshot = await openEdit(page, "DEMO-NEW", false);
  await setTheme(page, "dark");
  const bar = editingBar(page);
  await expect(bar.getByText("Reason for change: none chosen yet", { exact: true })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Choose reason", exact: true })).toBeEnabled();
  const actions = page.getByRole("group", { name: "Add scope", exact: true });
  const add = actions.getByRole("button", { name: "Add first group", exact: true });
  const workPackage = actions.getByRole("button", { name: "Add work package", exact: true });
  // Viewing also shows an always-enabled Add first group (#767): wait for the Editing state before checking readiness.
  await expect(actions.getByText("Create a root group first", { exact: true })).toBeVisible();
  await expect(add).toBeEnabled();
  await expect(add).toHaveClass(/primary-action/);
  await expect(workPackage).toBeDisabled();
  await expect(workPackage).toHaveAccessibleDescription("Create a root group first");
  await expect(actions.getByText("Create a root group first", { exact: true })).toBeVisible();
  for (const name of ["New project…", "Import project…"]) {
    await expect(page.getByRole("group", { name: "Project actions", exact: true }).getByRole("button", { name, exact: true })).toBeEnabled();
  }
  await add.click();
  const chooser = changeSetChooser(page);
  const reason = chooser.getByRole("radio", { name: "BOOTSTRAP", exact: true });
  const continueButton = chooser.getByRole("button", { name: "Use and continue", exact: true });
  await expect(chooser.getByRole("radio")).toHaveCount(1);
  await expect(reason).toBeChecked();
  await expect(continueButton).toBeEnabled();
  await expect(chooser.getByText("Choose a Change Set first", { exact: true })).toHaveCount(0);
  await chooser.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(add).toBeFocused();
  await expect(bar.getByText("Reason for change: none chosen yet", { exact: true })).toBeVisible();
  await add.click();
  await continueButton.click();
  await expectWorkingChangeSet(page, "BOOTSTRAP");
  const editor = paneEditor(page, "Add group");
  await expect(editor.getByLabel("Title", { exact: true })).toBeFocused();
  await expect(editor.getByLabel("Parent group", { exact: true })).toHaveValue("");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(add).toBeFocused();
  expect((await editingSnapshot(page, snapshot.project.id)).sequence).toBe(snapshot.sequence);
});
