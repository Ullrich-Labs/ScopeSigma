import { expect, test } from "./attributed-test";
import { enterEditMode, setTheme } from "./app-bar";
import { chooseChangeSet, paneEditor } from "./change-set";
import { detailsPane } from "./details-pane";
import { createPracticeProject, editingSnapshot } from "./browser-helpers";
import type { EditingCommand } from "@/contracts/editing";

const cases = [
  { family: "service", name: "Service", totals: ["20", "0", "2", "22"], expected: "20.000000", quoted: "22.000000" },
  { family: "admin_duration", name: "Admin duration", totals: ["40", "0", "0", "40"], expected: "40.000000", quoted: "40.000000" },
] as const;
// Each form at desktop and compact-laptop widths (#598, #920).
const layouts = [
  { viewport: { width: 1920, height: 1080 }, theme: "light" },
  { viewport: { width: 1280, height: 720 }, theme: "dark" },
] as const;

for (const { family, name, totals, expected, quoted } of cases) for (const { viewport, theme } of layouts) {
  test(`apply the ${name} calculator and inspect the saved calculation at ${viewport.width}px in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const projectId = await createPracticeProject(page);
    await setTheme(page, theme);
    await enterEditMode(page);
    const before = await editingSnapshot(page, projectId);
    const model = before.models.find(row => row.familyKey === family && row.editable)!;
    expect(model, `${name} model offered`).toBeTruthy();
    const selection = before.items.find(row => row.values.title === "Control logic")!;
    await chooseChangeSet(page, before.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
    await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true }).click();
    const editor = paneEditor(page, "Edit estimate");
    await editor.getByLabel("Calculator version", { exact: true }).selectOption(model.id);
    if (family === "service") {
      await editor.getByLabel("Base hours · h", { exact: true }).fill("10");
      await expect(editor.getByLabel("Complexity", { exact: true })).toHaveValue("MEDIUM");
      await editor.getByLabel("FTE count", { exact: true }).fill("2");
      await editor.getByLabel("Machine time needed", { exact: true }).selectOption("yes");
      await editor.getByLabel("Commercial mode", { exact: true }).selectOption("FIXED");
      await editor.getByLabel("Commercial buffer · %", { exact: true }).fill("10");
    } else {
      await editor.getByLabel("Hours per week · h", { exact: true }).fill("40");
      await editor.getByLabel("Duration · working days", { exact: true }).fill("10");
      await editor.getByLabel("Share of duration · %", { exact: true }).fill("50");
    }
    await editor.getByLabel("Allocation 1 target", { exact: true }).selectOption(`${family}/expected`);
    await editor.getByLabel("Allocation 1 hours", { exact: true }).fill(totals[0]);
    const [preview] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/${projectId}/editing`
        && response.request().method() === "POST"
        && (response.request().postDataJSON() as EditingCommand).action === "estimate.preview"),
      editor.getByRole("button", { name: "Validate calculation", exact: true }).click(),
    ]);
    expect(preview.status(), `${name} preview response`).toBe(200);
    await expect(editor.getByRole("group", { name: "Proposed effort totals" }).locator("strong")).toHaveText([...totals]);
    if (family === "service") await expect(editor.getByText(/Machine time \(for reference only\): 11 h/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await editor.getByRole("button", { name: "Save estimate", exact: true }).click();
    await expect(editor).toBeHidden();
    const after = await editingSnapshot(page, projectId);
    expect(after.items.find(row => row.id === selection.id)?.estimate).toMatchObject({
      expectedEffortHours: expected, contingencyHours: "0.000000", quotedEffortHours: quoted, values: { modelVersionId: model.id },
    });
    await detailsPane(page).getByRole("tab", { name: "Calculation", exact: true }).click();
    await expect(detailsPane(page).getByText(name, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Calculators", exact: true }).click();
    await expect(page.getByRole("row", { name: new RegExp(`${name}.*Offered`) })).toBeVisible();
  });
}