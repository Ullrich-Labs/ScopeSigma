import { enterEditMode, expectMode, setTheme } from "./app-bar";
import { expect, test, type Locator, type Page } from "./attributed-test";
import type { EditingCommand } from "../../src/contracts/editing";
import { chooseChangeSet, expectPhaseListAfterSave, paneEditor, phaseList, retirementReview } from "./change-set";
import { detailsPane } from "./details-pane";
import { expectFixedPaneFooter } from "./pane-footer-check";
import { expectSavedStateHelp } from "./saved-state-help";
import { actorHeaders, createPracticeProject, DETAILS_PANE_LAYOUT_KEY, editingSnapshot, paneWidth, primaryTab, savedNotice } from "./browser-helpers";

/**
 * D-137 slice 10 (ADR-075 §3.6, §3.10, §4, §5; D-089 / ADR-045; ADR-074 D-135): the phase list, the phase editor and
 * the retirement review as wide details-pane activities. Phase saves return to the phase list; retirement selects the
 * surviving ancestor. Each test writes only to its own fresh practice project.
 */
const phasesButton = (page: Page) => page.getByRole("button", { name: "Phases", exact: true });
const acknowledgement = "I reviewed every listed item and understand that retirement cannot be undone.";

/** Another browser's save, sent with a different actor. */
async function otherSave(page: Page, projectId: string, command: EditingCommand) {
  const response = await page.request.post(`/api/projects/${projectId}/editing`, { data: command,
    headers: { "X-ScopeSigma-Actor-Key": crypto.randomUUID(), "X-ScopeSigma-Actor-Name": encodeURIComponent("Concurrent author") } });
  expect(response.ok(), await response.text()).toBe(true);
}

/** A fresh hidden tour practice project (writable, isolated per test) in Edit with EDITING-SETUP as the working Change Set. */
async function practiceProject(page: Page, theme?: "light" | "dark") {
  await page.goto("/");
  await page.evaluate(key => localStorage.removeItem(key), DETAILS_PANE_LAYOUT_KEY);
  const projectId = await createPracticeProject(page);
  if (theme) await setTheme(page, theme);
  const snapshot = await editingSnapshot(page, projectId);
  const changeSetId = snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id;
  await enterEditMode(page);
  await chooseChangeSet(page, changeSetId);
  return { projectId, snapshot, changeSetId };
}
async function openItem(page: Page, title: string) {
  await page.getByRole("treegrid").getByRole("button", { name: title, exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: title, exact: true })).toBeVisible();
}
/** D-135 in the pane: the footer buttons in order, 9px apart, each once. */
async function expectFooterOrder(editor: Locator, names: string[]) {
  const footer = editor.locator(".pane-editor__footer");
  await expect(footer.getByRole("button")).toHaveText(names);
  const boxes = await footer.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).map(box => ({ left: box.left, right: box.right, top: box.top })));
  for (let index = 1; index < boxes.length; index++) {
    expect(Math.round(boxes[index]!.left - boxes[index - 1]!.right)).toBe(9);
    expect(Math.abs(boxes[index]!.top - boxes[index - 1]!.top)).toBeLessThan(1);
  }
}

