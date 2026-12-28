import { chooseChangeSet, expectWorkingChangeSet, changeSetButton, changeSetChooser, expectPhaseListAfterSave, paneEditor, phaseList, retirementReview } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { actorStatus, editingBar, ensureEditMode, enterEditMode, enterViewMode, expectMode, openYourName } from "./app-bar";
import { expect, test, type Locator, type Page, type TestInfo } from "./base-test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EditingCommand, EditingPhaseValues, EditingSnapshot } from "../../src/contracts/editing";
import { selectHiddenProject, selectProject as switchProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { editingSnapshot as snapshot, expectSavedEditor as saved, postPracticeProject } from "./browser-helpers";
import { textBelowIn } from "./text-size";

async function selectProject(page: Page, code: string, title = "Control logic") {
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  const project = projects.find((row: { code: string }) => row.code === code);
  expect(project, `Project ${code} exists`).toBeDefined();
  await (project.hidden ? selectHiddenProject : switchProject)(page, project.id);
  await expect(page.getByRole("button", { name: title, exact: true })).toBeVisible();
  return project.id as string;
}
async function writableProjectCode(page: Page, seededCode: string, { repeatEachIndex, retry }: TestInfo): Promise<string> {
  if (repeatEachIndex === 0 && retry === 0) return seededCode;
  // Repeats and retries must start from the original fixture state after real writes.
  const { code } = await postPracticeProject(page, {
    "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53",
    "X-ScopeSigma-Actor-Name": encodeURIComponent("Browser workflow author"),
  });
  return code;
}
async function enterEdit(page: Page, changeSet?: string) {
  const status = await actorStatus(page);
  const needsName = await status.textContent() === "Name required to edit";
  await page.keyboard.press("Escape");
  if (needsName) {
    await openYourName(page);
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await profile.getByLabel("Your name", { exact: true }).fill("Editing scenario author");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
  }
  await ensureEditMode(page);
  if (changeSet) await chooseChangeSet(page, changeSet);
}
async function editItem(page: Page, title: string, action = "Edit item") {
  await page.getByRole("button", { name: title, exact: true }).click();
  await detailsPane(page).getByRole("button", { name: action, exact: true }).click();
}
async function keyboardActivate(button: Locator) {
  await button.focus();
  await button.press("Enter");
}
async function keyboardReplace(input: Locator, value: string) {
  await input.press("ControlOrMeta+A");
  await input.pressSequentially(value);
}
async function assertFieldError(input: Locator, message: string, help?: string) {
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toBeFocused();
  const descriptions = await input.evaluate(element => (element.getAttribute("aria-describedby") ?? "").split(/\s+/)
    .filter(Boolean).map(id => document.getElementById(id)?.textContent));
  expect(descriptions.some(text => text?.includes(message))).toBe(true);
  if (help) expect(descriptions.some(text => text?.includes(help))).toBe(true);
}
async function assertHelp(input: Locator, help: string) {
  const descriptions = await input.evaluate(element => (element.getAttribute("aria-describedby") ?? "").split(/\s+/)
    .filter(Boolean).map(id => document.getElementById(id)?.textContent));
  expect(descriptions.some(text => text?.includes(help))).toBe(true);
}

/**
 * The estimate editor's D-134 column in the details pane (D-137 slice 9): its form's box relative to the pane, and
 * whether the pane is the D1 full-width view.
 */
async function estimateColumn(editor: Locator) {
  return editor.evaluate(node => {
    const pane = node.closest(".details-pane")!, box = pane.getBoundingClientRect(), form = node.querySelector("form")!.getBoundingClientRect();
    const actions = node.querySelector(".pane-editor__footer .editing-footer-actions")!.getBoundingClientRect();
    const header = node.querySelector<HTMLElement>(".pane-editor__header")!, style = getComputedStyle(header);
    return { paneWidth: Math.round(box.width), full: pane.hasAttribute("data-full"), width: form.width, left: form.left - box.left, right: box.right - form.right,
      headerWidth: header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      actionsRight: actions.right - box.left, formRight: form.right - box.left };
  });
}
async function capture(page: Page, name: string) {
  const directory = process.env.BROWSER_EVIDENCE_DIR;
  if (directory) { await mkdir(directory, { recursive: true }); await page.screenshot({ path: path.join(directory, `editing-${name}.png`) }); }
}

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`safe item, estimate, resource, phase and retirement editing at ${viewport.name}`, viewport.width === 1280 ? { tag: "@core" } : {}, async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      // Intentional API validation/conflict rejections also produce Chromium
      // resource messages. Keep every other warning/error in the existing check.
      const expectedRejection = message.type() === "error"
        && /Failed to load resource: the server responded with a status of (400|409|422)\b/.test(message.text())
        && /\/api\/projects\/[^/]+\/editing$/.test(message.location().url);
      if (["error", "warning"].includes(message.type()) && !expectedRejection) errors.push(message.text());
    });
    await page.setViewportSize(viewport);
    const projectCode = await writableProjectCode(page, `DEMO-EDIT-${viewport.name.toUpperCase()}`, testInfo);
    const id = await selectProject(page, projectCode);
    // A fresh browser cannot enter Edit until its profile is valid.
    await enterEditMode(page);
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await expect(profile).toContainText("Enter your name before editing.");
    await expectMode(page, "Viewing");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(profile.getByRole("alert")).toContainText("Enter your name.");
    await assertFieldError(profile.getByLabel("Your name", { exact: true }), "Enter your name.", "Your name is saved alongside your edits.");
    await profile.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);
    await enterEditMode(page);
    await profile.getByLabel("Your name", { exact: true }).fill(`  Browser author ${viewport.name}  `);
    await profile.getByLabel("Email (optional)").fill("invalid");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(profile.getByRole("alert")).toContainText("Enter a valid email address.");
    await assertFieldError(profile.getByLabel("Email (optional)"), "Enter a valid email address.");
    await expect(profile.getByLabel("Your name", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
    const alertId = (await profile.getByRole("alert").getAttribute("id"))!;
    expect((await profile.getByLabel("Your name", { exact: true }).getAttribute("aria-describedby"))?.split(/\s+/)).not.toContain(alertId);
    await profile.getByLabel("Initials (optional)").fill("B\u200bA");
    await profile.getByLabel("Email (optional)").fill("author@example.test");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await assertFieldError(profile.getByLabel("Initials (optional)"), "Use plain initials without control characters.");
    await expect(profile.getByLabel("Email (optional)")).not.toHaveAttribute("aria-invalid", "true");
    // Editing another field keeps the initials error; editing the initials clears it.
    await profile.getByLabel("Email (optional)").fill("author2@example.test");
    await expect(profile.getByLabel("Initials (optional)")).toHaveAttribute("aria-invalid", "true");
    await expect(profile.getByLabel("Email (optional)")).toBeFocused();
    await profile.getByLabel("Email (optional)").fill("author@example.test");
    await profile.getByLabel("Initials (optional)").fill("BA");
    await expect(profile.getByLabel("Initials (optional)")).not.toHaveAttribute("aria-invalid", "true");
    await expect(profile.getByRole("alert")).toHaveCount(0);
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(editingBar(page)).toContainText(`Editing as Browser author ${viewport.name}`);
    await expect(await actorStatus(page)).toContainText(`Editing as Browser author ${viewport.name}`);
    await page.keyboard.press("Escape");
    await enterViewMode(page);
    await page.reload();
    await expect(await actorStatus(page)).toContainText(`Browser author ${viewport.name}`);
    await page.keyboard.press("Escape");
    await switchProject(page, id);
    await expect(page.getByRole("button", { name: "Control logic", exact: true })).toBeVisible();
    const initial = await snapshot(page, id);
    const control = initial.items.find(item => item.values.title === "Control logic")!;
    const baselinesBefore = await (await page.request.get(`/api/projects/${id}/baselines`)).json();
    await expect(page.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);
    await enterEdit(page);
    await changeSetButton(page).click();
    await changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }).click();
    await page.getByLabel("Change Set code", { exact: true }).fill("BROWSER-EDIT");
    await page.getByLabel("Internal reason", { exact: true }).fill("Synthetic browser verification of M6 editing.");
    const changeCode = page.getByLabel("Change Set code", { exact: true });
    await changeCode.fill("   ");
    await keyboardActivate(page.getByRole("button", { name: "Create Change Set", exact: true }));
    await assertFieldError(changeCode, "Too small");
    await expect(page.getByLabel("Internal reason", { exact: true })).toHaveValue("Synthetic browser verification of M6 editing.");
    await keyboardReplace(changeCode, "BROWSER-EDIT");
    await expect(changeCode).not.toHaveAttribute("aria-invalid", "true");
    const changeSetCreated = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith(`/api/projects/${id}/editing`));
    await page.getByRole("button", { name: "Create Change Set", exact: true }).click();
    const creation = await changeSetCreated;
    expect(creation.ok()).toBe(true);
    const changeSet = (await creation.json()).entityId as string;
    expect(changeSet).toMatch(/^[0-9a-f-]{36}$/i);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(paneEditor(page, "New Change Set")).toBeHidden();
    await expectWorkingChangeSet(page, "BROWSER-EDIT");

    // Cancel protects the draft and never writes a revision.
    await editItem(page, "Control logic");
    await page.getByLabel("Title", { exact: true }).fill("Discard this draft");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByText("Discard unsaved changes?", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Discard this draft");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    expect((await snapshot(page, id)).items.find(item => item.id === control.id)).toEqual(control);

    await editItem(page, "Control logic");
    // Real API request validation: a nonempty browser value fails server trimming.
    const beforeInvalidTitle = await snapshot(page, id);
    const title = page.getByLabel("Title", { exact: true });
    await title.fill("   ");
    const titleFailure = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith(`/api/projects/${id}/editing`));
    await keyboardActivate(page.getByRole("button", { name: "Save item", exact: true }));
    expect((await titleFailure).status()).toBe(400);
    await assertFieldError(title, "Too small");
    await expect(page.getByLabel("Description", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Description", { exact: true })).toHaveValue(control.values.description!);
    expect((await snapshot(page, id)).sequence).toBe(beforeInvalidTitle.sequence);
    await capture(page, `${viewport.name}-title-error`);
    await keyboardReplace(title, "Control logic reviewed");
    await expect(title).not.toHaveAttribute("aria-invalid", "true");

    await capture(page, `${viewport.name}-item`);
    await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
    const renamed = (await snapshot(page, id)).items.find(item => item.id === control.id)!;
    await page.getByRole("button", { name: "Control logic reviewed", exact: true }).click();
    await page.getByRole("tab", { name: "History", exact: true }).click();
    await expect(detailsPane(page).getByText(`Browser author ${viewport.name}`, { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Close details", exact: true }).click();
    expect(renamed.estimate).toEqual(control.estimate);
    expect(renamed.values).toEqual({ ...control.values, title: "Control logic reviewed" });

    await enterEdit(page, changeSet); await editItem(page, "Control logic reviewed", "Edit estimate");
    // Invalid characters are refused before any request or stale preview can save.
    const directHours = page.getByLabel("Direct expected effort · h", { exact: true });
    await directHours.fill("-1");
    await expect(page.getByRole("button", { name: "Validate calculation", exact: true })).toBeDisabled();
    await assertFieldError(directHours, "Value not accepted", "Enter expected hours directly (0 is allowed; blank is not). The buffer option adds commercial buffer on top.");
    await expect(page.getByLabel("Commercial buffer · %", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
    expect((await snapshot(page, id)).items.find(item => item.id === control.id)!.estimate).toEqual(control.estimate);
    await capture(page, `${viewport.name}-model-input-error`);
    await keyboardReplace(directHours, "48");
    await expect(directHours).not.toHaveAttribute("aria-invalid", "true");

    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
    await page.getByLabel("Allocation 1 hours", { exact: true }).fill("48");
    await page.getByRole("button", { name: "Add allocation", exact: true }).click();
    await page.getByLabel("Allocation 2 phase", { exact: true }).selectOption(await page.getByLabel("Allocation 1 phase", { exact: true }).inputValue());
    const secondHours = page.getByLabel("Allocation 2 hours", { exact: true });
    await secondHours.fill("bad");
    await expect(page.getByRole("button", { name: "Validate calculation", exact: true })).toBeDisabled();
    await assertFieldError(secondHours, "Value not accepted", "enter 0 for a zero-hour row.");
    await assertHelp(secondHours, "Only the hours are saved, so they stay fixed later.");
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
    await expect(directHours).toHaveValue("48");
    await capture(page, `${viewport.name}-allocation-row-error`);
    // Adding/removing must not recycle the old row index and its descriptions.
    await keyboardActivate(page.getByRole("button", { name: "Add allocation", exact: true }));
    await expect(secondHours).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("button", { name: "Validate calculation", exact: true })).toBeDisabled();
    await keyboardActivate(page.getByRole("button", { name: "Remove allocation 3", exact: true }));
    await expect(page.getByLabel("Allocation 2 target", { exact: true })).toBeFocused();
    await keyboardActivate(page.getByRole("button", { name: "Remove allocation 1", exact: true }));
    await expect(page.getByLabel("Allocation 1 target", { exact: true })).toBeFocused();
    const shiftedHours = page.getByLabel("Allocation 1 hours", { exact: true });
    await expect(shiftedHours).toHaveValue("0");
    await expect(shiftedHours).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
    await shiftedHours.focus(); await keyboardReplace(shiftedHours, "48");
    await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
    await expect(page.getByRole("region", { name: "Calculation preview" })).toContainText("Allocation validation passed.");
    await expect(page.getByRole("region", { name: "Calculation preview" })).toContainText("52.8");
    await capture(page, `${viewport.name}-estimate`);
    await page.getByRole("button", { name: "Save estimate", exact: true }).click(); await saved(page);
    expect((await snapshot(page, id)).items.find(item => item.id === control.id)!.estimate!.expectedEffortHours).toBe("48.000000");

    await enterEdit(page, changeSet); await editItem(page, "Control logic reviewed");
    await page.getByRole("button", { name: "Add resource requirement", exact: true }).click();
    await page.getByLabel("Resource 2", { exact: true }).selectOption({ label: "Service" });
    await page.getByLabel("Phase for resource 2", { exact: true }).selectOption({ label: "Implementation" });
    await page.getByLabel("Qualitative only", { exact: true }).nth(1).uncheck();

    const assignment = page.getByLabel("Assignment 2 · %", { exact: true });
    let resourceRequests = 0;
    const countResourceRequest = (request: import("@playwright/test").Request) => {
      if (request.method() === "POST" && request.url().endsWith(`/api/projects/${id}/editing`)) resourceRequests++;
    };
    page.on("request", countResourceRequest);
    for (const invalid of ["bad", "33.333", "33.330", "0", "1e2"]) {
      await assignment.fill("20");
      await assignment.fill(invalid);
      await expect(page.getByRole("button", { name: "Save item", exact: true })).toBeDisabled();
      await assertFieldError(assignment, invalid === "0" ? "greater than 0" : "Value not accepted", "Enter a percentage above 0 (up to 2 decimal places) for the chosen phase. Blank and 0 are not allowed.");
      await expect(assignment).toHaveValue(invalid === "0" ? "0" : "20");
      expect(resourceRequests).toBe(0);
    }
    page.off("request", countResourceRequest);
    await assertHelp(assignment, "Rows do not need to add up to 100%, and they never change estimate hours.");
    await expect(page.getByLabel("Assignment 1 · %", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
    const resourceField = assignment.locator("xpath=ancestor::div[contains(@class,'editing-field')][1]");
    const suffixBox = await resourceField.locator(".numeric-input-unit").boundingBox();
    const helpBox = await resourceField.locator(".field-help-trigger").boundingBox();
    expect(suffixBox!.x).toBeGreaterThanOrEqual(helpBox!.x + helpBox!.width);
    await resourceField.locator(".field-help-trigger").click();
    await expect(page.getByRole("tooltip")).toContainText("Expected input");
    await page.keyboard.press("Escape");
    await capture(page, `${viewport.name}-resource-row-error`);
    await keyboardReplace(assignment, "33.33");
    await expect(assignment).not.toHaveAttribute("aria-invalid", "true");
    await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
    expect((await snapshot(page, id)).items.find(item => item.id === control.id)!.values.resourceAssignments[1]!.assignmentUnits).toBe("0.3333");
    await enterEdit(page, changeSet); await editItem(page, "Control logic reviewed");
    await page.getByLabel("Assignment 2 · %", { exact: true }).fill("200");
    await page.getByRole("button", { name: "Add resource requirement", exact: true }).click();
    await page.getByLabel("Resource 3", { exact: true }).selectOption({ label: "Admin" });
    await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
    const resourceItem = (await snapshot(page, id)).items.find(item => item.id === control.id)!;
    expect(resourceItem.values.resourceAssignments.map(row => row.assignmentUnits)).toEqual(["0.2000", "2.0000", null]);

    await enterEdit(page, changeSet);
    await page.getByRole("button", { name: "Phases", exact: true }).click();
    await page.getByRole("button", { name: "Edit Implementation", exact: true }).click();
    await page.getByLabel("Start date", { exact: true }).fill("2026-11-02");
    const duration = page.getByLabel("Phase duration (days)", { exact: true });
    await duration.fill("bad");
    await expect(page.getByRole("button", { name: "Save phase", exact: true })).toBeDisabled();
    await assertFieldError(duration, "Value not accepted", "Mon–Fri working days");
    await expect(page.getByLabel("Phase name", { exact: true })).toHaveValue("Implementation");
    await capture(page, `${viewport.name}-phase-duration-error`);
    await keyboardReplace(duration, "10");
    await expect(duration).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("End date", { exact: true })).toHaveValue("2026-11-13");
    const remainingDescriptions = await duration.evaluate(element => (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
      .map(id => document.getElementById(id)?.textContent));
    expect(remainingDescriptions).toHaveLength(1);
    expect(remainingDescriptions[0]).toContain("Mon–Fri working days");
    await page.getByRole("button", { name: "Save phase", exact: true }).click(); await expectPhaseListAfterSave(page);
    // The phase save returns to the phase list with focus on the saved phase (ADR-075 §4.10).
    await expect(phaseList(page).getByRole("button", { name: "Edit Implementation", exact: true })).toBeFocused();
    await expect(phaseList(page).getByRole("row").filter({ hasText: "Implementation" })).toContainText("10 working days");
    const afterPhase = await snapshot(page, id);
    expect(afterPhase.items.find(item => item.id === control.id)).toMatchObject({ id: resourceItem.id, revisionId: resourceItem.revisionId, estimate: { revisionId: resourceItem.estimate!.revisionId } });
    expect(afterPhase.phases.find(phase => phase.isCurrent && phase.values.name === "Implementation")!.revisionNumber).toBe(2);
    await enterEdit(page, changeSet); await page.getByRole("button", { name: "Phases", exact: true }).click();
    await page.getByRole("button", { name: "Add phase", exact: true }).click();
    await page.getByLabel("Phase name", { exact: true }).fill("Handover");
    await page.getByRole("button", { name: "Create phase", exact: true }).click(); await expectPhaseListAfterSave(page);
    await expect(phaseList(page).getByRole("row").filter({ hasText: "Handover" })).toContainText("—");
    await expect(phaseList(page).getByRole("button", { name: "Edit Handover", exact: true })).toBeFocused();

    await enterEdit(page, changeSet); await editItem(page, "Interface integration", "Edit estimate");
    await page.getByLabel("Use approved effort override", { exact: true }).check();
    const overrideHours = page.getByLabel("Override effort · h", { exact: true });
    const overrideReason = page.getByLabel("Override reason", { exact: true });
    await overrideHours.fill("bad"); await overrideReason.fill("   ");
    await expect(page.getByRole("button", { name: "Validate calculation", exact: true })).toBeDisabled();
    await overrideHours.focus();
    await assertFieldError(overrideHours, "Value not accepted");
    await expect(overrideReason).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Overhead · h", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
    await keyboardReplace(overrideHours, "30");
    await expect(overrideHours).not.toHaveAttribute("aria-invalid", "true");
    await keyboardActivate(page.getByRole("button", { name: "Validate calculation", exact: true }));
    await expect(overrideReason).toHaveAttribute("aria-invalid", "true");
    await overrideReason.focus(); await keyboardReplace(overrideReason, "Explicit synthetic review override");
    await expect(overrideReason).not.toHaveAttribute("aria-invalid", "true");
    await page.getByLabel("Allocation 1 phase", { exact: true }).selectOption({ label: "Implementation" });
    await page.getByLabel("Allocation 1 hours", { exact: true }).fill("30");
    await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Save estimate", exact: true }).click(); await saved(page);

    await enterEdit(page, changeSet); await addScopeItem(page, "Work package", "at top level");

    await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
    const newTitle = page.getByLabel("Title", { exact: true });
    await newTitle.fill("   ");
    await keyboardActivate(page.getByRole("button", { name: "Create item", exact: true }));
    await assertFieldError(newTitle, "Too small");
    await keyboardReplace(newTitle, "New review task");
    await expect(newTitle).not.toHaveAttribute("aria-invalid", "true");
    await page.getByLabel("Parent group", { exact: true }).selectOption({ label: "1 Engineering" });
    await page.getByRole("button", { name: "Create item", exact: true }).click(); await saved(page);
    await enterEdit(page, changeSet); await editItem(page, "New review task", "Create estimate");
    const model = initial.models.find(row => row.familyKey === "direct_hours" && row.editable)!;
    await page.getByLabel("Calculator version", { exact: false }).selectOption(model.id);
    await page.getByLabel("Direct expected effort · h", { exact: true }).fill("12");
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("12");
    await page.getByLabel("Allocation 1 hours", { exact: true }).fill("12");
    await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
    await page.getByRole("button", { name: "Save estimate", exact: true }).click(); await saved(page);

    await enterEdit(page, changeSet); await editItem(page, "Retirement practice", "Retire item");
    await expect(retirementReview(page)).toContainText("2 scope items · 1 active estimate");
    await expect(page.getByRole("button", { name: "Confirm retirement", exact: true })).toBeDisabled();
    await capture(page, `${viewport.name}-retirement`);
    await page.getByLabel("I reviewed every listed item and understand that retirement cannot be undone.", { exact: true }).check();
    await page.getByRole("button", { name: "Confirm retirement", exact: true }).click(); await saved(page);
    const final = await snapshot(page, id);
    expect(final.items.some(item => item.values.title === "Practice work package")).toBe(false);
    expect(final.items.some(item => item.values.title === "Retirement practice")).toBe(false);
    expect((await (await page.request.get(`/api/projects/${id}/baselines`)).json()).baselines).toEqual(baselinesBefore.baselines);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    expect(errors).toEqual([]);
    await capture(page, `${viewport.name}-saved`);

    const other = await page.context().newPage();
    await other.setViewportSize(viewport);
    other.on("pageerror", error => errors.push(error.message));
    await selectProject(other, projectCode, "Control logic reviewed");
    await enterEdit(page, changeSet); await editItem(page, "Control logic reviewed");
    await enterEdit(other, changeSet); await editItem(other, "Control logic reviewed");
    await capture(other, `${viewport.name}-conflict-tab-open`);
    await expect(paneEditor(other, "Edit item")).toBeVisible();
    const otherDescription = other.getByLabel("Description", { exact: true });
    await expect(otherDescription).toBeVisible();
    await otherDescription.fill("Draft before keyboard reload");
    await page.getByRole("combobox", { name: "Status", exact: true }).fill("FIRST-CONCURRENT");
    await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
    await keyboardActivate(other.getByRole("button", { name: "Save item", exact: true }));
    const conflict = other.getByRole("alert", { name: "Edit conflict" });
    await expect(conflict).toBeVisible();
    await expect(otherDescription).toHaveValue("Draft before keyboard reload");
    await expect(otherDescription).not.toHaveAttribute("aria-invalid", "true");
    await expect(other.locator('.editing-error[role="alert"]')).toBeFocused();
    await keyboardActivate(other.getByRole("button", { name: "Reload current", exact: true }));
    await expect(otherDescription).toHaveValue(control.values.description!);
    await expect(other.getByLabel("Title", { exact: true })).toBeFocused();
    await expect(other.getByRole("combobox", { name: "Status", exact: true })).toHaveValue("FIRST-CONCURRENT");
    await otherDescription.fill("Draft preserved through keyboard reapply");
    await enterEdit(page, changeSet); await editItem(page, "Control logic reviewed");
    await page.getByRole("combobox", { name: "Status", exact: true }).fill("SECOND-CONCURRENT");
    await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
    await keyboardActivate(other.getByRole("button", { name: "Save item", exact: true }));
    await expect(conflict).toBeVisible();
    await keyboardActivate(other.getByRole("button", { name: "Reapply proposed changes", exact: true }));
    await expect(otherDescription).toHaveValue("Draft preserved through keyboard reapply");
    await expect(other.getByLabel("Title", { exact: true })).toBeFocused();
    await expect(other.getByRole("combobox", { name: "Status", exact: true })).toHaveValue("SECOND-CONCURRENT");
    await expect(other.locator('[aria-invalid="true"], [data-validation-invalid="true"]')).toHaveCount(0);
    await keyboardActivate(other.getByRole("button", { name: "Save item", exact: true })); await saved(other);
    const afterReapply = (await snapshot(other, id)).items.find(item => item.id === control.id)!;
    expect(afterReapply.values.description).toBe("Draft preserved through keyboard reapply");
    expect(afterReapply.values.statusCode).toBe("SECOND-CONCURRENT");
    expect(afterReapply.estimate).toEqual(final.items.find(item => item.id === control.id)!.estimate);
    expect(errors).toEqual([]);
    await other.close();
  });
}

test("two tabs show a genuine stale edit, reload and deliberate reapply; lost responses replay once", { tag: "@core" }, async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  const projectCode = await writableProjectCode(page, "DEMO-EDIT-CONFLICT", testInfo);
  const id = await selectProject(page, projectCode);
  const initial = await snapshot(page, id), changeSet = initial.changeSets[0]!.id;
  const other = await context.newPage(); await selectProject(other, projectCode);
  await enterEdit(page, changeSet); await editItem(page, "Control logic");
  await enterEdit(other, changeSet); await editItem(other, "Control logic");
  await page.getByLabel("Title", { exact: true }).fill("Saved from first tab");
  await other.getByLabel("Title", { exact: true }).fill("Proposed from second tab");
  await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
  await other.getByRole("button", { name: "Save item", exact: true }).click();
  const conflict = other.getByRole("alert", { name: "Edit conflict" });
  await expect(conflict).toContainText("Control logic"); await expect(conflict).toContainText("Saved from first tab"); await expect(conflict).toContainText("Proposed from second tab");
  await capture(other, "conflict-three-values");
  // #764: the conflict comparison is a table body: field names and all three values are 13 px; headings may be 12 px.
  expect(await textBelowIn(other, ".editing-conflict-table tbody", 13, "small"), "conflict table text below 13 px").toEqual([]);
  await other.getByRole("button", { name: "Reload current", exact: true }).click();
  await expect(other.getByLabel("Title", { exact: true })).toHaveValue("Saved from first tab");
  await other.getByLabel("Title", { exact: true }).fill("Deliberate reapplication");
  await enterEdit(page, changeSet); await editItem(page, "Saved from first tab");
  await page.getByLabel("Description", { exact: true }).fill("Concurrent description must survive");
  await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
  await other.getByRole("button", { name: "Save item", exact: true }).click(); await expect(conflict).toBeVisible();
  await other.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
  await expect(other.getByLabel("Title", { exact: true })).toHaveValue("Deliberate reapplication");
  await expect(other.getByLabel("Description", { exact: true })).toHaveValue("Concurrent description must survive");
  await other.getByRole("button", { name: "Save item", exact: true }).click(); await saved(other);

  const beforeRetry = await snapshot(other, id);
  await enterEdit(other, changeSet); await editItem(other, "Deliberate reapplication");
  await other.getByLabel("Title", { exact: true }).fill("Recovered after lost response");
  let lost = false; const requestIds: string[] = [];
  await other.route(`**/api/projects/${id}/editing`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    const command = route.request().postDataJSON();
    if (command.action !== "scope.revise") return route.continue();
    requestIds.push(command.requestId);
    if (!lost) { lost = true; const response = await route.fetch(); expect(response.ok()).toBe(true); await route.abort("failed"); }
    else await route.continue();
  });
  await other.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(paneEditor(other, "Edit item").getByRole("alert")).toBeVisible();
  await other.getByRole("button", { name: "Save item", exact: true }).click(); await saved(other);
  expect(requestIds).toHaveLength(2); expect(requestIds[0]).toBe(requestIds[1]);
  expect((await snapshot(other, id)).sequence).toBe(beforeRetry.sequence + 1);
  await capture(other, "conflict-reapplied-and-replayed");
});

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`approved Legacy and Direct help with field errors at ${viewport.name} (mocked responses)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const id = await selectProject(page, "DEMO-EDIT-A11Y"), current = await snapshot(page, id);
    const directModel = current.models.find(model => model.editable && model.familyKey === "direct_hours")!;
    const legacyModel = current.models.find(model => model.editable && model.familyKey === "legacy_psp")!;
    let attempts = 0;
    await page.route(`**/api/projects/${id}/editing`, async route => {
      if (route.request().method() === "GET") return route.fulfill({ json: current });
      const command = route.request().postDataJSON() as EditingCommand;
      expect(command.action).toBe("estimate.preview");
      if (command.action !== "estimate.preview") throw new Error("Help verification must only preview.");
      attempts++;
      const direct = command.values.modelVersionId === directModel.id;
      expect(command.values.inputsJson.commercialBufferRate).toBe("0");
      expect(command.values.inputsJson[direct ? "directEffortHours" : "novelty"]).toBe("1");
      expect(command.values.lookupSetVersionIds).toEqual((direct ? directModel : legacyModel).lookupSetVersionIds);
      return route.fulfill({ status: 422, json: { error: { code: "MODEL_INPUT_INVALID", message: "Check calculation input", retryable: false,
        details: { calculationCode: "INVALID_INPUT", issues: [{ path: [direct ? "directEffortHours" : "novelty"], message: "Enter a non-negative decimal" }] } } } });
    });
    await enterEdit(page, current.changeSets[0]!.id); await editItem(page, "Control logic", "Edit estimate");
    const dialog = paneEditor(page, "Edit estimate");
    const mode = page.getByLabel("Commercial mode", { exact: true });
    await page.getByLabel("Calculator version", { exact: true }).selectOption(directModel.id);
    await expect(mode.locator('option[value="EFFORT_DRIVEN"]')).toHaveText("Entered effort · no buffer");
    await expect(mode.locator('option[value="FIXED"]')).toHaveText("Entered effort + buffer");
    await mode.selectOption("FIXED");
    await page.getByLabel("Commercial buffer · %", { exact: true }).fill("0");
    await assertHelp(page.getByLabel("Commercial buffer · %", { exact: true }), "Enter 20 to add 20% to entered effort. 0 adds no buffer.");
    const directHours = page.getByLabel("Direct expected effort · h", { exact: true });
    await assertHelp(directHours, "Use digits and a dot (.) for decimals, with up to 2 decimal places.");
    await expect(dialog.getByText("A blank field can mean something different from 0, so enter 0 when you mean zero.", { exact: false })).toBeVisible();
    await expect(page.getByLabel("Novelty", { exact: true })).toHaveCount(0);
    await directHours.fill("1");
    await keyboardActivate(page.getByRole("button", { name: "Validate calculation", exact: true }));
    await assertFieldError(directHours, "Enter a non-negative decimal", "Enter expected hours directly (0 is allowed; blank is not). The buffer option adds commercial buffer on top.");
    await capture(page, `${viewport.name}-direct-help-and-error`);

    await page.getByLabel("Calculator version", { exact: true }).selectOption(legacyModel.id);
    await expect(mode.locator('option[value="EFFORT_DRIVEN"]')).toHaveText("Likely effort · no buffer");
    await expect(mode.locator('option[value="FIXED"]')).toHaveText("PERT effort + buffer");
    await assertHelp(mode, "The buffer option uses weighted expected effort (PERT) even at 0% buffer. The no-buffer option uses likely effort. An approved override replaces this choice.");
    await mode.selectOption("FIXED");
    await page.getByLabel("Commercial buffer · %", { exact: true }).fill("0");
    await assertHelp(page.getByLabel("Commercial buffer · %", { exact: true }), "Enter 20 to add 20% to expected effort. 0 adds no buffer, while still using PERT effort.");
    for (const [label, help] of [
      ["Novelty", "Weight of 0 or more. Adds base hours × weight × 0.3. Leave blank for 0."],
      ["Integration", "Weight of 0 or more. Adds base hours × weight × 0.2. Leave blank for 0."],
      ["Safety", "Weight of 0 or more. Adds base hours × weight × 0.2. Leave blank for 0."],
      ["Risk likelihood", "0 or more. Uncertainty = likelihood × impact / 25. Leave blank to turn off uncertainty."],
      ["Risk impact", "0 or more. Risk bias = impact / 5. Leave blank to turn off uncertainty and bias. Changes scenarios only when likelihood is above 0."],
      ["Size or direct hours", "Enter XS, S, M, L, XL, or 0 or more base hours. Leave blank for 0 base and planning hours (extra hours still apply). Entering a number adds no planning hours."],
    ]) await assertHelp(page.getByLabel(label!, { exact: true }), help!);
    const novelty = page.getByLabel("Novelty", { exact: true });
    await novelty.fill("1");
    await keyboardActivate(page.getByRole("button", { name: "Validate calculation", exact: true }));
    await assertFieldError(novelty, "Enter a non-negative decimal", "Weight of 0 or more. Adds base hours × weight × 0.3. Leave blank for 0.");
    await capture(page, `${viewport.name}-legacy-help-and-error`);
    // Check wrapping/scrolling while help and an error are both present.
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    const body = dialog.locator(".editing-dialog-body");
    expect(await body.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.getByRole("button", { name: "Validate calculation", exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: "Validate calculation", exact: true })).toBeInViewport();
    expect(attempts).toBe(2);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  if (viewport.width === 1280) test(`row-level, phase aliases and general validation recovery at ${viewport.name} (mocked responses)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const id = await selectProject(page, "DEMO-EDIT-A11Y");
    let current = await snapshot(page, id);
    const control = current.items.find(item => item.values.title === "Control logic")!;
    let attempts = 0;
    await page.route(`**/api/projects/${id}/editing`, async route => {
      if (route.request().method() === "GET") return route.fulfill({ json: current });
      const command = route.request().postDataJSON() as EditingCommand;
      expect(command.action).toBe("estimate.preview");
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 400, json: { error: { code: "INVALID_REQUEST", message: "Synthetic row validation", retryable: false,
        details: { issues: [{ path: ["values", "allocations", 0], message: "Review this allocation row" },
          { path: ["values", "allocations", 1, "phaseId"], message: "Review this phase identity" },
          { path: ["scopeItemId"], message: "General item reference error" }] } } } });
      if (attempts === 2) return route.fulfill({ status: 422, json: { error: { code: "VALIDATION_FAILED", message: "Synthetic project-rule failure without a field path", retryable: false } } });
      current = structuredClone(current);
      const fresh = current.items.find(item => item.id === control.id)!;
      fresh.estimate!.revisionNumber++;
      fresh.estimate!.revisionId = crypto.randomUUID();
      fresh.estimate!.values.inputsJson.commercialBufferRate = "0.2";
      current.sequence++;
      return route.fulfill({ status: 409, json: { error: { code: "STALE_REVISION", message: "Synthetic concurrent revision", retryable: false, details: { currentSnapshot: current } } } });
    });
    await enterEdit(page, current.changeSets[0]!.id); await editItem(page, "Control logic", "Edit estimate");
    const direct = page.getByLabel("Direct expected effort · h", { exact: true });
    await direct.fill("48");
    await page.getByRole("button", { name: "Add allocation", exact: true }).click();
    await keyboardActivate(page.getByRole("button", { name: "Validate calculation", exact: true }));
    const row = page.getByRole("group", { name: "Allocation 1", exact: true });
    await expect(row).toHaveAttribute("data-validation-invalid", "true");
    await expect(row).not.toHaveAttribute("aria-invalid");
    await expect(row).toBeFocused();
    const descriptionId = await row.getAttribute("aria-describedby");
    expect(await row.evaluate((element, id) => element.ownerDocument.getElementById(id!)?.textContent, descriptionId)).toBe("Validation error: Review this allocation row");
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
    const phase = page.getByLabel("Allocation 2 phase", { exact: true });
    await phase.focus(); await assertFieldError(phase, "Review this phase identity");
    await expect(paneEditor(page, "Edit estimate").getByRole("alert")).toContainText("General item reference error");
    await expect(page.locator('[data-issue-path=\'["values","allocations",1,"phaseId"]\']')).toBeVisible();
    await capture(page, `${viewport.name}-mocked-row-and-phase-error`);
    await keyboardActivate(page.getByRole("button", { name: "Remove allocation 1", exact: true }));
    await expect(page.getByLabel("Allocation 1 phase", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.locator('[aria-invalid="true"], [data-validation-invalid="true"]')).toHaveCount(0);
    await expect(paneEditor(page, "Edit estimate").getByRole("alert")).toContainText("Review this allocation row");

    await keyboardActivate(page.getByRole("button", { name: "Validate calculation", exact: true }));
    const summary = page.getByRole("alert").filter({ hasText: "Synthetic project-rule failure" });
    await expect(summary).toBeFocused();
    await expect(page.locator('[aria-invalid="true"], [data-validation-invalid="true"]')).toHaveCount(0);
    await expect(direct).toHaveValue("48");
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();

    await keyboardActivate(page.getByRole("button", { name: "Validate calculation", exact: true }));
    await expect(page.getByRole("alert", { name: "Edit conflict" })).toBeVisible();
    await expect(direct).toHaveValue("48");
    await keyboardActivate(page.getByRole("button", { name: "Reapply proposed changes", exact: true }));
    await expect(page.getByLabel("Calculator version", { exact: true })).toBeFocused();
    await expect(direct).toHaveValue("48");
    await expect(page.getByLabel("Commercial buffer · %", { exact: true })).toHaveValue("20");
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
    expect(attempts).toBe(3);
    await keyboardActivate(page.getByRole("button", { name: "Remove allocation 1", exact: true }));
    await expect(page.getByRole("button", { name: "Add allocation", exact: true })).toBeFocused();
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveCount(0);
    // This fixture never forwards a mutation to the database.
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(paneEditor(page, "Edit estimate")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}

// Per-page DTO fixtures exercise the actual editors without writing the shared
// PERF-3000 project. Existing tests above retain real PostgreSQL conflict proof.
function largeEditingFixture(seed: EditingSnapshot, editedId: string): EditingSnapshot {
  const source = seed.items.find(row => row.id === editedId)!;
  const root = seed.items.find(row => row.values.parentScopeItemId === null)!;
  const others = seed.items.filter(row => row.id !== root.id && row.id !== editedId);
  const ordered = [root, source, ...others].slice(0, 3000);
  expect(ordered).toHaveLength(3000);
  const items = ordered.map((row, i) => ({
    ...row, estimate: null,
    values: { ...structuredClone(source.values), nodeType: i === 2999 ? "WORK_PACKAGE" as const : "GROUP" as const,
      title: i === 1 ? "Editing performance target" : `Performance group ${i}`,
      // Two deep branches; reverse input order defeats order-dependent scans.
      parentScopeItemId: i === 0 ? null : i === 1 || i === 3 ? root.id : i === 2 ? editedId
        : i === 4 ? ordered[2]!.id : i === 1502 ? ordered[3]!.id : ordered[i - 1]!.id,
      sortOrder: i, resourceAssignments: [],
    },
  })).reverse();
  const phaseValues: EditingPhaseValues = { parentPhaseId: null, name: "", phaseCode: null, sortOrder: 0,
    startDate: null, finishDate: null, workingDurationMinutes: null, calendarName: null, notes: null, endsWithMilestone: false, milestoneLabel: null };
  const phases = items.map(row => ({ id: row.id, revisionId: row.revisionId, revisionNumber: 1, isCurrent: true,
    values: { ...phaseValues, name: row.values.title, parentPhaseId: row.values.parentScopeItemId, sortOrder: row.values.sortOrder } }));
  // A pinned historical edge must never make an otherwise valid parent invalid.
  const joining = phases.find(row => row.values.sortOrder === 3)!;
  phases.unshift({ ...structuredClone(joining), isCurrent: false, revisionId: `historical-${joining.id}`,
    values: { ...joining.values, parentPhaseId: editedId, name: "Pinned historical phase" } });
  return { ...structuredClone(seed), items, phases };
}

function movedEditingFixture(previous: EditingSnapshot, editedId: string, intoSubtree: string, outOfSubtree: string): EditingSnapshot {
  const fresh = structuredClone(previous);
  fresh.sequence++;
  const rootId = fresh.items.find(row => row.values.parentScopeItemId === null)!.id;
  for (const row of fresh.items) {
    if (row.id === intoSubtree) row.values.parentScopeItemId = editedId;
    if (row.id === outOfSubtree) row.values.parentScopeItemId = rootId;
    if ([editedId, intoSubtree, outOfSubtree].includes(row.id)) {
      row.revisionNumber++; row.revisionId = `fixture-${fresh.sequence}-${row.id}`;
    }
    if (row.id === editedId) row.values.description = `Fresh description ${fresh.sequence}`;
  }
  for (const row of fresh.phases.filter(row => row.isCurrent)) {
    if (row.id === intoSubtree) row.values.parentPhaseId = editedId;
    if (row.id === outOfSubtree) row.values.parentPhaseId = rootId;
    if ([editedId, intoSubtree, outOfSubtree].includes(row.id)) {
      row.revisionNumber++; row.revisionId = `fixture-${fresh.sequence}-${row.id}`;
    }
    if (row.id === editedId) row.values.notes = `Fresh notes ${fresh.sequence}`;
  }
  return fresh;
}

// Independent ancestor-walk oracle checks the entire menu, including order and
// type/current-revision exclusions, rather than a few representative options.
function expectedParents(fixture: EditingSnapshot, editedId: string, kind: "scope" | "phase") {
  const rows = kind === "scope" ? fixture.items.map(row => ({ id: row.id, parent: row.values.parentScopeItemId, eligible: row.values.nodeType === "GROUP" }))
    : fixture.phases.filter(row => row.isCurrent).map(row => ({ id: row.id, parent: row.values.parentPhaseId, eligible: true }));
  const byId = new Map(rows.map(row => [row.id, row]));
  return rows.filter(row => {
    if (!row.eligible) return false;
    const seen = new Set<string>();
    let current: typeof row | undefined = row;
    while (current && !seen.has(current.id)) {
      if (current.id === editedId) return false;
      seen.add(current.id); current = current.parent ? byId.get(current.parent) : undefined;
    }
    return true;
  }).map(row => row.id);
}

async function assertParents(select: Locator, fixture: EditingSnapshot, editedId: string, kind: "scope" | "phase") {
  const expected = expectedParents(fixture, editedId, kind);
  await expect.poll(() => select.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)))
    .toEqual(kind === "phase" ? ["", ...expected] : expected);
}

