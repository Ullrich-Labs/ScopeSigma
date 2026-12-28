import { enterEditMode, editingBar, expectMode, setTheme } from "./app-bar";
import { expect, test, type Page, type Route } from "./attributed-test";
import type { EditingCommand } from "../../src/contracts/editing";
import { changeSetButton, changeSetChooser, chooseChangeSet, paneEditor, phaseList } from "./change-set";
import { detailsPane } from "./details-pane";
import { animationFrames, createPracticeProject, DETAILS_PANE_LAYOUT_KEY, detailsToggle, editingSnapshot, postSaveReads, savedNotice, storedPaneLayout } from "./browser-helpers";

/**
 * D-137 R2 cross-slice review fixes (ADR-075 §3.5, §3.9, §4.7, §5.3): how an editor session ends and what the pane does
 * afterwards. Each test writes only to its own fresh hidden practice project.
 *
 * 1. A close (× or Back to grid) requested while a preview or save runs waits in the guard; its Continue or Discard
 *    and continue still applies the requested pane transition, persists `open` only for ×, and focuses the row.
 * 2. Leaving a read-only New Change Set whose creation is still pending abandons it: the late creation reports and
 *    refreshes only, never becomes the working Change Set and never resumes the edit action.
 * 3. A session started while the pane was open but not shown (narrow window) leaves it open, not closed.
 * 4. The full-width focus rescue never takes focus back after a click on blank space.
 * 5. On the phase editor (slice 10), a guarded Escape is its Cancel and returns to the phase list; a guarded × closes.
 * 6. A × or Back to grid queued behind a save that then succeeds still applies after the save (R3 follow-up a); a queued
 *    Escape (the editor's Cancel) adds nothing to the save's own return.
 * 7. #566: after an editor ends, a pending focus return never takes focus back from the user (repros 1–5).
 */
const guardDialog = (page: Page) => page.locator("dialog.editor-guard-dialog");
/** A fresh hidden practice project in Edit; with `choose`, EDITING-SETUP is the working Change Set. */
async function practiceProject(page: Page, choose = true, theme?: "light" | "dark") {
  await page.goto("/");
  await page.evaluate(key => localStorage.removeItem(key), DETAILS_PANE_LAYOUT_KEY);
  const projectId = await createPracticeProject(page);
  if (theme) await setTheme(page, theme);
  const snapshot = await editingSnapshot(page, projectId);
  const control = snapshot.items.find(item => item.values.title === "Control logic")!;
  await enterEditMode(page);
  if (choose) await chooseChangeSet(page, snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
  return { projectId, snapshot, control };
}
async function openEstimate(page: Page) {
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  await detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true }).click();
  const editor = paneEditor(page, "Edit estimate");
  await expect(editor).toBeVisible();
  return editor;
}
/** Holds the next editing POST with this action until `release` is called; `fail` answers it with a refusal. */
async function hold(page: Page, projectId: string, action: EditingCommand["action"]) {
  let release!: (fail?: boolean) => void;
  let seen!: () => void;
  const held = new Promise<boolean>(resolve => { release = (fail = false) => resolve(fail); });
  const arrived = new Promise<void>(resolve => { seen = resolve; });
  const endpoint = `**/api/projects/${projectId}/editing`;
  await page.route(endpoint, async (route: Route) => {
    if (route.request().method() !== "POST" || (route.request().postDataJSON() as EditingCommand).action !== action) return route.continue();
    seen();
    const fail = await held;
    if (fail) return route.fulfill({ status: 422, json: { error: { code: "VALIDATION_FAILED", message: "Rejected by the test.", retryable: false } } });
    const response = await route.fetch();
    return route.fulfill({ response });
  });
  return { arrived, release, done: () => page.unroute(endpoint) };
}

test("× during a running preview closes the pane after Continue: open persisted false, focus on the row", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, control } = await practiceProject(page);
  const editor = await openEstimate(page);
  const preview = await hold(page, projectId, "estimate.preview");
  // A clean draft: when the preview finishes, the blocked prompt offers Continue.
  await editor.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await preview.arrived;
  await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  preview.release();
  await expect(guardDialog(page)).toContainText("Operation finished");
  await guardDialog(page).getByRole("button", { name: "Continue", exact: true }).click();
  await expect(guardDialog(page)).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  await expect(detailsPane(page)).toHaveCount(0);
  expect((await storedPaneLayout(page)).open).toBe(false);
  await expect(page.locator(`#scope-row-${control.id}`)).toBeFocused();
  await preview.done();
});

