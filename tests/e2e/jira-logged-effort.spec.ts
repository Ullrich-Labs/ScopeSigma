import type { EditingSnapshot } from "@/contracts/editing";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import { expect, test } from "./attributed-test";
import { primaryTab } from "./browser-helpers";
import { enterEditMode } from "./app-bar";
import { detailsPane } from "./details-pane";
import { chooseChangeSet } from "./change-set";
import { selectProject } from "./project-switcher";

const action = "Read logged effort from Jira";

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "laptop", width: 1280, height: 720 },
]) {
  test(`previews a Jira file and saves selected actual effort with the keyboard at ${viewport.name} width`, { tag: "@smoke" }, async ({ page, request }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const projects: WorkspaceProject[] = await (await request.get("/api/projects")).json();
    const project = projects.find(item => item.code === `DEMO-EDIT-JIRA-${viewport.name.toUpperCase()}`)!;
    const snapshot: EditingSnapshot = await (await request.get(`/api/projects/${project.id}/editing`)).json();
    const control = snapshot.items.find(item => item.values.title === "Control logic")!;
    const lower = snapshot.items.find(item => item.values.title === "Interface integration")!;
    const unchanged = snapshot.items.find(item => item.values.title === "Practice work package")!;
    const changeSetId = snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id;
    for (const [item, actualEffortHours] of [[control, "6.999999"], [lower, "9"], [unchanged, "4"]] as const) {
      const initial = await request.post(`/api/projects/${project.id}/editing`, {
        headers: { "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Browser workflow author" },
        data: { action: "scope.revise", requestId: crypto.randomUUID(), changeSetId, scopeItemId: item.id,
          baseRevisionId: item.revisionId, patch: { actualEffortHours } },
      });
      expect(initial.ok(), await initial.text()).toBe(true);
    }
    await page.goto("/");
    await selectProject(page, project.id);
    const exportMenu = page.getByRole("button", { name: "Export", exact: true });
    const importMenu = page.getByRole("button", { name: "Import", exact: true });
    await expect(importMenu).toHaveCount(0);
    const importAction = page.getByRole("button", { name: action + "…", exact: true });
    await exportMenu.press("Enter");
    await expect(page.getByRole("group", { name: "Export", exact: true }).getByRole("button", { name: "Export to Jira…", exact: true })).toBeVisible();
    await expect(importAction).toHaveCount(0);
    await page.keyboard.press("Escape");
    await enterEditMode(page);
    await chooseChangeSet(page, changeSetId);
    await exportMenu.press("Enter");
    await expect(importAction).toHaveCount(0);
    await page.keyboard.press("Escape");
    const importLabel = importMenu.locator(".import-menu__label");
    const importTip = importMenu.locator(".control-tip");
    if (viewport.width < 1440) {
      await expect(importLabel).toBeHidden();
      await page.getByRole("button", { name: "Refresh", exact: true }).press("Tab");
      await expect(importMenu).toBeFocused();
      await expect(importTip).toBeVisible();
      await expect(importTip).toHaveText("Import");
    } else await expect(importLabel).toBeVisible();
    await importMenu.press("Enter");
    await expect(importTip).toBeHidden();
    await expect(page.getByRole("group", { name: "Import", exact: true }).getByRole("button", { name: action + "…", exact: true })).toBeEnabled();
    await expect(importAction).toBeFocused();
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog", { name: action });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/^Export your whole Jira project as CSV/)).toBeVisible();
    await expect(dialog.getByText(/a single epic, sprint or date range/)).toBeVisible();
    const file = dialog.getByRole("button", { name: "Choose file", exact: true });
    await expect(file).toBeFocused();
    const preview = dialog.getByRole("button", { name: "Preview Jira file", exact: true });
    await expect(preview).toBeDisabled();
    await expect(preview).toHaveCSS("opacity", "0.45");
    const [filePicker] = await Promise.all([page.waitForEvent("filechooser"), file.press("Enter")]);
    // Jira descriptions can put an export above the ordinary JSON cap without affecting its totals.
    const description = "x".repeat(30 * 1024);
    const csv = Buffer.from([
      "Summary,Issue key,Issue id,Time Spent,Σ Time Spent,Labels,Labels,Description",
      `Design logic,SYN-1,10001,3600,28800,phase-Design,wpid-${control.id},`,
      `Build logic,SYN-2,10002,21600,,phase-Build,wpid-${control.id},`,
      `Interfaces,SYN-3,10003,14400,,phase-Build,wpid-${lower.id},`,
      `Practice,SYN-4,10004,14400,,phase-Build,wpid-${unchanged.id},`,
      "Design epic,SYN-14,10014,7200,28800,phase-Design,grpid-synthetic-group,",
      ...Array.from({ length: 9 }, (_, index) =>
        `No time logged,SYN-${index + 5},${10005 + index},,,phase-Build,wpid-${control.id},${description}`),
    ].join("\r\n"));
    expect(csv.length).toBeGreaterThan(256 * 1024);
    await filePicker.setFiles({ name: "jira-export.csv", mimeType: "text/csv", buffer: csv });

    const save = dialog.getByRole("button", { name: "Save actual effort", exact: true });
    await expect(save).toBeDisabled();
    await expect(preview).toBeEnabled();
    await expect(preview).toHaveCSS("opacity", "1");
    await preview.press("Enter");
    await expect(dialog.getByRole("heading", { name: "Preview", exact: true })).toBeFocused();
    await expect(dialog.getByText("The file includes time logged directly on 1 epic. That time is skipped.", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Problem rows" })).toHaveCount(0);
    const selected = dialog.getByRole("checkbox", { name: /Save .*Control logic/ });
    const lowerBox = dialog.getByRole("checkbox", { name: /Interface integration.*Lower than recorded/ });
    await expect(selected).toBeChecked();
    await expect(lowerBox).not.toBeChecked();
    const controlRow = dialog.getByRole("row", { name: /Control logic/ });
    await expect(controlRow.getByRole("cell", { name: "7", exact: true })).toHaveCount(2);
    await expect(controlRow.getByText("Already recorded")).toHaveCount(0);
    await expect(dialog.getByText("Lower than recorded", { exact: true })).toBeVisible();

    await page.keyboard.press("Escape");
    const keep = dialog.getByRole("button", { name: "Keep editing", exact: true });
    await expect(keep).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(selected).toBeChecked();
    const saveAll = dialog.getByRole("checkbox", { name: /^Save all changes/ });
    const unchangedRow = dialog.getByRole("row", { name: /Practice work package/ });
    await expect(unchangedRow.getByText("Already recorded")).toBeVisible();
    await expect(unchangedRow.getByRole("checkbox")).toHaveCount(0);
    await expect(saveAll).toHaveJSProperty("indeterminate", true);
    await expect(saveAll).toHaveAccessibleName("Save all changes (1 of 2 selected)");

    await saveAll.press("Space");
    await expect(saveAll).toBeChecked();
    await expect(lowerBox).toBeChecked();
    await expect(saveAll).toHaveAccessibleName("Save all changes (2 of 2 selected)");
    await expect(unchangedRow.getByRole("checkbox")).toHaveCount(0);
    await expect(dialog.getByText("Lower than recorded", { exact: true })).toBeVisible();

    await saveAll.press("Space");
    await expect(saveAll).not.toBeChecked();
    await expect(selected).not.toBeChecked();
    await expect(lowerBox).not.toBeChecked();
    await expect(saveAll).toHaveAccessibleName("Save all changes (0 of 2 selected)");
    await expect(dialog.getByRole("status").filter({ hasText: "No changes selected." })).toBeVisible();
    await expect(save).toBeDisabled();

    await selected.press("Space");
    await expect(saveAll).toHaveJSProperty("indeterminate", true);
    await expect(saveAll).toHaveAccessibleName("Save all changes (1 of 2 selected)");

    await save.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(importMenu).toBeFocused();
    await page.getByRole("button", { name: "Control logic", exact: true }).press("Enter");
    await expect(detailsPane(page).locator("dl > div").filter({ hasText: /^Actual effort/ })).toContainText("7 h");
    await primaryTab(page, "Progress").press("Enter");
    await expect(page.locator('dl[aria-label="Progress summary"]')).toContainText(/Hours spent\s*20\s*h\s*of/);
  });
}

test("previews skipped epic time at 1920×1080", async ({ page, request }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const projects: WorkspaceProject[] = await (await request.get("/api/projects")).json();
  const project = projects.find(item => item.code === "DEMO-EDIT-JIRA-DESKTOP")!;
  const snapshot: EditingSnapshot = await (await request.get(`/api/projects/${project.id}/editing`)).json();
  await page.goto("/");
  await selectProject(page, project.id);
  await enterEditMode(page);
  await chooseChangeSet(page, snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("button", { name: action + "…", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: action });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "jira-export.csv", mimeType: "text/csv",
    buffer: Buffer.from("Issue key,Time Spent,Labels\nSYN-1,7200,grpid-synthetic-group"),
  });
  await dialog.getByRole("button", { name: "Preview Jira file", exact: true }).click();
  await expect(dialog.getByText("The file includes time logged directly on 1 epic. That time is skipped.", { exact: true })).toBeInViewport();
  await expect(dialog.getByRole("button", { name: "Save actual effort", exact: true })).toBeDisabled();
});
