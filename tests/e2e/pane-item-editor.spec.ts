import { editingBar, enterEditMode, expectMode, openGuidedTour, setFieldHelp, setTheme } from "./app-bar";
import { addScopeItem } from "./grid-toolbar";
import { expect, test, type Page } from "./attributed-test";
import type { EditingSnapshot } from "../../src/contracts/editing";
import { changeSetButton, changeSetChooser, chooseChangeSet, createChangeSet, expectWorkingChangeSet, paneEditor, pickChangeSet } from "./change-set";
import { detailsPane } from "./details-pane";
import { expectFixedPaneFooter } from "./pane-footer-check";
import { selectProject } from "./project-switcher";
import { createPracticeProject, detailsToggle as toggle, editingSnapshot, paneSplitter, paneWidth, primaryTab, savedNotice } from "./browser-helpers";

/**
 * D-137 slice 8 (ADR-075 §3.5, §3.10, §4, §5): the Change Set chooser and the item editor as details-pane
 * activities, the empty-project actions and the R1 follow-ups. Each test writes only to its own practice or
 * newly created project.
 */

/** A fresh hidden tour practice project (writable, isolated per test) with its editing snapshot. */
async function practiceProject(page: Page) {
  await page.goto("/");
  const projectId = await createPracticeProject(page);
  const snapshot = await editingSnapshot(page, projectId);
  return { projectId, snapshot, editingSetup: snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id };
}