test("× during a failing save closes the pane after Discard and continue", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot, control } = await practiceProject(page);
  const editor = await openEstimate(page);
  await editor.getByLabel("Direct expected effort · h", { exact: true }).fill("47");
  await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("47");
  await editor.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
  const save = await hold(page, projectId, "estimate.revise");
  await editor.getByRole("button", { name: "Save estimate", exact: true }).click();
  await save.arrived;
  await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  save.release(true);
  // The refused save leaves the draft unsaved: the prompt asks before discarding it.
  await expect(guardDialog(page)).toContainText("Discard unsaved changes?");
  await guardDialog(page).getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(detailsPane(page)).toHaveCount(0);
  expect((await storedPaneLayout(page)).open).toBe(false);
  await expect(page.locator(`#scope-row-${control.id}`)).toBeFocused();
  expect((await editingSnapshot(page, projectId)).sequence).toBe(snapshot.sequence);
  await save.done();
});

test("Back to grid during a running save leaves the full-width view after the guard, without writing open", async ({ page }) => {
  test.setTimeout(90_000);
  const rateLimited: string[] = [];
  page.on("response", response => {
    if (response.status() === 429) rateLimited.push(response.url());
  });
  // 1280 px: the estimate activity (760 px) is a full-width view; the viewing activity fits beside the grid.
  await page.setViewportSize({ width: 1280, height: 720 });
  const { projectId, snapshot, control } = await practiceProject(page, true, "dark");
  const editor = await openEstimate(page);
  await expect(detailsPane(page)).toHaveAttribute("data-full");
  await editor.getByLabel("Direct expected effort · h", { exact: true }).fill("46");
  await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("46");
  await editor.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
  const save = await hold(page, projectId, "estimate.revise");
  await editor.getByRole("button", { name: "Save estimate", exact: true }).click();
  await save.arrived;
  await detailsPane(page).getByRole("button", { name: "Back to grid", exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  // Keep editing first: the editor and its running save stay.
  await guardDialog(page).getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(guardDialog(page)).toHaveCount(0);
  await expect(editor).toBeVisible();
  await detailsPane(page).getByRole("button", { name: "Back to grid", exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  save.release(true);
  await expect(guardDialog(page)).toContainText("Discard unsaved changes?");
  const discard = guardDialog(page).getByRole("button", { name: "Discard and continue", exact: true });
  // Model a virtual row that becomes available after the guard's fallback would run.
  await discard.evaluate((button, rowId) => {
    button.addEventListener("click", () => {
      const style = document.createElement("style");
      style.textContent = `#${rowId} { display: none !important; }`;
      document.head.append(style);
      let frames = 0;
      const reveal = () => {
        if (++frames < 5) requestAnimationFrame(reveal);
        else style.remove();
      };
      requestAnimationFrame(reveal);
    }, { once: true });
  }, `scope-row-${control.id}`);
  await discard.click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("treegrid")).toBeVisible();
  await expect(detailsPane(page)).not.toHaveAttribute("data-full");
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  expect((await storedPaneLayout(page)).open).toBeUndefined();
  await expect(page.locator(`#scope-row-${control.id}`)).toBeFocused();
  expect((await editingSnapshot(page, projectId)).sequence).toBe(snapshot.sequence);
  await save.done();
  expect(rateLimited).toEqual([]);
});

// R3 follow-up a (slice 10b review, both reviewers): a × or Back to grid requested while a save runs is queued in the
// guard; when that save succeeds, the close still applies once the save ended the editor, instead of being dropped.
test("× during a successful estimate save closes the pane once the save finishes: Saved., open persisted false, focus on the row", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot, control } = await practiceProject(page);
  const editor = await openEstimate(page);
  await editor.getByLabel("Direct expected effort · h", { exact: true }).fill("45");
  await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("45");
  await editor.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
  const save = await hold(page, projectId, "estimate.revise");
  await editor.getByRole("button", { name: "Save estimate", exact: true }).click();
  await save.arrived;
  await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  const reads = postSaveReads(page, projectId);
  save.release();
  await expect(savedNotice(page)).toBeVisible();
  await expect(guardDialog(page)).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  // The queued close replaces the post-save return to the Calculation tab.
  await expect(detailsPane(page)).toHaveCount(0);
  expect((await storedPaneLayout(page)).open).toBe(false);
  await expect(page.locator(`#scope-row-${control.id}`)).toBeFocused();
  const after = await editingSnapshot(page, projectId);
  expect(after.sequence).toBe(snapshot.sequence + 1);
  expect(Number(after.items.find(item => item.id === control.id)!.estimate!.expectedEffortHours)).toBe(45);
  // The save's follow-up reads have answered and their results rendered: a late reopen would have happened by now.
  await reads;
  await animationFrames(page);
  await expect(detailsPane(page)).toHaveCount(0);
  await expect(page.locator(`#scope-row-${control.id}`)).toBeFocused();
  await save.done();
});

test("Back to grid during a successful save leaves the full-width view after the save, on the item details", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const { projectId, snapshot, control } = await practiceProject(page);
  const editor = await openEstimate(page);
  await expect(detailsPane(page)).toHaveAttribute("data-full");
  await editor.getByLabel("Direct expected effort · h", { exact: true }).fill("44");
  await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("44");
  await editor.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
  const save = await hold(page, projectId, "estimate.revise");
  await editor.getByRole("button", { name: "Save estimate", exact: true }).click();
  await save.arrived;
  await detailsPane(page).getByRole("button", { name: "Back to grid", exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  save.release();
  await expect(savedNotice(page)).toBeVisible();
  await expect(guardDialog(page)).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("treegrid")).toBeVisible();
  await expect(detailsPane(page)).not.toHaveAttribute("data-full");
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  expect((await storedPaneLayout(page)).open).toBeUndefined();
  await expect(page.locator(`#scope-row-${control.id}`)).toBeFocused();
  expect((await editingSnapshot(page, projectId)).sequence).toBe(snapshot.sequence + 1);
  await save.done();
});

test("× on the phase editor during a successful save closes the pane instead of reopening the phase list", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot, control } = await practiceProject(page);
  const { editor, save } = await heldPhaseSave(page, projectId);
  await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  const reads = postSaveReads(page, projectId);
  save.release();
  await expect(savedNotice(page)).toBeVisible();
  await expect(guardDialog(page)).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  await expect(phaseList(page)).toHaveCount(0);
  await expect(detailsPane(page)).toHaveCount(0);
  expect((await storedPaneLayout(page)).open).toBe(false);
  await expect(page.locator(`#scope-row-${control.id}`)).toBeFocused();
  expect((await editingSnapshot(page, projectId)).sequence).toBe(snapshot.sequence + 1);
  // The save's follow-up reads have answered and their results rendered: a late phase list would have appeared by now.
  await reads;
  await animationFrames(page);
  await expect(phaseList(page)).toHaveCount(0);
  await save.done();
});

