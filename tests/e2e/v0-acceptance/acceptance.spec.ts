import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BaselineSummary } from "../../../src/contracts/baseline-delta";
import type { RefreshPreview } from "../../../src/domain/project-refresh";
import type { EditingScopeItem } from "../../../src/contracts/editing";
import { ensureEditMode, enterViewMode, expectMode, openAbout, openDownloadBackup, setFieldHelp, setTheme } from "../app-bar";
import { changeSetChooser, createChangeSet, expectPhaseListAfterSave, expectWorkingChangeSet, paneEditor, phaseList } from "../change-set";
import { detailsPane } from "../details-pane";
import { clearAllFilters, filterPanel, setFilter } from "../filters";
import { expectFixedDialogFooter } from "../dialog-footer-check";
import { expectFixedPaneFooter } from "../pane-footer-check";
import { chooseProjectAction, closeProjectSwitcher, listedProjectIds, openVisibilityHistory, projectAction, projectSwitcher, selectedProjectId, selectProject, setShowHiddenProjects } from "../project-switcher";
import { completeObservation, Evidence, type Observation } from "./evidence";
import { acceptanceGrep, evidenceDirectory, viewport, widthName } from "./settings";
import { acknowledge, addItem, allocation, baseline, button, cancelDraft, closeDetails, download, edit, field, importPreview, importProject, openItem, preview, ready, save, snapshot, spreadsheetSummary, totals } from "./helpers";
import { savedNotice } from "../browser-helpers";

test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 10_000, navigationTimeout: 30_000 });
const evidence = new Evidence();
const code = `VAL-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-AUTO-${widthName}`;
const actorName = `V0 acceptance agent ${widthName}`;
let context: BrowserContext, page: Page;
let projectId: string, intakeId: string, copyId: string, changeSetId: string;
let initialControl: EditingScopeItem;
let beforeRefresh: string, beforeVocabulary: string;
const errors: string[] = [];
const registered = new Map<string, string>();
let initialized = false;

test.beforeAll(async ({ browser }) => {
  await evidence.initialize(browser);
  initialized = true;
  context = await browser.newContext({ viewport, baseURL: "http://127.0.0.1:3102", permissions: ["clipboard-read", "clipboard-write"] });
  page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
});
test.afterAll(async () => {
  if (!initialized) return;
  const selected = (title: string) => !acceptanceGrep || acceptanceGrep.test(title);
  for (const [id, title] of registered) {
    if (!evidence.records.has(id)) evidence.records.set(id, {
      id, result: selected(title) ? "Blocked" : "Skipped", notes: [selected(title) ? "Not executed: preceding serial prerequisite failed." : "Excluded by the explicit session selection."],
      values: {}, screenshots: [], humanOnly: [],
    });
  }
  for (const [id, parent] of [["R-D133", "S1.3"], ["R-D134", "S1.3"], ["R-D135-import", "S1.3"], ["R-filters", "S1.4"], ["R-D135-item", "S2.1"]]) {
    if (!evidence.records.has(id!)) evidence.records.set(id!, { id: id!, result: evidence.records.get(parent!)?.result === "Skipped" ? "Skipped" : "Blocked", notes: [`Not executed; requires ${parent}.`], values: {}, screenshots: [], humanOnly: [] });
  }
  try {
    await context?.close();
    await evidence.persist();
  } catch (error) {
    const last = [...evidence.records.values()].filter(record => record.result !== "Skipped").at(-1);
    if (last) evidence.fail(last, error);
    await evidence.persist().catch(() => undefined);
    throw error;
  }
});

test.afterEach(async ({}, testInfo) => {
  const id = testInfo.title.split(" ")[0]!;
  const record = evidence.records.get(id);
  if (!record) return;
  const observations = [...evidence.records.values()].filter(observation => observation.id === id || observation.parentTest === id);
  await evidence.recordTestStatus(observations, testInfo.status);
});

function script(id: string, title: string, run: (record: Observation) => Promise<void>) {
  registered.set(id, `${id} ${title}`);
  test(`${id} ${title}`, async () => {
    test.setTimeout(180_000);
    const record: Observation = { id, result: "Blocked", notes: [], values: {}, screenshots: [], humanOnly: [] };
    evidence.records.set(id, record);
    await completeObservation(evidence, page, record, async () => {
      await run(record);
      expect(errors).toEqual([]);
      await expect(page.locator("nextjs-portal")).toHaveCount(0);
    });
  });
}
async function retest(id: string, run: (record: Observation) => Promise<void>) {
  const record: Observation = { id, result: "Blocked", parentTest: test.info().title.split(" ")[0], notes: [], values: {}, screenshots: [], humanOnly: [] };
  evidence.records.set(id, record);
  await completeObservation(evidence, page, record, () => run(record));
}
async function footerGaps(editor: ReturnType<typeof paneEditor>, names: string[]) {
  const footer = editor.locator("footer").last().locator(".editing-footer-actions");
  await expect(footer.getByRole("button")).toHaveText(names);
  const boxes = await Promise.all((await footer.getByRole("button").all()).map(button => button.boundingBox()));
  for (let i = 1; i < boxes.length; i++) expect(Math.round(boxes[i]!.x - boxes[i - 1]!.x - boxes[i - 1]!.width)).toBe(9);
}
async function ownSnapshot() { return snapshot(page, projectId); }
async function scope() { await closeDetails(page); await button(page, "Scope").click(); await ready(page); }
async function compare(a = "VAL-A", b = "VAL-B") {
  const list: { baselines: Array<{ id: string; name: string }> } = await (await page.request.get(`/api/projects/${projectId}/baselines`)).json();
  await field(page, "Baseline A").selectOption(list.baselines.find(value => value.name === a)!.id);
  await field(page, "Baseline B").selectOption(list.baselines.find(value => value.name === b)!.id);
}

script("S1.1", "Identify the app and set your name", async record => {
  await page.goto("/");
  await expect(page).toHaveTitle("ScopeΣ");
  await expect(page.getByRole("heading", { name: "No projects yet" })).toBeVisible();
  evidence.about = await (await page.request.get("/api/about")).json();
  await openAbout(page);
  const about = page.getByRole("dialog", { name: "About ScopeΣ", exact: true });
  await about.getByText("Technical details", { exact: true }).click();
  await expect(about.locator("dd").nth(1)).toHaveText(evidence.about!.sourceRevision);
  await expect(about.locator("dd").nth(4)).toHaveText(evidence.about!.sourceDirty);
  await about.getByRole("button", { name: "Copy details", exact: true }).click();
  await expect(about.getByRole("status")).toHaveText("Details copied.");
  record.values.copiedAbout = await page.evaluate(() => navigator.clipboard.readText());
  await about.getByRole("button", { name: "Close", exact: true }).click();
  await button(page, "Create project").click();
  const profile = page.getByRole("dialog", { name: "Your name", exact: true });
  await expect(profile).toContainText("Enter your name before editing.");
  await evidence.capture(page, record, "name-required");
  await profile.getByLabel("Your name", { exact: true }).fill(actorName);
  await profile.getByRole("button", { name: "Save name", exact: true }).click();
  await page.getByRole("dialog", { name: "Create project", exact: true }).getByRole("button", { name: "Cancel", exact: true }).click();
  await expectMode(page, "Editing");
  record.values.localActor = await page.evaluate(() => JSON.parse(localStorage.getItem("scopesigma:local-actor")!));
  await enterViewMode(page);
  await expectMode(page, "Viewing");
  expect(await (await page.request.get("/api/projects")).json()).toEqual([]);
  record.humanOnly.push({ result: "Skipped", reason: "Real LAN/tailnet admission and owner interpretation of identity are outside isolated browser evidence." });
});