test("the phase list and phase editor are wide pane activities; saves and Cancel return to the list", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot, changeSetId } = await practiceProject(page);
  const owner = snapshot.items.find(item => item.values.title === "Control logic")!;
  await openItem(page, "Control logic");
  const viewWidth = await paneWidth(page);
  // Phases opens the project-level list in the wide activity (920 px, clamped beside the grid), focus on the first Edit.
  await phasesButton(page).click();
  const list = phaseList(page);
  await expect(list).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => paneWidth(page)).toBe(Math.min(920, 1440 - 568));
  await expect(list.getByRole("button", { name: "Edit Design", exact: true })).toBeFocused();
  await expectFooterOrder(list, ["Close", "Add phase"]);
  await expect(list.locator(".pane-editor__footer")).toContainText("Phase saves return to this list.");

  // Edit → the phase editor replaces the list; Phase name is focused; Cancel → Save phase, linked to the form.
  await list.getByRole("button", { name: "Edit Design", exact: true }).click();
  const editor = paneEditor(page, "Edit phase");
  await expect(editor).toBeVisible();
  await expect(list).toHaveCount(0);
  await expect(editor.getByLabel("Phase name", { exact: true })).toBeFocused();
  await expectFooterOrder(editor, ["Cancel", "Save phase"]);
  const save = editor.getByRole("button", { name: "Save phase", exact: true });
  await expect(save).toHaveAttribute("type", "submit");
  await expect(save).toHaveAttribute("form", (await editor.locator("form").getAttribute("id"))!);
  await expect(save).toBeDisabled();
  for (const theme of ["light", "dark"] as const) {
    await setTheme(page, theme);
    await expect(save).toHaveCSS("opacity", "1");
    const ratio = await save.evaluate(button => {
      function luminance(rgb: string) {
        const channels = rgb.match(/\d+/g)!.slice(0, 3).map(channel => Number(channel) / 255);
        const [red, green, blue] = channels.map(channel =>
          channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
        return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
      }
      const style = getComputedStyle(button);
      const foreground = luminance(style.color);
      const background = luminance(style.backgroundColor);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    });
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  }
  // Working duration is replaced by live-linked Start date, End date and Phase duration (days) (D-207).
  await expect(editor.getByLabel("Working duration · h", { exact: true })).toHaveCount(0);
  const startDate = editor.getByLabel("Start date", { exact: true });
  const endDate = editor.getByLabel("End date", { exact: true });
  const duration = editor.getByLabel("Phase duration (days)", { exact: true });
  await startDate.fill("2026-11-02");
  await duration.fill("10");
  await expect(endDate).toHaveValue("2026-11-13");
  await expect(duration).not.toHaveAttribute("aria-invalid", "true");
  await duration.fill("0");
  await expect(duration).toHaveAttribute("aria-invalid", "true");
  await expect(editor.getByRole("alert").filter({ hasText: "at least 1 working day" })).toBeVisible();
  await expect(save).toBeDisabled();
  await endDate.fill("2026-11-20");
  await expect(duration).toHaveValue("15");
  await expect(duration).not.toHaveAttribute("aria-invalid", "true");
  // Cancel with unsaved work asks inline; Discard returns to the list with focus on the launching Edit action.
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  const confirmation = editor.getByRole("alert").filter({ hasText: "Discard unsaved changes?" });
  await expect(confirmation.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  await confirmation.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(list).toBeVisible();
  await expect(list.getByRole("button", { name: "Edit Design", exact: true })).toBeFocused();

  // Control logic's PLC requirement (0.2 FTE) sits on Implementation (stored 4800 min = 80 h): 16 demand hours.
  await page.locator(".demand-summary > summary").click();
  await expect(page.locator(".demand-popover").getByRole("row").filter({ hasText: "PLC" })).toContainText("16");
  await page.locator(".demand-summary > summary").click();
  // An existing-phase 409: another browser revises Implementation; Reapply keeps the proposal and a real save follows.
  await list.getByRole("button", { name: "Edit Implementation", exact: true }).click();
  await editor.getByLabel("Phase name", { exact: true }).fill("Implementation extended");
  await editor.getByLabel("Start date", { exact: true }).fill("2026-11-02");
  await editor.getByLabel("Phase duration (days)", { exact: true }).fill("10");
  await expect(editor.getByLabel("End date", { exact: true })).toHaveValue("2026-11-13");
  const implementation = (await editingSnapshot(page, projectId)).phases.find(phase => phase.isCurrent && phase.values.name === "Implementation")!;
  await otherSave(page, projectId, { action: "phase.revise", requestId: crypto.randomUUID(), changeSetId, phaseId: implementation.id, baseRevisionId: implementation.revisionId,
    patch: { calendarName: "Concurrent calendar" } } as EditingCommand);
  await save.click();
  await expect(editor.getByRole("alert", { name: "Edit conflict" })).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(editor.locator(".pane-editor__footer")).toBeInViewport();
  await editor.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
  await expect(editor.getByLabel("Phase name", { exact: true })).toHaveValue("Implementation extended");
  await expect(editor.getByLabel("Calendar name", { exact: true })).toHaveValue("Concurrent calendar");
  await expect(editor.getByLabel("Phase duration (days)", { exact: true })).toHaveValue("10");
  await save.click();
  // The save returns to the list with Saved. and focus on the saved phase (ADR-075 §4.10).
  await expectPhaseListAfterSave(page);
  await expect(list.getByRole("button", { name: "Edit Implementation extended", exact: true })).toBeFocused();
  await expect(list.getByRole("row").filter({ hasText: "Implementation extended" })).toContainText("10 working days");
  // D-089 & D-207: the owner item and its estimate keep their revisions; date-based demand follows the phase revision (0.2 × 10 working days × 7.1 h/day = 14.2 h).
  const after = (await editingSnapshot(page, projectId)).items.find(item => item.id === owner.id)!;
  expect(after.revisionId).toBe(owner.revisionId);
  expect(after.estimate!.revisionId).toBe(owner.estimate!.revisionId);
  await page.locator(".demand-summary > summary").click();
  const plc = page.locator(".demand-popover").getByRole("row").filter({ hasText: "PLC" });
  await expect(plc).toContainText("Implementation extended");
  await expect(plc).toContainText("14.2");
  await page.locator(".demand-summary > summary").click();
  // The estimate's allocation hours are not rescaled.
  expect(after.estimate!.values.allocations.map(row => row.hours)).toEqual(owner.estimate!.values.allocations.map(row => row.hours));

  // Add phase → Create phase returns to the list with focus on the new phase; Cancel of a new phase returns to Add phase.
  await list.getByRole("button", { name: "Add phase", exact: true }).click();
  const creator = paneEditor(page, "Add phase");
  await expect(creator.getByLabel("Phase name", { exact: true })).toBeFocused();
  await creator.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(list.getByRole("button", { name: "Add phase", exact: true })).toBeFocused();
  await list.getByRole("button", { name: "Add phase", exact: true }).click();
  await creator.getByLabel("Phase name", { exact: true }).fill("Commissioning");
  await creator.getByLabel("Start date", { exact: true }).fill("2026-11-02");
  await creator.getByLabel("Phase duration (days)", { exact: true }).fill("23");
  await expect(creator.getByLabel("End date", { exact: true })).toHaveValue("2026-12-02");
  await creator.getByRole("button", { name: "Create phase", exact: true }).click();
  await expectPhaseListAfterSave(page);
  await expect(list.getByRole("button", { name: "Edit Commissioning", exact: true })).toBeFocused();
  const commissioning = (await editingSnapshot(page, projectId)).phases.find(phase => phase.isCurrent && phase.values.name === "Commissioning");
  expect(commissioning?.values.startDate).toBe("2026-11-02");
  expect(commissioning?.values.finishDate).toBe("2026-12-02");
  expect(commissioning?.values.workingDurationMinutes).toBeNull();
  await expect(list.getByRole("row").filter({ hasText: "Commissioning" })).toContainText("23 working days");
  await list.getByRole("button", { name: "Edit Commissioning", exact: true }).click();
  await expect(editor.getByLabel("Phase duration (days)", { exact: true })).toHaveValue("23");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(list).toBeVisible();

  // Close returns to the item details at the viewing width with focus on the Phases launcher.
  await list.getByRole("button", { name: "Close", exact: true }).click();
  await expect(list).toHaveCount(0);
  await expect(phasesButton(page)).toBeFocused();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  await expect.poll(() => paneWidth(page)).toBe(viewWidth);
  // Plan stays read-only and shows the refreshed phase.
  await primaryTab(page, "Plan").click();
  await expect(page.getByRole("main")).toContainText("Implementation extended");
});