/** Opens the retirement review of Retirement practice, acknowledges it and starts a held Confirm retirement. */
async function heldRetirement(page: Page, projectId: string) {
  await page.getByRole("treegrid").getByRole("button", { name: "Retirement practice", exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: "Retirement practice", exact: true })).toBeVisible();
  await detailsPane(page).getByRole("button", { name: "Retire item", exact: true }).click();
  const review = paneEditor(page, "Retire scope");
  const confirm = review.getByRole("button", { name: "Confirm retirement", exact: true });
  await review.getByLabel("I reviewed every listed item and understand that retirement cannot be undone.", { exact: true }).check();
  await expect(confirm).toBeEnabled();
  const save = await hold(page, projectId, "scope.retire");
  await confirm.click();
  await save.arrived;
  return { review, save };
}

// Slice 11 integration review 1: a queued close after a successful retirement keeps retirement's selection cleanup
// (ADR-075 §4.10): the surviving ancestor is selected and focused, never the removed row.
test("× during a successful retirement closes the pane, selects the surviving ancestor and focuses its row", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot } = await practiceProject(page);
  const group = snapshot.items.find(item => item.values.title === "Retirement practice")!;
  const ancestor = snapshot.items.find(item => item.id === group.values.parentScopeItemId)!;
  const { review, save } = await heldRetirement(page, projectId);
  await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  save.release();
  await expect(savedNotice(page)).toBeVisible();
  await expect(guardDialog(page)).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await expect(detailsPane(page)).toHaveCount(0);
  expect((await storedPaneLayout(page)).open).toBe(false);
  await expect(page.locator(`#scope-row-${group.id}`)).toHaveCount(0);
  await expect(page.locator(`#scope-row-${ancestor.id}`)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(`#scope-row-${ancestor.id}`)).toBeFocused();
  // Details opens on the ancestor, not "Item no longer available".
  await detailsToggle(page).click();
  await expect(detailsPane(page).getByRole("heading", { name: ancestor.values.title, exact: true })).toBeVisible();
  await expect(detailsPane(page)).not.toContainText("Item no longer available");
  expect((await editingSnapshot(page, projectId)).items.some(item => item.id === group.id)).toBe(false);
  await save.done();
});