script("S1.2", "Create your test project and its choices", async record => {
  await button(page, "Create project").click();
  await field(page, "Project code").fill(code);
  await field(page, "Project name").fill("Manual validation · synthetic");
  const created = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/api/projects"));
  await page.getByRole("dialog", { name: "Create project", exact: true }).getByRole("button", { name: "Create project", exact: true }).click();
  expect((await created).ok()).toBe(true);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  projectId = await selectedProjectId(page);
  // D-143 / OW-2: Create project stays in Editing and opens the Change Set chooser for the new project.
  await expectMode(page, "Editing"); await expect(changeSetChooser(page)).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Project created." })).toContainText("To start editing, choose a Change Set");
  await ready(page);
  changeSetId = await createChangeSet(page, { code: "VAL-CHECK", reason: "ESTIMATION_CORRECTION", internal: "Synthetic manual validation", customer: "Validation example only" });
  await ready(page); await closeDetails(page);
  const example = await readFile("docs/templates/ai-project-intake/example-project-intake-1.0.json", "utf8");
  const intake = await importProject(page, example, `${code}-INTAKE`, "Import example · synthetic", "Synthetic import example");
  intakeId = intake.id;
  record.values.intakeWarnings = intake.warnings;
  await selectProject(page, projectId); await edit(page, changeSetId);
  await button(page, "Project setup").click();
  const setup = page.getByRole("dialog", { name: "Project setup", exact: true });
  await setup.getByRole("button", { name: "Add tag", exact: true }).click();
  await setup.getByLabel("Tag category", { exact: true }).fill("FEATURE");
  await setup.getByLabel("Tag name", { exact: true }).fill("Validation");
  await setup.getByRole("button", { name: "Add dimension", exact: true }).click();
  await expect(setup.getByLabel("Dimension name", { exact: true })).toHaveValue("Machine");
  await expect(setup.getByLabel("Dimension key", { exact: true })).toHaveValue("machine");
  await expect(setup.getByLabel("Value selection", { exact: true })).toHaveValue("false");
  await setup.getByRole("button", { name: "Add value to Machine", exact: true }).click();
  await setup.getByLabel("Value label", { exact: true }).fill("Cell A");
  await setup.getByLabel("Value key", { exact: true }).fill("cell-a");
  for (const name of ["PLC", "Service", "Admin"]) {
    await setup.getByRole("button", { name: "Add resource type", exact: true }).click();
    await setup.getByLabel("Resource type name", { exact: true }).last().fill(name);
    await setup.getByLabel("Resource type key", { exact: true }).last().fill(name.toLowerCase());
  }
  await save(page, "Save setup");
  await button(page, "Phases").click(); await button(page, "Add phase").click();
  await field(page, "Phase name").fill("Implementation"); await field(page, "Phase code").fill("P1");
  await field(page, "Start date").fill("2026-10-19");
  await field(page, "Phase duration (days)").fill("10");
  await expect(field(page, "End date")).toHaveValue("2026-10-30");
  await button(page, "Create phase").click(); await expectPhaseListAfterSave(page);
  await phaseList(page).getByRole("button", { name: "Close", exact: true }).click(); await ready(page);
  await addItem(page, "Group", "Engineering", "1");
  await openItem(page, "Engineering"); await closeDetails(page);
  await addItem(page, "Work package", "Control logic", "1.1", async () => {
    await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
    await paneEditor(page, "Add work package").getByLabel("Department/Expertise", { exact: true }).selectOption({ label: "Software" }); await paneEditor(page, "Add work package").getByLabel("Status", { exact: true }).fill("PLANNED");
    await paneEditor(page, "Add work package").getByLabel("Machine", { exact: true }).selectOption({ label: "Cell A" });
    await page.getByRole("checkbox", { name: "FEATURE: Validation", exact: true }).check();
  });
  await openItem(page, "Engineering"); await closeDetails(page);
  await addItem(page, "Work package", "Handover notes", "1.2");
  const state = await ownSnapshot();
  expect(state.items.map(item => [item.values.title, item.estimate])).toEqual(expect.arrayContaining([["Engineering", null], ["Control logic", null], ["Handover notes", null]]));
  expect(state.items).toHaveLength(4);
  expect(state.items.filter(item => item.values.parentScopeItemId === null)).toEqual([
    expect.objectContaining({ values: expect.objectContaining({ title: "Manual validation · synthetic", nodeType: "GROUP" }) }),
  ]);
  record.values = { ...record.values, code, projectId, intakeId, changeSetId, setup: state };
});

