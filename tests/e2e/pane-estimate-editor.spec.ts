import { enterEditMode, expectMode, setTheme } from "./app-bar";
import { expect, test, type Locator, type Page, type Route } from "./attributed-test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { EditingCommand } from "../../src/contracts/editing";
import { chooseChangeSet, paneEditor } from "./change-set";
import { detailsPane } from "./details-pane";
import { expectFixedPaneFooter } from "./pane-footer-check";
import { createPracticeProject, DETAILS_PANE_LAYOUT_KEY, editingSnapshot, paneSplitter as splitter, paneWidth, primaryTab, savedNotice, storedPaneLayout } from "./browser-helpers";

/**
 * D-137 slice 9 (ADR-075 §3.6–3.10, §4; D1; ADR-073 D-133/D-134; ADR-074 D-135): the estimate editor as a
 * details-pane activity. The D-134 720 px column and the D-135 footer are unchanged; only the host changed.
 * Each test writes only to its own fresh practice project.
 */


/** A fresh hidden tour practice project (writable, isolated per test) in Edit with EDITING-SETUP as the working Change Set. */
async function practiceProject(page: Page, theme?: "light" | "dark") {
  await page.goto("/");
  await page.evaluate(key => localStorage.removeItem(key), DETAILS_PANE_LAYOUT_KEY);
  const projectId = await createPracticeProject(page);
  if (theme) await setTheme(page, theme);
  const snapshot = await editingSnapshot(page, projectId);
  const editingSetup = snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id;
  await enterEditMode(page);
  await chooseChangeSet(page, editingSetup);
  return { projectId, snapshot, editingSetup };
}
async function openEstimate(page: Page, title: string) {
  await page.getByRole("treegrid").getByRole("button", { name: title, exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: title, exact: true })).toBeVisible();
  await detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true }).click();
  const editor = paneEditor(page, "Edit estimate");
  await expect(editor).toBeVisible();
  return editor;
}
/**
 * The D-134 720 px column: the header's content width (exactly 720 px when the pane is at least 760 px wide), and the
 * form's box relative to the pane (at most 720 px; a scrolling body gives its scrollbar's width from the column).
 */
function column(editor: Locator) {
  return editor.evaluate(node => {
    const pane = node.closest(".details-pane")!, box = pane.getBoundingClientRect(), form = node.querySelector("form")!.getBoundingClientRect();
    const header = node.querySelector<HTMLElement>(".pane-editor__header")!, style = getComputedStyle(header);
    return { full: pane.hasAttribute("data-full"), width: form.width, left: form.left - box.left, right: box.right - form.right,
      headerWidth: header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
  });
}
/** Bounding boxes of the editor's header, body and footer and of the window. */
function bands(editor: Locator) {
  return editor.evaluate(node => {
    const rect = (selector: string) => { const value = node.querySelector(selector)!.getBoundingClientRect(); return { top: value.top, bottom: value.bottom, height: value.height }; };
    const body = node.querySelector<HTMLElement>(".pane-editor__body")!;
    return { header: rect(".pane-editor__header"), body: rect(".pane-editor__body"), footer: rect(".pane-editor__footer"), viewport: innerHeight,
      scrolls: body.scrollHeight > body.clientHeight, page: document.documentElement.scrollHeight };
  });
}
async function boxWithin(inner: Locator, outer: { top: number; bottom: number }) {
  const box = (await inner.boundingBox())!;
  return box.y >= outer.top - 0.5 && box.y + box.height <= outer.bottom + 0.5;
}
async function capture(page: Page, name: string) {
  if (!process.env.BROWSER_EVIDENCE_DIR) return;
  await mkdir(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(process.env.BROWSER_EVIDENCE_DIR, `pane-estimate-${name}.png`) });
}