test("Back to grid during a successful retirement shows the surviving ancestor beside the grid with focus on its row", async ({ page }) => {
  test.setTimeout(90_000);
  // 1100 px: the retirement review (wide activity, minimum 640 px + the 568 px grid allowance) is a full-width view;
  // the viewing activity still fits beside the grid (below about 968 px it would be full width too).
  await page.setViewportSize({ width: 1100, height: 720 });
  const { projectId, snapshot } = await practiceProject(page);
  const group = snapshot.items.find(item => item.values.title === "Retirement practice")!;
  const ancestor = snapshot.items.find(item => item.id === group.values.parentScopeItemId)!;
  const { review, save } = await heldRetirement(page, projectId);
  await expect(detailsPane(page)).toHaveAttribute("data-full");
  await detailsPane(page).getByRole("button", { name: "Back to grid", exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  save.release();
  await expect(savedNotice(page)).toBeVisible();
  await expect(review).toHaveCount(0);
  await expect(page.getByRole("treegrid")).toBeVisible();
  await expect(detailsPane(page)).not.toHaveAttribute("data-full");
  await expect(detailsPane(page).getByRole("heading", { name: ancestor.values.title, exact: true })).toBeVisible();
  await expect(detailsPane(page)).not.toContainText("Item no longer available");
  await expect(page.locator(`#scope-row-${group.id}`)).toHaveCount(0);
  await expect(page.locator(`#scope-row-${ancestor.id}`)).toBeFocused();
  await save.done();
});

test("Escape during a successful save keeps the save's own return to the Calculation tab", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot } = await practiceProject(page);
  const editor = await openEstimate(page);
  await editor.getByLabel("Direct expected effort · h", { exact: true }).fill("43");
  await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("43");
  await editor.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
  const save = await hold(page, projectId, "estimate.revise");
  await editor.getByRole("button", { name: "Save estimate", exact: true }).click();
  await save.arrived;
  await editor.getByRole("heading", { name: "Edit estimate", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  save.release();
  await expect(savedNotice(page)).toBeVisible();
  await expect(guardDialog(page)).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  await expect(detailsPane(page).getByRole("tab", { name: "Calculation", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(detailsPane(page).getByRole("tab", { name: "Calculation", exact: true })).toBeFocused();
  expect((await editingSnapshot(page, projectId)).sequence).toBe(snapshot.sequence + 1);
  await save.done();
});

test("leaving a read-only New Change Set abandons its pending creation: no working Change Set, no resumed action", async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot } = await practiceProject(page, false);
  await expect(editingBar(page)).toContainText("Reason for change: none chosen yet");
  // Edit item without a chosen Change Set opens the chooser first (then: Edit item).
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  await expect(changeSetChooser(page).getByRole("button", { name: "Use and continue", exact: true })).toBeDisabled();
  await changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }).click();
  const creating = paneEditor(page, "New Change Set");
  await creating.getByLabel("Change Set code", { exact: true }).fill("R2-ABANDONED");
  await creating.getByLabel("Internal reason", { exact: true }).fill("Abandoned while pending");
  const creation = await hold(page, projectId, "changeSet.create");
  await creating.getByRole("button", { name: "Create Change Set", exact: true }).click();
  await creation.arrived;
  // A profile change in another tab ends Edit; the pending creation leaves a read-only check.
  const other = await context.newPage();
  await other.goto("/");
  await other.evaluate(() => localStorage.setItem("scopesigma:local-actor", JSON.stringify({ actorKey: crypto.randomUUID(), displayName: "Another estimator", email: "", initials: "" })));
  const unresolved = creating.getByRole("alert").filter({ hasText: "Save result unknown" });
  await expect(unresolved).toBeVisible();
  await unresolved.getByRole("button", { name: "Leave without checking", exact: true }).click();
  // Leaving ends the chooser session: no chooser to return to.
  await expect(creating).toHaveCount(0);
  await expect(changeSetChooser(page)).toHaveCount(0);
  await expectMode(page, "Viewing");
  // The creation finishes before any other session starts: it is reported and refreshed only.
  creation.release();
  await expect(savedNotice(page)).toBeVisible();
  await expect.poll(async () => (await editingSnapshot(page, projectId)).changeSets.some(change => change.code === "R2-ABANDONED")).toBe(true);
  await expect(paneEditor(page, "Edit item")).toHaveCount(0);
  await enterEditMode(page);
  await expect(editingBar(page)).toContainText("Reason for change: none chosen yet");
  await expect(paneEditor(page, "Edit item")).toHaveCount(0);
  await expect(changeSetChooser(page)).toHaveCount(0);
  expect((await editingSnapshot(page, projectId)).sequence).toBe(snapshot.sequence + 1);
  await creation.done();
  await other.close();
});

test("below the viewing breakpoint, a session started with the pane open but not shown keeps it open; a closed pane stays closed", async ({ page }) => {
  test.setTimeout(90_000);
  // 900 px: even the viewing activity (400 px) does not fit beside the grid (needs a 968 px body), so the open pane is
  // not shown until it is requested.
  await page.setViewportSize({ width: 900, height: 700 });
  await practiceProject(page);
  await expect(page.getByRole("treegrid")).toBeVisible();
  await expect(detailsPane(page)).toHaveCount(0);
  await changeSetButton(page).click();
  await expect(changeSetChooser(page)).toBeVisible();
  await expect(detailsPane(page)).toHaveAttribute("data-full");
  await changeSetChooser(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(changeSetChooser(page)).toHaveCount(0);
  await expect(page.getByRole("treegrid")).toBeVisible();
  await expect(detailsPane(page)).toHaveCount(0);
  await expect(changeSetButton(page)).toBeFocused();
  // Still open: a wide window docks it again. Nothing was written.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(detailsPane(page)).toBeVisible();
  expect((await storedPaneLayout(page)).open).toBeUndefined();

  // Closed with the Details toggle, the pane stays closed after the session, also once the window is wide.
  await detailsToggle(page).click();
  await expect(detailsPane(page)).toHaveCount(0);
  await page.setViewportSize({ width: 900, height: 700 });
  await changeSetButton(page).click();
  await expect(changeSetChooser(page)).toBeVisible();
  await changeSetChooser(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(changeSetChooser(page)).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("treegrid")).toBeVisible();
  await expect(detailsPane(page)).toHaveCount(0);
});

test("the full-width focus rescue moves focus on the switch into the view but never after a click on blank space", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { control } = await practiceProject(page);
  const row = page.locator(`#scope-row-${control.id}`);
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  await row.focus();
  // The switch into the full-width view hides the focused row: focus moves to the active pane tab.
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(detailsPane(page)).toHaveAttribute("data-full");
  const activeTab = detailsPane(page).locator('[role="tab"][aria-selected="true"]');
  await expect(activeTab).toBeFocused();
  // A click on blank space in the pane leaves focus on the page; later renders (here a resize that stays in the
  // full-width view) do not pull it back.
  const heading = detailsPane(page).getByRole("heading", { name: "Control logic", exact: true });
  const box = (await heading.boundingBox())!;
  await page.mouse.click(box.x + box.width + 40, box.y + box.height / 2);
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.setViewportSize({ width: 940, height: 700 });
  await page.setViewportSize({ width: 920, height: 680 });
  await expect(detailsPane(page)).toHaveAttribute("data-full");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
});

/** Opens Phases → Edit Design, changes the duration and starts a held Save phase that the test refuses later. */
async function heldPhaseSave(page: Page, projectId: string) {
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Phases", exact: true }).click();
  await phaseList(page).getByRole("button", { name: "Edit Design", exact: true }).click();
  const editor = paneEditor(page, "Edit phase");
  await expect(editor.getByLabel("Phase name", { exact: true })).toBeFocused();
  await editor.getByLabel("Start date", { exact: true }).fill("2026-11-02");
  const save = await hold(page, projectId, "phase.revise");
  await editor.getByRole("button", { name: "Save phase", exact: true }).click();
  await save.arrived;
  // The running save has rendered: Escape and × now go through the busy guard.
  await expect(editor.getByRole("button", { name: "Saving…", exact: true })).toBeVisible();
  return { editor, save };
}

test("a guarded Escape on the phase editor during a refused save returns to the phase list with focus on Edit Design", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot } = await practiceProject(page);
  const { editor, save } = await heldPhaseSave(page, projectId);
  // Escape inside the editor is its Cancel request; while the save runs it waits in the guard.
  await editor.getByRole("heading", { name: "Edit phase", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  save.release(true);
  await expect(guardDialog(page)).toContainText("Discard unsaved changes?");
  await guardDialog(page).getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(phaseList(page)).toBeVisible();
  await expect(phaseList(page).getByRole("button", { name: "Edit Design", exact: true })).toBeFocused();
  // The list keeps the Phases launcher: Close returns to the item details with focus on Phases.
  await phaseList(page).getByRole("button", { name: "Close", exact: true }).click();
  await expect(phaseList(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Phases", exact: true })).toBeFocused();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  expect((await editingSnapshot(page, projectId)).sequence).toBe(snapshot.sequence);
  await save.done();
});

test("a guarded × on the phase editor during a refused save closes the pane instead of returning to the list", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot, control } = await practiceProject(page);
  const { editor, save } = await heldPhaseSave(page, projectId);
  await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  save.release(true);
  await expect(guardDialog(page)).toContainText("Discard unsaved changes?");
  await guardDialog(page).getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(phaseList(page)).toHaveCount(0);
  await expect(detailsPane(page)).toHaveCount(0);
  expect((await storedPaneLayout(page)).open).toBe(false);
  await expect(page.locator(`#scope-row-${control.id}`)).toBeFocused();
  expect((await editingSnapshot(page, projectId)).sequence).toBe(snapshot.sequence);
  await save.done();
});

// #566: focus return after a pane editor ends never takes focus back from the user (ADR-075 §5.3). One case per repro
// of the source issue; each asserts the final focus target. A focus log in the page records every focus move, so a
// steal that is undone within a frame still fails.
/** Records focus moves and real key/pointer presses in the page, with their order. */
async function recordFocus(page: Page) {
  await page.evaluate(() => {
    const describe = (element: EventTarget | null) => element instanceof HTMLElement
      ? element.id || element.getAttribute("aria-label") || element.textContent?.trim().slice(0, 40) || element.tagName : "none";
    const log: Array<{ kind: "focus" | "key" | "pointer"; name: string }> = [];
    (window as unknown as { __focusLog: typeof log }).__focusLog = log;
    window.addEventListener("focusin", event => { log.push({ kind: "focus", name: describe(event.target) }); }, true);
    window.addEventListener("keydown", event => { log.push({ kind: "key", name: event.key }); }, true);
    window.addEventListener("pointerdown", event => { log.push({ kind: "pointer", name: describe(event.target) }); }, true);
  });
  return {
    /** Focus moves after the last key or pointer press. */
    after: () => page.evaluate(() => {
      const log = (window as unknown as { __focusLog: Array<{ kind: string; name: string }> }).__focusLog;
      let last = log.length - 1;
      while (last >= 0 && log[last]!.kind === "focus") last--;
      return log.slice(last + 1).map(entry => entry.name);
    }),
  };
}
/**
 * On the next click of `button`, hides the row for at least `paints` frames and until the user pressed a key or the
 * pointer, then shows it again: the user acts while the selected row is still missing.
 */
async function delayRowUntilInput(button: ReturnType<Page["locator"]>, rowId: string, paints: number) {
  await button.evaluate((element, [id, frames]) => {
    element.addEventListener("click", () => {
      const style = document.createElement("style");
      style.textContent = `#${id} { display: none !important; }`;
      document.head.append(style);
      let left = frames as number, input = false;
      const mark = () => { input = true; };
      window.addEventListener("keydown", mark, true);
      window.addEventListener("pointerdown", mark, true);
      const reveal = () => {
        if (--left > 0 || !input) { requestAnimationFrame(reveal); return; }
        window.removeEventListener("keydown", mark, true);
        window.removeEventListener("pointerdown", mark, true);
        style.remove();
      };
      requestAnimationFrame(reveal);
    }, { once: true });
  }, [rowId, paints] as const);
}
const navButton = (page: Page, name: string) => page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name, exact: true });
const searchScope = (page: Page) => page.getByRole("textbox", { name: "Search scope", exact: true });
/** Dirty estimate draft with a held save that is then refused: the guard asks to discard. */
async function refusedQueuedSave(page: Page, projectId: string, editor: ReturnType<Page["locator"]>, close: "Back to grid" | "Close details", hours: string) {
  await editor.getByLabel("Direct expected effort · h", { exact: true }).fill(hours);
  await editor.getByLabel("Allocation 1 hours", { exact: true }).fill(hours);
  await editor.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
  const save = await hold(page, projectId, "estimate.revise");
  await editor.getByRole("button", { name: "Save estimate", exact: true }).click();
  await save.arrived;
  await detailsPane(page).getByRole("button", { name: close, exact: true }).click();
  await expect(guardDialog(page)).toContainText("Wait for the current operation");
  save.release(true);
  await expect(guardDialog(page)).toContainText("Discard unsaved changes?");
  return save;
}
/**
 * The user's input moved focus to `target` (named `name` in the focus log) and it stays there for one second: the only
 * focus move after the last key or pointer press is the user's own.
 */