async function openItem(page: Page, title: string) {
  await page.getByRole("button", { name: title, exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: title, exact: true })).toBeVisible();
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`records zero completion and shows it in Scope and History at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { editingSetup } = await practiceProject(page);
    const header = page.getByRole("columnheader", { name: "Completion (%)", exact: true });
    await expect(header).toHaveCount(0);
    await enterEditMode(page);
    await chooseChangeSet(page, editingSetup);
    await openItem(page, "Control logic");
    const pane = detailsPane(page);
    await pane.getByRole("button", { name: "Edit item", exact: true }).click();
    const editor = paneEditor(page, "Edit item");
    const field = editor.getByLabel("Completion (%)", { exact: true });
    const save = editor.getByRole("button", { name: "Save item", exact: true });
    await expect(field).toHaveValue("");
    // The editor refuses values above 100 as they are typed, before the server would (#790 review).
    await field.fill("100.01");
    await expect(field).toHaveAccessibleDescription("Use a number from 0 to 100.");
    await expect(save).toBeDisabled();
    await field.fill("0");
    await save.click();
    await expect(editor).toBeHidden();
    await expect(pane.getByText("0 %", { exact: true })).toBeVisible();
    await pane.getByRole("tab", { name: "History", exact: true }).click();
    await expect(pane.getByRole("row", { name: /^Completion \(%\)/ }).getByRole("cell").last()).toHaveText("0");

    await page.getByRole("button", { name: "Columns", exact: true }).click();
    const columns = page.getByRole("dialog", { name: "Columns · Scope", exact: true });
    await columns.getByRole("checkbox", { name: "Show Completion (%)", exact: true }).check();
    await columns.getByRole("button", { name: "Close", exact: true }).click();
    await expect(header).toBeVisible();
    const row = page.getByRole("row", { name: /Control logic/ });
    await expect(row.locator('[data-column-id="completion"]')).toHaveText("0");
  });
}

test("an edit action without a Change Set opens the chooser first, resumes it, and returns to the saved details tab", { tag: "@smoke" }, async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { editingSetup } = await practiceProject(page);
  await enterEditMode(page);
  await expect(editingBar(page)).toContainText("Reason for change: none chosen yet");
  await openItem(page, "Control logic");
  const viewWidth = await paneWidth(page);
  const launcher = detailsPane(page).getByRole("button", { name: "Edit item", exact: true });
  await expect(launcher).toBeEnabled();
  await launcher.click();
  // The chooser has multiple open Change Sets and waits for a choice.
  const chooser = changeSetChooser(page);
  await expect(chooser).toBeVisible();
  await expect(chooser.getByText("A Change Set groups related edits and records why they were made. It stays selected for your next edits in this project until you choose another.", { exact: true })).toBeVisible();
  await expect(chooser.locator(".editing-footer-note")).toHaveText("Choose a Change Set first · Then: Edit item.");
  await expect(chooser.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(chooser.getByRole("button", { name: "Use and continue", exact: true })).toBeDisabled();
  await expect(chooser.getByRole("radio", { name: "EDITING-SETUP", exact: true })).toBeFocused();
  // Cancel returns to the prior pane state with focus on the launcher.
  await chooser.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(chooser).toBeHidden();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  await expect(launcher).toBeFocused();
  await expect.poll(() => paneWidth(page)).toBe(viewWidth);
  // Choosing resumes the action: the item editor opens in the wide activity with Title focused.
  await launcher.click();
  await pickChangeSet(page, editingSetup);
  const editor = paneEditor(page, "Edit item");
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel("Title", { exact: true })).toBeFocused();
  await expectWorkingChangeSet(page, "EDITING-SETUP");
  await expect.poll(() => paneWidth(page)).toBeGreaterThan(viewWidth);
  expect(await paneWidth(page)).toBeLessThanOrEqual(872);
  // Escape inside the editor is its cancel request: the inline confirmation; Escape there keeps editing.
  await editor.getByLabel("Title", { exact: true }).fill("Control logic in the pane");
  await page.keyboard.press("Escape");
  const confirmation = editor.getByRole("alert").filter({ hasText: "Discard unsaved changes?" });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden();
  await expect(editor.getByLabel("Title", { exact: true })).toHaveValue("Control logic in the pane");
  // Cancel → Discard changes returns to the details with focus on the launcher and the viewing width.
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await confirmation.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(launcher).toBeFocused();
  await expect.poll(() => paneWidth(page)).toBe(viewWidth);
  // A save returns to the tab shown before, with focus on it and Saved. in the message stack.
  await detailsPane(page).getByRole("tab", { name: "History", exact: true }).click();
  await launcher.click();
  await expect(editor).toBeVisible();
  await editor.getByLabel("Title", { exact: true }).fill("Control logic in the pane");
  await editor.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(savedNotice(page)).toBeVisible();
  await expect(editor).toBeHidden();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic in the pane", exact: true })).toBeVisible();
  const history = detailsPane(page).getByRole("tab", { name: "History", exact: true });
  await expect(history).toHaveAttribute("aria-selected", "true");
  await expect(history).toBeFocused();
  await expectMode(page, "Editing");
});

for (const variant of [{ name: "1920 light", width: 1920, height: 1080, theme: "light" as const }, { name: "1280 dark", width: 1280, height: 720, theme: "dark" as const }]) {
  test(`the item editor's pane footer stays fixed at ${variant.name}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: variant.width, height: variant.height });
    const { editingSetup } = await practiceProject(page);
    await setTheme(page, variant.theme);
    await enterEditMode(page);
    await chooseChangeSet(page, editingSetup);
    await openItem(page, "Control logic");
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    const editor = paneEditor(page, "Edit item");
    await expect(editor).toBeVisible();
    // Wide activity: 920 px by default, clamped to the window minus the 568 px grid allowance.
    await expect.poll(() => paneWidth(page)).toBe(Math.min(920, variant.width - 568));
    // A tall window may not overflow the body yet: add resource rows so the check scrolls for real.
    for (let rows = 0; rows < 6 && !(await editor.locator(".pane-editor__body").evaluate(node => node.scrollHeight > node.clientHeight + 40)); rows++) {
      await editor.getByRole("button", { name: "Add resource requirement", exact: true }).click();
    }
    await expectFixedPaneFooter(detailsPane(page));
    // D-135: Cancel → Save item, once each, 9px apart; the submit button is linked to the editor's form.
    const footer = editor.locator(".pane-editor__footer");
    await expect(footer.getByRole("button")).toHaveText(["Cancel", "Save item"]);
    const [cancel, save] = await footer.getByRole("button").all();
    const gap = (await save!.boundingBox())!.x - ((await cancel!.boundingBox())!.x + (await cancel!.boundingBox())!.width);
    expect(Math.round(gap)).toBe(9);
    const formId = await editor.locator("form").getAttribute("id");
    await expect(save!).toHaveAttribute("form", formId!);
    await expect(save!).toHaveAttribute("type", "submit");
    // Escape with unsaved work asks before discarding; Discard returns to the details.
    await editor.getByLabel("Description", { exact: true }).fill("Unsaved footer check");
    await page.keyboard.press("Escape");
    await editor.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(editor).toBeHidden();
  });
}

