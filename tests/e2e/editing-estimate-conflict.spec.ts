import { chooseChangeSet, paneEditor, retirementReview } from "./change-set";
import { editingBar, ensureEditMode, expectMode } from "./app-bar";
import { expect, test, type Page, type Request } from "./attributed-test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { EditingCommand } from "../../src/contracts/editing";
import { selectProject as switchProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { editingSnapshot as snapshot } from "./browser-helpers";

const projectCode = "DEMO-EDIT-ESTIMATE-CONFLICT";
async function selectProject(page: Page) {
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  const project = projects.find((row: { code: string }) => row.code === projectCode);
  await switchProject(page, project.id);
  await expect(page.getByRole("button", { name: "Control logic", exact: true })).toBeVisible();
  return project.id as string;
}
async function openEditor(page: Page, changeSetId: string, title: string, action: string) {
  await ensureEditMode(page);
  await chooseChangeSet(page, changeSetId);
  await page.getByRole("button", { name: title, exact: true }).click();
  await detailsPane(page).getByRole("button", { name: action, exact: true }).click();
}
async function saved(page: Page) {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(detailsPane(page).locator(".pane-editor")).toHaveCount(0);
  await expectMode(page, "Editing");
  await expect(editingBar(page)).toBeVisible();
}
function command(request: Request, id: string): EditingCommand | null {
  return request.method() === "POST" && new URL(request.url()).pathname === `/api/projects/${id}/editing`
    ? request.postDataJSON() as EditingCommand : null;
}
async function preview(page: Page) {
  await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(page.getByRole("region", { name: "Calculation preview" })).toContainText("Allocation validation passed.");
  await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
}
async function capture(page: Page, name: string) {
  if (!process.env.BROWSER_EVIDENCE_DIR) return;
  await mkdir(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(process.env.BROWSER_EVIDENCE_DIR, name) });
}