async function keepsFocus(page: Page, target: ReturnType<Page["locator"]>, name: string, focus: Awaited<ReturnType<typeof recordFocus>>) {
  await expect(target).toBeFocused();
  await page.waitForTimeout(1_000);
  await expect(target).toBeFocused();
  expect(await focus.after()).toEqual([name]);
}

test("#566 repro 1: Tab while the selected row is delayed after a queued Back to grid keeps the user's Estimates focus", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const { projectId, control } = await practiceProject(page);
  const editor = await openEstimate(page);
  const save = await refusedQueuedSave(page, projectId, editor, "Back to grid", "42");
  const discard = guardDialog(page).getByRole("button", { name: "Discard and continue", exact: true });
  await delayRowUntilInput(discard, `scope-row-${control.id}`, 12);
  const row = page.locator(`#scope-row-${control.id}`);
  const focus = await recordFocus(page);
  await discard.click();
  await expect(editor).toHaveCount(0);
  // The guard's temporary workspace-tab focus bridges the gap; the user tabs on from there before the row is back.
  await expect(navButton(page, "Scope")).toBeFocused();
  await expect(row).toBeHidden();
  await page.keyboard.press("Tab");
  await expect(row).toBeVisible();
  await keepsFocus(page, navButton(page, "Estimates"), "Estimates", focus);
  await save.done();
});