test("the compact-laptop Edit layout keeps the amber bar on one row and three grid rows visible", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const { editingSetup } = await practiceProject(page);
  await enterEditMode(page);
  await chooseChangeSet(page, editingSetup);
  await openItem(page, "Control logic");
  const bar = editingBar(page);
  await expect(bar).toContainText("Editing as Browser workflow author");
  await expect(bar).toContainText("Change Set EDITING-SETUP");
  const rows = await bar.evaluate(node => {
    const tops = Array.from(node.querySelectorAll<HTMLElement>(".editing-bar__actor, .editing-bar__change-set-name, .editing-bar__change"))
      .map(element => { const rect = element.getBoundingClientRect(); return rect.top + rect.height / 2; });
    return { spread: Math.max(...tops) - Math.min(...tops), height: node.getBoundingClientRect().height };
  });
  expect(rows.spread).toBeLessThan(4);
  expect(rows.height).toBeLessThanOrEqual(34);
  for (const state of ["viewing", "editing"] as const) {
    if (state === "editing") {
      await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
      await expect(paneEditor(page, "Edit item")).toBeVisible();
    }
    const grid = page.getByRole("treegrid");
    const visibleRows = await grid.evaluate(node => {
      const frame = node.getBoundingClientRect();
      return Array.from(node.querySelectorAll('[role="row"][aria-level]')).filter(row => { const rect = row.getBoundingClientRect(); return rect.top >= frame.top && rect.bottom <= frame.bottom + 1; }).length;
    });
    expect(visibleRows, `${state}: visible grid rows`).toBeGreaterThanOrEqual(3);
    await expect(toggle(page)).toBeInViewport();
  }
});

test("Change in the amber bar creates or chooses a Change Set and returns to the prior pane state", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { editingSetup } = await practiceProject(page);
  await enterEditMode(page);
  await openItem(page, "Control logic");
  // Creating from the bar: Saved., the new Change Set is the working one, focus returns to the bar button.
  const code = `PANE-${Date.now().toString(36).toUpperCase()}`;
  await changeSetButton(page).click();
  await expect(changeSetChooser(page).getByRole("button", { name: "Use Change Set", exact: true })).toBeVisible();
  await changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }).click();
  // New Change Set's Cancel returns to the chooser, with focus on New Change Set.
  await paneEditor(page, "New Change Set").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true })).toBeFocused();
  await createChangeSet(page, { code, internal: "Pane chooser browser check" });
  await expect(savedNotice(page)).toBeVisible();
  await expect(changeSetChooser(page)).toBeHidden();
  await expectWorkingChangeSet(page, code);
  await expect(changeSetButton(page)).toBeFocused();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  // The working Change Set is preselected; Cancel changes nothing.
  await changeSetButton(page).click();
  await expect(changeSetChooser(page).getByRole("radio", { name: code, exact: true })).toBeChecked();
  await changeSetChooser(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(changeSetButton(page)).toBeFocused();
  await expectWorkingChangeSet(page, code);
  // Choosing another one applies to later sessions.
  await chooseChangeSet(page, editingSetup);
  await expectWorkingChangeSet(page, "EDITING-SETUP");
  await expect(changeSetButton(page)).toBeFocused();
  // With the pane closed, the chooser shows the pane and Cancel closes it again.
  await toggle(page).click();
  await expect(detailsPane(page)).toHaveCount(0);
  await changeSetButton(page).click();
  await expect(changeSetChooser(page)).toBeVisible();
  await changeSetChooser(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(detailsPane(page)).toHaveCount(0);
  await expect(changeSetButton(page)).toBeFocused();
});

