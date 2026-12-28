import { chooseChangeSet, changeSetButton, changeSetChooser, paneEditor } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { editingBar, enterEditMode, enterViewMode, modeMenu, openAbout, openAppMenu, openDownloadBackup, openGuidedTour, openYourName, setTheme } from "./app-bar";
import AxeBuilder from "@axe-core/playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "./attributed-test";
import type { WorkspaceProject } from "../../src/contracts/scope-workspace";
import type { ProjectTransferDocument } from "../../src/contracts/project-transfer";
import type { EditingSnapshot } from "../../src/contracts/editing";
import { startTour, serializeTour, tourStorageKey } from "../../src/features/tour/tour-state";
import { projectPurgeTables } from "../../src/shared/project-purge-tables";
import { chooseProjectAction, selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { editingSnapshot } from "./browser-helpers";
import { textBelowMinimum } from "./text-size";

// Rule-based regression coverage, not a WCAG conformance or screen-reader claim.
// Read existing fixtures only; drafts/previews never commit or create projects.
// The full width/theme audit can be repeated with A2_AUDIT=after and
// A2_AUDIT_DIR pointing at an evidence directory outside Git.
const audit = process.env.A2_AUDIT;
const widths = audit ? [1920, 1440, 1280] : [1440];
const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", ...(audit ? ["best-practice"] : [])];

type AxeRunner = "legacy" | "standard";

function runnerFor(page: Page, screen: string): AxeRunner {
  // Framed pages and full audits use the standard runner. The tour overlay
  // also stays on standard. No tour-specific result difference was measured.
  return !audit && screen !== "tour-step" && page.frames().length === 1 ? "legacy" : "standard";
}

async function dismiss(page: Page) {
  const activity = detailsPane(page).locator(".pane-editor");
  if (await activity.isVisible()) await activity.getByRole("button", { name: /^(Cancel|Close)$/ }).focus();
  // Long audit clicks can leave the pointer over newly rendered field help
  // (Position in Add work package at 1280). Focus on Cancel does not dismiss
  // hover help: ADR-075 §5.4 gives its capture listener the first Escape.
  // Close that known inner layer, then still require keyboard editor dismissal.
  const help = page.getByRole("tooltip");
  if (await help.isVisible()) {
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
    if (await activity.count()) await expect(activity).toBeVisible();
  }
  await page.keyboard.press("Escape");
  const discard = page.getByRole("button", { name: "Discard changes", exact: true });
  if (await discard.isVisible()) await discard.click();
  // The phase editor's Escape returns to the phase list (D-137 slice 10); close the list too.
  const phases = paneEditor(page, "Project phases");
  if (await phases.isVisible()) await phases.getByRole("button", { name: "Close", exact: true }).click();
  if (await changeSetChooser(page).isVisible()) await changeSetChooser(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(activity).toBeHidden();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

async function scanScreen(target: Page, testInfo: TestInfo, screen: string, width: number, theme: "light" | "dark") {
  const started = performance.now();
  const runner = runnerFor(target, screen);
  const builder = new AxeBuilder({ page: target });
  if (runner === "legacy") {
    // axe.run checks the whole document. Smoke evidence needs full results
    // for violations and incomplete nodes.
    builder.setLegacyMode().options({ resultTypes: ["violations", "incomplete"] });
  }
  const result = await builder.withTags(tags).analyze();
  const durationMs = performance.now() - started;
  const violations = result.violations.map(rule => ({ ...rule, count: rule.nodes.length }));
  const observations = audit ? await target.evaluate(selectors => selectors.map(selector => {
    let element: Element | null = null;
    try { element = document.querySelector(selector); } catch { /* axe frame targets are retained in the raw result */ }
    if (!element) return { selector, missing: true };
    const ancestors = []; let node: Element | null = element;
    while (node) {
      const style = getComputedStyle(node), rect = node.getBoundingClientRect();
      ancestors.push({ tag: node.tagName, class: node.className, color: style.color, background: style.backgroundColor,
        opacity: style.opacity, overflow: style.overflow, width: rect.width, height: rect.height });
      node = node.parentElement;
    }
    const rect = element.getBoundingClientRect();
    return { selector, html: element.outerHTML, text: element.textContent, rect: rect.toJSON(), ancestors,
      centerStack: document.elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2).slice(0, 6).map(node => ({ tag: node.tagName, class: node.className, background: getComputedStyle(node).backgroundColor })) };
  }), [...new Set(result.incomplete.flatMap(rule => rule.nodes.flatMap(node => node.target.filter((selector): selector is string => typeof selector === "string"))))]) : undefined;
  const summary = { screen, width, theme, runner, durationMs, observations, violations, incomplete: result.incomplete.map(rule => ({ ...rule, count: rule.nodes.length })) };
  const directory = process.env.A2_AUDIT_DIR;
  if (directory) {
    await mkdir(directory, { recursive: true });
    await writeFile(`${directory}/${audit ?? "smoke"}-${width}-${theme}-${screen}.json`, JSON.stringify(summary, null, 2));
    if (audit) await target.screenshot({ path: `${directory}/${audit}-${width}-${theme}-${screen}.png` });
  }
  await testInfo.attach(screen, { body: JSON.stringify(summary), contentType: "application/json" });
  return summary;
}

function createScanner(page: Page, testInfo: TestInfo, width: number, theme: "light" | "dark") {
  const failures: unknown[] = [];
  const requestedScreens = audit && process.env.A2_AUDIT_SCREENS !== undefined
    ? process.env.A2_AUDIT_SCREENS.split(",").map(name => name.trim()).filter(Boolean) : null;
  const scannedScreens = new Set<string>();
  const auditStarted = performance.now();
  const scan = async (screen: string, target = page) => {
    // Optional focused recheck reuses this workflow; omit for the complete audit.
    if (requestedScreens && !requestedScreens.includes(screen)) return;
    const summary = await scanScreen(target, testInfo, screen, width, theme);
    scannedScreens.add(screen);
    // The customer report keeps its own print typography (ADR-055); #764 covers the workspace, editors and dialogs.
    const small = screen.startsWith("customer-report") ? [] : await textBelowMinimum(target);
    if (small.length) failures.push({ screen, id: "text-below-12px", nodes: small });
    for (const rule of summary.violations.filter(rule => rule.impact === "serious" || rule.impact === "critical")) {
      failures.push({ screen, ...rule });
    }
  };
  return { scan, finishScan: async () => {
    if (audit) {
      const ledger = { width, theme, screens: [...scannedScreens], screenCount: scannedScreens.size, wallTimeMs: performance.now() - auditStarted };
      console.log(`Full axe audit: ${width} ${theme}: ${ledger.screenCount} screens in ${(ledger.wallTimeMs / 1000).toFixed(1)} s`);
      if (process.env.A2_AUDIT_DIR) await writeFile(`${process.env.A2_AUDIT_DIR}/${audit}-${width}-${theme}-ledger.json`, JSON.stringify(ledger, null, 2));
    }
    expect(scannedScreens.size, "The audit must scan at least one screen").toBeGreaterThan(0);
    if (requestedScreens) expect(requestedScreens.filter(name => !scannedScreens.has(name)), "Requested audit screens were never scanned").toEqual([]);
    if (audit !== "before") expect(failures, JSON.stringify(failures, null, 2)).toEqual([]);
  } };
}

async function scanAdmin(page: Page, edit: WorkspaceProject, scan: ReturnType<typeof createScanner>["scan"]) {
  // Audit admin UI with read-only synthetic responses: never enable admin or
  // purge a project. Real session/purge behavior stays in project-admin.spec.ts.
  await page.route("**/api/admin/status", route => route.fulfill({ json: { configured: true } }));
  await page.route("**/api/admin/session", route => route.fulfill({ json: { token: "axe-ui-only" } }));
  await page.route("**/api/admin/projects", route => route.fulfill({ json: { projects: [{ ...edit, hidden: true,
    createdAt: "2026-11-03T00:00:00Z", rowCounts: Object.fromEntries(projectPurgeTables.map(table => [table, 0])), baselines: [] }], purges: [] } }));
  if (audit) {
    await page.route("**/api/admin/status", route => route.fulfill({ json: { configured: false } }), { times: 1 });
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Super admin is not configured on this server", exact: true })).toBeVisible();
    await scan("admin-not-configured");
  }
  await page.goto("/admin");
  await expect(page.getByLabel("Admin password", { exact: true })).toBeVisible();
  await scan("admin-login");
  if (audit) {
    await page.route("**/api/admin/session", route => route.fulfill({ status: 401, json: { error: { code: "ADMIN_NOT_AUTHORIZED", message: "Invalid admin password" } } }), { times: 1 });
    await page.getByLabel("Admin password", { exact: true }).fill("invalid-ui-audit");
    await page.getByRole("button", { name: "Enter super admin", exact: true }).click();
    await expect(page.getByRole("main").getByRole("alert")).toBeVisible(); await scan("admin-login-error");
  }
  await page.getByLabel("Admin password", { exact: true }).fill("ui-audit");
  const [session, directory] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/admin/session" && response.request().method() === "POST", { timeout: 10_000 }),
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/admin/projects", { timeout: 10_000 }),
    page.getByRole("button", { name: "Enter super admin", exact: true }).click(),
  ]);
  expect(session.status()).toBe(200); expect(directory.status()).toBe(200);
  await expect(page.getByRole("button", { name: "Purge…", exact: true })).toBeVisible();
  await scan("admin-directory");
  const purge = page.getByRole("button", { name: "Purge…", exact: true });
  await purge.focus(); await page.keyboard.press("Enter");
  await scan("admin-purge");
  await dismiss(page);
  await expect(purge).toBeFocused();

}