script("S1.3", "Save the first estimate and numeric/layout retests", async record => {
  await openItem(page, "Control logic", "Create estimate");
  await field(page, "Calculator version").selectOption({ label: "Direct Hours · 260722-v2" });
  await field(page, "Direct expected effort · h").fill("40");
  await field(page, "Commercial mode").selectOption({ label: "Entered effort + buffer" });
  await field(page, "Commercial buffer · %").fill("10"); await allocation(page, "40");
  await preview(page);
  await expect(page.getByRole("group", { name: "Proposed effort totals" }).locator("strong")).toHaveText(["40", "0", "4", "44"]);
  await evidence.capture(page, record, "preview");
  await save(page, "Save estimate"); await closeDetails(page);
  record.values.totals = await totals(page, "40", "44");
  await expect(page.getByTestId("expected-summary")).toContainText("partial");
  initialControl = (await ownSnapshot()).items.find(item => item.values.title === "Control logic")!;
  expect(Number(initialControl.estimate!.values.inputsJson.commercialBufferRate)).toBe(0.1);
  expect(initialControl.estimate).toMatchObject({ expectedEffortHours: "40.000000", contingencyHours: "0.000000", commercialBufferHours: "4.000000", quotedEffortHours: "44.000000" });
  await retest("R-D133", async r => {
    await openItem(page, "Control logic", "Edit estimate");
    const buffer = field(page, "Commercial buffer · %"), effort = field(page, "Direct expected effort · h");
    await expect(buffer).toHaveValue("10"); await buffer.fill("12.5"); await preview(page);
    await expect(page.getByRole("group", { name: "Proposed effort totals" }).locator("strong")).toHaveText(["40", "0", "5", "45"]);
    for (const invalid of ["1,5", "abc", "1e2", "-2", "+2", "12%", "1.2.3"]) {
      await buffer.fill(invalid); await expect(buffer).toHaveValue("12.5"); await expect(buffer).toHaveAttribute("aria-invalid", "true");
      await expect(button(page, "Validate calculation")).toBeDisabled(); await expect(button(page, "Save estimate")).toBeDisabled();
      await buffer.fill("12.5");
    }
    await buffer.focus(); await buffer.press("End"); await buffer.pressSequentially("a"); await expect(buffer).toHaveValue("12.5");
    await buffer.fill("12.5"); await effort.fill("40.001"); await expect(effort).toHaveValue("40");
    await expect(button(page, "Validate calculation")).toBeDisabled(); await effort.fill("40");
    r.values = { preview: ["40", "0", "5", "45"], rejectedEntries: ["1,5", "abc", "1e2", "-2", "+2", "12%", "1.2.3", "40.001"] };
    await evidence.capture(page, r, "numeric"); await cancelDraft(page);
    await button(page, "Phases").click(); await button(page, "Edit Implementation").click();
    const duration = field(page, "Phase duration (days)");
    await expect(duration).toHaveValue("10");
    await duration.fill("20");
    await expect(duration).toHaveValue("20");
    await expect(duration).not.toHaveAttribute("aria-invalid", "true");
    await expect(field(page, "End date")).toHaveValue("2026-11-13");
    await cancelDraft(page); await closeDetails(page);
    expect((await ownSnapshot()).items.find(item => item.id === initialControl.id)!.estimate).toEqual(initialControl.estimate);
  });
  await retest("R-D134", async r => {
    await openItem(page, "Control logic", "Edit estimate");
    const editor = paneEditor(page, "Edit estimate");
    await footerGaps(editor, ["Validate calculation", "Cancel", "Save estimate"]);
    const box = await editor.evaluate(node => {
      const pane = node.closest(".details-pane")!, form = node.querySelector("form")!.getBoundingClientRect();
      const head = node.querySelector<HTMLElement>(".pane-editor__header")!, style = getComputedStyle(head);
      return { full: pane.hasAttribute("data-full"), width: form.width, cap: head.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
    });
    expect(box.full).toBe(viewport.width === 1280); expect(box.cap).toBe(720); expect(box.width).toBeLessThanOrEqual(720);
    if (viewport.width === 1280) await expect(button(page, "Back to grid")).toBeVisible();
    const footer = editor.locator("footer"); const before = await footer.boundingBox();
    await editor.locator(".pane-editor__body").evaluate(node => { node.scrollTop = node.scrollHeight; });
    expect((await footer.boundingBox())!.y).toBe(before!.y);
    for (const b of await footer.getByRole("button").all()) await expect(b).toBeInViewport({ ratio: 1 });
    await field(page, "Allocation 1 hours").fill("39.999999"); await preview(page);
    await expect(page.getByRole("region", { name: "Calculation preview" })).toContainText("0.000001");
    await expect(button(page, "Save estimate")).toBeDisabled();
    r.values = { layout: box, allocation: await field(page, "Allocation 1 hours").inputValue(), savedEstimate: initialControl.estimate };
    // This pack creates ordinary precision. Higher saved precision is separately
    // exercised without writes by editing.spec.ts; do not fabricate a saved value.
    r.notes.push("Exact saved higher-precision exception: existing editing.spec.ts 'exact percentages and immediate numeric restrictions at numeric-desktop/numeric-laptop' uses a read fixture. This synthetic checkpoint has no higher-precision saved value.");
    await evidence.capture(page, r, "layout");
    await field(page, "Allocation 1 hours").fill("40"); await preview(page);
    await expect(page.getByRole("group", { name: "Proposed effort totals" }).locator("strong")).toHaveText(["40", "0", "4", "44"]);
    await cancelDraft(page); await closeDetails(page);
    expect((await ownSnapshot()).items.find(item => item.id === initialControl.id)!.estimate).toEqual(initialControl.estimate);

  });
  await retest("R-D135-import", async r => {
    await setTheme(page, "light");
    const dialog = await importPreview(page, await readFile("docs/templates/ai-project-intake/example-project-intake-1.0.json", "utf8"));
    await dialog.getByLabel("Project code", { exact: true }).fill(`${code}-RETEST`);
    await dialog.getByLabel("Project name", { exact: true }).fill("Cancelled footer retest");
    await expect(dialog).toContainText("Code or name changed. Click Validate changes before importing.");
    await dialog.getByRole("button", { name: "Validate changes", exact: true }).click();
    await expect(dialog).toContainText("No blocking errors.");
    await footerGaps(dialog, ["Review warnings", "Validate changes", "Cancel", "Import project"]);
    await dialog.getByRole("button", { name: "Review warnings", exact: true }).click();
    await expect(dialog.locator("label.import-warning input").first()).toBeFocused();
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeDisabled();
    r.values.warnings = await acknowledge(page);
    await dialog.getByLabel("Internal reason", { exact: true }).fill("Cancelled footer retest");
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeEnabled();
    await expectFixedDialogFooter(dialog);
    const body = dialog.locator(".editing-dialog-body");
    expect(await body.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    await evidence.capture(page, r, "light-footer");
    await cancelDraft(page);
    expect((await (await page.request.get("/api/projects")).json()).map((p: { code: string }) => p.code).sort()).toEqual([code, `${code}-INTAKE`].sort());
  });
  await enterViewMode(page); record.values.saved = initialControl;
});

script("S1.4", "Read scope and calculation context; filter retest", async record => {
  await button(page, "Expand all").click(); await field(page, "Search scope").fill("1.1");
  await openItem(page, "Control logic");
  const pane = detailsPane(page);
  record.values.tabs = {};
  for (const name of ["Overview", "Calculation", "Phases", "Tags & Dimensions", "Resources", "History"]) {
    await pane.getByRole("tab", { name, exact: true }).click();
    await expect(pane.getByRole("tabpanel")).not.toHaveAttribute("aria-busy", "true");
    const text = await pane.getByRole("tabpanel").innerText();
    (record.values.tabs as Record<string, string>)[name] = text;
    if (name === "Calculation") {
      await expect(pane).toContainText("Direct Hours"); await expect(pane).toContainText("260722-v2");
      const inputs = pane.locator(".details-section").filter({ has: page.getByRole("heading", { name: "Saved inputs", exact: true }) });
      for (const [label, value] of [["Direct expected effort · h", "40"], ["Commercial mode", "Entered effort + buffer"], ["Commercial buffer · %", "10 %"]]) {
        await expect(inputs.locator("dl > div").filter({ has: page.getByText(label!, { exact: true }) }).locator("dd")).toHaveText(value!);
      }
      const breakdown = pane.locator(".details-section").filter({ has: page.getByRole("heading", { name: "Saved breakdown", exact: true }) }).getByRole("table");
      for (const [component, hours] of [["Direct effort", "40"], ["Commercial buffer", "4"]]) {
        await expect(breakdown.getByRole("row").filter({ has: page.getByRole("cell", { name: new RegExp(`^${component}`) }) }).getByRole("cell").last()).toHaveText(hours!);
      }
    }
    if (name === "Resources") await expect(pane).toContainText("No resource requirements added yet.");
    if (name === "Tags & Dimensions") { await expect(pane).toContainText("Cell A"); await expect(pane).toContainText("Validation"); }
  }
  await closeDetails(page); await openItem(page, "Engineering");
  await pane.getByRole("tab", { name: "Overview", exact: true }).click();
  await expect(pane).toContainText("Whole-group effort"); await expect(pane).toContainText("40 h"); await expect(pane).toContainText(/1 work package.*no estimate/);
  await evidence.capture(page, record, "group-partial"); await closeDetails(page);
  await retest("R-filters", async r => {
    await field(page, "Search scope").fill("Control");
    await setFilter(page, "Machine", ["Cell A"]); await setFilter(page, "Features", ["Validation"]);
    await expect(button(page, "Control logic")).toBeVisible(); await expect(button(page, "Engineering")).toBeVisible(); await expect(button(page, "Handover notes")).toHaveCount(0);
    await expect(page.getByTestId("matching-count")).toHaveText("1 / 2");
    r.values.filteredTotals = await totals(page, "40", "44");
    await expect(page.locator(".summary-tile").filter({ hasText: "Filtered expected effort" })).toBeVisible();
    await expect(page.locator(".summary-tile").filter({ hasText: "Filtered quoted effort" })).toBeVisible();
    await evidence.capture(page, r, "matched-with-parent");
    await clearAllFilters(page); await expect(field(page, "Search scope")).toHaveValue("Control");
    // Department/Expertise includes both leaves (the second takes its sibling's department
    // by default, read from the real state); AND Machine narrows to one.
    await button(page, "Clear search").click();
    const s = await ownSnapshot();
    r.values.disciplines = s.items.filter(i => i.values.nodeType === "WORK_PACKAGE").map(i => s.departments.find(d => d.id === i.values.departmentId)?.name ?? null);
    await setFilter(page, "Department/Expertise", ["Software"]);
    await expect(button(page, "Control logic")).toBeVisible(); await expect(button(page, "Handover notes")).toBeVisible();
    await setFilter(page, "Machine", ["Cell A"]); await expect(button(page, "Handover notes")).toHaveCount(0);
    await clearAllFilters(page); await expect(button(page, "Handover notes")).toBeVisible();
    r.values.clearAllPreservesSearch = true; r.values.orWithinAndAcross = true;
  });
  await button(page, "Estimates").click();
  await field(page, "Calculator profile").selectOption({ label: "Direct Hours" });
  for (const name of ["Inputs", "Components", "Results", "All"]) await button(page, name).click();
  await expect(page.locator(".summary-tile").filter({ hasText: "Expected effort · Direct Hours" })).toBeVisible();
  await expect(page.locator(".summary-tile").filter({ hasText: "Quoted effort · Direct Hours" })).toBeVisible();
  record.values.profileTotals = await totals(page, "40", "44");
  const grid = page.getByRole("treegrid");
  const before = await grid.locator(".data-row .cell-code").first().boundingBox();
  await grid.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  const after = await grid.locator(".data-row .cell-code").first().boundingBox();
  expect(Math.abs(before!.x - after!.x)).toBeLessThan(1);
  await field(page, "Search scope").fill("Control logic"); await button(page, "Results").click();
  record.values.csv = await download(page, "Visible rows (.csv)", join(evidenceDirectory, "S1.4-visible.csv"));
  const csv = await readFile(join(evidenceDirectory, "S1.4-visible.csv"), "utf8");
  expect(csv).toContain("Control logic"); expect(csv).not.toContain("Handover notes");
  await button(page, "Scope").click(); await expect(field(page, "Search scope")).toHaveValue("Control logic");
  await expect(page.getByRole("treegrid").getByRole("columnheader", { name: /Direct expected effort|Commercial buffer|Commercial mode|Work package type|Size or direct hours/ })).toHaveCount(0);
  await field(page, "Search scope").fill("");
  record.humanOnly.push({ result: "Skipped", reason: "Horizontal-scroll comfort and subjective clarity require the owner walkthrough." });
});

script("S1.5", "Reject bad input and capture VAL-A at 50 / 54 h", async record => {
  await ensureEditMode(page);
  await baseline(page, "VAL-A", false);
  await expect(page.getByRole("dialog")).toContainText("Handover notes"); await evidence.capture(page, record, "baseline-blocked");
  await button(page, "Cancel").click(); await scope(); await edit(page, changeSetId);
  await openItem(page, "Control logic", "Edit estimate");
  for (const value of ["-1", "1,5"]) {
    await field(page, "Direct expected effort · h").fill(value);
    await expect(field(page, "Direct expected effort · h")).toHaveAttribute("aria-invalid", "true");
    await expect(paneEditor(page, "Edit estimate")).toContainText("Value not accepted");
    await expect(button(page, "Validate calculation")).toBeDisabled(); await expect(button(page, "Save estimate")).toBeDisabled();
    await evidence.capture(page, record, value === "-1" ? "negative-refused" : "comma-refused");
    await field(page, "Direct expected effort · h").fill("40");
  }
  await cancelDraft(page); await closeDetails(page);
  expect((await ownSnapshot()).items.find(item => item.id === initialControl.id)!.estimate).toEqual(initialControl.estimate);
  await openItem(page, "Handover notes", "Create estimate");
  await field(page, "Calculator version").selectOption({ label: "Legacy PSP · 260722-v2" });
  await expect(field(page, "Work package type")).toHaveValue("Programming logic (per module/sequence)");
  await expect(field(page, "Size or direct hours")).toHaveValue("M");
  await expect(field(page, "Commercial mode").locator("option:checked")).toHaveText("Likely effort · no buffer");
  await page.getByRole("checkbox", { name: "Use approved effort override", exact: true }).check();
  await field(page, "Override effort · h").fill("10"); await field(page, "Override reason").fill("Synthetic validation decision");
  await allocation(page, "10"); await preview(page); await save(page, "Save estimate");
  await openItem(page, "Handover notes"); await detailsPane(page).getByRole("tab", { name: "Calculation", exact: true }).click();
  await expect(detailsPane(page)).toContainText("Synthetic validation decision");
  await closeDetails(page); record.values.totals = await totals(page, "50", "54");
  const before = await ownSnapshot(); await baseline(page, "VAL-A", true);
  expect((await ownSnapshot()).sequence).toBe(before.sequence);
  record.values.snapshot = before.sequence;
  record.values.baselines = await (await page.request.get(`/api/projects/${projectId}/baselines`)).json();
  await scope();
});

script("S2.1", "Cancel a draft and save only a title; Edit item retest", async record => {
  await edit(page, changeSetId); await openItem(page, "Control logic");
  await detailsPane(page).getByRole("tab", { name: "Overview", exact: true }).click();
  await detailsPane(page).getByText("Technical details", { exact: true }).click();
  await expect(detailsPane(page)).toContainText(initialControl.id); record.values.stableId = initialControl.id;
  const before = (await ownSnapshot()).items.find(item => item.id === initialControl.id)!;
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  await field(page, "Title").fill("Do not save");
  await button(page, "Cancel").click(); await button(page, "Keep editing").click(); await expect(field(page, "Title")).toHaveValue("Do not save");
  await cancelDraft(page);
  expect((await ownSnapshot()).items.find(item => item.id === initialControl.id)).toEqual(before);
  await retest("R-D135-item", async r => {
    await openItem(page, "Control logic", "Edit item");
    const editor = paneEditor(page, "Edit item");
    for (let i = 0; i < 8 && !(await editor.locator(".pane-editor__body").evaluate(node => node.scrollHeight > node.clientHeight + 40)); i++) await button(page, "Add resource requirement").click();
    await footerGaps(editor, ["Cancel", "Save item"]); await expectFixedPaneFooter(detailsPane(page));
    r.values.fixedFooter = true;
    await field(page, "Title").fill("Do not save"); await button(page, "Cancel").click(); await button(page, "Keep editing").click();
    await expect(field(page, "Title")).toHaveValue("Do not save"); await cancelDraft(page);
    expect((await ownSnapshot()).items.find(item => item.id === initialControl.id)).toEqual(before);
  });
  await openItem(page, "Control logic", "Edit item"); await field(page, "Title").fill("Control logic reviewed");
  // Native Enter submission, not a synthetic click, for the D-135 keyboard retest.
  const saving = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(`/api/projects/${projectId}/editing`));
  await field(page, "Title").press("Enter"); expect((await saving).ok()).toBe(true);
  await expect(paneEditor(page, "Edit item")).toHaveCount(0); await ready(page);
  await expect(savedNotice(page)).toBeVisible();
  await expectMode(page, "Editing"); await expectWorkingChangeSet(page, "VAL-CHECK");
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic reviewed", exact: true })).toBeVisible();
  const current = (await ownSnapshot()).items.find(item => item.id === initialControl.id)!;
  expect(current.values).toEqual({ ...before.values, title: "Control logic reviewed" }); expect(current.estimate).toEqual(before.estimate);
  record.values.saved = current; record.values.totals = await totals(page, "50", "54"); await closeDetails(page);
});

script("S2.2", "Require allocation and a fresh preview; 58 / 62.8 h", async record => {
  await openItem(page, "Control logic reviewed", "Edit estimate");
  await field(page, "Direct expected effort · h").fill("48"); await field(page, "Allocation 1 hours").fill("47"); await preview(page);
  await expect(button(page, "Save estimate")).toBeDisabled();
  record.values.refusal = await page.getByRole("region", { name: "Calculation preview" }).innerText(); await evidence.capture(page, record, "allocation-refused");
  await field(page, "Allocation 1 hours").fill("48"); await preview(page); await expect(button(page, "Save estimate")).toBeEnabled();
  await field(page, "Direct expected effort · h").fill("49"); await expect(button(page, "Save estimate")).toBeDisabled();
  await field(page, "Direct expected effort · h").fill("48"); await preview(page); await save(page, "Save estimate"); await closeDetails(page);
  record.values.totals = await totals(page, "58", "62.8");
  expect((await ownSnapshot()).items.find(item => item.id === initialControl.id)!.estimate).toMatchObject({ expectedEffortHours: "48.000000", quotedEffortHours: "52.800000" });
});

script("S2.3", "Independent staffing and recorded phase dates", async record => {
  await openItem(page, "Control logic reviewed", "Edit item");
  for (const [index, resource] of ["PLC", "Service", "Admin"].entries()) {
    await button(page, "Add resource requirement").click(); await field(page, `Resource ${index + 1}`).selectOption({ label: resource });
    if (index < 2) {
      await field(page, `Phase for resource ${index + 1}`).selectOption({ label: "Implementation" });
      await page.getByLabel("Qualitative only", { exact: true }).nth(index).uncheck();
      await field(page, `Assignment ${index + 1} · %`).fill(index === 0 ? "20" : "200");
    }
  }
  await save(page, "Save item"); await openItem(page, "Control logic reviewed");
  await detailsPane(page).getByRole("tab", { name: "Resources", exact: true }).click();
  const resourceTable = detailsPane(page).getByRole("table");
  for (const [name, fte, hours] of [["PLC", "0.2", "14.2"], ["Service", "2", "142"]]) {
    const row = resourceTable.getByRole("row").filter({ hasText: name });
    await expect(row).toContainText(`${fte} FTE`);
    expect(Number((await row.getByRole("cell").last().innerText()).trim().split(/\s/)[0])).toBe(Number(hours));
  }
  const admin = resourceTable.getByRole("row").filter({ hasText: "Admin" });
  await expect(admin.getByRole("cell").nth(1)).toHaveText("Qualitative");
  await expect(admin.getByRole("cell").last()).toHaveText("Excluded");
  record.values.resourcesBefore = await resourceTable.innerText(); await evidence.capture(page, record, "before-duration"); await closeDetails(page);
  await button(page, "Phases").click(); await button(page, "Edit Implementation").click();
  await field(page, "Start date").fill("2026-11-02");
  await field(page, "Phase duration (days)").fill("20");
  await expect(field(page, "End date")).toHaveValue("2026-11-27");
  await button(page, "Save phase").click(); await expectPhaseListAfterSave(page); await closeDetails(page);
  await openItem(page, "Control logic reviewed"); await detailsPane(page).getByRole("tab", { name: "Resources", exact: true }).click();
  expect(Number((await resourceTable.getByRole("row").filter({ hasText: "PLC" }).getByRole("cell").last().innerText()).trim().split(/\s/)[0])).toBe(28.4);
  expect(Number((await resourceTable.getByRole("row").filter({ hasText: "Service" }).getByRole("cell").last().innerText()).trim().split(/\s/)[0])).toBe(284); record.values.resourcesAfter = await resourceTable.innerText();
  await expect(admin.getByRole("cell").nth(1)).toHaveText("Qualitative");
  await expect(admin.getByRole("cell").last()).toHaveText("Excluded");
  await detailsPane(page).getByRole("tab", { name: "Phases", exact: true }).click();
  const phaseAllocation = detailsPane(page).getByRole("table").getByRole("row").filter({ has: page.getByText("Implementation", { exact: true }) });
  await expect(phaseAllocation).toHaveCount(1);
  await expect(phaseAllocation.getByRole("cell").nth(1)).toHaveText("Direct effort");
  await expect(phaseAllocation.getByRole("cell").last()).toHaveText("48");
  record.values.allocationHours = await phaseAllocation.getByRole("cell").last().innerText();
  await closeDetails(page);
  await button(page, "Plan").click(); await expectMode(page, "Editing paused");
  await expect(page.getByLabel("Project plan summary")).toContainText("26 calendar days");
  await expect(page.getByLabel("Project plan summary")).toContainText("2 Nov 2026");
  await page.getByText("Recorded phase dates and durations", { exact: true }).click();
  const plan = page.getByRole("table", { name: "Recorded phase plan · calendar days are inclusive" });
  await expect(plan.getByRole("row").filter({ hasText: "Implementation" })).toContainText("20 working days");
  expect((await ownSnapshot()).phases.find(phase => phase.isCurrent && phase.values.name === "Implementation")!.values).toMatchObject({
    startDate: "2026-11-02", finishDate: "2026-11-27", workingDurationMinutes: null,
  });
  record.values.plan = await page.locator("body").innerText();
  await evidence.capture(page, record, "dated-plan"); await scope(); await expectMode(page, "Editing"); record.values.totals = await totals(page, "58", "62.8");
});

script("S2.4", "Detect and resolve two real stale saves", async record => {
  const other = await context.newPage();
  try {
    await other.goto("/"); await selectProject(other, projectId); await edit(other, changeSetId);
    await openItem(page, "Control logic reviewed", "Edit item"); await openItem(other, "Control logic reviewed", "Edit item");
    await field(page, "Description").fill("Saved in tab A"); await save(page, "Save item");
    await field(other, "Title").fill("Control logic final"); await button(other, "Save item").click();
    const conflict = other.getByRole("alert", { name: "Edit conflict" });
    await expect(conflict).toContainText("This item changed while you were editing");
    const heading = await conflict.getByRole("heading").innerText();
    if (heading !== "This item changed while you were editing") {
      record.conclusion = "Fail";
      record.notes.push(`Pack wording finding: expected conflict heading "This item changed while you were editing"; observed ${JSON.stringify(heading)}. Both real stale-save checks continue because the state precondition remains valid.`);
    }
    record.values.firstConflict = await conflict.innerText(); await evidence.capture(other, record, "reload-conflict");
    await button(other, "Reload current").click(); await expect(field(other, "Title")).toHaveValue("Control logic reviewed"); await expect(field(other, "Description")).toHaveValue("Saved in tab A");
    await openItem(page, "Control logic reviewed", "Edit item"); await field(page, "Description").fill("Second save in tab A"); await save(page, "Save item");
    await field(other, "Title").fill("Control logic final"); await button(other, "Save item").click(); await expect(conflict).toBeVisible();
    record.values.secondConflict = await conflict.innerText(); await evidence.capture(other, record, "reapply-conflict");
    const before = await ownSnapshot(); await button(other, "Reapply proposed changes").click();
    await expect(field(other, "Title")).toHaveValue("Control logic final"); await expect(field(other, "Description")).toHaveValue("Second save in tab A");
    expect((await ownSnapshot()).sequence).toBe(before.sequence);
    await save(other, "Save item");
  } finally { await other.close(); }
  await closeDetails(page); await button(page, "Refresh").click(); await ready(page);
  const item = (await ownSnapshot()).items.find(item => item.id === initialControl.id)!;
  expect(item.values).toMatchObject({ title: "Control logic final", description: "Second save in tab A" });
  record.values.saved = item; record.values.totals = await totals(page, "58", "62.8");
});

script("S2.5", "Read preserved history", async record => {
  await openItem(page, "Control logic final"); await detailsPane(page).getByRole("tab", { name: "Overview", exact: true }).click();
  await detailsPane(page).getByText("Technical details", { exact: true }).click(); await expect(detailsPane(page)).toContainText(initialControl.id);
  await detailsPane(page).getByRole("tab", { name: "History", exact: true }).click();
  await detailsPane(page).getByRole("button", { name: "Expand all", exact: true }).click();
  await expect(detailsPane(page)).toContainText("Control logic reviewed"); await expect(detailsPane(page)).toContainText("Control logic final");
  await expect(detailsPane(page)).toContainText("VAL-CHECK"); await expect(detailsPane(page)).toContainText(actorName);
  await expect(detailsPane(page)).toContainText("Synthetic manual validation");
  await expect(detailsPane(page)).toContainText("40"); await expect(detailsPane(page)).toContainText("48");
  const history = await detailsPane(page).innerText(); expect(history).not.toContain("Do not save");
  for (const summary of await detailsPane(page).getByText("Unchanged · carried forward", { exact: true }).all()) await summary.click();
  const current = (await ownSnapshot()).items.find(i => i.id === initialControl.id)!;
  expect(current.id).toBe(initialControl.id); expect(current.revisionId).not.toBe(initialControl.revisionId);
  record.values = { stableId: current.id, firstRevision: initialControl.revisionId, currentRevision: current.revisionId, history };
  record.notes.push("Older-history limit not encountered in this small project."); await closeDetails(page);
});

script("S2.6", "Capture VAL-B and refuse a duplicate snapshot", async record => {
  const sequence = (await ownSnapshot()).sequence; await baseline(page, "VAL-B", true); expect((await ownSnapshot()).sequence).toBe(sequence);
  await baseline(page, "Duplicate", false); await expect(page.getByRole("dialog")).toContainText("already captures this project sequence");
  await evidence.capture(page, record, "duplicate-refused"); await button(page, "Cancel").click(); await compare();
  await expect(page.getByTestId("delta-total-a")).toHaveText("50"); await expect(page.getByTestId("delta-total-b")).toHaveText("58");
  const library: { baselines: BaselineSummary[] } = await (await page.request.get(`/api/projects/${projectId}/baselines`)).json();
  record.values.baselines = library;
  expect(library.baselines).toHaveLength(2);
  for (const [name, expected, quoted] of [["VAL-A", "50.000000", "54.000000"], ["VAL-B", "58.000000", "62.800000"]]) {
    expect(library.baselines.find(baseline => baseline.name === name)).toMatchObject({ versionLabel: null, totals: { expectedEffortHours: expected, quotedEffortHours: quoted } });
  }
});

script("S3.1", "Reconcile every baseline metric", async record => {
  const metrics = [["EXPECTED_EFFORT", "+8"], ["CONTINGENCY", "0"], ["EXPECTED_PLUS_CONTINGENCY", "+8"], ["COMMERCIAL_BUFFER", "+0.8"], ["QUOTED_EFFORT", "+8.8"]];
  record.values.metrics = {};
  for (const [metric, delta] of metrics) {
    await field(page, "Comparison metric").selectOption(metric!);
    await expect(page.getByTestId("delta-reconciled")).toContainText("The change adds up exactly"); await expect(page.getByTestId("delta-net")).toHaveText(delta!);
    (record.values.metrics as Record<string, unknown>)[metric!] = { a: await page.getByTestId("delta-total-a").innerText(), b: await page.getByTestId("delta-total-b").innerText(), delta: await page.getByTestId("delta-net").innerText() };
    await evidence.capture(page, record, metric!.toLowerCase());
  }
  await field(page, "Comparison metric").selectOption("EXPECTED_EFFORT");
  await button(page, "View all contributions").click(); await expect(detailsPane(page).getByRole("status")).toContainText("Exact match");
  await expect(detailsPane(page)).toContainText("Control logic");
  await expect(detailsPane(page).getByRole("cell", { name: "-40", exact: true })).toBeVisible();
  await expect(detailsPane(page).getByRole("cell", { name: "+48", exact: true })).toBeVisible();
  record.values.contributions = await detailsPane(page).innerText(); await evidence.capture(page, record, "ledger");
  await button(page, "Close contributions").click();
  for (const name of ["Work packages", "Components", "Phases", "Resources", "Change Sets", "Summary"]) {
    await page.getByRole("tab", { name, exact: true }).click();
    if (name === "Resources") {
      await expect(page.getByRole("tabpanel")).toContainText("Resource FTE and resource hours are separate from estimate hours.");
      await expect(page.getByRole("table", { name: "Resource demand changes", exact: true })).toBeVisible();
      record.values.resourceComparison = await page.getByRole("tabpanel").innerText();
      await expect(page.getByTestId("delta-net")).toHaveText("+8");
    }
  }
  await field(page, "Group comparison").selectOption("tags"); await expect(page.getByRole("tabpanel")).toContainText(/overlap.*do not add/i);
  await field(page, "Group comparison").selectOption("hierarchy");
  await compare("VAL-B", "VAL-A"); await expect(page.getByTestId("delta-net")).toHaveText("-8");
  await compare("VAL-A", "VAL-A"); await expect(page.getByTestId("delta-net")).toHaveText("0"); await compare();
  record.humanOnly.push({ result: "Skipped", reason: "Moved/renamed task cards require an owner-supplied checked dataset; this VAL fixture has no move." });
});

script("S3.2", "Read reports and download artifacts", async record => {
  record.values.markdown = await download(page, "Download comparison report (.md)", join(evidenceDirectory, "S3.2-comparison.md"));
  const markdown = await readFile(join(evidenceDirectory, "S3.2-comparison.md"), "utf8");
  for (const text of [code, "VAL-A", "VAL-B", "50.000000", "58.000000", "8.000000", "Reconciliation: PASS"]) expect(markdown).toContain(text);
  await button(page, "Export").click(); const opened = context.waitForEvent("page");
  await page.getByRole("link", { name: "Open customer report (new tab)", exact: true }).click(); const report = await opened;
  try {
    await expect(report).toHaveTitle("Customer baseline comparison · ScopeΣ");
    await expect(report.locator("body")).toContainText("Expected effort increased by 8 h, from 50 h to 58 h.");
    for (const [id, text] of [["customer-report-total-a", "50"], ["customer-report-total-b", "58"], ["customer-report-net", "+8"]]) await expect(report.getByTestId(id!)).toHaveText(text!);
    expect(await report.locator("body").innerText()).not.toContain(initialControl.id);
    await report.getByLabel("Branch depth").selectOption({ label: "All levels" }); await button(report, "Apply options").click();
    await report.getByLabel("Include internal reasons", { exact: true }).check(); await button(report, "Apply options").click();
    await expect(report.locator("body")).toContainText("Synthetic manual validation");
    await report.getByLabel("Include internal reasons", { exact: true }).uncheck(); await button(report, "Apply options").click();
    await expect(report.locator("body")).not.toContainText("Synthetic manual validation");
    const downloading = report.waitForEvent("download"); await report.getByRole("link", { name: "Download Excel (.xlsx)", exact: true }).click();
    const xlsx = await downloading; await xlsx.saveAs(join(evidenceDirectory, "S3.2-comparison.xlsx"));
    expect((await readFile(join(evidenceDirectory, "S3.2-comparison.xlsx"))).subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 3, 4]));
    record.values.xlsx = xlsx.suggestedFilename();
    record.values.spreadsheet = await spreadsheetSummary(join(evidenceDirectory, "S3.2-comparison.xlsx"));
    expect(record.values.spreadsheet).toEqual({ B7: "50", B8: "58", B9: "8" });
    // Observe the print button without claiming an OS dialog inspection.
    await report.evaluate(() => { window.print = () => { document.documentElement.dataset.acceptancePrintCalled = "true"; }; });
    await button(report, "Print or save as PDF").click(); await expect(report.locator("html")).toHaveAttribute("data-acceptance-print-called", "true");
    await report.emulateMedia({ media: "print" }); await expect(report.getByTestId("customer-report-toolbar")).toBeHidden();
    for (const row of await report.locator("tr").all()) await expect(row).toHaveCSS("break-inside", "avoid");
    await report.pdf({ path: join(evidenceDirectory, "S3.2-comparison.pdf"), format: "A4", printBackground: true, displayHeaderFooter: false });
    await evidence.capture(report, record, "print");
    record.values.customerReport = await report.locator("body").innerText();
  } finally { await report.close(); }
  record.conclusion = "Blocked";
  record.notes.push("Automated report assertions passed. Pack S3.2 explicitly requires PDF/spreadsheet viewer inspection; that human portion remains blocked.");
  record.humanOnly.push({ result: "Skipped", reason: "Native print-dialog settings, PDF viewer page breaks and spreadsheet application/version/layout require a person. Chromium PDF and XLSX download checks are not substitutes." });
});