test("Discard and continue into Baselines or Plan returns focus to the tab that asked", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { editingSetup } = await practiceProject(page);
  await enterEditMode(page);
  await chooseChangeSet(page, editingSetup);
  for (const target of ["Baselines", "Plan"]) {
    await openItem(page, "Control logic");
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    const editor = paneEditor(page, "Edit item");
    await editor.getByLabel("Description", { exact: true }).fill(`Unsaved before ${target}`);
    await primaryTab(page, target).click();
    const guard = page.getByRole("dialog", { name: "Discard unsaved changes?" });
    await expect(guard).toBeVisible();
    await guard.getByRole("button", { name: "Discard and continue", exact: true }).click();
    await expect(guard).toHaveCount(0);
    await expect(primaryTab(page, target)).toHaveAttribute("aria-pressed", "true");
    await expect(primaryTab(page, target)).toBeFocused();
    await primaryTab(page, "Scope").click();
    await expectMode(page, "Editing");
  }
});

test("an open guard dialog takes Escape before the guided tour's exit prompt", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await openGuidedTour(page);
  await page.getByRole("dialog", { name: "Start guided tour", exact: true }).getByRole("button", { name: "Create practice project and start", exact: true }).click();
  const card = page.getByRole("region", { name: "Guided tour step", exact: true });
  await expect(card).toHaveAttribute("data-step-id", "welcome", { timeout: 60_000 });
  await enterEditMode(page);
  await changeSetButton(page).click();
  await changeSetChooser(page).getByRole("radio", { name: "EDITING-SETUP", exact: true }).check();
  await changeSetChooser(page).getByRole("button", { name: "Use Change Set", exact: true }).click();
  await openItem(page, "Control logic");
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  const editor = paneEditor(page, "Edit item");
  const description = editor.getByRole("textbox", { name: "Description", exact: true });
  await description.fill("Unsaved during the tour");
  await primaryTab(page, "Plan").click();
  const guard = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await expect(guard.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(guard).toHaveCount(0);
  // The native dialog closes before the editor restores focus on the next animation frame.
  await expect(description).toBeFocused({ timeout: 15_000 });
  await expect(description).toHaveValue("Unsaved during the tour");
  await expect(card.getByRole("heading", { name: "Exit guided tour?" })).toHaveCount(0);
  // Without the guard dialog the tour still owns Escape.
  await page.keyboard.press("Escape");
  await expect(card.getByRole("heading", { name: "Exit guided tour?" })).toBeVisible();
});

test("a new error leads the compact message row ahead of an info bar", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const { projectId, editingSetup } = await practiceProject(page);
  await enterEditMode(page);
  await chooseChangeSet(page, editingSetup);
  await openItem(page, "Control logic");
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  await paneEditor(page, "Edit item").getByLabel("Description", { exact: true }).fill("Saved before the export failure");
  await paneEditor(page, "Edit item").getByRole("button", { name: "Save item", exact: true }).click();
  await expect(savedNotice(page)).toBeVisible();
  await page.route(`**/api/projects/${projectId}/export`, route => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "EXPORT_FAILED", message: "Synthetic export failure", retryable: true } }) }));
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: /Project file/ }).click();
  const scroll = page.locator(".message-stack__scroll");
  const error = scroll.locator(".message-bar--error");
  await expect(error).toBeVisible();
  await expect(error).toBeInViewport({ ratio: 1 });
  const order = await scroll.evaluate(node => Array.from(node.querySelectorAll(".message-bar:not(.message-bar--empty)")).map(bar => bar.classList.contains("message-bar--error") ? "error" : "other"));
  expect(order[0]).toBe("error");
  expect(order).toContain("other");
});