// Registration is shared so file partitioning preserves the original assertions.
export function registerAxeSmoke(section: "workspace" | "editors" | "reports" | "admin" | "diagnosis") {
  test.use({ actionTimeout: 10_000, navigationTimeout: 30_000 });
if (audit && !["workspace", "diagnosis"].includes(section)) return;
if (section !== "diagnosis") {
for (const width of widths) for (const theme of ["light", "dark"] as const) {
  // Under measured build contention, 37 scans exhausted one 90 s budget.
  // Ordinary smoke cases use fresh pages for independent read-only workflows;
  // the optional full audit retains its original order and one screen ledger.
  for (const group of section === "admin" ? [] : audit ? ["all"] : [section]) {
    test(`axe ${group} screens and dialogs ${width} ${theme}`, async ({ page }, testInfo) => {
      test.setTimeout(audit ? 600_000 : 90_000);
      await page.setViewportSize({ width, height: width === 1920 ? 1080 : width === 1440 ? 900 : 720 });
      await page.emulateMedia({ colorScheme: theme as "light" | "dark", reducedMotion: "reduce" });
      const { scan, finishScan } = createScanner(page, testInfo, width, theme);
      await page.goto("/");
      const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
      const choose = async (code: string) => {
        const project = projects.find(project => project.code === code)!;
        expect(project).toBeDefined();
        await selectProject(page, project.id);
        await expect(page.getByRole("heading", { name: "Scope", level: 1, exact: true })).toBeVisible();
        return project;
      };
      await choose("DEMO-LINE");
      await setTheme(page, theme);
      const edit = projects.find(project => project.code === "DEMO-EDIT-A11Y")!;
      expect(edit).toBeDefined();
      if (group === "all" || group === "workspace") {
        await scan("project-list-daily-view");
        await modeMenu(page).click();
        await expect(page.getByRole("group", { name: "Mode", exact: true })).toBeVisible();
        await scan("app-bar-mode-menu");
        await page.keyboard.press("Escape");
        for (const menu of ["Help", "Settings", "Profile"] as const) {
          await openAppMenu(page, menu);
          await scan(`app-bar-${menu.toLowerCase()}-menu`);
          await page.keyboard.press("Escape");
        }
        if (audit) {
          for (const [open, screen] of [[openYourName, "your-name"], [openDownloadBackup, "backup-dialog"]] as const) {
            await open(page);
            await scan(screen); await dismiss(page);
          }
          await page.locator(".demand-summary > summary").click();
          await scan("fte-demand");
          await page.locator(".demand-summary > summary").click();
        }
        if (audit) {
          await page.getByRole("treegrid").evaluate(element => { element.scrollLeft = element.scrollWidth; });
          await scan("daily-view-trailing-columns");
          await page.getByRole("treegrid").evaluate(element => { element.scrollLeft = 0; });
          const handle = page.getByRole("separator", { name: "Resize Resources / FTE column", exact: true });
          await handle.focus(); await page.keyboard.press("Home");
          const reveal = page.getByRole("button", { name: /\. Show full Resources \/ FTE for PLC hardware & network configuration$/ });
          await reveal.locator('xpath=ancestor::*[@role="gridcell"]').focus(); await page.keyboard.press("Enter");
          await scan("full-cell-value"); await dismiss(page);
          await expect(reveal.locator('xpath=ancestor::*[@role="gridcell"]')).toBeFocused();
          await handle.focus(); await page.keyboard.press("End");
          // Restore the exact default width before the remaining baseline scans.
          await handle.press("Home");
          for (let i = 0; i < 9; i++) await handle.press("ArrowRight");
          await page.getByRole("treegrid").evaluate(element => { element.scrollLeft = 0; });
        }
        await page.getByRole("columnheader", { name: "Expected (h)", exact: true }).getByRole("button", { name: "Help: Expected (h)", exact: true }).focus();
        await expect(page.getByRole("tooltip")).toBeVisible();
        await scan("field-help");
        await page.keyboard.press("Escape");
        // Multi-select filters (D-137 slice 11): an open checklist with a partial selection, then active chips.
        await page.getByRole("button", { name: "Filter Department/Expertise", exact: true }).click();
        const checklist = page.getByRole("dialog", { name: "Filter Department/Expertise", exact: true });
        await checklist.getByRole("checkbox", { name: "Unassigned", exact: true }).uncheck();
        await scan("filter-checklist");
        await checklist.getByRole("button", { name: "Apply", exact: true }).click();
        await expect(page.getByRole("group", { name: "Active filters", exact: true })).toBeVisible();
        await scan("filter-chips");
        await page.getByRole("button", { name: "Clear all", exact: true }).click();
        await page.getByRole("button", { name: "Estimates", exact: true }).click();
        await expect(page.getByRole("treegrid", { name: "Estimates", exact: true })).toBeVisible();
        await scan("calculation-review-view");
        if (audit) {
          for (const name of ["Inputs", "Components", "All"]) {
            await page.getByRole("group", { name: "Review display", exact: true }).getByRole("button", { name, exact: true }).click();
            await scan(`calculation-review-${name.toLowerCase()}`);
          }
          await page.getByRole("group", { name: "Review display", exact: true }).getByRole("button", { name: "Results", exact: true }).click();
        }
        if (audit) {
          await page.getByRole("treegrid").evaluate(element => { element.scrollLeft = element.scrollWidth; });
          await scan("calculation-review-trailing-columns");
        }
        await page.getByRole("button", { name: "Scope", exact: true }).click();
        if (audit) {
          await choose("DEMO-REVIEW");
          await page.getByRole("button", { name: "Estimates", exact: true }).click();
          const profiles = page.getByLabel("Calculator profile", { exact: true });
          await page.getByRole("group", { name: "Review display", exact: true }).getByRole("button", { name: "All", exact: true }).click();
          const values = await profiles.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
          for (const [index, value] of values.entries()) {
            await profiles.selectOption(value);
            await scan(`review-profile-${index + 1}-all`);
            await page.getByRole("treegrid").evaluate(element => { element.scrollLeft = element.scrollWidth; });
            await scan(`review-profile-${index + 1}-trailing`);
          }
          await page.getByRole("button", { name: "Scope", exact: true }).click();
        }
      }
      if (group === "all" || group === "editors") {
        await choose("DEMO-EDIT-A11Y");
        const snapshot: EditingSnapshot = await editingSnapshot(page, edit.id);
        await page.getByRole("button", { name: "Control logic", exact: true }).click();
        // The docked, non-modal details pane is scanned together with the surrounding workspace (ADR-075 §3).
        const drawer = detailsPane(page);
        await expect(drawer.getByRole("heading", { name: "Control logic", level: 2, exact: true })).toBeVisible();
        for (const name of audit ? ["Overview", "Calculation", "Phases", "Tags & Dimensions", "Resources", "History"] : ["Overview"]) {
          await drawer.getByRole("tab", { name, exact: true }).click();
          await scan(`details-${name.toLowerCase().replaceAll(" ", "-")}`);
        }
        await dismiss(page);
        await enterEditMode(page);
        await chooseChangeSet(page, snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
        await expect(editingBar(page)).toBeVisible();
        await scan("daily-edit");
        if (audit) {
          await chooseProjectAction(page, "Hide from project list…");
          await scan("hide-project"); await dismiss(page);
          for (const [kind, screen] of [["Group", "add-group"], ["Work package", "add-work-package"]] as const) {
            await addScopeItem(page, kind, "at top level");
            await scan(screen!); await dismiss(page);
            await expect(page.getByRole("button", { name: "Add", exact: true })).toBeFocused();
          }
          await page.getByRole("button", { name: "Control logic", exact: true }).click();
          await detailsPane(page).getByRole("button", { name: "Retire item", exact: true }).click();
          await expect(paneEditor(page, "Retire scope")).toContainText("checked at Saved state");
          await scan("retire-item"); await dismiss(page);
        }
        await page.getByRole("button", { name: "Estimates", exact: true }).click();
        await scan("calculation-review-edit");
        await page.getByRole("button", { name: "Scope", exact: true }).click();
        await page.getByRole("button", { name: "Control logic", exact: true }).click();
        await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
        await scan("scope-editor");
        await paneEditor(page, "Edit item").locator(".details-pane__scroll").evaluate(element => { element.scrollTop = element.scrollHeight; });
        await scan("scope-resource-editor");
        await dismiss(page);
        await page.getByRole("button", { name: "Control logic", exact: true }).click();
        await detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true }).click();
        if (audit) await scan("estimate-editor");
        await paneEditor(page, "Edit estimate").locator(".details-pane__scroll").evaluate(element => { element.scrollTop = element.scrollHeight; });
        await scan("allocation-editor");
        await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
        await expect(page.locator('[data-tour="estimate-preview"]')).toBeVisible();
        await scan("estimate-preview");
        if (audit) {
          for (const model of snapshot.models.filter(model => model.editable)) {
            await page.getByLabel("Calculator version", { exact: true }).selectOption(model.id);
            await scan(`estimate-model-${model.familyKey}-${model.version}`);
          }
        }
        await dismiss(page);
        await page.getByRole("button", { name: "Project setup", exact: true }).click();
        await scan("project-setup");
        if (audit) {
          await page.getByRole("button", { name: /^Rename / }).first().click();
          await scan("vocabulary-rename"); await page.keyboard.press("Escape");
          await expect(page.getByRole("dialog", { name: "Project setup", exact: true })).toBeVisible();
          await page.getByRole("dialog").getByRole("button", { name: /^Retire / }).first().click();
          await scan("vocabulary-retire"); await page.keyboard.press("Escape");
          await expect(page.getByRole("dialog", { name: "Project setup", exact: true })).toBeVisible();
        }
        await page.getByRole("button", { name: "Add tag", exact: true }).click();
        await page.getByRole("button", { name: "Add resource type", exact: true }).click();
        await scan("project-setup-fields");
        await dismiss(page);
        // The phase list and phase editor are details-pane activities (D-137 slice 10).
        await page.getByRole("button", { name: "Phases", exact: true }).click();
        await expect(paneEditor(page, "Project phases")).toBeVisible();
        await scan("phase-list");
        await paneEditor(page, "Project phases").getByRole("button", { name: /^Edit / }).first().click();
        await expect(paneEditor(page, "Edit phase")).toBeVisible();
        await scan("phase-editor");
        await dismiss(page);
        if (audit) {
          await page.getByRole("button", { name: "Phases", exact: true }).click();
          await page.getByRole("button", { name: "Add phase", exact: true }).click();
          await scan("phase-create"); await dismiss(page);
        }
        await changeSetButton(page).click();
        await changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }).click();
        await scan("change-set-editor");
        await dismiss(page);
        await chooseProjectAction(page, "New project…");
        await expect(page.getByRole("dialog", { name: "Create project", exact: true })).toBeVisible();
        await scan("create-project");
        await dismiss(page);
        await chooseProjectAction(page, "Import project…");
        const importer = page.getByRole("dialog", { name: "Import project", exact: true });
        await expect(importer).toBeVisible();
        await scan("import-empty");
        await importer.getByLabel("Project JSON file", { exact: true }).setInputFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from("{") });
        await importer.getByRole("button", { name: "Preview import", exact: true }).click();
        await expect(importer.getByRole("alert")).toBeVisible();
        const importFile = importer.getByLabel("Project JSON file", { exact: true });
        await expect(importFile).toHaveAttribute("aria-invalid", "true");
        expect((await importFile.getAttribute("aria-describedby"))?.split(" ")).toContain(await importer.getByRole("alert").getAttribute("id"));
        if (audit) await scan("import-error");
        const intake = JSON.parse(readFileSync("docs/templates/ai-project-intake/example-project-intake-1.0.json", "utf8"));
        intake.project.code = "AXE-PREVIEW-ONLY";
        await importer.getByLabel("Project JSON file", { exact: true }).setInputFiles({ name: "audit.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(intake)) });
        let release!: () => void;
        const hold = new Promise<void>(resolve => { release = resolve; });
        await page.route("**/api/projects/import/preview", async route => { await hold; await route.continue(); });
        try {
          await importer.getByRole("button", { name: "Preview import", exact: true }).click();
          await expect(importer.locator(".sr-only[role=status]")).toHaveText("Analysing…");
        } finally { release(); }
        await expect(importer.getByRole("region", { name: "Import preview", exact: true })).toBeVisible();
        await expect(importer.locator(".import-warning").first()).toBeVisible();
        await expect(importer.getByLabel("Project JSON file", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
        await scan("import-preview-warnings");
        await page.unroute("**/api/projects/import/preview");
        await dismiss(page);
        await chooseProjectAction(page, "Refresh from file…");
        const refresh = page.getByRole("dialog", { name: "Refresh from file", exact: true });
        await expect(refresh).toBeVisible();
        await scan("refresh-empty");
        await refresh.getByLabel("Project refresh JSON file", { exact: true }).setInputFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from("{") });
        await refresh.getByRole("button", { name: "Preview refresh", exact: true }).click();
        await expect(refresh.getByRole("alert")).toBeVisible();
        const refreshFile = refresh.getByLabel("Project refresh JSON file", { exact: true });
        await expect(refreshFile).toHaveAttribute("aria-invalid", "true");
        expect((await refreshFile.getAttribute("aria-describedby"))?.split(" ")).toContain(await refresh.getByRole("alert").getAttribute("id"));
        if (audit) await scan("refresh-error");
        const file: ProjectTransferDocument = await (await page.request.get(`/api/projects/${edit.id}/export`)).json();
        // Omission exercises the terminal-retirement warning without applying it.
        file.scope!.children = file.scope!.children!.slice(0, -1);
        const exported = Buffer.from(JSON.stringify(file));
        await refresh.getByLabel("Project refresh JSON file", { exact: true }).setInputFiles({ name: "refresh.json", mimeType: "application/json", buffer: exported });
        await refresh.getByRole("button", { name: "Preview refresh", exact: true }).click();
        await expect(refresh.getByRole("region", { name: "Refresh preview", exact: true })).toBeVisible();
        await expect(refresh.locator(".import-warning").first()).toBeVisible();
        await expect(refresh.getByLabel("Project refresh JSON file", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
        await scan("refresh-preview-warnings");
        await dismiss(page);
      }
      if (group === "all" || group === "reports") {
        await enterViewMode(page);
        await choose("DEMO-PLAN");
        await page.getByRole("button", { name: "Plan", exact: true }).click();
        await expect(page.getByTestId("plan-bar").first()).toBeVisible();
        await page.getByText("Recorded phase dates and durations", { exact: true }).click();
        await scan("plan");
        await page.getByRole("button", { name: "Calculators", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Inputs", exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Legacy PSP · 260722-v2", exact: true }).click();
        await page.locator(".catalogue-details .catalogue-entries summary").first().click();
        await page.getByText("Stored definition (JSON)", { exact: true }).click();
        await scan("calculators");
        await page.getByRole("button", { name: "Scope", exact: true }).click();
        await choose("DEMO-M5");
        await page.getByRole("button", { name: "Baselines", exact: true }).click();
        await expect(page.getByTestId("delta-net")).toHaveText("+97.5");
        for (const name of ["Summary", "Work packages", "Components", "Phases", "Resources", "Change Sets"]) {
          await page.getByRole("tab", { name, exact: true }).click();
          // Keep the default scan count unchanged, but include the previously missed
          // expanded historical estimate details and their heading regression.
          if (!audit && name === "Work packages") {
            await page.locator(".delta-basis > summary").first().click();
            await expect(page.getByRole("heading", { name: "Baseline A", exact: true, level: 3 })).toBeVisible();
          }
          await scan(`delta-${name.toLowerCase().replaceAll(" ", "-")}`);
          if (audit && name === "Summary") {
            const grouping = page.getByLabel("Group comparison", { exact: true });
            for (const value of await grouping.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value))) {
              await grouping.selectOption(value); await scan(`delta-summary-${value}`);
            }
            await grouping.selectOption("drivers");
          }
          if (audit && name === "Work packages") {
            await page.locator(".delta-basis > summary").first().click(); await scan("delta-estimate-details");
          }
        }
        await page.getByRole("tab", { name: "Summary", exact: true }).click();
        // Contributions open in the docked details pane (D-137 slice 13b); Escape from its focused heading closes it.
        await page.locator(".delta-panel .text-action").first().click();
        await expect(detailsPane(page).locator(".delta-ledger")).toBeVisible();
        await scan("delta-contributions");
        await dismiss(page);
        await expect(detailsPane(page)).toHaveCount(0);
        await page.getByRole("button", { name: "Export", exact: true }).click();
        const reportHref = await page.getByRole("link", { name: "Open customer report (new tab)", exact: true }).getAttribute("href");
        await page.keyboard.press("Escape");
        const report = await page.context().newPage();
        await report.setViewportSize({ width, height: width === 1920 ? 1080 : width === 1440 ? 900 : 720 });
        await report.emulateMedia({ colorScheme: theme as "light" | "dark" });
        await report.goto(reportHref!);
        await expect(report.getByTestId("customer-report-net")).toBeVisible();
        await scan("customer-report", report);
        if (audit) {
          await report.emulateMedia({ media: "print" });
          await scan("customer-report-print", report);
        }
        await report.close();
        if (audit) {
          await page.locator(".baseline-library > summary").click();
          await scan("baseline-library");
          await page.getByRole("button", { name: /^Inspect / }).first().click();
          await expect(detailsPane(page).locator(".baseline-membership summary")).toBeVisible();
          await detailsPane(page).locator(".baseline-membership summary").click();
          await scan("baseline-details"); await dismiss(page);
          await expect(detailsPane(page)).toHaveCount(0);
        }
        await page.getByRole("button", { name: "Scope", exact: true }).click();
        await enterEditMode(page);
        await page.getByRole("button", { name: "Baselines", exact: true }).click();
        await page.getByRole("button", { name: "Create baseline", exact: true }).click();
        await scan("baseline-create");
        await page.getByRole("button", { name: "Validate project", exact: true }).click();
        await expect(page.getByRole("dialog").getByText(/Ready at Saved state|already captures/)).toBeVisible();
        if (audit) await scan("baseline-preflight");
        await dismiss(page);
        await openAbout(page);
        await scan("about");
        await dismiss(page);
        await openGuidedTour(page);
        await scan("tour-start");
        await dismiss(page);
        // Restore a real tour checkpoint against an existing fixture. No practice
        // project is created, preserving directory-count and backup assertions.
        const run = startTour({ projectId: edit.id, code: "TOUR-20261103-000000" }, Date.now(), { width, height: width === 1920 ? 1080 : width === 1440 ? 900 : 720 });
        await page.evaluate(({ key, value }) => sessionStorage.setItem(key, value), { key: tourStorageKey, value: serializeTour(run) });
        await page.reload();
        await expect(page.getByRole("region", { name: "Guided tour step", exact: true })).toBeVisible();
        await scan("tour-step");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("button", { name: "Keep touring", exact: true })).toBeFocused();
        if (audit) await scan("tour-exit");
        await page.getByRole("button", { name: "Confirm exit tour", exact: true }).click();
        if (audit) await scan("tour-record");
        await page.getByRole("button", { name: "Close tour", exact: true }).click();
      }
      if (audit) await scanAdmin(page, edit, scan);
      if (audit) {
        await page.route("**/api/projects", route => route.fulfill({ json: [] }));
        await page.goto("/"); await expect(page.getByRole("heading", { name: "No projects yet", exact: true })).toBeVisible();
        await scan("project-list-empty");
        await page.route("**/api/projects", route => route.fulfill({ status: 422, json: { error: { message: "Synthetic directory unavailable" } } }));
        await page.reload(); await expect(page.getByRole("main").getByRole("alert")).toBeVisible(); await scan("project-list-error");
        await page.goto("/no-such-a11y-route"); await scan("not-found");
      }
      await finishScan();
    });
  }
  if (!audit && section === "admin") test(`axe admin screens and dialogs ${width} ${theme}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    // This fixture is read-only; the directory response below is synthetic.
    const response = await page.request.get("/api/projects");
    expect(response.ok()).toBe(true);
    const projects: WorkspaceProject[] = await response.json();
    const edit = projects.find(project => project.code === "DEMO-EDIT-A11Y");
    expect(edit).toBeDefined();
    const { scan, finishScan } = createScanner(page, testInfo, width, theme);
    await scanAdmin(page, edit!, async screen => {
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await scan(screen);
    });
    await finishScan();
  });

}

}
if (section === "diagnosis") for (const width of [1440,1280,390]) for (const theme of ["light","dark"] as const) {
 test(`Diagnosis accessibility ${width} ${theme}`,async({page}, testInfo)=>{
  await page.setViewportSize({width,height:width===1280?720:900});await page.addInitScript(theme=>{document.documentElement.dataset.theme=theme;localStorage.setItem("scopesigma.appearance.v1",theme);},theme);
  await page.goto("/diagnostics");await expect(page.getByRole("heading",{name:"Diagnosis",exact:true})).toBeVisible();
  await expect(page.getByText("Loading entries…")).toBeHidden();
  const result=await scanScreen(page, testInfo, "diagnosis", width, theme);expect(result.violations).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 });
}

}