script("S3.3", "Export/import an independent copy and refuse invalid JSON", async record => {
  await scope();
  record.values.export = await download(page, "Project file (.json)", join(evidenceDirectory, "before-refresh.json")); beforeRefresh = await readFile(join(evidenceDirectory, "before-refresh.json"), "utf8");
  await ensureEditMode(page);
  const duplicate = await importPreview(page, beforeRefresh); await expect(duplicate).toContainText("Project code already exists.");
  await evidence.capture(page, record, "duplicate-code");
  await duplicate.getByLabel("Project code", { exact: true }).fill(`${code}-COPY`); await duplicate.getByLabel("Project name", { exact: true }).fill("Validation copy · synthetic");
  await duplicate.getByRole("button", { name: "Validate changes", exact: true }).click(); await expect(duplicate).toContainText("No blocking errors.");
  record.values.warnings = await acknowledge(page); await duplicate.getByLabel("Internal reason", { exact: true }).fill("Synthetic transfer validation");
  await duplicate.getByRole("button", { name: "Import project", exact: true }).click(); await expect(duplicate).toHaveCount(0); await ready(page);
  copyId = await selectedProjectId(page); expect(copyId).not.toBe(projectId); await expectMode(page, "Viewing"); record.values.copyTotals = await totals(page, "58", "62.8");
  const copy = await snapshot(page, copyId); expect(copy.changeSets).toEqual([]); expect(copy.items.some(item => item.id === initialControl.id)).toBe(false);
  await button(page, "Baselines").click(); expect((await (await page.request.get(`/api/projects/${copyId}/baselines`)).json()).baselines).toHaveLength(0);
  await expect(page.locator("body")).toContainText(/no baselines/i); await scope(); await selectProject(page, projectId); await ensureEditMode(page); await ready(page);
  const before = await (await page.request.get("/api/projects")).json(); const invalid = await importPreview(page, "{"); await expect(invalid).toContainText("File must be valid JSON.");
  await evidence.capture(page, record, "invalid-json"); await cancelDraft(page);
  expect(await (await page.request.get("/api/projects")).json()).toEqual(before); record.values.copyId = copyId;
});