test("a late save never moves another project's view and names its project", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, editingSetup } = await practiceProject(page);
  const projects: Array<{ id: string; code: string; name: string }> = await (await page.request.get("/api/projects")).json();
  const practiceName = projects.find(project => project.id === projectId)!.name;
  const line = projects.find(project => project.code === "DEMO-LINE")!;
  await enterEditMode(page);
  await chooseChangeSet(page, editingSetup);
  await openItem(page, "Control logic");
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  const editor = paneEditor(page, "Edit item");
  await editor.getByLabel("Description", { exact: true }).fill("Saved late");
  // Hold the save request until the user has left the project.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/projects/${projectId}/editing`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    await held;
    await route.continue();
  });
  await editor.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Saving…", exact: true })).toBeVisible();
  // The profile disappears in another tab: Edit ends, the pending save keeps only Reload and check / Leave without checking.
  await page.evaluate(() => { localStorage.removeItem("scopesigma:local-actor"); window.dispatchEvent(new StorageEvent("storage", { key: "scopesigma:local-actor" })); });
  const alert = editor.getByRole("alert").filter({ hasText: "Save result unknown" });
  await expect(alert).toBeVisible();
  await alert.getByRole("button", { name: "Leave without checking", exact: true }).click();
  await expect(editor).toBeHidden();
  await selectProject(page, line.id);
  await expect(detailsPane(page).getByRole("heading", { name: "No item selected", exact: true })).toBeVisible();
  release();
  await expect(page.getByRole("status").filter({ hasText: `Saved in ${practiceName}.` })).toBeVisible();
  await expect(detailsPane(page).getByRole("heading", { name: "No item selected", exact: true })).toBeVisible();
  await expect(editingBar(page)).toHaveCount(0);
});

// Review fixes 2026-11-06 (slice-8 dual review).

test("a pane editor survives window resizes with a dirty draft and an unresolved save, started without a selected row", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, editingSetup } = await practiceProject(page);
  // The pane is restored open but was never explicitly shown in this page; no row is selected.
  await enterEditMode(page);
  await addScopeItem(page, "Group", "at top level");
  await pickChangeSet(page, editingSetup);
  const editor = paneEditor(page, "Add group");
  await expect(editor).toBeVisible();
  await editor.getByLabel("Title", { exact: true }).fill("Survives resizing");
  for (const size of [{ width: 900, height: 700 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(size);
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel("Title", { exact: true })).toHaveValue("Survives resizing");
  }
  // A lost response leaves the save unresolved; resizing keeps the editor and its options.
  await page.route(`**/api/projects/${projectId}/editing`, route => route.request().method() === "POST" ? route.abort("connectionreset") : route.continue());
  await editor.getByRole("button", { name: "Create item", exact: true }).click();
  const unknown = editor.getByRole("alert").filter({ hasText: "Save result unknown" });
  await expect(page.getByRole("dialog", { name: "Save result unknown" }).or(unknown).or(editor.getByRole("alert").first())).toBeVisible();
  for (const size of [{ width: 900, height: 700 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(size);
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel("Title", { exact: true })).toHaveValue("Survives resizing");
  }
  await page.unrouteAll({ behavior: "wait" });
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await editor.getByRole("button", { name: "Leave without checking", exact: true }).click();
  await expect(editor).toBeHidden();
});