test("after a phase save the list shows at once while editing information refreshes; a failed read keeps it waiting", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId } = await practiceProject(page);
  await phasesButton(page).click();
  const list = phaseList(page);
  // Hold the editing reads after the save, so the list waits for current editing information.
  let release!: () => void;
  let held = new Promise<void>(resolve => { release = resolve; });
  let holding = false;
  await page.route(`**/api/projects/${projectId}/editing`, async route => {
    if (holding && route.request().method() === "GET") await held;
    await route.continue();
  });
  await list.getByRole("button", { name: "Edit Verification", exact: true }).click();
  const editor = paneEditor(page, "Edit phase");
  await editor.getByLabel("Calendar name", { exact: true }).fill("Held read calendar");
  holding = true;
  await editor.getByRole("button", { name: "Save phase", exact: true }).click();
  // The list returns at once with the chosen Change Set: no chooser, a visible refreshing state, Add and Edit waiting.
  await expect(list).toBeVisible();
  await expect(savedNotice(page)).toBeVisible();
  await expect(paneEditor(page, "Choose a Change Set")).toHaveCount(0);
  await expect(list.getByRole("status").filter({ hasText: "Refreshing editing data… Add phase and Edit will unlock in a moment." })).toBeVisible();
  await expect(list.getByRole("button", { name: "Add phase", exact: true })).toBeDisabled();
  await expect(list.getByRole("button", { name: "Add phase", exact: true })).toHaveAccessibleDescription(/Refreshing editing data/);
  release();
  // Once current, focus moves to the saved phase.
  await expect(list.getByRole("button", { name: "Add phase", exact: true })).toBeEnabled();
  await expect(list.getByRole("button", { name: "Edit Verification", exact: true })).toBeFocused();
  await expect(list.getByRole("status").filter({ hasText: "Refreshing editing data" })).toHaveCount(0);

  // A failed post-save read: the list stays with Add disabled and the message stack offers Retry editing.
  held = new Promise<void>(resolve => { release = resolve; });
  holding = false;
  let failing = false;
  await page.unrouteAll({ behavior: "wait" });
  await page.route(`**/api/projects/${projectId}/editing`, route => failing && route.request().method() === "GET"
    ? route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "Synthetic editing read failure", retryable: true } } }) : route.continue());
  await list.getByRole("button", { name: "Edit Verification", exact: true }).click();
  await editor.getByLabel("Calendar name", { exact: true }).fill("Failed read calendar");
  failing = true;
  await editor.getByRole("button", { name: "Save phase", exact: true }).click();
  await expect(list).toBeVisible();
  await expect(paneEditor(page, "Choose a Change Set")).toHaveCount(0);
  const failure = page.locator(".message-stack").getByRole("alert").filter({ hasText: "Synthetic editing read failure" });
  // One automatic retry first (the workspace query default), then the alert.
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(list.getByRole("button", { name: "Add phase", exact: true })).toBeDisabled();
  failing = false;
  // Retry editing sits beside the alert text in the same message bar.
  await page.locator(".message-stack .message-bar").filter({ hasText: "Synthetic editing read failure" }).getByRole("button", { name: "Retry editing", exact: true }).click();
  await expect(list.getByRole("button", { name: "Add phase", exact: true })).toBeEnabled();
  await expect(list.getByRole("row").filter({ hasText: "Verification" })).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});

