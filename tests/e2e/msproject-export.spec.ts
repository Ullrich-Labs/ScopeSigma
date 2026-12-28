import AxeBuilder from "@axe-core/playwright";
import { readFile } from "node:fs/promises";
import { expect, test } from "./attributed-test";
import { selectProject } from "./project-switcher";
import { readXlsxParts } from "../../src/application/xlsx-parts-fixture";

const sheetXml = (bytes: Buffer) => readXlsxParts(bytes).get("xl/worksheets/sheet1.xml")!;

// #937 (D-215 / ADR-113): Export to MS Project on the seeded DEMO-JIRA project (synthetic-jira-workspace.ts), read-only.
for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }]) {
  test(`downloads the MS Project workbook for the whole project and ticked groups at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const projects = await (await page.request.get("/api/projects")).json();
    const projectId: string = projects.find((project: { code: string }) => project.code === "DEMO-JIRA").id;
    const sequence = async () => (await (await page.request.get(`/api/projects/${projectId}/scope`)).json()).project.changeSequence as number;
    const before = await sequence();
    await selectProject(page, projectId);
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("button", { name: "Export to MS Project…" }).click();
    const dialog = page.getByRole("dialog", { name: "Export to MS Project" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("note")).toContainText("ScopeSigma first import");
    await expect(dialog.getByRole("radio", { name: /Whole project/ })).toBeChecked();
    // Whole project: 5 groups, 9 work packages (one retired, kept as "Removed in ScopeSigma").
    await expect(dialog.locator(".jira-export-totals")).toHaveText("5 summary tasks, 9 tasks, 62.75 hours · 1 row removed in ScopeΣ");
    await expect(dialog.getByRole("status")).toHaveText("Ready to export 5 summary tasks, 9 tasks, 62.75 hours.");
    const download = dialog.getByRole("button", { name: "Download for MS Project (.xlsx)" });
    await expect(download).not.toHaveAttribute("aria-disabled", "true");
    if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/msproject-export-${viewport.width}.png` });
    expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);

    const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
    expect(file.suggestedFilename()).toMatch(/^ScopeSigma-msproject-DEMO-JIRA-\d{8}T\d{6}Z\.xlsx$/);
    const sheet = sheetXml(await readFile((await file.path())!));
    expect(sheet).toContain("<t xml:space=\"preserve\">ScopeSigma ID</t>");
    expect(sheet).toContain("Retired feeder");
    expect(sheet).toContain("Removed in ScopeSigma");
    expect(sheet).toContain('<autoFilter ref="A1:M15"/>');
    await expect(dialog.getByRole("status")).toContainText("download started.");

    // Ticked groups: nothing ticked blocks the download; a sub-group exports with its parent as a summary row.
    await dialog.getByRole("radio", { name: /Ticked groups/ }).check();
    await expect(dialog.getByText("1 work package is outside any group and only exported with the whole project.")).toBeVisible();
    await expect(download).toHaveAttribute("aria-disabled", "true");
    await expect(download).toHaveAccessibleDescription("Tick at least one group.");
    // The group list collapses and expands like the Jira export's (#1040), without an Epic tick.
    await expect(dialog.getByRole("checkbox", { name: /^Sealing/ })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Expand all" }).click();
    await expect(dialog.getByRole("checkbox", { name: /^Epic/ })).toHaveCount(0);
    await dialog.getByRole("checkbox", { name: /^Sealing/ }).check();
    await expect(dialog.getByRole("checkbox", { name: /^Glue unit/ })).toBeDisabled();
    await expect(dialog.locator(".jira-export-totals")).toHaveText("3 summary tasks, 1 task, 24 hours");
    const [partial] = await Promise.all([page.waitForEvent("download"), download.click()]);
    const partialSheet = sheetXml(await readFile((await partial.path())!));
    expect(partialSheet).toContain("Packaging");
    expect(partialSheet).not.toContain("Pallet wrapper");
    expect(partialSheet).toContain('<autoFilter ref="A1:M5"/>');
    if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/msproject-export-groups-${viewport.width}.png` });

    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);
    // Read-only: the export changed nothing in the project.
    expect(await sequence()).toBe(before);
  });
}