for (const variant of [{ name: "1920 light", width: 1920, height: 1080, theme: "light" as const }, { name: "1280 dark", width: 1280, height: 720, theme: "dark" as const }]) {
  test(`estimate editor in the pane at ${variant.name}: 720 px column, fixed footer, preview and Calculation after save`, async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width: variant.width, height: variant.height });
    const { projectId, snapshot } = await practiceProject(page, variant.theme);
    const control = snapshot.items.find(item => item.values.title === "Control logic")!;
    const editor = await openEstimate(page, "Control logic");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Entering the editor focuses its first field (ADR-075 §5.1).
    await expect(editor.getByLabel("Calculator version", { exact: true })).toBeFocused();

    // D-134 / D1: docked at 720 + 40 px when it fits beside the grid minimum; otherwise the full-width view.
    if (variant.width === 1920) {
      await expect.poll(() => paneWidth(page)).toBe(760);
      await expect(splitter(page)).toBeVisible();
      await expect(page.getByRole("treegrid")).toBeVisible();
    } else {
      await expect(detailsPane(page)).toHaveAttribute("data-full");
      await expect(detailsPane(page).getByRole("button", { name: "Back to grid", exact: true })).toBeVisible();
      await expect(splitter(page)).toHaveCount(0);
      await expect(page.getByRole("treegrid")).toBeHidden();
    }
    const box = await column(editor);
    expect(box.full).toBe(variant.width === 1280);
    expect(box.headerWidth).toBe(720);
    expect(box.width).toBeLessThanOrEqual(720);
    expect(box.width).toBeGreaterThan(700);
    if (box.full) expect(Math.abs(box.left - box.right)).toBeLessThan(20);
    // D-134 control widths are unchanged.
    expect((await editor.getByLabel("Direct expected effort · h", { exact: true }).boundingBox())!.width).toBeLessThan(180);
    expect((await editor.getByLabel("Commercial buffer · %", { exact: true }).boundingBox())!.width).toBeLessThan(150);

    // D-135 footer: Validate calculation → Cancel → Save estimate, once each, 9 px apart; Save is the form's submit
    // button; the explanation describes the disabled Save.
    const footer = editor.locator(".pane-editor__footer");
    await expect(footer.getByRole("button")).toHaveText(["Validate calculation", "Cancel", "Save estimate"]);
    const buttons = await footer.getByRole("button").all();
    for (let index = 1; index < buttons.length; index++) {
      const before = (await buttons[index - 1]!.boundingBox())!, after = (await buttons[index]!.boundingBox())!;
      expect(Math.round(after.x - (before.x + before.width))).toBe(9);
    }
    const save = footer.getByRole("button", { name: "Save estimate", exact: true });
    const preview = footer.getByRole("button", { name: "Validate calculation", exact: true });
    await expect(save).toHaveAttribute("type", "submit");
    await expect(save).toHaveAttribute("form", (await editor.locator("form").getAttribute("id"))!);
    await expect(save).toBeDisabled();
    await expect(save).toHaveAccessibleDescription("No changes to save.");
    await expect(preview).toHaveAccessibleDescription("No changes to save.");

    // The footer stays fixed while the body scrolls: add allocation rows until the body overflows, check, remove them.
    let added = 0;
    for (; added < 8 && !(await editor.locator(".pane-editor__body").evaluate(node => node.scrollHeight > node.clientHeight + 40)); added++) {
      await editor.getByRole("button", { name: "Add allocation", exact: true }).click();
    }
    await expectFixedPaneFooter(detailsPane(page));
    for (; added > 0; added--) await editor.getByRole("button", { name: `Remove allocation ${added + 1}`, exact: true }).click();
    await expect(editor.getByLabel("Allocation 2 hours", { exact: true })).toHaveCount(0);

    // Preview before save, with the stale-preview guard and the announcement (D-134).
    const effort = editor.getByLabel("Direct expected effort · h", { exact: true });
    await effort.fill("48");
    await expect(save).toHaveAccessibleDescription("Click Validate calculation (Shift+Enter) before saving.");
    await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("48");
    await preview.click();
    const results = editor.getByRole("region", { name: "Calculation preview" });
    await expect(results).toContainText("Allocation validation passed.");
    await expect(results).toBeInViewport();
    await expect(editor.getByRole("group", { name: "Proposed effort totals" }).locator("strong")).toHaveText(["48", "0", "4.8", "52.8"]);
    await expect(footer.getByRole("status")).toHaveText("Preview ready. Expected 48 h, quoted 52.8 h. Allocation validation passed.");
    await expect(save).toBeEnabled();
    await expect(save).toHaveAccessibleDescription("Preview current: expected 48 h · quoted 52.8 h.");
    await capture(page, `${variant.width}-preview`);
    await effort.fill("49");
    await expect(save).toBeDisabled();
    await expect(save).toHaveAccessibleDescription("Inputs changed. Click Validate calculation (Shift+Enter) before saving.");
    await expect(results.getByRole("heading")).toHaveText("Previous preview (update needed)");
    await effort.fill("48");
    await preview.click();
    await expect(results.getByRole("heading")).toHaveText("Proposed calculation");
    await expect(save).toBeEnabled();

    // After save: the work package's Calculation tab with focus on it, Edit kept, "Saved." (ADR-075 §4.10).
    await save.click();
    await expect(editor).toHaveCount(0);
    await expect(savedNotice(page)).toBeVisible();
    await expectMode(page, "Editing");
    const calculation = detailsPane(page).getByRole("tab", { name: "Calculation", exact: true });
    await expect(calculation).toHaveAttribute("aria-selected", "true");
    await expect(calculation).toBeFocused();
    await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
    // The viewing activity fits beside the grid again, so the full-width view ends.
    await expect(detailsPane(page)).not.toHaveAttribute("data-full");
    await expect(page.getByRole("treegrid")).toBeVisible();
    const after = (await editingSnapshot(page, projectId)).items.find(item => item.id === control.id)!;
    expect(after.estimate!.expectedEffortHours).toBe("48.000000");
    expect(after.estimate!.revisionNumber).toBe(control.estimate!.revisionNumber + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}