test("a Change Set created after its chooser session was replaced only reports", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId } = await practiceProject(page);
  await enterEditMode(page);
  await openItem(page, "Control logic");
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  await changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }).click();
  const form = paneEditor(page, "New Change Set");
  await form.getByLabel("Change Set code", { exact: true }).fill("LATE-01");
  await form.getByLabel("Internal reason", { exact: true }).fill("Created after its chooser was replaced");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let sent = false;
  await page.route(`**/api/projects/${projectId}/editing`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    sent = true; await held; await route.continue();
  });
  await form.getByRole("button", { name: "Create Change Set", exact: true }).click();
  await expect.poll(() => sent).toBe(true);
  // The profile disappears in another tab; leaving the pending creation ends that chooser session.
  await page.evaluate(() => { localStorage.removeItem("scopesigma:local-actor"); window.dispatchEvent(new StorageEvent("storage", { key: "scopesigma:local-actor" })); });
  await form.getByRole("button", { name: "Leave without checking", exact: true }).click();
  await expect(form).toBeHidden();
  // A new name, Edit again, and a newer chooser session in the same project.
  await page.evaluate(() => { localStorage.setItem("scopesigma:local-actor", JSON.stringify({ actorKey: crypto.randomUUID(), displayName: "Second author", email: "", initials: "" })); window.dispatchEvent(new StorageEvent("storage", { key: "scopesigma:local-actor" })); });
  await enterEditMode(page);
  await changeSetButton(page).click();
  await expect(changeSetChooser(page)).toBeVisible();
  release();
  await expect(savedNotice(page)).toBeVisible();
  // The late creation neither became the working Change Set nor ended or resumed the newer session.
  await expect(changeSetChooser(page)).toBeVisible();
  await expect(editingBar(page)).toContainText("Reason for change: none chosen yet");
  await expect(changeSetChooser(page).getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(changeSetChooser(page).getByRole("radio", { name: "LATE-01", exact: true })).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});

test("the guided tour never pre-empts a pane editor's inline discard confirmation", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await openGuidedTour(page);
  await page.getByRole("dialog", { name: "Start guided tour", exact: true }).getByRole("button", { name: "Create practice project and start", exact: true }).click();
  const card = page.getByRole("region", { name: "Guided tour step", exact: true });
  await expect(card).toHaveAttribute("data-step-id", "welcome", { timeout: 60_000 });
  await enterEditMode(page);
  await changeSetButton(page).click();
  await changeSetChooser(page).getByRole("radio", { name: "EDITING-SETUP", exact: true }).check();
  await changeSetChooser(page).getByRole("button", { name: "Use Change Set", exact: true }).click();
  await openItem(page, "Control logic");
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  const editor = paneEditor(page, "Edit item");
  await editor.getByLabel("Description", { exact: true }).fill("Unsaved during the tour");
  const cancel = editor.getByRole("button", { name: "Cancel", exact: true });
  await cancel.click();
  const confirmation = editor.getByRole("alert").filter({ hasText: "Discard unsaved changes?" });
  await expect(confirmation.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
  await expect(card.getByRole("heading", { name: "Exit guided tour?" })).toHaveCount(0);
  await expect(cancel).toBeFocused();
  await expect(editor.getByLabel("Description", { exact: true })).toHaveValue("Unsaved during the tour");
});

test("resource rows at the 640 px pane minimum keep visible labels with Field help on and off", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { editingSetup } = await practiceProject(page);
  await enterEditMode(page);
  await chooseChangeSet(page, editingSetup);
  await openItem(page, "Control logic");
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  const editor = paneEditor(page, "Edit item");
  await expect(editor).toBeVisible();
  await paneSplitter(page).focus();
  await page.keyboard.press("Home");
  await expect.poll(() => paneWidth(page)).toBe(640);
  for (const help of [true, false]) {
    await setFieldHelp(page, help);
    const row = editor.locator(".editing-resource-row").first();
    await row.scrollIntoViewIfNeeded();
    for (const label of ["Resource 1", "Phase for resource 1", "Qualitative only", "Assignment 1 · %"]) {
      const text = row.getByText(label === "Qualitative only" ? label : label + "*", { exact: true });
      await expect(text, `${label} (Field help ${help ? "on" : "off"})`).toBeVisible();
      const box = (await text.boundingBox())!;
      expect(box.width, `${label} is shown, not visually hidden`).toBeGreaterThan(30);
    }
    await expect(row.getByRole("combobox", { name: "Resource 1", exact: true })).toBeVisible();
    await expect(row.getByRole("textbox", { name: "Assignment 1 · %", exact: true })).toBeVisible();
    expect(await editor.evaluate(node => node.querySelector(".pane-editor__body")!.scrollWidth <= node.querySelector(".pane-editor__body")!.clientWidth)).toBe(true);
  }
});