test("a phase editor with unsaved work is guarded from outside the pane and becomes read-only after a profile change", async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await practiceProject(page);
  await phasesButton(page).click();
  await phaseList(page).getByRole("button", { name: "Edit Design", exact: true }).click();
  const editor = paneEditor(page, "Edit phase");
  await editor.getByLabel("Phase notes", { exact: true }).fill("Unsaved phase note");
  // A row click from outside the pane opens the guard modal; Keep editing returns to the field.
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  const guard = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await expect(guard).toBeVisible();
  await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(editor.getByLabel("Phase notes", { exact: true })).toBeFocused();
  await expect(editor.getByLabel("Phase notes", { exact: true })).toHaveValue("Unsaved phase note");
  // A profile change from another tab ends Edit; the draft stays read-only with Copy and Discard only.
  const other = await context.newPage();
  await other.goto("/");
  await other.evaluate(() => localStorage.setItem("scopesigma:local-actor", JSON.stringify({ actorKey: crypto.randomUUID(), displayName: "Another planner", email: "", initials: "" })));
  const ended = editor.getByRole("alert").filter({ hasText: "Edit has ended" });
  await expect(ended).toBeVisible();
  await expect(editor.getByLabel("Phase notes", { exact: true })).toBeDisabled();
  await expect(editor.locator(".pane-editor__footer").getByRole("button")).toHaveCount(0);
  await ended.getByRole("button", { name: "Discard changes", exact: true }).click();
  // Discard never reopens the phase list outside Edit.
  await expect(editor).toHaveCount(0);
  await expect(phaseList(page)).toHaveCount(0);
  await expectMode(page, "Viewing");
  await other.close();
});

