import { expect, type Locator, type Page } from "@playwright/test";
import { editingBar } from "./app-bar";
import { detailsPane } from "./details-pane";
import { savedNotice } from "./browser-helpers";

/**
 * Shared helpers for the D-137 slice 8 Change Set chooser and pane editors (ADR-075 §3.5, §3.10). The amber bar
 * reads "Editing as <name> · Change Set <code> · Change" (or "Reason for change: none chosen yet · Choose reason"); its button opens the
 * chooser as a details-pane activity, replacing the former bar select labelled "Change Set" and its "New Change Set"
 * button. Edit actions without a chosen Change Set open the chooser first and resume after the choice. The item
 * editor (Edit item, Add group, Add work package), the chooser and New Change Set are pane activities: labelled
 * regions inside the "Details" region, named by their title. The estimate editor (slice 9), the phase list "Project
 * phases", the phase editor ("Add phase", "Edit phase") and the retirement review "Retire scope" (slice 10) are pane
 * activities too; Project setup stays a native modal.
 */

/** The amber bar's Change Set button: "Choose reason" before a choice, "Change" after one. */
export function changeSetButton(page: Page): Locator {
  return editingBar(page).getByRole("button", { name: /^(Choose reason|Change)$/ });
}

/**
 * A details-pane editor activity by its title: "Choose a Change Set", "New Change Set", "Edit item", "Add group",
 * "Add work package", "Edit estimate", "Create estimate", "Project phases", "Add phase", "Edit phase", "Retire scope".
 */
export function paneEditor(page: Page, title: string): Locator {
  return detailsPane(page).getByRole("region", { name: title, exact: true });
}

/** The Change Set chooser in the details pane. */
export function changeSetChooser(page: Page): Locator {
  return paneEditor(page, "Choose a Change Set");
}

/** In an open chooser (from the bar or from an edit action), select the Change Set with this id and confirm. */
export async function pickChangeSet(page: Page, changeSetId: string) {
  const chooser = changeSetChooser(page);
  await expect(chooser).toBeVisible();
  await chooser.locator(`input[type="radio"][value="${changeSetId}"]`).check();
  await chooser.getByRole("button", { name: /^(Use Change Set|Use and continue)$/ }).click();
  await expect(chooser).toBeHidden();
}

/** Opens the chooser from the amber bar and makes the Change Set with this id the working Change Set. */
export async function chooseChangeSet(page: Page, changeSetId: string) {
  await changeSetButton(page).click();
  await pickChangeSet(page, changeSetId);
}

/** The amber bar names the working Change Set by its code (or its reason when it has no code). */
export async function expectWorkingChangeSet(page: Page, name: string) {
  await expect(editingBar(page)).toContainText(`Change Set ${name}`);
}

/**
 * Opens New Change Set from the chooser (opening the chooser from the bar first when it is not open), fills it and
 * creates it. Returns the new Change Set's id from the save response.
 */
export async function createChangeSet(page: Page, values: { code?: string; reason?: string; internal: string; customer?: string }): Promise<string> {
  const chooser = changeSetChooser(page);
  if (!(await chooser.isVisible())) await changeSetButton(page).click();
  await chooser.getByRole("button", { name: "New Change Set", exact: true }).click();
  const editor = paneEditor(page, "New Change Set");
  if (values.code !== undefined) await editor.getByLabel("Change Set code", { exact: true }).fill(values.code);
  if (values.reason !== undefined) await editor.getByLabel("Change reason", { exact: true }).selectOption(values.reason);
  await editor.getByLabel("Internal reason", { exact: true }).fill(values.internal);
  if (values.customer !== undefined) await editor.getByLabel("Customer explanation (optional)", { exact: true }).fill(values.customer);
  const created = page.waitForResponse(response => response.request().method() === "POST" && /\/api\/projects\/[^/]+\/editing$/.test(response.url()));
  await editor.getByRole("button", { name: "Create Change Set", exact: true }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  await expect(editor).toBeHidden();
  await expect(chooser).toBeHidden();
  return (await response.json()).entityId as string;
}

/** The project phase list in the details pane (D-137 slice 10). */
export function phaseList(page: Page): Locator {
  return paneEditor(page, "Project phases");
}

/** The retirement review in the details pane (D-137 slice 10). */
export function retirementReview(page: Page): Locator {
  return paneEditor(page, "Retire scope");
}

/**
 * A phase save returns to the phase list with "Saved." in the message stack (ADR-075 §4.10). Waits until the list is
 * current again (Add phase enabled), so a following read sees the committed phase.
 */
export async function expectPhaseListAfterSave(page: Page) {
  await expect(paneEditor(page, "Add phase").or(paneEditor(page, "Edit phase"))).toHaveCount(0);
  await expect(phaseList(page)).toBeVisible();
  await expect(savedNotice(page)).toBeVisible();
  await expect(phaseList(page).getByRole("button", { name: "Add phase", exact: true })).toBeEnabled();
}