test("estimate reapply preserves another editor's distinct input and retirement requires renewed confirmation", async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const id = await selectProject(page);
  const initial = await snapshot(page, id), changeSetId = initial.changeSets[0]!.id;
  const original = initial.items.find(row => row.values.title === "Control logic")!;
  expect(original.estimate!.expectedEffortHours).toBe("40.000000");
  expect(Number(original.estimate!.values.inputsJson.commercialBufferRate)).toBe(0.1);
  const other = await context.newPage(); other.on("pageerror", error => errors.push(error.message));
  await selectProject(other);
  const attempts: Extract<EditingCommand, { action: "estimate.revise" }>[] = [];
  other.on("request", request => { const value = command(request, id); if (value?.action === "estimate.revise") attempts.push(value); });

  await openEditor(page, changeSetId, "Control logic", "Edit estimate");
  await openEditor(other, changeSetId, "Control logic", "Edit estimate");
  await page.getByLabel("Commercial buffer · %", { exact: true }).fill("20");
  await other.getByLabel("Direct expected effort · h", { exact: true }).fill("48");
  await other.getByLabel("Allocation 1 hours", { exact: true }).fill("48");
  // Both proposals were previewed from the same saved revision before the first commit.
  await preview(other); await preview(page);
  await page.getByRole("button", { name: "Save estimate", exact: true }).click(); await saved(page);
  // The estimate editor is a details-pane activity (D-137 slice 9): a save returns to the work package's Calculation tab.
  await expect(detailsPane(page).getByRole("tab", { name: "Calculation", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(detailsPane(page).getByRole("tab", { name: "Calculation", exact: true })).toBeFocused();
  const firstSaved = (await snapshot(page, id)).items.find(row => row.id === original.id)!;
  expect(firstSaved.estimate!.expectedEffortHours).toBe("40.000000");
  expect(firstSaved.estimate!.commercialBufferHours).toBe("8.000000");

  const staleResponse = other.waitForResponse(response => command(response.request(), id)?.action === "estimate.revise");
  await other.getByRole("button", { name: "Save estimate", exact: true }).click();
  expect((await staleResponse).status()).toBe(409);
  const conflict = paneEditor(other, "Edit estimate").getByRole("alert", { name: "Edit conflict" });
  await expect(conflict).toBeVisible();
  // Reload and reapply stay next to the conflict; the footer keeps Preview → Cancel → Save with Save disabled.
  await expect(paneEditor(other, "Edit estimate").locator(".pane-editor__footer").getByRole("button")).toHaveText(["Validate calculation", "Cancel", "Save estimate"]);
  await expect(paneEditor(other, "Edit estimate").locator(".pane-editor__footer")).toContainText("Resolve the conflict above before continuing.");
  await expect(conflict).toContainText("Originally loaded");
  await expect(conflict).toContainText("Your proposal");
  await expect(conflict).toContainText("Current saved value");
  expect((await snapshot(other, id)).sequence).toBe(initial.sequence + 1);
  await capture(other, "editing-estimate-conflict.png");

  await other.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
  await expect(conflict).toHaveCount(0);
  await expect(other.getByLabel("Direct expected effort · h", { exact: true })).toHaveValue("48");
  await expect(other.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("48");
  await expect(other.getByLabel("Commercial buffer · %", { exact: true })).toHaveValue("20");
  await expect(other.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
  expect((await snapshot(other, id)).sequence).toBe(initial.sequence + 1);
  await preview(other);
  await expect(other.getByRole("region", { name: "Calculation preview" })).toContainText("57.6");
  await capture(other, "editing-estimate-reapplied-preview.png");
  await other.getByRole("button", { name: "Save estimate", exact: true }).click(); await saved(other);
  const reapplied = await snapshot(other, id), final = reapplied.items.find(row => row.id === original.id)!;
  expect(reapplied.sequence).toBe(initial.sequence + 2);
  expect(final.estimate!.revisionNumber).toBe(original.estimate!.revisionNumber + 2);
  expect(final.estimate!.expectedEffortHours).toBe("48.000000");
  expect(final.estimate!.commercialBufferHours).toBe("9.600000");
  expect(final.estimate!.quotedEffortHours).toBe("57.600000");
  expect(final.estimate!.values.allocations[0]!.hours).toBe("48.000000");
  expect(Number(final.estimate!.values.inputsJson.commercialBufferRate)).toBe(0.2);
  expect(final.values).toEqual(original.values);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]!.baseRevisionId).toBe(original.estimate!.revisionId);
  expect(attempts[1]!.baseRevisionId).toBe(firstSaved.estimate!.revisionId);
  expect(attempts[1]!.requestId).not.toBe(attempts[0]!.requestId);

  // A reviewed retirement selection must remain fixed until explicit refresh.
  let retirementPreviews = 0;
  page.on("request", request => { if (command(request, id)?.action === "retirement.preview") retirementPreviews++; });
  await openEditor(page, changeSetId, "Retirement practice", "Retire item");
  // The retirement review is a wide details-pane activity (D-137 slice 10) with the D-135 footer
  // Refresh preview → Cancel → Confirm retirement, the confirmation submitting the review form.
  const retirement = retirementReview(page);
  await expect(retirement).toContainText("2 scope items · 1 active estimate");
  const retirementFooter = retirement.locator(".pane-editor__footer");
  await expect(retirementFooter.getByRole("button")).toHaveText(["Refresh preview", "Cancel", "Confirm retirement"]);
  await expect(retirementFooter.getByRole("button", { name: "Confirm retirement", exact: true })).toHaveAttribute("form", (await retirement.locator("form").getAttribute("id"))!);
  const confirmation = page.getByLabel("I reviewed every listed item and understand that retirement cannot be undone.", { exact: true });
  await confirmation.check();
  await expect(page.getByRole("button", { name: "Confirm retirement", exact: true })).toBeEnabled();
  expect(retirementPreviews).toBe(1);
  await openEditor(other, changeSetId, "Practice work package", "Edit item");
  await other.getByLabel("Title", { exact: true }).fill("Updated practice package");
  await other.getByRole("button", { name: "Save item", exact: true }).click(); await saved(other);

  const staleRetirement = page.waitForResponse(response => command(response.request(), id)?.action === "scope.retire");
  await page.getByRole("button", { name: "Confirm retirement", exact: true }).click();
  expect((await staleRetirement).status()).toBe(409);
  await expect(retirement).toContainText("The project changed after this preview");
  await expect(page.getByRole("button", { name: "Confirm retirement", exact: true })).toBeDisabled();
  expect(retirementPreviews).toBe(1);
  const afterConflict = await snapshot(other, id);
  expect(afterConflict.sequence).toBe(initial.sequence + 3);
  expect(afterConflict.items.some(row => row.values.title === "Updated practice package")).toBe(true);
  await page.getByRole("button", { name: "Refresh retirement preview", exact: true }).click();
  await expect(retirement).toContainText("Updated practice package");
  await expect(confirmation).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Confirm retirement", exact: true })).toBeDisabled();
  expect(retirementPreviews).toBe(2);
  await confirmation.check();
  await expect(page.getByRole("button", { name: "Confirm retirement", exact: true })).toBeEnabled();
  // Explicit refresh invalidates consent even when the returned membership is unchanged.
  await page.getByRole("button", { name: "Refresh preview", exact: true }).click();
  await expect(confirmation).not.toBeChecked();
  await expect(confirmation).toBeEnabled();
  await expect(page.getByRole("button", { name: "Confirm retirement", exact: true })).toBeDisabled();
  expect(retirementPreviews).toBe(3);
  await capture(page, "editing-retirement-renewed-review.png");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(retirement).toBeHidden();
  expect((await snapshot(other, id)).sequence).toBe(initial.sequence + 3);
  expect(errors).toEqual([]);
});