test("the pane's × during a running save says what it waits for", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, editingSetup } = await practiceProject(page);
  await enterEditMode(page);
  await chooseChangeSet(page, editingSetup);
  await openItem(page, "Control logic");
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  const editor = paneEditor(page, "Edit item");
  await editor.getByLabel("Description", { exact: true }).fill("Saved while the pane waits");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/projects/${projectId}/editing`, async route => { if (route.request().method() === "POST") await held; await route.continue(); });
  await editor.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Saving…", exact: true })).toBeDisabled();
  await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
  const blocked = page.getByRole("dialog", { name: "Wait for the current operation" });
  await expect(blocked).toContainText("Saving…");
  await blocked.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(blocked).toHaveCount(0);
  release();
  await expect(savedNotice(page)).toBeVisible();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});

test("a refresh preselects the sole remaining Change Set and waits for confirmation", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot } = await practiceProject(page);
  const remaining = snapshot.changeSets.find(change => change.code === "BOOTSTRAP")!;
  await enterEditMode(page);
  await openItem(page, "Control logic");
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  const chooser = changeSetChooser(page);
  const original = chooser.getByRole("radio", { name: "EDITING-SETUP", exact: true });
  await original.check();
  await expect(original).toBeChecked();

  // Simulate the other reasons closing while the chooser is open.
  await page.route(`**/api/projects/${projectId}/editing`, async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const body = await response.json() as EditingSnapshot;
    await route.fulfill({ response, json: { ...body, changeSets: body.changeSets.filter(change => change.id === remaining.id) } });
  });
  try {
    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await context.setOffline(false);

    const confirm = chooser.getByRole("button", { name: "Use and continue", exact: true });
    const editor = paneEditor(page, "Edit item");
    await expect(original).toHaveCount(0);
    await expect(chooser.getByRole("radio", { name: "BOOTSTRAP", exact: true })).toBeChecked();
    await expect(confirm).toBeEnabled();
    await expect(editor).toHaveCount(0);
    await expect(editingBar(page)).toContainText("Reason for change: none chosen yet");

    await confirm.click();
    await expect(editor.getByLabel("Title", { exact: true })).toBeFocused();
    await expectWorkingChangeSet(page, "BOOTSTRAP");
    expect((await editingSnapshot(page, projectId)).sequence).toBe(snapshot.sequence);
  } finally {
    await context.setOffline(false);
    await page.unrouteAll({ behavior: "wait" });
  }
});

for (const outcome of ["available", "lost"] as const) {
  test(`the sole old Change Set stays unchecked when the new one is ${outcome === "available" ? "still refreshing" : "no longer offered"}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const { projectId } = await practiceProject(page);
    const code = "NEW-REASON";
    let releaseRefresh!: () => void;
    const heldRefresh = new Promise<void>(resolve => { releaseRefresh = resolve; });
    let created = false;
    // Start with a sole old option. After the real create, either hold the
    // refreshed list or simulate the new reason closing before the list arrives.
    await page.route(`**/api/projects/${projectId}/editing`, async route => {
      const response = await route.fetch();
      if (route.request().method() === "POST") {
        created = response.ok();
        return route.fulfill({ response });
      }
      if (created && outcome === "available") await heldRefresh;
      const body = await response.json() as EditingSnapshot;
      const changeSets = body.changeSets.filter(change =>
        change.code === "BOOTSTRAP" || (outcome === "available" && change.code === code));
      await route.fulfill({ response, json: { ...body, changeSets } });
    });
    try {
      await enterEditMode(page);
      await openItem(page, "Control logic");
      await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
      const chooser = changeSetChooser(page);
      const oldOption = chooser.getByRole("radio", { name: "BOOTSTRAP", exact: true });
      const confirm = chooser.getByRole("button", { name: "Use and continue", exact: true });
      await expect(oldOption).toBeChecked();
      await chooser.getByRole("button", { name: "New Change Set", exact: true }).click();
      const form = paneEditor(page, "New Change Set");
      await form.getByLabel("Change Set code", { exact: true }).fill(code);
      await form.getByLabel("Internal reason", { exact: true }).fill("Reason for editing the item");
      await form.getByRole("button", { name: "Create Change Set", exact: true }).click();
      const editor = paneEditor(page, "Edit item");
      if (outcome === "available") {
        await expect(chooser.getByRole("status").filter({ hasText: "Refreshing editing data…" })).toBeVisible();
        await expect(oldOption).not.toBeChecked();
        await expect(chooser.getByRole("button", { name: "Opening…", exact: true })).toBeDisabled();
        await expect(editor).toHaveCount(0);
        releaseRefresh();
        await expect(editor.getByLabel("Title", { exact: true })).toBeFocused();
        await expectWorkingChangeSet(page, code);
      } else {
        await expect(chooser.getByRole("alert")).toContainText("Nothing was assigned");
        await expect(oldOption).not.toBeChecked();
        await expect(confirm).toBeDisabled();
        await expect(editor).toHaveCount(0);
        await expect(editingBar(page)).toContainText("Reason for change: none chosen yet");
        await oldOption.check();
        await confirm.click();
        await expect(editor.getByLabel("Title", { exact: true })).toBeFocused();
        await expectWorkingChangeSet(page, "BOOTSTRAP");
      }
    } finally {
      releaseRefresh();
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}