script("S3.4", "Apply exactly one title refresh", async record => {
  const before = await ownSnapshot(); const content = beforeRefresh.replaceAll("Control logic final", "Control logic refreshed");
  const originalFile = JSON.parse(beforeRefresh), editedFile = JSON.parse(content); expect(editedFile.source).toEqual(originalFile.source);
  const previewResponse = page.waitForResponse(response => response.url().endsWith(`/api/projects/${projectId}/refresh/preview`));
  const dialog = await importPreview(page, content, true);
  const proposed: RefreshPreview = await (await previewResponse).json();
  record.values.previewResponse = proposed;
  try {
    expect(proposed.errors).toEqual([]); expect(proposed.changes).toHaveLength(1);
    expect(proposed.changes[0]).toMatchObject({ kind: "scope", units: [{ unit: "title", before: "Control logic final", after: "Control logic refreshed" }] });
    expect(proposed.totals.after).toEqual(proposed.totals.before);
    expect(Number(proposed.totals.after.expectedEffortHours)).toBe(58); expect(Number(proposed.totals.after.quotedEffortHours)).toBe(62.8);
  } catch (error) { await cancelDraft(page); throw error; }
  await expect(dialog.getByRole("region", { name: "Refresh preview" })).toContainText("· 1 change ·");
  // The real preview response independently proves the exact changed paths.
  record.values.preview = await dialog.innerText();
  await expect(dialog).toContainText("Control logic refreshed");
  record.values.warnings = await acknowledge(page); await dialog.getByLabel("Internal reason", { exact: true }).fill("Synthetic title refresh");
  await evidence.capture(page, record, "reviewed-preview");
  await dialog.getByRole("button", { name: "Refresh project", exact: true }).click(); await expect(dialog).toHaveCount(0); await ready(page);
  const after = await ownSnapshot(); const item = after.items.find(item => item.id === initialControl.id)!;
  const prior = before.items.find(item => item.id === initialControl.id)!;
  expect(item.values).toEqual({ ...prior.values, title: "Control logic refreshed" }); expect(item.estimate).toEqual(prior.estimate);
  expect(after.items.filter(item => item.revisionId !== before.items.find(old => old.id === item.id)?.revisionId)).toHaveLength(1);
  expect(after.changeSets.some(set => set.internalReason === "Synthetic title refresh")).toBe(false);
  record.values.totals = await totals(page, "58", "62.8");
  await openItem(page, "Control logic refreshed"); await detailsPane(page).getByRole("tab", { name: "History", exact: true }).click(); await expect(detailsPane(page)).toContainText("Synthetic title refresh"); await closeDetails(page);
  await download(page, "Project file (.json)", join(evidenceDirectory, "before-vocabulary.json")); beforeVocabulary = await readFile(join(evidenceDirectory, "before-vocabulary.json"), "utf8");
});