test("the estimate activity widens once, keeps its own saved width, never goes below 760 px and is clamped without a write", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 900 });
  await practiceProject(page);
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await expect.poll(() => paneWidth(page)).toBe(560);
  let editor = await openEstimate(page, "Control logic");
  await expect.poll(() => paneWidth(page)).toBe(760);
  await expect(splitter(page)).toHaveAttribute("aria-valuemin", "760");
  await expect(splitter(page)).toHaveAttribute("aria-valuemax", String(1600 - 568));
  // Opening and auto-widening write nothing.
  expect((await storedPaneLayout(page)).estimateWidth).toBeUndefined();
  await splitter(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => paneWidth(page)).toBe(760);
  await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(() => paneWidth(page)).toBe(824);
  expect(await storedPaneLayout(page)).toMatchObject({ estimateWidth: 824 });
  expect((await storedPaneLayout(page)).viewWidth).toBeUndefined();
  // A narrower window clamps the applied width (and at 1280 opens the full-width view) without writing. The editor
  // instance survives every transition, so the draft is kept (slice 8 review rule a).
  const effort = editor.getByLabel("Direct expected effort · h", { exact: true });
  await effort.fill("41");
  await page.setViewportSize({ width: 1360, height: 900 });
  await expect.poll(() => paneWidth(page)).toBe(1360 - 568);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(detailsPane(page)).toHaveAttribute("data-full");
  await expect(effort).toHaveValue("41");
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(() => paneWidth(page)).toBe(824);
  await expect(effort).toHaveValue("41");
  expect(await storedPaneLayout(page)).toMatchObject({ estimateWidth: 824 });
  // Enter restores the saved width without a write; Home goes to the 760 px minimum and saves it.
  await splitter(page).focus();
  await page.keyboard.press("Home");
  await expect.poll(() => paneWidth(page)).toBe(760);
  expect(await storedPaneLayout(page)).toMatchObject({ estimateWidth: 760 });
  await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(() => paneWidth(page)).toBe(824);
  const before = await page.evaluate(key => localStorage.getItem(key), DETAILS_PANE_LAYOUT_KEY);
  await splitter(page).dblclick();
  await page.keyboard.press("Enter");
  await expect.poll(() => paneWidth(page)).toBe(824);
  expect(await page.evaluate(key => localStorage.getItem(key), DETAILS_PANE_LAYOUT_KEY)).toBe(before);
  // Leaving restores the viewing width; the next estimate session uses the saved estimate width.
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await editor.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect.poll(() => paneWidth(page)).toBe(560);
  await expect(detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true })).toBeFocused();
  editor = await openEstimate(page, "Control logic");
  await expect.poll(() => paneWidth(page)).toBe(824);
});