test("the chooser with no open Change Sets names New Change Set and the pending edit", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { projectId, snapshot } = await practiceProject(page);
  await setTheme(page, "dark");
  await setFieldHelp(page, true);
  await page.route(`**/api/projects/${projectId}/editing`, route =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { ...snapshot, changeSets: [] } })
      : route.continue());
  await enterEditMode(page);
  await openItem(page, "Control logic");
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  const chooser = changeSetChooser(page);
  await expect(chooser.locator(".editing-footer-note")).toHaveText("Choose New Change Set first · Then: Edit item.");
  await expect(chooser.getByRole("button", { name: "Use and continue", exact: true })).toBeDisabled();
  const newChangeSet = chooser.getByRole("button", { name: "New Change Set", exact: true });
  await expect(newChangeSet).toBeFocused();
  const explanation = "A Change Set groups related edits and records why they were made. It stays selected for your next edits in this project until you choose another.";
  await expect(chooser.locator(".detail-note")).toHaveText(explanation);
  await newChangeSet.click();
  const form = paneEditor(page, "New Change Set");
  await expect(form.locator(".detail-note")).toHaveText(explanation);
  await form.getByRole("button", { name: "Help: Change Set code", exact: true }).click();
  await expect(form.getByRole("tooltip")).toContainText("An optional short code for this Change Set, so it is easy to find in the chooser and project history.");
  await page.unrouteAll({ behavior: "wait" });
});

test("every session end restores the pane's prior visibility, also Discard and continue into Plan", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { editingSetup } = await practiceProject(page);
  await enterEditMode(page);
  await chooseChangeSet(page, editingSetup);
  await openItem(page, "Control logic");
  await toggle(page).click();
  await expect(detailsPane(page)).toHaveCount(0);
  await addScopeItem(page, "Group", "at top level");
  const editor = paneEditor(page, "Add group");
  await expect(editor).toBeVisible();
  await editor.getByLabel("Title", { exact: true }).fill("Discarded on the way to Plan");
  await primaryTab(page, "Plan").click();
  await page.getByRole("dialog", { name: "Discard unsaved changes?" }).getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(primaryTab(page, "Plan")).toHaveAttribute("aria-pressed", "true");
  await primaryTab(page, "Scope").click();
  await expectMode(page, "Editing");
  await expect(page.getByRole("treegrid")).toBeVisible();
  await expect(detailsPane(page)).toHaveCount(0);
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
});
