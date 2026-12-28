import { expect, test } from "./attributed-test";
import { enterEditMode, setTheme } from "./app-bar";
import { chooseChangeSet, paneEditor } from "./change-set";
import { detailsPane } from "./details-pane";
import { createPracticeProject, editingSnapshot } from "./browser-helpers";
import type { EditingCommand, EditingSnapshot } from "@/contracts/editing";

for (const { viewport, theme } of [{ viewport: { width: 1920, height: 1080 }, theme: "light" }, { viewport: { width: 1280, height: 720 }, theme: "dark" }] as const) {
  test(`apply PERT and inspect the saved calculation at ${viewport.width}px in ${theme} mode`, { tag: "@smoke" }, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const projectId = await createPracticeProject(page);
    await setTheme(page, theme);
    await enterEditMode(page);
    const before = await editingSnapshot(page, projectId);
    const model = before.models.find(row => row.familyKey === "pert" && row.editable)!;
    const selection = before.items.find(row => row.values.title === "Control logic")!;
    await chooseChangeSet(page, before.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
    await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true }).click();
    const editor = paneEditor(page, "Edit estimate");
    await editor.getByLabel("Calculator version", { exact: true }).selectOption(model.id);
    await expect(editor.getByLabel("Confidence level", { exact: true })).toHaveValue("P80");
    await editor.getByRole("button", { name: "Add line", exact: true }).click();
    await expect(editor.getByLabel("Line 2 optimistic hours", { exact: true })).toBeVisible();
    expect(await editor.locator(".pert-estimate-line").evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await editor.getByRole("button", { name: "Remove line 2", exact: true }).click();
    await editor.getByLabel("Line 1 label", { exact: true }).fill("Wiring");
    await editor.getByLabel("Line 1 optimistic hours", { exact: true }).fill("8");
    await editor.getByLabel("Line 1 most likely hours", { exact: true }).fill("10");
    await editor.getByLabel("Line 1 pessimistic hours", { exact: true }).fill("18");
    await editor.getByLabel("Allocation 1 target", { exact: true }).selectOption("pert/expected");
    await editor.getByLabel("Allocation 1 hours", { exact: true }).fill("11");
    const [preview] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/${projectId}/editing`
        && response.request().method() === "POST"
        && (response.request().postDataJSON() as EditingCommand).action === "estimate.preview"),
      editor.getByRole("button", { name: "Validate calculation", exact: true }).click(),
    ]);
    expect(preview.status(), "PERT preview response").toBe(200);
    await expect(editor.getByRole("group", { name: "Proposed effort totals" }).locator("strong")).toHaveText(["11", "1.402667", "0", "12.402667"]);
    await editor.getByText("Proposed breakdown and calculation details", { exact: true }).click();
    await expect(editor.locator(".record-json")).toContainText('"z": "0.8416"');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await editor.getByRole("button", { name: "Save estimate", exact: true }).click();
    await expect(editor).toBeHidden();
    const after: EditingSnapshot = await editingSnapshot(page, projectId);
    expect(after.items.find(row => row.id === selection.id)?.estimate).toMatchObject({
      expectedEffortHours: "11.000000", contingencyHours: "1.402667", quotedEffortHours: "12.402667",
      values: { modelVersionId: model.id, inputsJson: { confidenceLevel: "P80" } },
    });
    await detailsPane(page).getByRole("tab", { name: "Calculation", exact: true }).click();
    await expect(detailsPane(page).getByText("PERT", { exact: true })).toBeVisible();
    await detailsPane(page).getByText("Technical details: full calculation trace", { exact: true }).click();
    await expect(detailsPane(page).locator("details[open]").filter({ hasText: "full calculation trace" })).toContainText("0.8416");
    await page.getByRole("button", { name: "Calculators", exact: true }).click();
    await expect(page.getByRole("row", { name: /PERT.*Offered/ })).toBeVisible();
  });
}
