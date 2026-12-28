import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./attributed-test";
import { chooseChangeSet, expectWorkingChangeSet, paneEditor } from "./change-set";
import { editingBar, enterEditMode, expectMode, modeMenu, setTheme } from "./app-bar";
import { selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import type { CalculatorCatalogue } from "@/contracts/calculator-catalogue";
import type { EditingSnapshot } from "@/contracts/editing";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import { editingSnapshot } from "./browser-helpers";

test.use({ timezoneId: "America/New_York" });

for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }]) for (const theme of ["light", "dark"] as const) {
  test(`read-only calculators at ${viewport.width} × ${viewport.height}, ${theme}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
    const project = projects.find(row => row.code === "DEMO-LINE")!;
    const before: CalculatorCatalogue = await (await page.request.get(`/api/projects/${project.id}/calculators`)).json();
    const editing: EditingSnapshot = await editingSnapshot(page, project.id);
    await page.goto("/"); await selectProject(page, project.id); await setTheme(page, theme);
    await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
    await expect(detailsPane(page)).toBeVisible();
    await enterEditMode(page);
    const change = editing.changeSets[0]!;
    await chooseChangeSet(page, change.id);
    await page.getByRole("button", { name: "Editing: switch to Viewing", exact: true }).click();
    const writes: string[] = [];
    // Browser telemetry is expected; the read-only catalogue must issue no other writes.
    page.on("request", request => { if (!["GET", "HEAD", "OPTIONS"].includes(request.method()) && request.url().includes("/api/") && new URL(request.url()).pathname !== "/api/diagnostics/client-events") writes.push(request.url()); });
    await page.getByRole("button", { name: "Calculators", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Calculators", level: 1 })).toHaveClass(/sr-only/);
    await expect(page.getByRole("button", { name: "Calculators", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expectMode(page, "Viewing"); await expect(modeMenu(page)).toBeEnabled();
    await expect(page.locator(".message-stack").getByRole("note")).toHaveText(
      "Read-only. Switch to Editing to create or edit a draft calculator. Published versions cannot be changed.",
    );
    await expect(detailsPane(page)).toHaveCount(0);
    const list = page.getByRole("table", { name: "Calculator versions", exact: true });
    await expect(list.getByRole("row")).toHaveCount(before.models.length + 1);
    await expect(page.getByLabel("Calculator catalogue summary").locator("dt")).toHaveText(["Versions", "Offered for new estimates", "Not offered", "Lookup tables"]);
    const legacy = before.models.find(row => row.familyKey === "legacy_psp" && row.offeredForNewEstimates)!;
    const choice = page.getByRole("button", { name: `${legacy.name} · ${legacy.version}`, exact: true });
    await choice.focus(); await page.keyboard.press("Enter"); await expect(choice).toHaveAttribute("aria-pressed", "true");
    const details = page.getByRole("region", { name: `${legacy.name} · ${legacy.version}`, exact: true });
    for (const heading of ["Inputs", "Output components", "Rounding", "Lookup tables used"]) await expect(details.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(details).toContainText("Work package type"); await expect(details).toContainText("Expected effort");
    await expect(details).not.toContainText("LOCAL_UNVERIFIED");
    const reference = details.getByText("Implementation reference", { exact: true });
    await expect(reference).toBeHidden();
    await details.getByText("Technical details", { exact: true }).click();
    await expect(reference).toBeVisible();
    await expect(details.getByText(legacy.implementationReference, { exact: true })).toBeVisible();
    const publishedAt = legacy.publishedAt!;
    const published = details.locator("time");
    await expect(published).toHaveAttribute("title", publishedAt);
    await expect(published).toHaveText(new Intl.DateTimeFormat("en-GB", {
      dateStyle: "medium", timeStyle: "medium", timeZone: "America/New_York",
    }).format(new Date(publishedAt)));
    const entries = details.locator(".catalogue-entries").first(); await entries.locator("summary").click();
    await expect(entries.getByRole("table")).toBeVisible();
    await details.getByText("Stored definition (JSON)", { exact: true }).click();
    const raw = JSON.parse(await details.locator("pre").innerText());
    expect(raw).toEqual({ id: legacy.id, inputSchemaJson: legacy.inputSchemaJson, componentManifestJson: legacy.componentManifestJson, roundingManifestJson: legacy.roundingManifestJson });
    await expect(page.locator(".catalogue-workspace").getByRole("button", { name: /create|edit|publish|retire|copy|compare/i })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(audit.violations).toEqual([]);
    await page.getByRole("button", { name: /^Project:/ }).focus();
    for (const region of ["tabs", "messages", "toolbar", "grid", "status", "app-bar"]) {
      await page.keyboard.press("F6");
      expect(await page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-region]")?.dataset.region)).toBe(region);
    }
    const status = page.getByRole("contentinfo", { name: "Status bar" });
    await expect(status).toContainText(`${before.models.length} calculator versions · ${before.lookups.length} lookup versions`);
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await enterEditMode(page); await expect(editingBar(page)).toBeVisible(); await expectWorkingChangeSet(page, change.code ?? change.reasonCode);
    await expect(detailsPane(page)).toBeVisible();
    await page.getByRole("button", { name: "Calculators", exact: true }).click(); await expect(choice).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Estimates", exact: true }).click(); await expectMode(page, "Editing");
    const after = await (await page.request.get(`/api/projects/${project.id}/calculators`)).json();
    expect(after).toEqual(before); expect(writes).toEqual([]);
  });
}

test("calculator reads handle refresh focus, error/retry and empty state", async ({ page }) => {
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const project = projects.find(row => row.code === "DEMO-LINE")!;
  await page.goto("/"); await selectProject(page, project.id);
  await page.getByRole("button", { name: "Calculators", exact: true }).click();
  const refresh = page.getByRole("button", { name: "Refresh calculators", exact: true });
  await expect(page.getByRole("heading", { name: "Inputs", exact: true })).toBeVisible();
  let requests = 0, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/projects/${project.id}/calculators`, async route => { requests++; await held; await route.continue(); });
  await refresh.focus(); await page.keyboard.press("Enter"); await expect(refresh).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Enter"); await page.keyboard.press("Space"); await expect(refresh).toBeFocused(); expect(requests).toBe(1);
  release(); await expect(refresh).toHaveAttribute("aria-disabled", "false"); await expect(refresh).toBeFocused();
  await page.route(`**/api/projects/${project.id}/calculators`, route => route.fulfill({ status: 503, json: { error: { message: "Synthetic unavailable read" } } }));
  await refresh.click(); await expect(page.getByRole("alert").filter({ hasText: "Calculators could not be loaded" })).toContainText("Calculators could not be loaded");
  await page.route(`**/api/projects/${project.id}/calculators`, route => route.fulfill({ json: { project, sequence: project.changeSequence, models: [], lookups: [] } }));
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No calculator versions yet", exact: true })).toBeVisible();
});

test("the Calculators tab guards a dirty editor", { tag: "@core" }, async ({ page }) => {
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  await page.goto("/"); await selectProject(page, projects.find(row => row.code === "DEMO-LINE")!.id);
  await enterEditMode(page);
  await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  const chooser = paneEditor(page, "Choose a Change Set");
  if (await chooser.isVisible()) { await chooser.getByRole("radio").first().check(); await chooser.getByRole("button", { name: "Use and continue", exact: true }).click(); }
  const editor = paneEditor(page, "Edit item"); await expect(editor).toBeVisible();
  await editor.getByLabel("Title", { exact: true }).fill("Unsaved catalogue guard example");
  await page.getByRole("button", { name: "Calculators", exact: true }).click();
  const guard = page.getByRole("dialog"); await expect(guard).toBeVisible();
  await guard.getByRole("button", { name: "Keep editing", exact: true }).click(); await expect(editor).toBeVisible();
  await page.getByRole("button", { name: "Calculators", exact: true }).click();
  await guard.getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Inputs", exact: true })).toBeVisible();
});