async function measureTyping(input: Locator, expected: string) {
  await input.fill("");
  await input.evaluate(element => {
    // Install a listener in test code only. The next frame follows React's
    // controlled-input update and includes editor rendering work for that key.
    const input = element as HTMLInputElement;
    const samples: number[] = [];
    const pending: Promise<void>[] = [];
    const listener = () => {
      const started = performance.now();
      pending.push(new Promise(resolve => requestAnimationFrame(() => { samples.push(performance.now() - started); resolve(); })));
    };
    input.addEventListener("input", listener);
    // A test-owned slot on this element avoids application instrumentation.
    Object.assign(input, { __editingTiming: { samples, pending, listener } });
  });
  const started = performance.now();
  await input.pressSequentially(expected);
  await expect(input).toHaveValue(expected);
  const samples = await input.evaluate(async element => {
    const input = element as HTMLInputElement & { __editingTiming?: { samples: number[]; pending: Promise<void>[]; listener: () => void } };
    const timing = input.__editingTiming!;
    await Promise.all(timing.pending);
    input.removeEventListener("input", timing.listener);
    delete input.__editingTiming;
    return timing.samples;
  });
  const totalMs = performance.now() - started;
  expect(samples).toHaveLength(expected.length);
  const sorted = [...samples].sort((a, b) => a - b);
  const p95FrameMs = sorted[Math.ceil(sorted.length * 0.95) - 1]!;
  return { characters: expected.length, totalMs, p95FrameMs, maxFrameMs: sorted.at(-1)!, samplesMs: samples };
}

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  for (const kind of ["scope", "phase"] as const) {
    test(`3,000-item ${kind} editor typing and fresh ancestry after reload/reapply at ${viewport.name}`, async ({ page }) => {
      // The loaded phase run reached its save at the 120 s workflow deadline.
      // Keep action budgets below and leave time to report failures and their timings.
      test.setTimeout(kind === "phase" ? 180_000 : 120_000);
      await page.setViewportSize(viewport);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const projects = await (await page.request.get("/api/projects")).json();
      const project = projects.find((row: { code: string }) => row.code === "PERF-3000");
      expect(project).toBeDefined();
      const setupStartedAt = performance.now();
      const scopeUrl = `/api/projects/${project.id}/scope`;
      const scopeRead = kind === "phase" ? page.waitForResponse(response =>
        response.request().method() === "GET" && response.url().endsWith(scopeUrl)) : undefined;
      await page.goto(`/?project=${project.id}&view=scope`);
      // Project navigation and the real scope read are fixture setup. The
      // phase-editor budget starts after the separate editing snapshot loads.
      await expect(page.getByRole("button", { name: "Synthetic system 01", exact: true })).toBeVisible({ timeout: 20_000 });
      const workspaceReadyMs = performance.now() - setupStartedAt;
      if (scopeRead) {
        const response = await scopeRead;
        expect(response.ok()).toBe(true);
        const body = await response.body();
        // The phase save is simulated, so the real Scope data never changes.
        // Replay the initial read instead of rerunning a 3,000-item database
        // read and serialization concurrently with mounting the phase list.
        // The separate editing refresh below still has to deliver the new revision.
        await page.route(`**${scopeUrl}`, route => route.fulfill({ body, contentType: "application/json" }));
      }
      const seed = await snapshot(page, project.id);
      const editedId = seed.items.find(row => row.values.title === "Synthetic system 01")!.id;
      const initial = largeEditingFixture(seed, editedId);
      const leavingId = initial.items.find(row => row.values.sortOrder === 2)!.id;
      const joiningId = initial.items.find(row => row.values.sortOrder === 3)!.id;
      const afterReload = movedEditingFixture(initial, editedId, joiningId, leavingId);
      const afterReapply = movedEditingFixture(afterReload, editedId, leavingId, joiningId);
      const versions = [initial, afterReload, afterReapply];
      let committed: EditingSnapshot | undefined;
      let version = 0;
      let finalSaveStartedAt: number | null = null;
      const postSaveEditingReads: { requestedMs: number; fulfilledMs?: number; sequence: number; revisionId: string; name: string }[] = [];
      const commands: EditingCommand[] = [];
      await page.route(`**/api/projects/${project.id}/editing`, async route => {
        if (route.request().method() === "GET") {
          const current = committed ?? versions[version]!;
          const row = kind === "scope" ? current.items.find(row => row.id === editedId)!
            : current.phases.find(row => row.id === editedId && row.isCurrent)!;
          const read = finalSaveStartedAt === null ? undefined : { requestedMs: performance.now() - finalSaveStartedAt,
            sequence: current.sequence, revisionId: row.revisionId, name: "name" in row.values ? row.values.name : row.values.title,
            fulfilledMs: undefined as number | undefined };
          if (read) postSaveEditingReads.push(read);
          await route.fulfill({ json: current });
          if (read && finalSaveStartedAt !== null) read.fulfilledMs = performance.now() - finalSaveStartedAt;
          return;
        }
        const command = route.request().postDataJSON() as EditingCommand;
        commands.push(command);
        // All mutation responses are simulated, never forwarded to PostgreSQL.
        if (version < 2) {
          version++;
          return route.fulfill({ status: 409, json: { error: { code: "REVISION_CONFLICT", message: "Synthetic stale editing snapshot", retryable: false,
            details: { currentSnapshot: versions[version] } } } });
        }
        // A successful save must be observable in subsequent editing reads.
        // Keep the conflict snapshots immutable for the ancestry/base-revision assertions below.
        committed = structuredClone(afterReapply);
        committed.sequence++;
        if (command.action === "scope.revise") {
          const row = committed.items.find(row => row.id === editedId)!;
          row.values = { ...row.values, ...command.patch };
          row.revisionNumber++; row.revisionId = `fixture-${committed.sequence}-${row.id}`;
        } else if (command.action === "phase.revise") {
          const row = committed.phases.find(row => row.id === editedId && row.isCurrent)!;
          row.values = { ...row.values, ...command.patch };
          row.revisionNumber++; row.revisionId = `fixture-${committed.sequence}-${row.id}`;
        } else throw new Error(`Unexpected performance-fixture command: ${command.action}`);
        return route.fulfill({ json: { entityType: kind === "scope" ? "SCOPE_ITEM" : "PHASE", entityId: editedId,
          committedSequence: committed.sequence, replayed: false } });
      });
      await enterEdit(page, initial.changeSets[0]!.id);
      const openedAt = performance.now();
      // Two browsers plus the unit lane took up to 33.2 s to open the editor,
      // including 28.7 s for the full phase list on this fixture.
      const phaseListBudgetMs = 40_000;
      const largePhaseList = page.locator(".phase-list");
      let phaseListMs: number | null = null;
      let phaseActionMs: number | null = null;
      if (kind === "scope") await editItem(page, "Synthetic system 01");
      else {
        const phases = page.locator('button[data-launcher="phases"]');
        await expect(phases).toHaveAccessibleName("Phases");
        await phases.click();
        // A missing-element expect poll can snapshot the whole page just as
        // the 3,000-row list mounts. Wait for visibility without that snapshot.
        await largePhaseList.waitFor({ state: "visible", timeout: phaseListBudgetMs });
        phaseListMs = performance.now() - openedAt;
        // Find this known phase by ID before checking its accessible name. A
        // page-wide role/name query computes names for thousands of controls.
        const target = largePhaseList.locator(`button[data-phase-action="${editedId}"]`);
        await expect(target).toHaveAccessibleName("Edit Editing performance target");
        await target.click();
        phaseActionMs = performance.now() - openedAt - phaseListMs;
      }
      const name = page.getByLabel(kind === "scope" ? "Title" : "Phase name", { exact: true });
      await expect(name).toHaveValue("Editing performance target");
      const openMs = performance.now() - openedAt;
      if (kind === "phase") {
        await test.info().attach("phase-open-timing", {
          body: JSON.stringify({ viewport: viewport.name, workspaceReadyMs, phaseListMs, phaseActionMs, openMs }),
          contentType: "application/json",
        });
      }
      const parent = page.getByLabel(kind === "scope" ? "Parent group" : "Parent phase", { exact: true });
      const extra = page.getByLabel(kind === "scope" ? "Description" : "Phase notes", { exact: true });
      const save = page.getByRole("button", { name: kind === "scope" ? "Save item" : "Save phase", exact: true });
      await assertParents(parent, initial, editedId, kind);
      const initialTyping = await measureTyping(name, "Draft before stale reload");
      await assertParents(parent, initial, editedId, kind);
      await save.click();
      await expect(page.getByRole("alert", { name: "Edit conflict" })).toBeVisible();
      await expect(save).toBeDisabled();
      const reloadAt = performance.now();
      await page.getByRole("button", { name: "Reload current", exact: true }).click();
      await expect(name).toBeEnabled({ timeout: kind === "phase" ? 30_000 : 5_000 });
      await expect(name).toHaveValue("Editing performance target");
      const reloadMs = performance.now() - reloadAt;
      await expect(save).toBeDisabled();
      await assertParents(parent, afterReload, editedId, kind);
      const reloadTyping = await measureTyping(name, "Deliberate reapply proposal");
      await save.click();
      await expect(page.getByRole("alert", { name: "Edit conflict" })).toBeVisible();
      await expect(save).toBeDisabled();
      const reapplyAt = performance.now();
      await page.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
      await expect(name).toBeEnabled({ timeout: kind === "phase" ? 30_000 : 5_000 });
      await expect(name).toHaveValue("Deliberate reapply proposal");
      const reapplyMs = performance.now() - reapplyAt;
      await expect(extra).toHaveValue(kind === "scope" ? `Fresh description ${afterReapply.sequence}` : `Fresh notes ${afterReapply.sequence}`);
      await assertParents(parent, afterReapply, editedId, kind);
      const reapplyTyping = await measureTyping(name, "Final proposal after reapply");
      await assertParents(parent, afterReapply, editedId, kind);
      await capture(page, `performance-${kind}-${viewport.name}-reapplied`);
      // Record response and DOM/frame timings independently of locator polling.
      // Preserve these diagnostics even when a readiness assertion fails.
      if (kind === "phase") await page.evaluate(editedId => {
        const started = performance.now();
        const timing = { domMs: null as number | null, firstFrameMs: null as number | null,
          addEnabledMs: null as number | null, rowEnabledMs: null as number | null };
        const observer = new MutationObserver(() => {
          if (!document.querySelector(".phase-list")) return;
          if (timing.domMs === null) {
            timing.domMs = performance.now() - started;
            requestAnimationFrame(() => { timing.firstFrameMs = performance.now() - started; });
          }
          const add = document.querySelector<HTMLButtonElement>('button[data-phase-action="add"]');
          const row = document.querySelector<HTMLButtonElement>(`button[data-phase-action="${CSS.escape(editedId)}"]`);
          if (add && !add.disabled && timing.addEnabledMs === null) timing.addEnabledMs = performance.now() - started;
          if (row && !row.disabled && row.textContent === "Edit Final proposal after reapply" && timing.rowEnabledMs === null) {
            timing.rowEnabledMs = performance.now() - started;
          }
          if (timing.addEnabledMs !== null && timing.rowEnabledMs !== null) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
        Object.assign(window, { __phaseListReturn: { timing, observer } });
      }, editedId);
      const saveStartedAt = performance.now();
      finalSaveStartedAt = saveStartedAt;
      const saveTiming: { responseMs?: number; clickedMs?: number; listVisibleMs?: number; savedVisibleMs?: number;
        addEnabledMs?: number; rowEnabledMs?: number; assertionsMs?: number; postSaveEditingReads: typeof postSaveEditingReads;
        phaseList?: { domMs: number | null; firstFrameMs: number | null; addEnabledMs: number | null; rowEnabledMs: number | null } } = { postSaveEditingReads };
      const response = page.waitForResponse(response => response.request().method() === "POST"
        && response.url().endsWith(`/api/projects/${project.id}/editing`));
      let workflowFailed = false;
      try {
        const responseTiming = response.then(result => { saveTiming.responseMs = performance.now() - saveStartedAt; return result; });
        const [, result] = await Promise.all([(async () => {
          await save.click();
          saveTiming.clickedMs = performance.now() - saveStartedAt;
          if (kind === "phase") {
            await largePhaseList.waitFor({ state: "visible", timeout: phaseListBudgetMs });
            saveTiming.listVisibleMs = performance.now() - saveStartedAt;
            await expect(page.locator('[data-tour="save-notice"]').getByRole("status")).toHaveText("Saved.");
            saveTiming.savedVisibleMs = performance.now() - saveStartedAt;
            // Loaded phase-4 measurements found the nested role query taking
            // seconds after this button was already enabled. Poll the existing
            // action hook directly, preserving the 5 s readiness/name checks.
            // The phase list footer owns this action; also check its visibility and name.
            const add = page.locator('button[data-phase-action="add"]');
            await expect(add).toBeVisible();
            await expect(add).toBeEnabled();
            await expect(add).toHaveAccessibleName("Add phase");
            saveTiming.addEnabledMs = performance.now() - saveStartedAt;
            // The renamed row uses the same readiness gate. Select its stable
            // phase ID before checking the exact accessible name, avoiding a
            // second full-list role traversal after the cheap Add check.
            const savedPhase = largePhaseList.locator(`button[data-phase-action="${editedId}"]`);
            await expect(savedPhase).toBeVisible();
            await expect(savedPhase).toBeEnabled();
            await expect(savedPhase).toHaveAccessibleName("Edit Final proposal after reapply");
            saveTiming.rowEnabledMs = performance.now() - saveStartedAt;
          } else await saved(page);
          saveTiming.assertionsMs = performance.now() - saveStartedAt;
        })(), responseTiming]);
        expect(result.ok()).toBe(true);
      } catch (error) {
        workflowFailed = true;
        throw error;
      } finally {
        try {
          if (kind === "phase") saveTiming.phaseList = await page.evaluate(() => {
            const host = window as typeof window & { __phaseListReturn?: {
              timing: { domMs: number | null; firstFrameMs: number | null; addEnabledMs: number | null; rowEnabledMs: number | null }; observer: MutationObserver;
            } };
            const measurement = host.__phaseListReturn!;
            measurement.observer.disconnect();
            delete host.__phaseListReturn;
            return measurement.timing;
          });
          await test.info().attach(`editing-save-${kind}-${viewport.name}`, { body: JSON.stringify(saveTiming), contentType: "application/json" });
        } catch (error) {
          await test.info().attach(`editing-save-diagnostic-error-${kind}-${viewport.name}`, {
            body: String(error), contentType: "text/plain",
          }).catch(() => {});
          if (!workflowFailed) throw error;
        }
      }
      expect(commands).toHaveLength(3);
      const row = kind === "scope" ? afterReapply.items.find(row => row.id === editedId)!
        : afterReapply.phases.find(row => row.id === editedId && row.isCurrent)!;
      expect(commands[2]).toMatchObject({ action: kind === "scope" ? "scope.revise" : "phase.revise", baseRevisionId: row.revisionId,
        patch: kind === "scope" ? { title: "Final proposal after reapply" } : { name: "Final proposal after reapply" } });
      if (commands[2]?.action === "scope.revise" || commands[2]?.action === "phase.revise") expect(Object.keys(commands[2].patch)).toEqual([kind === "scope" ? "title" : "name"]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      expect(errors).toEqual([]);
      const metrics = { fixture: "SYNTHETIC_ROUTE_DTO_3000_ITEMS_AND_3000_CURRENT_PHASES", kind, viewport, openMs, reloadMs, reapplyMs, saveTiming,
        initialTyping, reloadTyping, reapplyTyping, allParentOptionsChecked: true, historicalPhaseExcluded: true, freshBaseRevisionChecked: true,
        mutationResponsesSimulated: true, databaseWrites: false };
      await test.info().attach(`editing-performance-${kind}-${viewport.name}`, { body: JSON.stringify(metrics, null, 2), contentType: "application/json" });
      const directory = process.env.BROWSER_EVIDENCE_DIR;
      if (directory) {
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, `editing-performance-${kind}-${viewport.name}.json`), JSON.stringify(metrics, null, 2));
      }
      // Preserve measured evidence before asserting generous CI bounds. These
      // detect gross regressions; actual interactive timings still need review.
      for (const timing of [initialTyping, reloadTyping, reapplyTyping]) {
        expect(timing.totalMs).toBeLessThan(10_000);
        expect(timing.p95FrameMs).toBeLessThan(1_000);
      }
      expect(openMs).toBeLessThan(kind === "phase" ? phaseListBudgetMs : 10_000);
      for (const duration of [reloadMs, reapplyMs]) expect(duration).toBeLessThan(10_000);
    });
  }
}