script("S3.5", "Revise choices without rewriting baselines", async record => {
  await edit(page, changeSetId); await button(page, "Project setup").click(); await button(page, "Rename Cell A").click();
  await field(page, "New name").fill("Cell North"); await button(page, "Save name").click();
  await expect(page.getByRole("dialog")).toHaveCount(0); await ready(page);
  await button(page, "Project setup").click(); await button(page, "Retire Validation").click();
  await page.getByRole("checkbox", { name: "I understand this cannot be undone.", exact: true }).check(); await button(page, "Retire choice").click();
  await expect(page.getByRole("dialog")).toHaveCount(0); await ready(page);
  await openItem(page, "Control logic refreshed"); await detailsPane(page).getByRole("tab", { name: "Tags & Dimensions", exact: true }).click();
  await expect(detailsPane(page)).toContainText("Cell North"); await expect(detailsPane(page)).toContainText("Validation · Retired"); await evidence.capture(page, record, "current-vocabulary"); await closeDetails(page);
  const stale = await importPreview(page, beforeVocabulary, true); await expect(stale).toContainText("Project vocabulary was renamed or retired after the base");
  await expect(stale.getByRole("button", { name: "Refresh project", exact: true })).toBeDisabled(); record.values.refusal = await stale.innerText(); await evidence.capture(page, record, "stale-vocabulary"); await cancelDraft(page);
  await button(page, "Baselines").click(); await compare(); await page.getByRole("tab", { name: "Summary", exact: true }).click();
  await field(page, "Group comparison").selectOption("machines"); await page.getByRole("checkbox", { name: "Changed only", exact: true }).uncheck();
  await expect(page.getByRole("table", { name: "Comparison summaries", exact: true })).toContainText("Cell A");
  await expect(page.getByRole("table", { name: "Comparison summaries", exact: true })).not.toContainText("Cell North"); await scope(); record.values.totals = await totals(page, "58", "62.8");
});