for (const variant of [{ close: "Back to grid", width: 1280, height: 720, theme: "light" }, { close: "Close details", width: 1440, height: 900, theme: "dark" }] as const) {
  test(`#566 repro 2: a click on Search while the row is delayed after a queued ${variant.close} keeps Search focused`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: variant.width, height: variant.height });
    const { projectId, control } = await practiceProject(page, true, variant.theme);
    const editor = await openEstimate(page);
    const save = await refusedQueuedSave(page, projectId, editor, variant.close, "41");
    const discard = guardDialog(page).getByRole("button", { name: "Discard and continue", exact: true });
    await delayRowUntilInput(discard, `scope-row-${control.id}`, 15);
    const row = page.locator(`#scope-row-${control.id}`);
    const focus = await recordFocus(page);
    await discard.click();
    await expect(editor).toHaveCount(0);
    await expect(row).toBeHidden();
    await searchScope(page).click();
    await expect(row).toBeVisible();
    await keepsFocus(page, searchScope(page), "Search scope", focus);
    await save.done();
  });
}

for (const timing of ["after the guard's tab focus", "immediately"] as const) {
  test(`#566 repro 3: Tab ${timing} after Leave without checking a failed reload is never taken back`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    const { projectId } = await practiceProject(page, true, "light");
    const editor = await openEstimate(page);
    await editor.getByLabel("Direct expected effort · h", { exact: true }).fill("38");
    await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("38");
    await editor.getByRole("button", { name: "Validate calculation", exact: true }).click();
    await expect(editor.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
    let releaseSave!: () => void;
    const saveHeld = new Promise<void>(resolve => { releaseSave = resolve; });
    let saveArrived!: () => void;
    const arrived = new Promise<void>(resolve => { saveArrived = resolve; });
    const editingEndpoint = `**/api/projects/${projectId}/editing`;
    await page.route(editingEndpoint, async route => {
      if (route.request().method() !== "POST" || (route.request().postDataJSON() as EditingCommand).action !== "estimate.revise") return route.continue();
      saveArrived();
      await saveHeld;
      // The connection drops before an answer arrives: the save outcome is unknown.
      return route.abort("connectionreset");
    });
    const scopeEndpoint = `**/api/projects/${projectId}/scope`;
    let failScope = false;
    await page.route(scopeEndpoint, route => failScope
      ? route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "Scope temporarily unavailable", retryable: true } } }) : route.continue());
    await editor.getByRole("button", { name: "Save estimate", exact: true }).click();
    await arrived;
    await detailsPane(page).getByRole("button", { name: "Back to grid", exact: true }).click();
    await expect(guardDialog(page)).toContainText("Wait for the current operation");
    releaseSave();
    await expect(guardDialog(page)).toContainText("Save result unknown");
    failScope = true;
    await guardDialog(page).getByRole("button", { name: "Reload and check", exact: true }).click();
    await expect(guardDialog(page).getByRole("alert")).toBeVisible();
    const leave = guardDialog(page).getByRole("button", { name: "Leave without checking", exact: true });
    await leave.focus();
    const focus = await recordFocus(page);
    await page.keyboard.press("Enter");
    if (timing === "immediately") {
      // The Tab follows at once: the guard already left focus on the active tab, so Tab reaches Estimates natively and
      // nothing takes it back.
      await page.keyboard.press("Tab");
      await expect(guardDialog(page)).toHaveCount(0);
      await expect(editor).toHaveCount(0);
      await keepsFocus(page, navButton(page, "Estimates"), "Estimates", focus);
    } else {
      await expect(guardDialog(page)).toHaveCount(0);
      await expect(navButton(page, "Scope")).toBeFocused();
      await page.keyboard.press("Tab");
      await keepsFocus(page, navButton(page, "Estimates"), "Estimates", focus);
    }
    failScope = false;
    await page.unroute(scopeEndpoint);
    await page.unroute(editingEndpoint);
  });
}