test("an estimate started after Back to grid keeps its draft through the full-width transitions", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await practiceProject(page);
  // Back to grid leaves the full-width view and restores the prior pane state: the viewing activity fits beside the
  // grid at 1280, so the item details stay docked (slice 8 review rule e).
  let editor = await openEstimate(page, "Control logic");
  await detailsPane(page).getByRole("button", { name: "Back to grid", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("treegrid")).toBeVisible();
  await expect(detailsPane(page)).not.toHaveAttribute("data-full");
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  // Starting the editor again from the docked pane marks the pane presented (rule a): it opens in the full-width view,
  // and widening and narrowing the window keep the editor and its draft.
  await detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true }).click();
  editor = paneEditor(page, "Edit estimate");
  await expect(editor).toBeVisible();
  await expect(detailsPane(page)).toHaveAttribute("data-full");
  const effort = editor.getByLabel("Direct expected effort · h", { exact: true });
  await effort.fill("42");
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(() => paneWidth(page)).toBe(760);
  await expect(effort).toHaveValue("42");
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(detailsPane(page)).toHaveAttribute("data-full");
  await expect(editor).toBeVisible();
  await expect(effort).toHaveValue("42");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await editor.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(editor).toHaveCount(0);
});

test("in the full-width view, Back to grid and Escape ask before discarding and outside paths use the guard dialog", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const { snapshot } = await practiceProject(page, "dark");
  const control = snapshot.items.find(item => item.values.title === "Control logic")!;
  const editor = await openEstimate(page, "Control logic");
  const back = detailsPane(page).getByRole("button", { name: "Back to grid", exact: true });
  await capture(page, "1280-full-width");
  // A clean editor leaves at once: Back to grid shows the grid with focus on the row; the prior viewing pane fits
  // beside it again.
  await back.click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("treegrid")).toBeVisible();
  await expect(page.locator(`#scope-row-${control.id}`)).toBeFocused();
  await expect(detailsPane(page)).not.toHaveAttribute("data-full");

  // A draft asks inline (Cancel, Back to grid, Escape); Keep editing keeps it.
  const reopened = await openEstimate(page, "Control logic");
  const effort = reopened.getByLabel("Direct expected effort · h", { exact: true });
  await effort.fill("47");
  await back.click();
  const confirm = reopened.getByRole("alert").filter({ hasText: "Discard unsaved changes?" });
  await expect(confirm).toBeVisible();
  await expect(reopened.locator(".pane-editor__footer")).toHaveAttribute("inert", "");
  await expect(confirm.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(effort).toHaveValue("47");
  // Focus returns asynchronously after the confirm or guard closes, so poll instead of a one-shot read (#170).
  await expect.poll(() => reopened.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await effort.focus();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Keep editing", exact: true }).click();
  // An outside path (the Plan tab) uses the small modal guard; Keep editing returns to the editor.
  await primaryTab(page, "Plan").click();
  const guard = page.getByRole("dialog", { name: "Discard unsaved changes?", exact: true });
  await expect(guard).toBeVisible();
  await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(guard).toHaveCount(0);
  await expect(effort).toHaveValue("47");
  // Focus returns asynchronously after the confirm or guard closes, so poll instead of a one-shot read (#170).
  await expect.poll(() => reopened.evaluate(node => node.contains(document.activeElement))).toBe(true);
  // Back to grid → Discard changes leaves the full-width view without saving.
  await back.click();
  await confirm.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(reopened).toHaveCount(0);
  await expect(page.getByRole("treegrid")).toBeVisible();
  expect((await editingSnapshot(page, snapshot.project.id)).sequence).toBe(snapshot.sequence);
});