script("S4.1", "Retire exactly Handover notes; retain historical delta", async record => {
  await edit(page, changeSetId);
  const before = await ownSnapshot();
  const handover = before.items.find(item => item.values.title === "Handover notes")!;
  const previewing = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith(`/api/projects/${projectId}/editing`) && response.request().postDataJSON().action === "retirement.preview");
  await openItem(page, "Handover notes", "Retire item");
  const impact = await (await previewing).json();
  expect(impact.items).toEqual([{ id: handover.id, title: "Handover notes", nodeType: "WORK_PACKAGE", estimateId: handover.estimate!.id }]);
  record.values.preview = impact;
  const review = paneEditor(page, "Retire scope");
  await expect(button(page, "Confirm retirement")).toBeDisabled();
  await expect(review).toContainText("Handover notes"); await expect(review).not.toContainText("Control logic refreshed");
  record.values.impact = await review.innerText(); await evidence.capture(page, record, "impact"); await button(page, "Cancel").click();
  await openItem(page, "Handover notes", "Retire item");
  await page.getByRole("checkbox", { name: "I reviewed every listed item and understand that retirement cannot be undone.", exact: true }).check();
  await save(page, "Confirm retirement"); await closeDetails(page);
  await expect(page.getByTestId("scope-row").filter({ has: button(page, "Engineering") })).toHaveAttribute("aria-selected", "true");
  await expect(button(page, "Unretire")).toHaveCount(0); await expect(button(page, "Undo retirement")).toHaveCount(0);
  await expect(button(page, "Handover notes")).toHaveCount(0); record.values.totals = await totals(page, "48", "52.8");
  const after = await ownSnapshot(); expect(after.items).toHaveLength(before.items.length - 1);
  expect(after.items.find(i => i.id === initialControl.id)).toEqual(before.items.find(i => i.id === initialControl.id));
  await button(page, "Baselines").click(); await compare(); await field(page, "Comparison metric").selectOption("EXPECTED_EFFORT"); await expect(page.getByTestId("delta-net")).toHaveText("+8"); await scope();
});