test("the retirement review lists the subtree with revisions, binds the acknowledgement and renews it after a conflict", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot, changeSetId } = await practiceProject(page);
  const group = snapshot.items.find(item => item.values.title === "Retirement practice")!;
  const child = snapshot.items.find(item => item.values.title === "Practice work package")!;
  await openItem(page, "Retirement practice");
  const launcher = detailsPane(page).getByRole("button", { name: "Retire item", exact: true });
  await launcher.click();
  const review = retirementReview(page);
  await expect(review).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => paneWidth(page)).toBe(Math.min(920, 1440 - 568));
  // Entering focuses the destructive warning (the preview may still be loading).
  const warning = review.locator(".editing-notice--destructive");
  await expect(warning).toBeFocused();
  // The destructive warning is text and an icon, not colour alone; the subtree lists item and estimate revisions.
  await expect(review.locator(".editing-notice--destructive")).toContainText("Retirement is permanent.");
  await expect(review).toContainText("2 scope items · 1 active estimate");
  await expectSavedStateHelp(page, review);
  const groupRevision = review.getByRole("row").nth(1).getByText(`Item revision ${group.revisionNumber}`, { exact: true });
  const estimateRevision = review.getByRole("row").nth(2).getByText(`Estimate revision ${child.estimate!.revisionNumber}`, { exact: true });
  for (const revision of [groupRevision, estimateRevision]) {
    await expect(revision).toBeHidden();
    await revision.locator("..").locator("summary").click();
    await expect(revision).toBeVisible();
    await revision.locator("..").locator("summary").click();
  }
  await expectFooterOrder(review, ["Refresh preview", "Cancel", "Confirm retirement"]);
  const confirm = review.getByRole("button", { name: "Confirm retirement", exact: true });
  await expect(confirm).toHaveAttribute("type", "submit");
  await expect(confirm).toHaveAttribute("form", (await review.locator("form").getAttribute("id"))!);
  await expect(confirm).toBeDisabled();
  await expect(confirm).toHaveAccessibleDescription(/Tick the confirmation box after checking every item listed below\./);
  // Cancel returns to the item details with focus on the launcher.
  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(launcher).toBeFocused();

  // A cached reopen shows the fields at once and still focuses the warning, not the reason select.
  await launcher.click();
  await expect(review).toContainText("checked at Saved state");
  await expect(warning).toBeFocused();
  // A conflict: another browser renames the child after the preview; nothing is retired, the acknowledgement is
  // cleared and a refreshed preview needs a renewed one.
  await review.getByLabel(acknowledgement, { exact: true }).check();
  await expect(confirm).toBeEnabled();
  await otherSave(page, projectId, { action: "scope.revise", requestId: crypto.randomUUID(), changeSetId, scopeItemId: child.id, baseRevisionId: child.revisionId,
    patch: { title: "Renamed practice package" } } as EditingCommand);
  const attempt = page.waitForResponse(response => response.request().method() === "POST" && response.request().postDataJSON()?.action === "scope.retire");
  await confirm.click();
  expect((await attempt).status()).toBe(409);
  await expect(review.getByRole("alert").filter({ hasText: "The project changed after this preview" })).toBeVisible();
  await expect(confirm).toBeDisabled();
  await expect(review.getByLabel(acknowledgement, { exact: true })).toBeDisabled();
  await expect(review.getByLabel(acknowledgement, { exact: true })).not.toBeChecked();
  await expect(review.locator(".pane-editor__footer")).toContainText("Refresh the retirement preview and review it again.");
  // The editing information stays at its earlier state (held reads), so the refreshed preview's revision of the
  // renamed child is not in it: the label names the preview's snapshot, never "a newer revision".
  await page.route(`**/api/projects/${projectId}/editing`, route => route.request().method() === "GET" ? route.fulfill({ json: snapshot }) : route.continue());
  await review.getByRole("button", { name: "Refresh retirement preview", exact: true }).click();
  await expect(review).toContainText("Renamed practice package");
  const refreshedRow = review.getByRole("row").filter({ hasText: "Renamed practice package" });
  await expect(refreshedRow).toContainText(/Item revision from Saved state \d+/);
  const revisionDetails = refreshedRow.getByRole("cell").first().locator("details");
  await revisionDetails.getByText("Technical details", { exact: true }).click();
  await expectSavedStateHelp(page, revisionDetails);
  await expect(review).not.toContainText("newer");
  await page.unrouteAll({ behavior: "wait" });
  await expect(review.getByLabel(acknowledgement, { exact: true })).not.toBeChecked();
  await expect(confirm).toBeDisabled();
  await review.getByLabel(acknowledgement, { exact: true }).check();
  await confirm.click();
  // After the save the surviving ancestor is selected and its row takes focus; Edit stays active.
  await expect(savedNotice(page)).toBeVisible();
  await expect(review).toHaveCount(0);
  const root = snapshot.items.find(item => item.id === group.values.parentScopeItemId)!;
  await expect(detailsPane(page).getByRole("heading", { name: root.values.title, exact: true })).toBeVisible();
  await expect(page.locator(`[data-item-id="${root.id}"]`)).toBeFocused();
  await expectMode(page, "Editing");
  const final = await editingSnapshot(page, projectId);
  expect(final.items.some(item => item.id === group.id || item.id === child.id)).toBe(false);
});