test("a conflict with an override and allocations at 1280×720 keeps Reload and Reapply beside it and the footer visible", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const { projectId, snapshot } = await practiceProject(page, "light");
  const target = snapshot.items.find(item => item.values.title === "Interface integration")!;
  // One synthetic 409 for the first save: another writer changed Novelty meanwhile (the current snapshot in the
  // response). Reapply reads the real snapshot again; the second save is real.
  let conflicts = 0;
  await page.route(`**/api/projects/${projectId}/editing`, async (route: Route) => {
    const command = route.request().method() === "POST" ? route.request().postDataJSON() as EditingCommand : null;
    if (command?.action !== "estimate.revise" || conflicts > 0) return route.continue();
    conflicts++;
    const current = structuredClone(await editingSnapshot(page, projectId));
    const changed = current.items.find(item => item.id === target.id)!;
    changed.estimate!.values.inputsJson = { ...changed.estimate!.values.inputsJson, novelty: "1" };
    changed.estimate!.revisionNumber++;
    changed.estimate!.revisionId = crypto.randomUUID();
    current.sequence++;
    return route.fulfill({ status: 409, json: { error: { code: "STALE_REVISION", message: "Another save changed this estimate", retryable: false, details: { currentSnapshot: current } } } });
  });
  const editor = await openEstimate(page, "Interface integration");
  await editor.getByLabel("Use approved effort override", { exact: true }).check();
  await editor.getByLabel("Override effort · h", { exact: true }).fill("30");
  await editor.getByLabel("Override reason", { exact: true }).fill("Synthetic pane review");
  await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("30");
  const footer = editor.locator(".pane-editor__footer");
  await footer.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(editor.getByRole("region", { name: "Calculation preview" })).toContainText("Allocation validation passed.");
  await footer.getByRole("button", { name: "Save estimate", exact: true }).click();
  const conflict = editor.getByRole("alert", { name: "Edit conflict" });
  await expect(conflict).toBeVisible();
  await expect(conflict).toContainText("Originally loaded");
  await expect(conflict).toContainText("Your proposal");
  await expect(conflict).toContainText("Current saved value");
  await expect(conflict.getByRole("button", { name: "Reload current", exact: true })).toBeVisible();
  await expect(conflict.getByRole("button", { name: "Reapply proposed changes", exact: true })).toBeVisible();
  await expect(footer.getByRole("button")).toHaveText(["Validate calculation", "Cancel", "Save estimate"]);
  await expect(footer).toContainText("Resolve the conflict above before continuing.");
  await expect(footer.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
  await expect(footer.getByRole("button", { name: "Validate calculation", exact: true })).toBeDisabled();
  await expectFixedPaneFooter(detailsPane(page));
  for (const button of await footer.getByRole("button").all()) await expect(button).toBeInViewport({ ratio: 1 });
  await conflict.scrollIntoViewIfNeeded();
  await capture(page, "1280-conflict");
  await conflict.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
  await expect(conflict).toHaveCount(0);
  await expect(editor.getByLabel("Override effort · h", { exact: true })).toHaveValue("30");
  await expect(editor.getByLabel("Override reason", { exact: true })).toHaveValue("Synthetic pane review");
  await expect(editor.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("30");
  await expect(footer.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
  await footer.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await footer.getByRole("button", { name: "Save estimate", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(savedNotice(page)).toBeVisible();
  await expect(detailsPane(page).getByRole("tab", { name: "Calculation", exact: true })).toHaveAttribute("aria-selected", "true");
  const saved = (await editingSnapshot(page, projectId)).items.find(item => item.id === target.id)!;
  expect(saved.estimate!.expectedEffortHours).toBe("30.000000");
  expect(conflicts).toBe(1);
});

test("a lost estimate save offers Retry save with the same request and actor; a profile change leaves a read-only draft", async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId } = await practiceProject(page);
  const sent: Array<{ requestId: string; actor: string | undefined }> = [];
  let lose = true;
  await page.route(`**/api/projects/${projectId}/editing`, async (route: Route) => {
    const command = route.request().method() === "POST" ? route.request().postDataJSON() as EditingCommand & { requestId?: string } : null;
    if (command?.action !== "estimate.revise") return route.continue();
    sent.push({ requestId: command.requestId!, actor: route.request().headers()["x-scopesigma-actor-key"] });
    if (lose) { lose = false; const response = await route.fetch(); expect(response.ok()).toBe(true); return route.abort("failed"); }
    return route.continue();
  });
  const editor = await openEstimate(page, "Control logic");
  await editor.getByLabel("Direct expected effort · h", { exact: true }).fill("44");
  await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("44");
  const footer = editor.locator(".pane-editor__footer");
  await footer.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(footer.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
  await footer.getByRole("button", { name: "Save estimate", exact: true }).click();
  await expect.poll(() => sent.length).toBe(1);
  // Cancel after a lost response is not a plain discard (ADR-075 §4.8).
  await footer.getByRole("button", { name: "Cancel", exact: true }).click();
  const unknown = editor.getByRole("alert").filter({ hasText: "Save result unknown" });
  await expect(unknown).toBeVisible();
  for (const name of ["Reload and check", "Leave without checking", "Keep editing", "Retry save"]) await expect(unknown.getByRole("button", { name, exact: true })).toBeVisible();
  await unknown.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(savedNotice(page)).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1]!.requestId).toBe(sent[0]!.requestId);
  expect(sent[1]!.actor).toBe(sent[0]!.actor);
  await expect(detailsPane(page).getByRole("tab", { name: "Calculation", exact: true })).toHaveAttribute("aria-selected", "true");

  // A profile change from another tab ends Edit; the draft stays visible read-only with Copy and Discard only.
  const again = await openEstimate(page, "Control logic");
  await again.getByLabel("Direct expected effort · h", { exact: true }).fill("45");
  const other = await context.newPage();
  await other.goto("/");
  await other.evaluate(() => localStorage.setItem("scopesigma:local-actor", JSON.stringify({ actorKey: crypto.randomUUID(), displayName: "Another estimator", email: "", initials: "" })));
  const ended = again.getByRole("alert").filter({ hasText: "Edit has ended" });
  await expect(ended).toBeVisible();
  await expect(again.getByLabel("Direct expected effort · h", { exact: true })).toHaveValue("45");
  await expect(again.getByLabel("Direct expected effort · h", { exact: true })).toBeDisabled();
  await expect(again.locator(".pane-editor__footer").getByRole("button")).toHaveCount(0);
  await expect(ended.getByRole("button", { name: "Copy entered values", exact: true })).toBeVisible();
  await ended.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(again).toHaveCount(0);
  await expectMode(page, "Viewing");
  expect(sent).toHaveLength(2);
  await other.close();
});

test("between 700 and 800 px the narrow layout follows the pane width and the footer explanation stays visible", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await practiceProject(page);
  const editor = await openEstimate(page, "Control logic");
  const note = editor.locator(".pane-editor__footer .editing-footer-note");
  const target = editor.getByLabel("Allocation 1 target", { exact: true }), hours = editor.getByLabel("Allocation 1 hours", { exact: true });
  const mode = editor.getByLabel("Commercial mode", { exact: true }), buffer = editor.getByLabel("Commercial buffer · %", { exact: true });
  for (const width of [700, 739, 740, 780, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(detailsPane(page)).toHaveAttribute("data-full");
    // The disabled-Save explanation is visible at every width (the modal's ≤800 px rule hides dialog notes only).
    await expect(note).toBeVisible();
    await expect(note).toHaveText("No changes to save.");
    const narrow = width < 740;
    await expect(editor.locator(".editing-allocation-headings")).toBeVisible({ visible: !narrow });
    const boxOf = async (control: Locator) => (await control.boundingBox())!;
    const targetBox = await boxOf(target), hoursBox = await boxOf(hours), modeBox = await boxOf(mode), bufferBox = await boxOf(buffer);
    // Narrow: two-column allocation rows (Hours under Target) and a one-column form; otherwise the D-134 layout.
    if (narrow) {
      expect(hoursBox.y).toBeGreaterThan(targetBox.y + targetBox.height);
      expect(bufferBox.y).toBeGreaterThan(modeBox.y + modeBox.height);
    } else {
      expect(Math.abs(hoursBox.y - targetBox.y)).toBeLessThan(2);
      expect(Math.abs(bufferBox.y - modeBox.y)).toBeLessThan(2);
      // The full-width view keeps 20 px padding: 720 px of column from a 760 px window, the window minus 40 px below.
      expect((await column(editor)).headerWidth).toBe(Math.min(720, width - 40));
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test("at 640×360 the header and footer stay fixed around a scrolling body and focus and preview totals are not obscured", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await practiceProject(page);
  const editor = await openEstimate(page, "Control logic");
  await editor.getByRole("button", { name: "Add allocation", exact: true }).click();
  await page.setViewportSize({ width: 640, height: 360 });
  await expect(editor).toBeVisible();
  const before = await bands(editor);
  // D-135 / ADR-075 §3.10: non-scrolling header and footer, one scrolling body with usable room, all inside the window.
  expect(before.scrolls).toBe(true);
  // With the compact shell (ADR-075 amendment 2026-11-06) the body has room for a labelled field and the totals.
  expect(before.body.height).toBeGreaterThanOrEqual(110);
  expect(before.footer.bottom).toBeLessThanOrEqual(360);
  expect(before.page).toBeLessThanOrEqual(360);
  await expect(editor.getByRole("heading", { name: "Edit estimate", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(editor.locator(".pane-editor__footer .editing-footer-note")).toBeVisible();
  for (const button of await editor.locator(".pane-editor__footer").getByRole("button").all()) await expect(button).toBeInViewport({ ratio: 1 });
  await editor.locator(".pane-editor__body").evaluate(node => { node.scrollTop = node.scrollHeight; });
  const after = await bands(editor);
  expect(after.header.top).toBe(before.header.top);
  expect(after.footer.top).toBe(before.footer.top);
  // WCAG 2.4.11: the focused last allocation field is fully visible between the header and the footer.
  await editor.locator(".pane-editor__body").evaluate(node => { node.scrollTop = 0; });
  // A label and its field are visible together.
  const effort = editor.getByLabel("Direct expected effort · h", { exact: true });
  await effort.focus();
  const effortLabel = editor.locator("label").filter({ hasText: /^Direct expected effort · h\*$/ });
  await expect.poll(async () => await boxWithin(effort, before.body) && await boxWithin(effortLabel, before.body)).toBe(true);
  const last = editor.getByLabel("Allocation 2 hours", { exact: true });
  await last.focus();
  await expect(last).toBeFocused();
  await expect.poll(() => boxWithin(last, after.body)).toBe(true);
  expect((await last.boundingBox())!.y + (await last.boundingBox())!.height).toBeLessThanOrEqual(after.footer.top);
  // After Preview the whole totals strip is scrolled into the visible body.
  await editor.locator(".pane-editor__footer").getByRole("button", { name: "Validate calculation", exact: true }).click();
  const totals = editor.getByRole("group", { name: "Proposed effort totals" });
  await expect(totals).toBeVisible();
  await expect.poll(() => boxWithin(totals, after.body)).toBe(true);
  await capture(page, "640x360");
});

test("Enter in a field submits a previewed estimate once; native required validation on Preview sends nothing", { tag: "@smoke" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, snapshot } = await practiceProject(page);
  const control = snapshot.items.find(item => item.values.title === "Control logic")!;
  const commands: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith(`/api/projects/${projectId}/editing`)) commands.push((request.postDataJSON() as EditingCommand).action);
  });
  let editor = await openEstimate(page, "Control logic");
  const effort = editor.getByLabel("Direct expected effort · h", { exact: true });
  await effort.fill("46");
  await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("46");
  await editor.locator(".pane-editor__footer").getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(editor.locator(".pane-editor__footer").getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
  // The editor host consumes Enter and clicks the form-linked Save button exactly once.
  await effort.focus();
  await page.keyboard.press("Enter");
  await expect(editor).toHaveCount(0);
  await expect(savedNotice(page)).toBeVisible();
  expect(commands.filter(action => action === "estimate.revise")).toHaveLength(1);
  const saved = (await editingSnapshot(page, projectId)).items.find(item => item.id === control.id)!;
  expect(saved.estimate!.revisionNumber).toBe(control.estimate!.revisionNumber + 1);
  expect(saved.estimate!.expectedEffortHours).toBe("46.000000");

  // A required text field left empty: Preview runs native validation, focuses the field and sends no request.
  editor = await openEstimate(page, "Interface integration");
  await editor.getByLabel("Use approved effort override", { exact: true }).check();
  await editor.getByLabel("Override effort · h", { exact: true }).fill("30");
  await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("30");
  const before = commands.length;
  await editor.locator(".pane-editor__footer").getByRole("button", { name: "Validate calculation", exact: true }).click();
  const reason = editor.getByLabel("Override reason", { exact: true });
  await expect(reason).toBeFocused();
  expect(await reason.evaluate(node => (node as HTMLInputElement).validity.valueMissing)).toBe(true);
  expect(commands.length).toBe(before);
  await expect(editor.getByRole("region", { name: "Calculation preview" })).toHaveCount(0);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await editor.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(editor).toHaveCount(0);
});