script("S4.2", "Keyboard, help and empty-result recovery", async record => {
  await edit(page, changeSetId); await setFieldHelp(page, true); await openItem(page, "Control logic refreshed", "Edit estimate");
  const help = button(page, "Help: Commercial buffer · %"); await help.focus(); await help.press("Enter");
  await expect(page.getByText("Expected input", { exact: true })).toBeVisible(); await page.keyboard.press("Escape"); await expect(page.getByText("Expected input", { exact: true })).toBeHidden();
  await cancelDraft(page); await closeDetails(page); await enterViewMode(page);
  await field(page, "Search scope").fill("no-such-validation-item");
  await expect(page.getByTestId("scope-row")).toHaveCount(0); await expect(page.locator("body")).toContainText(/no .*match/i);
  record.values.emptyResult = await page.locator("body").innerText(); await evidence.capture(page, record, "empty"); await button(page, "Clear search").click();
  const grid = page.getByRole("treegrid");
  const rovingRow = grid.locator('[role="row"][tabindex="0"]');
  await field(page, "Search scope").focus();
  for (let i = 0; i < 40 && !(await rovingRow.evaluate(node => node === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(rovingRow).toBeFocused(); await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("scope-row").filter({ has: button(page, "Control logic refreshed") })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(detailsPane(page)).toBeVisible(); await expect(detailsPane(page).getByRole("tab", { selected: true })).toBeFocused();
  await page.keyboard.press("Escape"); await expect(detailsPane(page)).toHaveCount(0);
  await expect(rovingRow).toBeFocused(); await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("scope-row").filter({ has: button(page, "Control logic refreshed") })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(detailsPane(page)).toBeVisible();
  const messages = page.locator('[data-region="messages"]');
  const withMessages = await messages.isVisible() && !!(await messages.innerText()).trim();
  const cycle = ["tabs", ...(withMessages ? ["messages"] : []), "toolbar", "grid", "pane", "status", "app-bar"];
  record.values.f6 = [];
  await projectSwitcher(page).focus();
  for (const expected of cycle) {
    await page.keyboard.press("F6");
    const actual = await page.evaluate(() => document.activeElement?.closest("[data-region]")?.getAttribute("data-region"));
    (record.values.f6 as unknown[]).push(actual); expect(actual).toBe(expected);
  }
  await closeDetails(page);
  const header = grid.getByRole("button", { name: "Filter Department/Expertise", exact: true });
  await header.focus(); await header.press("Alt+ArrowDown"); await expect(filterPanel(page)).toBeVisible(); await page.keyboard.press("Escape");
  const headerHelp = grid.getByRole("columnheader", { name: "Department/Expertise", exact: true }).getByRole("button", { name: "Help: Department/Expertise", exact: true });
  await headerHelp.focus(); await expect(headerHelp).toHaveCSS("opacity", "1"); await page.keyboard.press("Escape");
  await openItem(page, "Engineering"); await expect(detailsPane(page)).toContainText("Group"); await closeDetails(page);
  await openItem(page, "Control logic refreshed"); await expect(detailsPane(page)).toContainText("Work package"); await closeDetails(page);
  for (const theme of ["dark", "light"] as const) {
    await setTheme(page, theme); await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await evidence.capture(page, record, theme);
  }
  record.humanOnly.push({ result: "Skipped", reason: "Focus/contrast comfort, screen-reader behavior, clipping judgments and accessibility certification require human assessment; bounded keyboard and geometry checks only." });
});

script("S4.3", "Read the all-project backup boundary without capture", async record => {
  const posts: string[] = [];
  const observe = (request: import("@playwright/test").Request) => { if (request.method() === "POST" && /backup/.test(request.url())) posts.push(request.url()); };
  page.on("request", observe);
  try {
    await openDownloadBackup(page); const dialog = page.getByRole("dialog", { name: /backup/i });
    for (const text of [/all projects/i, /history/i, /baseline/i, /unsaved/i, /same.device/i]) await expect(dialog).toContainText(text);
    await expect(dialog.getByRole("button", { name: "Create and download backup", exact: true })).toBeVisible();
    record.values.warnings = await dialog.innerText(); await evidence.capture(page, record, "warnings"); await button(page, "Close backup dialog").click(); expect(posts).toEqual([]);
  } finally { page.off("request", observe); }
  record.values.captureRequests = posts;
  record.humanOnly.push({ result: "Skipped", reason: "Off-device protection, restore proof and retention/removal are owner-led operations outside this read-only script." });
});

script("S4.4", "Hide all three synthetic projects without deletion", async record => {
  const before = await ownSnapshot();
  for (const id of [intakeId, copyId, projectId]) {
    await selectProject(page, id); await ensureEditMode(page); await ready(page); await chooseProjectAction(page, "Hide from project list…");
    const dialog = page.getByRole("dialog", { name: /Hide project/ }); await expect(dialog).toContainText("Nothing is deleted and the project stays open.");
    await dialog.getByRole("button", { name: "Hide project", exact: true }).click(); await expect(dialog).toHaveCount(0);
    await expect(projectSwitcher(page)).toContainText("Hidden"); await enterViewMode(page); await expectMode(page, "Viewing");
    await expect(page.getByRole("contentinfo", { name: "Status bar" })).toContainText("Hidden");
  }
  // The selected hidden project remains pinned in the switcher even with the
  // hidden list off; the other two hidden projects are omitted.
  expect(await listedProjectIds(page)).toEqual([projectId]); await setShowHiddenProjects(page, true);
  expect((await listedProjectIds(page)).sort()).toEqual([intakeId, copyId, projectId].sort());
  await expect(await openVisibilityHistory(page)).toContainText(actorName); record.values.visibilityHistory = await (await openVisibilityHistory(page)).innerText(); await closeProjectSwitcher(page);
  await ensureEditMode(page); await expect(await projectAction(page, "Unhide")).toBeVisible(); await closeProjectSwitcher(page); await enterViewMode(page);
  const after = await ownSnapshot(); expect(after.items).toEqual(before.items);
  record.values.projects = await (await page.request.get("/api/projects")).json();
  record.humanOnly.push({ result: "Skipped", reason: "Purge, password provisioning and acceptance/pilot/release decisions require the owner and are outside these scripts. No purge performed." });
});

// Keep acceptance findings visible to the CLI without preventing independent
// scripts from finishing when a wording-only mismatch leaves valid state.
test("Acceptance evidence has no unresolved failures", async () => {
  const findings = [...evidence.records.values()].filter(record => record.result === "Fail");
  expect(findings.map(record => ({ id: record.id, notes: record.notes, error: record.error })), "Acceptance findings remain; see per-script evidence").toEqual([]);
});