test("the item editor refuses completion above 100 before saving", { tag: "@core" }, async ({ page }) => {
  const id = await selectProject(page, "DEMO-EDIT-A11Y");
  const current = await snapshot(page, id);
  await enterEdit(page, current.changeSets[0]!.id);
  await editItem(page, "Control logic");
  const editor = paneEditor(page, "Edit item");
  const completion = editor.getByLabel("Completion (%)", { exact: true });
  const save = editor.getByRole("button", { name: "Save item", exact: true });
  await completion.fill("99.99");
  await expect(save).toBeEnabled();

  const posts: string[] = [];
  await page.route(`**/api/projects/${id}/editing`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    posts.push(route.request().method());
    await route.abort();
  });
  for (const rejected of ["101", "100.01", "1000"]) {
    await completion.fill(rejected);
    await expect(completion).toHaveValue("99.99");
    await assertFieldError(completion, "Use a number from 0 to 100.");
    await expect(save).toBeDisabled();
    await completion.press("Enter");
    await expect(editor).toBeVisible();
  }
  expect(posts).toEqual([]);
  await completion.fill("100.00");
  await expect(completion).toHaveValue("100.00");
  await expect(completion).not.toHaveAttribute("aria-invalid", "true");
  await expect(save).toBeEnabled();
});