test("the pane's × during a running retirement preview says what it waits for", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId } = await practiceProject(page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/projects/${projectId}/editing`, async route => {
    if (route.request().method() === "POST" && route.request().postDataJSON().action === "retirement.preview") await held;
    await route.continue();
  });
  await openItem(page, "Retirement practice");
  await detailsPane(page).getByRole("button", { name: "Retire item", exact: true }).click();
  const review = retirementReview(page);
  await expect(review.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
  // The preview is a running operation (ADR-075 §4.7, §4.11): × goes through the guard and names the check.
  await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
  const blocked = page.getByRole("dialog", { name: "Wait for the current operation" });
  await expect(blocked).toContainText("Checking all affected items and estimates…");
  await blocked.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(blocked).toHaveCount(0);
  await expect(review).toBeVisible();
  release();
  await expect(review).toContainText("2 scope items · 1 active estimate");
  await expect(review.getByRole("button", { name: "Cancel", exact: true })).toBeEnabled();
  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(review).toHaveCount(0);
  await page.unrouteAll({ behavior: "wait" });
});

for (const variant of [{ name: "1920 light", width: 1920, height: 1080, theme: "light" as const }, { name: "1280 dark", width: 1280, height: 720, theme: "dark" as const }]) {
  test(`the phase editor and retirement review footers stay fixed at ${variant.name}`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: variant.width, height: variant.height });
    const { projectId, snapshot, changeSetId } = await practiceProject(page, variant.theme);
    // Phase list and editor: the wide activity, clamped beside the grid.
    await phasesButton(page).click();
    await expect.poll(() => paneWidth(page)).toBe(Math.min(920, variant.width - 568));
    await expectFooterOrder(phaseList(page), ["Close", "Add phase"]);
    await phaseList(page).getByRole("button", { name: "Edit Design", exact: true }).click();
    const editor = paneEditor(page, "Edit phase");
    await expect(editor).toBeVisible();
    // A tall window may not overflow the body yet: enlarge the notes field (users can resize it) so the check scrolls.
    const body = editor.locator(".pane-editor__body");
    if (!(await body.evaluate(node => node.scrollHeight > node.clientHeight + 40))) await editor.getByLabel("Phase notes", { exact: true }).evaluate(node => { (node as HTMLElement).style.height = "900px"; });
    await expectFixedPaneFooter(detailsPane(page));
    await expectFooterOrder(editor, ["Cancel", "Save phase"]);
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await phaseList(page).getByRole("button", { name: "Close", exact: true }).click();
    await expect(phaseList(page)).toHaveCount(0);

    // Retirement review of a long subtree: twelve more work packages under Retirement practice.
    const template = snapshot.items.find(item => item.values.title === "Practice work package")!;
    for (let index = 1; index <= 12; index++) {
      await otherSave(page, projectId, { action: "scope.create", requestId: crypto.randomUUID(), changeSetId,
        values: { ...template.values, title: `Footer check package ${index}`, outlineCode: null, resourceAssignments: [] } } as EditingCommand);
    }
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await openItem(page, "Retirement practice");
    await detailsPane(page).getByRole("button", { name: "Retire item", exact: true }).click();
    const review = retirementReview(page);
    await expect(review).toContainText("14 scope items");
    await expectFixedPaneFooter(detailsPane(page));
    await expectFooterOrder(review, ["Refresh preview", "Cancel", "Confirm retirement"]);
    await expect(review.getByRole("button", { name: "Confirm retirement", exact: true })).toBeInViewport({ ratio: 1 });
    await review.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(review).toHaveCount(0);
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) for (const theme of ["light", "dark"] as const) {
  test(`phase names and codes align at ${viewport.width} ${theme}`, async ({ page }, info) => {
    test.setTimeout(75_000);
    await page.setViewportSize(viewport);
    const { projectId, snapshot, changeSetId } = await practiceProject(page, theme);
    const longName = "Manufacturing qualification, commissioning and acceptance across the synthetic integration and test facilities";
    const implementation = snapshot.phases.find(phase => phase.isCurrent && phase.values.name === "Implementation")!;
    const verification = snapshot.phases.find(phase => phase.isCurrent && phase.values.name === "Verification")!;
    for (const [phase, patch] of [
      [implementation, { phaseCode: "MFG-QUAL", name: longName }],
      [verification, { phaseCode: null }],
    ] as const) {
      await otherSave(page, projectId, {
        action: "phase.revise", requestId: crypto.randomUUID(), changeSetId, phaseId: phase.id, baseRevisionId: phase.revisionId, patch,
      });
    }
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await phasesButton(page).click();
    const list = phaseList(page);
    await expect(list.getByRole("button", { name: `Edit ${longName}`, exact: true })).toBeEnabled();
    const code = list.getByText("MFG-QUAL", { exact: true });
    await expect(code).toBeInViewport({ ratio: 1 });
    await expect(code).toHaveCSS("border-left-style", "solid");

    const longRow = list.getByRole("row").filter({ hasText: longName });
    const revision = longRow.getByText("Phase revision 2", { exact: true });
    await expect(revision).toBeHidden();
    const design = list.getByText("Design", { exact: true });
    const verificationName = list.getByText("Verification", { exact: true });
    const name = list.getByText(longName, { exact: true });
    const left = (element: Locator) => element.evaluate(node => node.getBoundingClientRect().left);
    expect(await left(list.getByText("P1", { exact: true }))).toBe(await left(code));
    expect(await left(design)).toBe(await left(name));
    expect(await left(verificationName)).toBe(await left(name));
    expect(await longRow.locator("summary").evaluate(node => node.getBoundingClientRect().top))
      .toBeGreaterThan((await name.boundingBox())!.y);
    await expect(longRow.getByRole("button", { name: `Edit ${longName}`, exact: true })).toBeInViewport({ ratio: 1 });
    await longRow.getByText("Technical details", { exact: true }).press("Enter");
    await expect(revision).toBeVisible();
    await longRow.getByText("Technical details", { exact: true }).press("Enter");
    await page.screenshot({ path: info.outputPath("project-phases.png") });
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`phase milestones and removal at ${viewport.width} × ${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { projectId, changeSetId } = await practiceProject(page);
    const createPhase = (name: string, parentPhaseId: string | null) => otherSave(page, projectId, {
      action: "phase.create", requestId: crypto.randomUUID(), changeSetId,
      values: { name, parentPhaseId, phaseCode: null, sortOrder: 20, startDate: "2026-11-02", finishDate: "2026-11-06",
        workingDurationMinutes: null, calendarName: null, notes: null, endsWithMilestone: false, milestoneLabel: null },
    });
    await createPhase("M1 - Assembly", null);
    const parent = (await editingSnapshot(page, projectId)).phases.find(phase => phase.values.name === "M1 - Assembly")!;
    await createPhase("M1 - Fit out", parent.id);
    // Load the revisions created through the other session before opening the editor.
    await page.reload();
    await enterEditMode(page);
    await chooseChangeSet(page, changeSetId);
    const list = phaseList(page);
    const editor = paneEditor(page, "Edit phase");
    await phasesButton(page).click();
    await list.getByRole("button", { name: "Edit Implementation", exact: true }).click();
    await expect(editor.getByRole("button", { name: "Remove phase", exact: true })).toBeDisabled();
    await expect(editor.getByRole("alert").filter({ hasText: /move or remove the (estimate hours allocated|resource requirements assigned) to this phase/i })).toBeVisible();
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();

    const editParent = list.getByRole("button", { name: "Edit M1 - Assembly", exact: true });
    await editParent.click();
    await editor.getByRole("checkbox", { name: "Ends with milestone", exact: true }).check();
    const label = editor.getByRole("textbox", { name: "Milestone label", exact: true });
    await expect(label).toHaveAttribute("placeholder", "Assembly");
    await label.fill("1234567890123");
    const save = editor.getByRole("button", { name: "Save phase", exact: true });
    await expect(save).toBeDisabled();
    await expect(editor.getByText("Use 12 characters or fewer for the milestone label.")).toBeVisible();
    await label.fill(" MHO ");
    await save.click();
    await expectPhaseListAfterSave(page);
    const saved = (await editingSnapshot(page, projectId)).phases.find(phase => phase.id === parent.id)!;
    expect(saved.values).toMatchObject({ endsWithMilestone: true, milestoneLabel: "MHO", finishDate: "2026-11-06" });
    const headers = await actorHeaders(page);
    const captureBaseline = async (name: string) => {
      const response = await page.request.post(`/api/projects/${projectId}/baselines`, { headers,
        data: { name, observedSequence: (await editingSnapshot(page, projectId)).sequence } });
      expect(response.ok(), await response.text()).toBe(true);
    };
    await captureBaseline("Before phase removal");

    await editParent.click();
    await editor.getByRole("button", { name: "Remove phase", exact: true }).click();
    const confirm = editor.getByRole("button", { name: "Confirm removal", exact: true });
    await expect(confirm).toBeDisabled();
    await expect(editor.getByText("Any sub-phases directly under it will move up one level.", { exact: false })).toBeVisible();
    await editor.getByRole("checkbox", { name: "I understand that this phase removal cannot be undone." }).check();
    await confirm.click();
    await expectPhaseListAfterSave(page);
    await expect(editParent).toHaveCount(0);
    await expect(list.getByRole("button", { name: "Add phase", exact: true })).toBeFocused();
    const phases = (await editingSnapshot(page, projectId)).phases;
    expect(phases.find(phase => phase.values.name === "M1 - Fit out")?.values.parentPhaseId).toBeNull();

    await captureBaseline("After phase removal");
    await primaryTab(page, "Baselines").click();
    await page.locator("details.baseline-library > summary").click();
    for (const [baseline, phase] of [["Before phase removal", "M1 - Assembly"], ["After phase removal", "M1 - Assembly (Removed)"]]) {
      await page.getByRole("button", { name: `Inspect ${baseline}`, exact: true }).click();
      const details = detailsPane(page).getByRole("region", { name: baseline, exact: true });
      await details.locator(".baseline-membership summary").click();
      await expect(details.getByRole("cell", { name: phase, exact: true })).toBeVisible();
      await details.getByRole("button", { name: "Close", exact: true }).click();
    }
  });
}
