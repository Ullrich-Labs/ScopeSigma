import { chooseChangeSet, expectWorkingChangeSet, changeSetButton, changeSetChooser, expectPhaseListAfterSave, paneEditor, phaseList, retirementReview } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { editingBar, ensureEditMode, enterViewMode, expectMode } from "./app-bar";
import { expect, test, type Page, type Request } from "./attributed-test";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BaselineSnapshot, BaselineSummary } from "../../src/contracts/baseline-delta";
import type { EditingCommand, EditingSnapshot } from "../../src/contracts/editing";
import type { ScopeItemDetail, ScopeWorkspace, WorkspaceProject } from "../../src/contracts/scope-workspace";
import { selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { resetView } from "./filters";
import { expectSavedEditor as saved } from "./browser-helpers";

// This walkthrough follows the human guide in order. Its only substitution is an
// isolated synthetic project name, so running it never consumes live DEMO-EDIT.
// Bound individual controls so a lost transition fails where it happens.
// Keep the 240 s workflow budget and the existing 5 s assertions unchanged.
test.use({ actionTimeout: 10_000, navigationTimeout: 30_000 });
const guidePath = "docs/archive/M6_USER_TEST_GUIDE.md";
const guideSteps = [
  "Enter Edit mode and record a reason", "Cancel without changing the project", "Save a title while preserving other information",
  "Preview and save an estimate", "Review an invalid proposal", "Assign resources independently",
  "Edit a phase without rewriting existing estimates", "Create a manual phase", "Record an explicit effort override",
  "Create a work package and its estimate", "Retire the prepared practice subtree", "Reject a stale edit in two tabs",
  "Deliberately reapply after reviewing a conflict", "Confirm history and layout",
] as const;

async function readJson<T>(page: Page, url: string): Promise<T> {
  const response = await page.request.get(url);
  expect(response.ok(), `Read-only evidence request ${url}`).toBe(true);
  return response.json();
}
async function selectPracticeProject(page: Page, code: string) {
  await page.goto("/");
  const projects = await readJson<WorkspaceProject[]>(page, "/api/projects");
  const project = projects.find(row => row.code === code);
  expect(project, `Isolated guide fixture ${code} must exist`).toBeDefined();
  await selectProject(page, project!.id);
  await page.getByRole("button", { name: "Scope", exact: true }).click();
  await resetView(page);
  await page.getByRole("button", { name: "Expand all", exact: true }).click();
  await expect(page.getByRole("button", { name: "Control logic", exact: true })).toBeVisible();
  return project!.id;
}
async function enterEdit(page: Page, changeSetId?: string) {
  await ensureEditMode(page);
  await expectMode(page, "Editing");
  if (changeSetId) {
    // The guide keeps working in the selected Change Set. The second tab
    // starts its own edit session and still needs to choose it explicitly.
    if (!(await editingBar(page).getByText("M6-USER-TEST", { exact: true }).isVisible())) {
      await chooseChangeSet(page, changeSetId);
    }
    await expectWorkingChangeSet(page, "M6-USER-TEST");
    await expect(page.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
  }
}
async function details(page: Page, title: string, tab?: string) {
  await page.getByRole("button", { name: title, exact: true }).click();
  // The docked details pane (D-137 / ADR-075 §3) shows the clicked item.
  const pane = detailsPane(page);
  await expect(pane.getByRole("heading", { name: title, exact: true })).toBeVisible();
  if (tab) await pane.getByRole("tab", { name: tab, exact: true }).click();
  return pane;
}
async function closeDetails(page: Page) {
  await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
  await expect(detailsPane(page)).toHaveCount(0);
}
async function editItem(page: Page, title: string, action = "Edit item") {
  const detail = await details(page, title);
  await detail.getByRole("button", { name: action, exact: true }).click();
  // Item, estimate and retirement editors are details-pane activities (D-137 slices 8–10).
  await expect(paneEditor(page, action === "Retire item" ? "Retire scope" : action)).toBeVisible();
}
async function projectTotals(page: Page, expected: number, quoted: number) {
  await expect(page.getByTestId("expected-summary")).toHaveText(`${expected.toFixed(1).replace(/\.0$/, "")} h`);
  await expect(page.getByTestId("quoted-summary")).toHaveText(`${quoted.toFixed(1).replace(/\.0$/, "")} h`);
}
function requestAction(request: Request, projectId: string) {
  if (request.method() !== "POST" || new URL(request.url()).pathname !== `/api/projects/${projectId}/editing`) return null;
  return (request.postDataJSON() as EditingCommand).action;
}
async function successfulPreview(page: Page, totals: [string, string, string, string]) {
  await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
  const preview = page.getByRole("region", { name: "Calculation preview", exact: true });
  await expect(preview).toContainText("Allocation validation passed.");
  await expect(preview.locator(".editing-total-strip strong")).toHaveText(totals.map(value => value.includes(".") ? value.replace(/\.?0+$/, "") : value));
  await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
  return preview;
}
async function resourceDemands(page: Page, dated = false) {
  const dialog = detailsPane(page);
  const plc = dialog.getByRole("row").filter({ hasText: "PLC" });
  const service = dialog.getByRole("row").filter({ hasText: "Service" });
  const admin = dialog.getByRole("row").filter({ hasText: "Admin" });
  await expect(plc.getByRole("cell").nth(1)).toContainText("0.2 FTE");
  await expect(plc.getByRole("cell").nth(2).locator("small")).toHaveText(dated ? "20 working days × 7.1 h/day" : "80 h (legacy)");
  expect(await plc.getByRole("cell").nth(2).evaluate(cell => cell.firstChild?.textContent)).toBe(dated ? "28.4" : "16");
  await expect(service.getByRole("cell").nth(1)).toContainText("2 FTE");
  await expect(service.getByRole("cell").nth(2).locator("small")).toHaveText(dated ? "20 working days × 7.1 h/day" : "80 h (legacy)");
  expect(await service.getByRole("cell").nth(2).evaluate(cell => cell.firstChild?.textContent)).toBe(dated ? "284" : "160");
  await expect(admin.getByRole("cell").nth(1)).toHaveText("Qualitative");
  await expect(admin.getByRole("cell").nth(2)).toHaveText("Excluded");
}

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`M6 user guide: exact 14-step walkthrough at ${viewport.name}`, async ({ page, context }, testInfo) => {
    test.setTimeout(240_000);
    const guide = await readFile(path.resolve(guidePath), "utf8");
    expect([...guide.matchAll(/^### \d+\. (.+)$/gm)].map(match => match[1])).toEqual(guideSteps);
    const directory = process.env.BROWSER_EVIDENCE_DIR ? path.join(process.env.BROWSER_EVIDENCE_DIR, "m6-user-guide", viewport.name)
      : path.resolve("reports/private/m6-guide-verification", viewport.name);
    await mkdir(directory, { recursive: true });
    const runtimeIssues: string[] = [], httpResults: Array<{ tab: string; action: string; status: number }> = [];
    let id = "", tabB: Page | undefined;
    const watch = (target: Page, tab: string) => {
      target.on("pageerror", error => runtimeIssues.push(`${tab}: ${error.message}`));
      target.on("console", message => {
        if (!["error", "warning"].includes(message.type())) return;
        // The guide deliberately triggers a 422 and two 409 responses. Browser
        // network console entries for those are expected; React/runtime errors are not.
        if (/Failed to load resource.*status of (409|422)/.test(message.text()) && message.location().url.endsWith(`/api/projects/${id}/editing`)) return;
        runtimeIssues.push(`${tab}: ${message.text()}`);
      });
      target.on("response", response => { const action = requestAction(response.request(), id); if (action) httpResults.push({ tab, action, status: response.status() }); });
    };
    watch(page, "A");
    await page.setViewportSize(viewport);
    const projectCode = `DEMO-EDIT-GUIDE-${viewport.name.toUpperCase()}`;
    id = await selectPracticeProject(page, projectCode);
    const snapshot = () => readJson<EditingSnapshot>(page, `/api/projects/${id}/editing`);
    const initial = await snapshot(), originalControl = initial.items.find(item => item.values.title === "Control logic")!;
    const baselineList = await readJson<{ baselines: BaselineSummary[] }>(page, `/api/projects/${id}/baselines`);
    const baseline = baselineList.baselines.find(row => row.versionLabel === "EDIT-START")!;
    const baselineBefore = await readJson<BaselineSnapshot>(page, `/api/projects/${id}/baselines/${baseline.id}`);
    const initialSequence = initial.sequence;
    let changeSetId = "", controlBeforePhase = originalControl;
    const outcomes: Array<{ step: number; title: string; result: string; durationMs: number; sequence?: number; expectedHours?: string; quotedHours?: string; screenshot: string; error?: string }> = [];
    const report = async () => writeFile(path.join(directory, "walkthrough.json"), JSON.stringify({
      guide: guidePath, guideSha256: createHash("sha256").update(guide).digest("hex"), projectCode, projectId: id, viewport,
      evidenceKind: "AUTOMATED_SYNTHETIC_GUIDE_WALKTHROUGH", humanPersonallyTested: false,
      livePracticeProjectTouched: false, initialSequence, steps: outcomes, httpResults, runtimeIssues,
    }, null, 2));
    const step = async (number: number, action: () => Promise<void>, capture: () => Page = () => page) => test.step(`${number}. ${guideSteps[number - 1]}`, async () => {
      const screenshot = `step-${String(number).padStart(2, "0")}.png`;
      const started = performance.now();
      try {
        await action();
        const state = await snapshot();
        const estimates = state.items.flatMap(item => item.estimate ? [item.estimate] : []);
        outcomes.push({ step: number, title: guideSteps[number - 1]!, result: "PASS", durationMs: performance.now() - started, sequence: state.sequence, screenshot,
          expectedHours: estimates.reduce((sum, estimate) => sum + Number(estimate.expectedEffortHours), 0).toFixed(6),
          quotedHours: estimates.reduce((sum, estimate) => sum + Number(estimate.quotedEffortHours), 0).toFixed(6) });
        await capture().screenshot({ path: path.join(directory, screenshot), fullPage: false, timeout: 5000 });
      } catch (error) {
        outcomes.push({ step: number, title: guideSteps[number - 1]!, result: "FAIL", durationMs: performance.now() - started, screenshot, error: error instanceof Error ? error.message : String(error) });
        // A timed-out test may already have closed the page. Screenshot failure
        // must not replace the original control/request failure (observed in M6).
        await capture().screenshot({ path: path.join(directory, screenshot), fullPage: false, timeout: 5000 }).catch(() => undefined);
        throw error;
      } finally { await report(); }
    });

    await projectTotals(page, 64, 69);
    await expect(page.getByTestId("matching-count")).toHaveText(/3\s*\/\s*3/);
    expect(baseline.workPackageCount).toBe(3);
    expect(baseline.totals.expectedEffortHours).toBe("64.000000");
    expect(baseline.totals.quotedEffortHours).toBe("69.000000");

    await step(1, async () => {
      await enterEdit(page);
      await expect(page.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
      await changeSetButton(page).click();
      await changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }).click();
      await page.getByLabel("Change Set code", { exact: true }).fill("M6-USER-TEST");
      await page.getByLabel("Internal reason", { exact: true }).fill("Practice and review M6 editing");
      await page.getByLabel("Change reason", { exact: true }).selectOption({ label: "Other" });
      await page.getByRole("button", { name: "Create Change Set", exact: true }).click();
      await expect(paneEditor(page, "New Change Set")).toHaveCount(0);
      await expect(detailsPane(page).locator(".pane-editor")).toBeHidden();
      await expectMode(page, "Editing");
      await expect(paneEditor(page, "New Change Set")).toBeHidden();
      await expectWorkingChangeSet(page, "M6-USER-TEST");
      await expect(page.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
      const state = await snapshot();
      changeSetId = state.changeSets.find(change => change.code === "M6-USER-TEST")!.id;
      expect(state.sequence).toBe(initialSequence + 1);
      expect(state.items).toEqual(initial.items);
      await projectTotals(page, 64, 69);
    });

    await step(2, async () => {
      const before = await snapshot();
      await editItem(page, "Control logic");
      await page.getByLabel("Title", { exact: true }).fill("Do not save this title");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(page.getByText("Discard unsaved changes?", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Keep editing", exact: true }).click();
      await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Do not save this title");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.getByRole("button", { name: "Discard changes", exact: true }).click();
      await expect(paneEditor(page, "Edit item")).toHaveCount(0);
      await editItem(page, "Control logic");
      await page.getByLabel("Title", { exact: true }).fill("Escape must not save this title");
      await page.keyboard.press("Escape");
      await expect(page.getByText("Discard unsaved changes?", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Keep editing", exact: true }).click();
      await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Escape must not save this title");
      // Keep editing restores the opener on the next animation frame.
      await expect(page.getByLabel("Title", { exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Discard changes", exact: true }).click();
      await expect(paneEditor(page, "Edit item")).toHaveCount(0);
      expect(await snapshot()).toEqual(before);
      await expect(page.getByRole("button", { name: "Control logic", exact: true })).toBeVisible();
      await projectTotals(page, 64, 69);
    });

    await step(3, async () => {
      await editItem(page, "Control logic");
      await page.getByLabel("Title", { exact: true }).fill("Control logic reviewed");
      await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
      const current = (await snapshot()).items.find(item => item.id === originalControl.id)!;
      expect(current.values).toEqual({ ...originalControl.values, title: "Control logic reviewed" });
      expect(current.estimate).toEqual(originalControl.estimate);
      const dialog = await details(page, "Control logic reviewed", "Overview");
      await expect(dialog.getByRole("tabpanel")).toContainText("Software");
      await expect(dialog.getByRole("tabpanel")).toContainText("PLANNED");
      await expect(dialog.getByRole("tabpanel")).toContainText("40 h");
      await dialog.getByRole("tab", { name: "Tags & Dimensions", exact: true }).click();
      await expect(dialog.getByRole("tabpanel")).toContainText("Pilot scope");
      await expect(dialog.getByRole("tabpanel")).toContainText("Cell A");
      await dialog.getByRole("tab", { name: "Phases", exact: true }).click();
      await expect(dialog.getByRole("tabpanel")).toContainText("Implementation");
      await expect(dialog.getByRole("tabpanel")).toContainText("revision 1");
      await dialog.getByRole("tab", { name: "Resources", exact: true }).click();
      await expect(dialog.getByRole("row").filter({ hasText: "PLC" })).toContainText("0.2 FTE");
      await closeDetails(page);
    });

    await step(4, async () => {
      await enterEdit(page, changeSetId); await editItem(page, "Control logic reviewed", "Edit estimate");
      await expect(page.getByLabel("Direct expected effort · h", { exact: true })).toHaveValue("40");
      await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("40");
      await expect(page.getByLabel("Commercial buffer · %", { exact: true })).toHaveValue("10");
      await expect(page.locator(".editing-allocation-headings")).toHaveText("Target*Phase*Hours*");
      // A saved 6-place value must not become a dirty proposal merely by opening.
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(paneEditor(page, "Edit estimate")).toHaveCount(0);
      await editItem(page, "Control logic reviewed", "Edit estimate");
      await page.getByLabel("Direct expected effort · h", { exact: true }).fill("48");
      await page.getByLabel("Allocation 1 hours", { exact: true }).fill("48");
      const preview = await successfulPreview(page, ["48", "0", "4.8", "52.8"]);
      await expect(preview.getByRole("row").filter({ hasText: "Direct effort" }).getByRole("cell")).toHaveText(["48", "48", "0"]);
      await preview.getByText("Proposed breakdown and calculation details", { exact: true }).click();
      await expect(preview.locator(".record-json")).toContainText("STORAGE_HALF_UP_6");
      await expect(preview.locator("input, textarea, select")).toHaveCount(0);
      // The guide explicitly promises that a change invalidates the previous preview.
      await page.getByLabel("Direct expected effort · h", { exact: true }).fill("49");
      await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
      await page.getByLabel("Allocation 1 hours", { exact: true }).fill("49");
      await successfulPreview(page, ["49", "0", "4.9", "53.9"]);
      await page.getByLabel("Direct expected effort · h", { exact: true }).fill("48");
      await page.getByLabel("Allocation 1 hours", { exact: true }).fill("48");
      await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
      await successfulPreview(page, ["48", "0", "4.8", "52.8"]);
      await page.getByRole("button", { name: "Save estimate", exact: true }).click(); await saved(page);
      await projectTotals(page, 72, 77.8);
    });

    await step(5, async () => {
      const before = await snapshot();
      await enterEdit(page, changeSetId); await editItem(page, "Control logic reviewed", "Edit estimate");
      await page.getByLabel("Direct expected effort · h", { exact: true }).fill("-1");
      await expect(page.getByRole("button", { name: "Validate calculation", exact: true })).toBeDisabled();
      await expect(paneEditor(page, "Edit estimate").getByRole("alert")).toContainText("Value not accepted");
      await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
      expect(await snapshot()).toEqual(before);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      // The rejected draft is not held, so Cancel leaves without asking.
      await expect(paneEditor(page, "Edit estimate")).toHaveCount(0);
      await projectTotals(page, 72, 77.8);
    });

    await step(6, async () => {
      await editItem(page, "Control logic reviewed");
      await expect(page.getByLabel("Assignment 1 · %", { exact: true })).toHaveValue("20");
      await page.getByRole("button", { name: "Add resource requirement", exact: true }).click();
      await page.getByLabel("Resource 2", { exact: true }).selectOption({ label: "Service" });
      await page.getByLabel("Phase for resource 2", { exact: true }).selectOption({ label: "Implementation" });
      await page.getByLabel("Qualitative only", { exact: true }).nth(1).uncheck();
      await page.getByLabel("Assignment 2 · %", { exact: true }).fill("200");
      await page.getByRole("button", { name: "Add resource requirement", exact: true }).click();
      await page.getByLabel("Resource 3", { exact: true }).selectOption({ label: "Admin" });
      await expect(page.getByLabel("Qualitative only", { exact: true }).nth(2)).toBeChecked();
      await expect(page.getByLabel("Phase for resource 3", { exact: true })).toHaveValue("");
      await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
      await details(page, "Control logic reviewed", "Resources"); await resourceDemands(page);
      const scope = await readJson<ScopeWorkspace>(page, `/api/projects/${id}/scope`), control = scope.items.find(item => item.id === originalControl.id)!;
      expect(control.resources.map(row => [row.name, row.assignmentUnits, row.resourceDemandHours])).toEqual([
        ["Admin", null, null], ["PLC", "0.2000", "16.000000"], ["Service", "2.0000", "160.000000"],
      ]);
      expect(control.estimate!.expectedEffortHours).toBe("48.000000");
      controlBeforePhase = (await snapshot()).items.find(item => item.id === originalControl.id)!;
      // Leave Resources open exactly as the guide does before Step 7.
    });

    await step(7, async () => {
      await closeDetails(page); await enterEdit(page, changeSetId);
      await page.getByRole("button", { name: "Phases", exact: true }).click();
      await page.getByRole("button", { name: "Edit Implementation", exact: true }).click();
      await page.getByLabel("Start date", { exact: true }).fill("2026-11-02");
      await page.getByLabel("Phase duration (days)", { exact: true }).fill("20");
      await expect(page.getByLabel("End date", { exact: true })).toHaveValue("2026-11-27");
      // The phase save returns to the phase list in the pane (ADR-075 §4.10).
      await page.getByRole("button", { name: "Save phase", exact: true }).click(); await expectPhaseListAfterSave(page);
      await expect(phaseList(page).getByRole("row").filter({ hasText: "Implementation" })).toContainText("20 working days");
      const state = await snapshot();
      expect(state.phases.find(phase => phase.isCurrent && phase.values.name === "Implementation")!.revisionNumber).toBe(2);
      expect(state.items.find(item => item.id === originalControl.id)).toMatchObject({ id: controlBeforePhase.id, revisionId: controlBeforePhase.revisionId, estimate: { revisionId: controlBeforePhase.estimate!.revisionId } });
      await details(page, "Control logic reviewed", "Resources"); await resourceDemands(page, true); await closeDetails(page);
      await enterEdit(page, changeSetId); await editItem(page, "Control logic reviewed", "Edit estimate");
      await expect(page.getByLabel("Allocation 1 phase", { exact: true }).locator("option:checked")).toHaveText("Implementation");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(paneEditor(page, "Edit estimate")).toHaveCount(0);
      expect(await readJson<BaselineSnapshot>(page, `/api/projects/${id}/baselines/${baseline.id}`)).toEqual(baselineBefore);
    });

    await step(8, async () => {
      await enterEdit(page, changeSetId);
      await page.getByRole("button", { name: "Phases", exact: true }).click();
      await page.getByRole("button", { name: "Add phase", exact: true }).click();
      await page.getByLabel("Phase name", { exact: true }).fill("Handover");
      await page.getByLabel("Start date", { exact: true }).fill("2026-12-01");
      await page.getByLabel("Phase duration (days)", { exact: true }).fill("10");
      await page.getByRole("button", { name: "Create phase", exact: true }).click(); await expectPhaseListAfterSave(page);
      await expect(phaseList(page).getByRole("row").filter({ hasText: "Handover" })).toContainText("10 working days");
      await phaseList(page).getByRole("button", { name: "Close", exact: true }).click();
      await expect(phaseList(page)).toHaveCount(0);
      expect((await snapshot()).items.find(item => item.id === originalControl.id)).toMatchObject({ id: controlBeforePhase.id, revisionId: controlBeforePhase.revisionId, estimate: { revisionId: controlBeforePhase.estimate!.revisionId } });
      await projectTotals(page, 72, 77.8);
    });

    await step(9, async () => {
      await enterEdit(page, changeSetId); await editItem(page, "Interface integration", "Edit estimate");
      await page.getByLabel("Use approved effort override", { exact: true }).check();
      await page.getByLabel("Override effort · h", { exact: true }).fill("30");
      await page.getByLabel("Override reason", { exact: true }).fill("Synthetic user review");
      await page.getByLabel("Allocation 1 hours", { exact: true }).fill("30");
      await page.getByLabel("Allocation 1 phase", { exact: true }).selectOption({ label: "Implementation" });
      const preview = await successfulPreview(page, ["30", "0", "0", "30"]);
      await preview.getByText("Proposed breakdown and calculation details", { exact: true }).click();
      await expect(preview.getByRole("row").filter({ hasText: "MANUAL OVERRIDE" })).toContainText("Synthetic user review");
      await page.getByRole("button", { name: "Save estimate", exact: true }).click(); await saved(page);
      await projectTotals(page, 88, 93.8);
      const current = (await snapshot()).items.find(item => item.values.title === "Interface integration")!;
      expect(current.estimate!.values.inputsJson.selectedEffortOverride).toMatchObject({ hours: "30.000000", reason: "Synthetic user review" });
      const scope = await readJson<ScopeWorkspace>(page, `/api/projects/${id}/scope`);
      const history = await readJson<ScopeItemDetail>(page, `/api/projects/${id}/scope/${current.id}?sequence=${scope.sequence}`);
      expect(history.history.some(entry => entry.kind === "Estimate" && entry.revisionNumber === 1)).toBe(true);
    });

    await step(10, async () => {
      await enterEdit(page, changeSetId); await addScopeItem(page, "Work package", "at top level");
      await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
      await page.getByLabel("Title", { exact: true }).fill("Handover notes");
      await page.getByLabel("Parent group", { exact: true }).selectOption({ label: "1 Engineering" });
      await page.getByRole("button", { name: "Create item", exact: true }).click(); await saved(page);
      expect((await snapshot()).items.find(item => item.values.title === "Handover notes")!.estimate).toBeNull();
      await enterEdit(page, changeSetId); await editItem(page, "Handover notes", "Create estimate");
      await page.getByLabel("Calculator version", { exact: true }).selectOption({ label: "Direct Hours · 260722-v2" });
      await page.getByLabel("Direct expected effort · h", { exact: true }).fill("12");
      await expect(page.getByLabel("Commercial mode", { exact: true }).locator("option:checked")).toHaveText("Entered effort · no buffer");
      await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("12");
      await page.getByLabel("Allocation 1 phase", { exact: true }).selectOption({ label: "Handover" });
      await page.getByLabel("Allocation 1 hours", { exact: true }).fill("12");
      await successfulPreview(page, ["12", "0", "0", "12"]);
      await page.getByRole("button", { name: "Save estimate", exact: true }).click(); await saved(page);
      await projectTotals(page, 100, 105.8);
      const scope = await readJson<ScopeWorkspace>(page, `/api/projects/${id}/scope`), added = scope.items.find(item => item.title === "Handover notes")!;
      expect(added.estimate!.allocations).toMatchObject([{ hours: "12.000000", phase: { name: "Handover", revisionNumber: 1 } }]);
    });

    await step(11, async () => {
      await enterEdit(page, changeSetId); await editItem(page, "Retirement practice", "Retire item");
      const retirement = retirementReview(page);
      await expect(retirement).toContainText("2 scope items · 1 active estimate");
      await expect(retirement.getByRole("row")).toHaveCount(3);
      await expect(retirement.getByRole("row").nth(1)).toContainText("Retirement practice");
      await expect(retirement.getByRole("row").nth(2)).toContainText("Practice work package");
      await expect(page.getByRole("button", { name: "Confirm retirement", exact: true })).toBeDisabled();
      await page.getByLabel("I reviewed every listed item and understand that retirement cannot be undone.", { exact: true }).check();
      await page.getByRole("button", { name: "Confirm retirement", exact: true }).click(); await saved(page);
      await expect(page.getByRole("button", { name: "Retirement practice", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Practice work package", exact: true })).toHaveCount(0);
      await projectTotals(page, 90, 94.8);
      expect(await readJson<BaselineSnapshot>(page, `/api/projects/${id}/baselines/${baseline.id}`)).toEqual(baselineBefore);
    });

    await step(12, async () => {
      tabB = await context.newPage(); watch(tabB, "B"); await tabB.setViewportSize(viewport);
      // The title remains Control logic reviewed in this project after Steps 1–11.
      await tabB.goto("/"); await selectProject(tabB, id);
      await tabB.getByRole("button", { name: "Scope", exact: true }).click();
      await enterEdit(page, changeSetId); await editItem(page, "Control logic reviewed");
      await enterEdit(tabB, changeSetId); await editItem(tabB, "Control logic reviewed");
      await page.getByLabel("Title", { exact: true }).fill("Control logic saved in A");
      await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
      const beforeRejectedSave = await snapshot();
      await tabB.getByLabel("Title", { exact: true }).fill("Control logic proposed in B");
      const stale = tabB.waitForResponse(response => requestAction(response.request(), id) === "scope.revise");
      await tabB.getByRole("button", { name: "Save item", exact: true }).click();
      expect((await stale).status()).toBe(409);
      const conflict = tabB.getByRole("alert", { name: "Edit conflict", exact: true });
      await expect(conflict).toContainText("This item changed while you were editing");
      await expect(conflict.getByRole("columnheader")).toHaveText(["Field", "Originally loaded", "Your proposal", "Current saved value"]);
      await expect(conflict).toContainText("Control logic reviewed");
      await expect(conflict).toContainText("Control logic proposed in B");
      await expect(conflict).toContainText("Control logic saved in A");
      expect(await snapshot()).toEqual(beforeRejectedSave);
      await tabB.screenshot({ path: path.join(directory, "step-12-conflict-before-reload.png") });
      await tabB.getByRole("button", { name: "Reload current", exact: true }).click();
      await expect(tabB.getByLabel("Title", { exact: true })).toHaveValue("Control logic saved in A");
      await expect(tabB.getByRole("button", { name: "Save item", exact: true })).toBeDisabled();
    }, () => tabB!);

    await step(13, async () => {
      const other = tabB!;
      await other.getByLabel("Title", { exact: true }).fill("Control logic final review");
      await enterEdit(page, changeSetId); await editItem(page, "Control logic saved in A");
      await page.getByLabel("Description", { exact: true }).fill("Description saved in tab A");
      await page.getByRole("button", { name: "Save item", exact: true }).click(); await saved(page);
      const beforeReapply = await snapshot();
      const stale = other.waitForResponse(response => requestAction(response.request(), id) === "scope.revise");
      await other.getByRole("button", { name: "Save item", exact: true }).click(); expect((await stale).status()).toBe(409);
      await expect(other.getByRole("alert", { name: "Edit conflict", exact: true })).toContainText("Description saved in tab A");
      await other.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
      await expect(other.getByLabel("Title", { exact: true })).toHaveValue("Control logic final review");
      await expect(other.getByLabel("Description", { exact: true })).toHaveValue("Description saved in tab A");
      expect(await snapshot()).toEqual(beforeReapply);
      await other.getByRole("button", { name: "Save item", exact: true }).click(); await saved(other);
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      const dialog = await details(page, "Control logic final review", "Overview");
      await expect(dialog.getByRole("heading", { name: "Control logic final review", exact: true })).toBeVisible();
      await expect(dialog.getByRole("tabpanel")).toContainText("Description saved in tab A");
      await closeDetails(page);
      await projectTotals(page, 90, 94.8);
    });

    await step(14, async () => {
      await page.getByRole("button", { name: "Baselines", exact: true }).click();
      const library = page.locator("details.baseline-library");
      if (!(await library.getAttribute("open"))) {
        // Boolean open may be the empty string: test actual DOM property, not truthiness.
        if (!(await library.evaluate(element => (element as HTMLDetailsElement).open))) await library.locator("summary").click();
      }
      await library.getByRole("button", { name: "Inspect EDIT-START", exact: true }).click();
      // Baseline details open in the docked details pane (D-137 slice 13b).
      const baselineDetails = detailsPane(page).getByRole("region", { name: /EDIT-START/ });
      await expect(baselineDetails).toContainText("3 work packages · 3 estimates");
      await expect(baselineDetails.getByRole("row").filter({ hasText: "Expected effort" }).getByRole("cell")).toHaveText("64");
      await expect(baselineDetails.getByRole("row").filter({ hasText: "Quoted effort" }).getByRole("cell")).toHaveText("69");
      await page.getByRole("button", { name: "Close details", exact: true }).click();
      await page.getByRole("button", { name: "Scope", exact: true }).click();
      const historyDialog = await details(page, "Control logic final review", "History");
      await expect(historyDialog.getByRole("heading", { name: "Revision history & change context", exact: true })).toBeVisible();
      await expect(historyDialog.locator(".history-entry").first()).toContainText("M6-USER-TEST");
      await expect(historyDialog.locator(".history-entry").first().locator(".history-fields")).toHaveAttribute("open", "");
      await expect(historyDialog.locator(".history-entry").first().locator(".history-identities > summary")).toHaveText("Technical details");
      await expect(historyDialog).toContainText("EDIT-START");
      const scope = await readJson<ScopeWorkspace>(page, `/api/projects/${id}/scope`);
      const detail = await readJson<ScopeItemDetail>(page, `/api/projects/${id}/scope/${originalControl.id}?sequence=${scope.sequence}`);
      const newRevisions = detail.history.filter(entry => entry.change.sequence > initialSequence);
      expect(newRevisions.length).toBeGreaterThanOrEqual(6);
      expect(newRevisions.every(entry => entry.change.changeSetId === changeSetId && entry.change.code === "M6-USER-TEST")).toBe(true);
      expect(await readJson<BaselineSnapshot>(page, `/api/projects/${id}/baselines/${baseline.id}`)).toEqual(baselineBefore);
      await closeDetails(page);

      await page.setViewportSize({ width: 1280, height: 720 });
      const beforeLayoutChecks = await snapshot();
      await enterEdit(page, changeSetId); await editItem(page, "Control logic final review");
      await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Save item", exact: true }).scrollIntoViewIfNeeded();
      await expect(page.getByRole("button", { name: "Save item", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Save item", exact: true })).toBeDisabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await page.screenshot({ path: path.join(directory, "step-14-compact-item.png") });
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await editItem(page, "Control logic final review", "Edit estimate");
      await expect(page.getByLabel("Direct expected effort · h", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Save estimate", exact: true }).scrollIntoViewIfNeeded();
      await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await page.screenshot({ path: path.join(directory, "step-14-compact-estimate.png") });
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await enterViewMode(page);
      expect(await snapshot()).toEqual(beforeLayoutChecks);
      await page.setViewportSize(viewport);
      await projectTotals(page, 90, 94.8);
      expect(runtimeIssues).toEqual([]);
      expect(httpResults.filter(row => row.status === 409)).toHaveLength(2);
      expect(httpResults.filter(row => row.status === 422)).toHaveLength(0);
    });
    expect(outcomes).toHaveLength(14);
    expect(outcomes.every(outcome => outcome.result === "PASS")).toBe(true);
    await testInfo.attach(`M6 guide walkthrough ${viewport.name}`, { path: path.join(directory, "walkthrough.json"), contentType: "application/json" });
    await tabB?.close();
  });
}