for (const viewport of [{ name: "numeric-desktop", width: 1920, height: 1080 }, { name: "numeric-laptop", width: 1280, height: 720 }]) {
  test(`exact percentages and immediate numeric restrictions at ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: viewport.width === 1920 ? "dark" : "light" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const id = await selectProject(page, "DEMO-EDIT-A11Y");
    const current = await snapshot(page, id);
    const original = structuredClone(current);
    const control = current.items.find(item => item.values.title === "Control logic")!;
    await page.route(`**/api/projects/${id}/editing`, async route => {
      if (route.request().method() === "GET") return route.fulfill({ json: current });
      const command = route.request().postDataJSON() as EditingCommand;
      // Only real preview may reach PostgreSQL; this scenario never writes fixture data.
      expect(command.action).toBe("estimate.preview");
      if (command.action === "estimate.preview") expect(command.values.inputsJson.commercialBufferRate).toBe("0.125");
      return route.continue();
    });
    await enterEdit(page, current.changeSets[0]!.id);
    await editItem(page, "Control logic", "Edit estimate");
    const buffer = page.getByLabel("Commercial buffer · %", { exact: true });
    const preview = page.getByRole("button", { name: "Validate calculation", exact: true });
    const save = page.getByRole("button", { name: "Save estimate", exact: true });
    const dialog = paneEditor(page, "Edit estimate");
    const footer = dialog.locator(".pane-editor__footer");
    await expect(footer.getByRole("button")).toHaveText(["Validate calculation", "Cancel", "Save estimate"]);
    // The former ≤722 px modal bound (D-134) in the pane (D-137 slice 9): the content column stays at most 720 px.
    // At 1920 the pane is docked at 720 + 40 px padding; at 1280 that does not fit beside the 520 px grid minimum, so
    // the D1 full-width view applies with the column centred. The footer actions end at the column's edge.
    await expect.poll(async () => (await estimateColumn(dialog)).full).toBe(viewport.width === 1280);
    const column = await estimateColumn(dialog);
    // Exactly 720 px of column (the header); the form is at most that (a scrolling body's scrollbar takes its width).
    expect(column.headerWidth).toBe(720);
    expect(column.width).toBeLessThanOrEqual(720);
    expect(column.width).toBeGreaterThan(700);
    expect(Math.abs(column.actionsRight - column.formRight)).toBeLessThan(16);
    if (viewport.width === 1920) {
      expect(column.paneWidth).toBe(760);
      expect(column.left).toBeLessThanOrEqual(21);
    } else {
      await expect(detailsPane(page).getByRole("button", { name: "Back to grid", exact: true })).toBeVisible();
      await expect(page.getByRole("treegrid")).toBeHidden();
      expect(column.left).toBeGreaterThan(200);
      // Centred, allowing for the body's scrollbar on the right.
      expect(Math.abs(column.left - column.right)).toBeLessThan(20);
    }
    expect((await buffer.boundingBox())!.width).toBeLessThan(150);
    const effort = page.getByLabel("Direct expected effort · h", { exact: true });
    expect((await effort.boundingBox())!.width).toBeLessThan(180);
    await effort.fill("40.001"); await expect(effort).toHaveValue("40"); await expect(preview).toBeDisabled();
    await effort.fill("40");
    const beforeScroll = await footer.boundingBox();
    await dialog.locator(".pane-editor__body").evaluate(node => { node.scrollTop = node.scrollHeight; });
    expect((await footer.boundingBox())!.y).toBe(beforeScroll!.y);
    await expect(buffer).toHaveValue("10");
    await expect(buffer.locator("..").getByText("%", { exact: true })).toBeVisible();
    await buffer.fill("12.5");
    await preview.click();
    await expect(page.getByRole("region", { name: "Calculation preview" })).toContainText("45");
    await expect(save).toBeEnabled();
    await expect(preview).toBeFocused();
    await expect(page.getByRole("group", { name: "Proposed effort totals" }).locator("strong")).toHaveText(["40", "0", "5", "45"]);
    await preview.press("Tab"); await expect(footer.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.keyboard.press("Tab"); await expect(save).toBeFocused();
    for (const invalid of ["12,5", "abc", "1e2", "-2", "+2", " 12", "12%", "1.2.3", "1000", "12.123", "12.12345"]) {
      await buffer.fill(invalid);
      await expect(buffer).toHaveValue("12.5");
      await expect(buffer).toHaveAttribute("aria-invalid", "true");
      await expect(preview).toBeDisabled();
      await expect(save).toBeDisabled();
      await buffer.fill("12.5");
      await expect(save).toBeEnabled();
    }
    await buffer.focus(); await buffer.press("End"); await buffer.pressSequentially("a");
    await expect(buffer).toHaveValue("12.5"); await expect(save).toBeDisabled();
    await buffer.fill("12.5");
    // A real ClipboardEvent exercises paste rejection without OS clipboard permissions.
    await buffer.evaluate(element => { const clipboardData = new DataTransfer(); clipboardData.setData("text/plain", "1,5"); element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true })); });
    await expect(buffer).toHaveValue("12.5"); await expect(save).toBeDisabled();
    await buffer.fill("12."); await expect(preview).toBeDisabled();
    await buffer.fill(""); await expect(preview).toBeDisabled();
    await buffer.fill("12.5"); await expect(save).toBeEnabled();
    await capture(page, viewport.name);
    if (viewport.width === 1280) {
      await page.setViewportSize({ width: 640, height: 360 });
      const compactFooter = await footer.boundingBox();
      expect(compactFooter!.y).toBeGreaterThanOrEqual(0);
      expect(compactFooter!.y + compactFooter!.height).toBeLessThanOrEqual(360);
      await expect(footer.getByRole("status")).toContainText("Preview ready.");
      expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await capture(page, "numeric-compact");
      await page.setViewportSize(viewport);
    }
    const allocation = page.getByLabel("Allocation 1 hours", { exact: true });
    await allocation.fill("39.999999"); await preview.click();
    await expect(page.getByRole("region", { name: "Calculation preview" })).toContainText("0.000001");
    await expect(save).toBeDisabled();
    await allocation.fill("40"); await preview.click(); await expect(save).toBeEnabled();
    // Equal values must not transfer rejected state between rows when removing one.
    await page.getByRole("button", { name: "Add allocation", exact: true }).click();
    await page.getByRole("button", { name: "Add allocation", exact: true }).click();
    await page.getByLabel("Allocation 2 hours", { exact: true }).fill("bad");
    await expect(preview).toBeDisabled();
    await page.getByRole("button", { name: "Remove allocation 2", exact: true }).click();
    await expect(page.getByLabel("Allocation 2 hours", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
    await expect(preview).toBeEnabled();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(footer).toHaveAttribute("inert", "");
    await preview.evaluate(node => node.focus());
    await expect(page.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
    await page.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(footer.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    // A saved value beyond the new entry limit is shown exactly and may remain unchanged.
    control.estimate!.values.inputsJson.commercialBufferRate = "10";
    control.estimate!.values.inputsJson.directEffortHours = "40.123450";
    await selectProject(page, "DEMO-EDIT-A11Y");
    await enterEdit(page, current.changeSets[0]!.id);
    await editItem(page, "Control logic", "Edit estimate");
    await expect(effort).toHaveValue("40.12345");
    await expect(effort).not.toHaveAttribute("aria-invalid", "true");
    await expect(buffer).toHaveValue("1000");
    await expect(buffer).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("The saved value is kept as-is.", { exact: false }).first()).toBeVisible();
    await buffer.fill("1001"); await expect(buffer).toHaveValue("1000"); await expect(preview).toBeDisabled();
    await buffer.fill("12.5"); await expect(preview).toBeEnabled();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await page.getByRole("button", { name: "Phases", exact: true }).click();
    await page.getByRole("button", { name: "Edit Implementation", exact: true }).click();
    await page.getByLabel("Start date", { exact: true }).fill("2026-11-02");
    const duration = page.getByLabel("Phase duration (days)", { exact: true });
    await duration.fill("5"); await expect(duration).toHaveValue("5");
    await expect(page.getByLabel("End date", { exact: true })).toHaveValue("2026-11-06");
    await expect(duration).not.toHaveAttribute("aria-invalid", "true");
    const position = page.getByLabel("Phase position", { exact: true });
    const savedPosition = await position.inputValue();
    for (const invalid of ["1.5", "1e2", "-1", "abc"]) {
      await position.fill(invalid); await expect(position).toHaveValue(savedPosition);
      await expect(position).toHaveAttribute("aria-invalid", "true");
      await position.fill(savedPosition);
    }
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    if (await page.getByRole("button", { name: "Discard changes", exact: true }).isVisible()) await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await page.unroute(`**/api/projects/${id}/editing`);
    expect(await snapshot(page, id)).toEqual(original);
    expect(errors).toEqual([]);
  });
}