for (const direction of [{ from: "Scope", to: "Estimates" }, { from: "Estimates", to: "Scope" }] as const) {
  test(`#566 repro 4: inline Discard changes after switching ${direction.from} → ${direction.to} returns focus to the row, never the page`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const { control } = await practiceProject(page);
    if (direction.from === "Estimates") await navButton(page, "Estimates").click();
    const editor = await openEstimate(page);
    await editor.getByLabel("Direct expected effort · h", { exact: true }).fill("39");
    await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
    const confirmation = editor.getByRole("alert").filter({ hasText: "Discard unsaved changes?" });
    await expect(confirmation).toBeVisible();
    await navButton(page, direction.to).click();
    await expect(navButton(page, direction.to)).toHaveAttribute("aria-pressed", "true");
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(editor).toHaveCount(0);
    const row = page.locator(`#scope-row-${control.id}`);
    await expect(row).toBeFocused();
    await page.waitForTimeout(1_000);
    await expect(row).toBeFocused();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });
}

test("#566 repro 5: Cancel while the reconnect refresh disables Edit estimate returns focus to the re-enabled launcher", async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId } = await practiceProject(page);
  const editor = await openEstimate(page);
  let releaseRead!: () => void;
  const readHeld = new Promise<void>(resolve => { releaseRead = resolve; });
  let readArrived!: () => void;
  const arrived = new Promise<void>(resolve => { readArrived = resolve; });
  let holding = true;
  const endpoint = `**/api/projects/${projectId}/editing`;
  await page.route(endpoint, async route => {
    if (route.request().method() !== "GET" || !holding) return route.continue();
    holding = false;
    readArrived();
    await readHeld;
    return route.continue();
  });
  // A reconnect refreshes the editing read (TanStack Query's reconnect policy).
  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  await context.setOffline(false);
  await arrived;
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toHaveCount(0);
  const launcher = detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true });
  // The held refresh keeps the remounted launcher disabled: the return has to wait for it.
  await expect(launcher).toBeDisabled();
  await animationFrames(page, 12);
  await expect(launcher).toBeDisabled();
  releaseRead();
  await expect(launcher).toBeEnabled();
  await expect(launcher).toBeFocused();
  await page.waitForTimeout(1_000);
  await expect(launcher).toBeFocused();
  await page.unroute(endpoint);
});
