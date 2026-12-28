import { expect, test, type APIRequestContext } from "./attributed-test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { decimal, fixedDecimal } from "../../src/domain/decimal";
import { comparisonMetrics, type BaselineComparison } from "../../src/contracts/baseline-delta";
import { ensureEditMode } from "./app-bar";
import { selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";

type ProjectRow = { id: string; code: string; hidden: boolean };
// Other chromium workers write their own fixtures while these tests run: the
// DEMO-EDIT-* editing projects, DEMO-LEGACY-GUARD and hidden TOUR-* practice
// projects (created mid-run by the tour/D-089/edit-session specs). Keep this set
// in step with the config/playwright.config.ts note on the chromium project. Every other
// project that existed before the test must be unchanged afterwards, the visited
// ones included; practice projects stay hidden, and no other project may appear.
const practice = (project: ProjectRow) => project.hidden && project.code.startsWith("TOUR-");
const concurrentlyWritten = (project: ProjectRow) => practice(project) || project.code.startsWith("DEMO-EDIT-") || project.code === "DEMO-LEGACY-GUARD";
async function expectOtherProjectsUnchanged(request: APIRequestContext, before: ProjectRow[], visited: string[]) {
  const stable = before.filter(project => !concurrentlyWritten(project));
  for (const code of visited) expect(stable.map(project => project.code)).toContain(code);
  const ids = new Set(stable.map(project => project.id)), known = new Set(before.map(project => project.id));
  const practiceIds = new Set(before.filter(practice).map(project => project.id));
  const after: ProjectRow[] = await (await request.get("/api/projects")).json();
  expect(after.filter(project => ids.has(project.id))).toEqual(stable);
  expect(after.filter(project => practiceIds.has(project.id) && !project.hidden)).toEqual([]);
  expect(after.filter(project => !known.has(project.id) && !practice(project))).toEqual([]);
}
const exactSum = (values: string[]) => fixedDecimal(values.reduce((sum, value) => sum.add(value), decimal("0")), 6);

test.describe("Unlabelled Change Set controls", () => {
  test.use({ hasTouch: true });

  test("opens Saved state help and contributions from separate controls", async ({ page }) => {
    await page.route("**/baselines/compare?**", async route => {
      const response = await route.fetch();
      const comparison: BaselineComparison = await response.json();
      const summary = comparison.summaries.changeSets.find(row => !decimal(row.delta).isZero())!;
      comparison.changeContext = comparison.changeContext.map(change => change.changeSetId === summary.id ? { ...change, code: null } : change);
      await route.fulfill({ response, json: comparison });
    });
    await page.goto("/");
    const projects: ProjectRow[] = await (await page.request.get("/api/projects")).json();
    await selectProject(page, projects.find(project => project.code === "DEMO-M5")!.id);
    await page.getByRole("button", { name: "Baselines", exact: true }).click();
    await page.getByRole("tab", { name: "Change Sets", exact: true }).click();

    const table = page.getByRole("table", { name: "Change Set contribution context" });
    const contributionName = /^Unlabelled Change Set/;
    const row = table.getByRole("row").filter({ has: page.getByRole("button", { name: contributionName }) });
    const contributions = row.getByRole("button", { name: contributionName });
    const help = row.getByRole("button", { name: /^Saved state \d+$/ });
    await contributions.focus();
    await page.keyboard.press("Tab");
    await expect(help).toBeFocused();
    await expect(row.getByRole("tooltip")).toContainText("Shows which saved version of the project you are viewing");
    await help.press("Escape");
    await expect(row.getByRole("tooltip")).toHaveCount(0);
    await help.tap();
    await expect(row.getByRole("tooltip")).toBeVisible();
    await expect(detailsPane(page)).toHaveCount(0);

    const savedState = await help.innerText();
    await contributions.tap();
    await expect(row.getByRole("tooltip")).toHaveCount(0);
    const ledger = detailsPane(page).getByRole("region", { name: new RegExp(`^Contributions: Unlabelled Change Set.*${savedState}$`) });
    await expect(ledger.getByRole("status")).toContainText("Exact match");
    await expect(ledger.getByRole("button", { name: savedState, exact: true })).toBeVisible();
  });
});

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`compares and drills into baselines at ${viewport.name} width`, viewport.width === 1440 ? { tag: "@smoke" } : {}, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
    await page.setViewportSize(viewport); await page.goto("/");
    const projects = await (await page.request.get("/api/projects")).json();
    const project = projects.find((item: { code: string }) => item.code === "DEMO-M5");
    await selectProject(page, project.id);
    await page.getByRole("button", { name: "Baselines", exact: true }).click();
    await expect(page).toHaveTitle(/ScopeΣ/);
    await expect(page.getByRole("heading", { name: "Baselines", level: 1, exact: true })).toBeVisible();
    await expect(page.getByTestId("delta-total-a")).toHaveText("321.5");
    await expect(page.getByTestId("delta-total-b")).toHaveText("419");
    await expect(page.getByTestId("delta-net")).toHaveText("+97.5");
    await expect(page.getByTestId("delta-reconciled")).toContainText("The change adds up exactly");
    const evidence = process.env.BROWSER_EVIDENCE_DIR;
    const capture = async (name: string) => { if (evidence) { await mkdir(evidence, { recursive: true }); await page.screenshot({ path: path.join(evidence, `delta-${name}-${viewport.name}.png`) }); } };
    await capture("summary");
    // Contributions open in the docked details pane (D-137 slice 13b), non-modal; Escape inside it closes it.
    const inspectFirst = async (table: string) => {
      await page.getByRole("table", { name: table, exact: true }).getByRole("button").first().click();
      await expect(detailsPane(page).getByRole("status")).toContainText("Exact match");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.keyboard.press("Escape"); await expect(detailsPane(page)).toHaveCount(0);
    };
    await inspectFirst("Comparison summaries");
    await page.getByLabel("Group comparison").selectOption("hierarchy"); await inspectFirst("Comparison summaries");
    await page.getByLabel("Group comparison").selectOption("tags");
    const tagNote = page.getByRole("tabpanel").locator(":scope > p.warning-note");
    await expect(tagNote).toBeVisible();
    await expect(tagNote).toHaveText("An item can have more than one tag, so these rows overlap. Do not add them together."); await inspectFirst("Comparison summaries");
    await page.getByRole("tab", { name: "Work packages", exact: true }).click();
    const moved = page.getByRole("row").filter({ hasText: "Synthetic robot task moved and renamed" });
    await expect(moved).toContainText("Moved · Renamed · Renumbered"); await expect(moved.getByRole("cell").last()).toHaveText("0");
    await moved.getByText("Estimate and marker details", { exact: true }).click();
    await expect(moved.getByText("Technical details: inputs in A", { exact: true })).toBeVisible();
    await moved.getByRole("button", { name: "Synthetic robot task moved and renamed", exact: true }).click();
    await expect(detailsPane(page).getByRole("status")).toContainText("Exact match");
    await capture("move"); await page.keyboard.press("Escape"); await expect(detailsPane(page)).toHaveCount(0);
    await page.getByRole("tab", { name: "Components", exact: true }).click(); await inspectFirst("Component changes");
    await page.getByRole("tab", { name: "Phases", exact: true }).click();
    const staffingChange = page.getByRole("row").filter({ hasText: "Synthetic staffing period" }).first();
    await expect(staffingChange.getByText("100 working hours", { exact: true })).toBeVisible();
    await expect(staffingChange.getByText("120 working hours", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "Resources", exact: true }).click();
    await expect(page.getByText(/separate from estimate hours/i).first()).toBeVisible();
    const resourceTable = page.getByRole("table", { name: "Resource demand changes", exact: true });
    const resourceRow = resourceTable.getByRole("row").filter({ hasText: "PLC example" });
    const calculation = resourceRow.getByText("Technical details: phase-version calculation", { exact: true });
    await calculation.click();
    const phaseEvidence = resourceRow.locator("details[open]");
    await expect(phaseEvidence).toContainText("100 working hours");
    await expect(phaseEvidence).toContainText("Phase revision 1");
    await expect(phaseEvidence).not.toContainText("working min");
    await resourceRow.getByRole("button").click();
    const ledger = detailsPane(page);
    await expect(ledger.getByRole("status")).toContainText("Exact match");
    const contribution = ledger.getByRole("row").filter({ hasText: "100 working hours" }).first();
    await contribution.getByText("Technical details", { exact: true }).click();
    await expect(contribution.locator("details[open]")).toContainText("100 working hours");
    await expect(contribution.locator("details[open]")).not.toContainText("working min");
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "Change Sets", exact: true }).click();
    await expect(page.getByText(/DELTA-EXAMPLE-CHANGES/).first()).toBeVisible();
    await page.getByLabel("Comparison metric").selectOption("QUOTED_EFFORT");
    await expect(page.getByTestId("delta-net")).toHaveText("+114.46875");
    // D-137 / ADR-075 status bar on Baselines: n baselines · Comparing A to B · metric.
    const status = page.getByRole("contentinfo", { name: "Status bar" });
    await expect(status).toContainText(/^\d+ baselines · Comparing A to B · Quoted effort/);
    await expect(status.getByTestId("status-snapshot")).toHaveCount(0);
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("button", { name: "Download comparison report (.md)", exact: true }).click();
    const download = await downloadPromise; const report = await readFile((await download.path())!, "utf8");
    expect(report).toContain("Reconciliation: PASS"); expect(report).toContain("114.468750"); expect(report).toContain("NON_ADDITIVE");
    await page.getByLabel("Comparison metric").selectOption("COMMERCIAL_BUFFER");
    await expect(page.getByTestId("delta-net")).toHaveText("+16.96875");
    await page.getByRole("tab", { name: "Phases", exact: true }).click();
    await expect(page.getByText(/Commercial buffer has no phase allocation/).first()).toBeVisible();
    await page.getByLabel("Comparison metric").selectOption("EXPECTED_EFFORT");
    await expect(page.getByTestId("delta-net")).toHaveText("+97.5");
    await page.getByText("Baseline library", { exact: false }).first().click();
    await page.getByRole("button", { name: "Inspect SYNTHETIC-A", exact: true }).click();
    const baselineDetails = detailsPane(page).getByRole("region", { name: /SYNTHETIC-A/ });
    await expect(baselineDetails).not.toContainText("LOCAL_UNVERIFIED");
    await expect(baselineDetails).toContainText("321.5"); await page.keyboard.press("Escape"); await expect(detailsPane(page)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await expect(page.locator("nextjs-portal")).toHaveCount(0); expect(errors).toEqual([]);
    if (evidence) await writeFile(path.join(evidence, `delta-checks-${viewport.name}.json`), JSON.stringify({ viewport, errors, title: await page.title(), url: page.url(), allSixViews: true, drilldownExactMatch: true, download: true }, null, 2));
  });
}

test("every baseline summary drills into exact stored contributions for every metric", async ({ request }) => {
  const projects = await (await request.get("/api/projects")).json();
  const project = projects.find((item: { code: string }) => item.code === "DEMO-M5");
  const base = `/api/projects/${project.id}/baselines`;
  const list = await (await request.get(base)).json();
  const a = list.baselines.find((item: { versionLabel: string }) => item.versionLabel === "SYNTHETIC-A");
  const b = list.baselines.find((item: { versionLabel: string }) => item.versionLabel === "SYNTHETIC-B");
  const timings: Record<string, number> = {};
  for (const metric of comparisonMetrics) {
    const start = performance.now();
    const response = await request.get(`${base}/compare?a=${a.id}&b=${b.id}&metric=${metric}`);
    expect(response.ok()).toBe(true);
    const c: BaselineComparison = await response.json(); timings[metric] = performance.now() - start;
    expect(c.reconciled).toBe(true);
    expect(exactSum(c.legs.map(leg => leg.signedAmount))).toBe(c.delta);
    for (const summary of Object.values(c.summaries).flat()) {
      const selected = new Set(summary.legIds); const legs = c.legs.filter(leg => selected.has(leg.id));
      expect(legs).toHaveLength(selected.size);
      expect(exactSum(legs.map(leg => leg.signedAmount))).toBe(summary.delta);
      expect(exactSum(legs.filter(leg => leg.side === "A").map(leg => leg.amount))).toBe(summary.before);
      expect(exactSum(legs.filter(leg => leg.side === "B").map(leg => leg.amount))).toBe(summary.after);
    }
    for (const partition of [c.summaries.drivers, c.summaries.disciplines, c.summaries.machines, c.summaries.profiles]) expect(exactSum(partition.map(row => row.delta))).toBe(c.delta);
    for (const summary of c.phaseLedger.summaries) expect(exactSum(c.phaseLedger.legs.filter(leg => summary.legIds.includes(leg.id)).map(leg => leg.signedAmount))).toBe(summary.delta);
    for (const summary of c.resourceLedger.summaries) {
      const legs = c.resourceLedger.legs.filter(leg => summary.legIds.includes(leg.id));
      expect(exactSum(legs.map(leg => leg.signedAssignmentUnits ?? "0"))).toBe(summary.deltaUnits);
      if (summary.deltaHours !== null) expect(exactSum(legs.map(leg => leg.signedResourceDemandHours ?? "0"))).toBe(summary.deltaHours);
    }
    if (metric === "EXPECTED_EFFORT") {
      expect(c).toMatchObject({ totalA: "321.500000", totalB: "419.000000", delta: "97.500000" });
      const moved = c.items.find(item => item.after?.title === "Synthetic robot task moved and renamed")!;
      expect(moved.delta).toBe("0.000000"); expect(moved.classifications).toEqual(expect.arrayContaining(["MOVED", "RENAMED", "RENUMBERED"]));
      expect(c.summaries.tags.every(row => row.mode === "NON_ADDITIVE")).toBe(true);
      expect(c.components.some(row => row.driver === "COMBINED_ESTIMATE_CHANGE")).toBe(true);
      const reverse: BaselineComparison = await (await request.get(`${base}/compare?a=${b.id}&b=${a.id}`)).json();
      expect(reverse.delta).toBe("-97.500000");
      const same: BaselineComparison = await (await request.get(`${base}/compare?a=${a.id}&b=${a.id}`)).json();
      expect(same.delta).toBe("0.000000"); expect(same.changeContext).toEqual([]);
    }
    if (metric === "QUOTED_EFFORT") expect(c.delta).toBe("114.468750");
    if (metric === "COMMERCIAL_BUFFER") { expect(c.delta).toBe("16.968750"); expect(c.phaseLedger.available).toBe(false); }
  }
  await expectOtherProjectsUnchanged(request, projects, ["DEMO-M5"]);
  if (process.env.BROWSER_EVIDENCE_DIR) { await mkdir(process.env.BROWSER_EVIDENCE_DIR, { recursive: true }); await writeFile(path.join(process.env.BROWSER_EVIDENCE_DIR, "delta-reconciliation.json"), JSON.stringify({ projectId: project.id, baselineA: a.id, baselineB: b.id, metrics: comparisonMetrics, everySummaryAndLegChecked: true, projectSequencesUnchanged: true, timings }, null, 2)); }
});

test("baseline creation validates, rejects stale confirmation, and preserves working sequence", { tag: "@smoke" }, async ({ page }) => {
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  const missing = projects.find((item: { code: string }) => item.code === "DEMO-LINE");
  const valid = projects.find((item: { code: string }) => item.code === "DEMO-REVIEW");
  await selectProject(page, missing.id);
  await ensureEditMode(page);
  await page.getByRole("button", { name: "Baselines", exact: true }).click();
  await page.getByRole("button", { name: "Create baseline", exact: true }).click();
  await page.getByLabel("Baseline name").fill("Blocked example");
  await page.getByRole("button", { name: "Validate project", exact: true }).click();
  await expect(page.getByText("Baseline blocked", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm creation", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await selectProject(page, valid.id);
  await page.getByRole("button", { name: "Scope", exact: true }).click();
  await ensureEditMode(page);
  await page.getByRole("button", { name: "Baselines", exact: true }).click();
  await page.getByRole("button", { name: "Create baseline", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const status = dialog.getByRole("status");
  await expect(status).toHaveText("");
  const statusNode = await status.elementHandle();
  await page.getByLabel("Baseline name").fill("Synthetic browser creation");
  await page.getByLabel("Version label").fill("BROWSER");
  const preflightUrl = `**/api/projects/${valid.id}/baselines/preflight`;
  await page.route(preflightUrl, async route => { const response = await route.fetch(); const body = await response.json(); await route.fulfill({ response, json: { ...body, snapshotSequence: body.snapshotSequence - 1 } }); });
  await page.getByRole("button", { name: "Validate project", exact: true }).click();
  await expect(page.getByText(/Ready at Saved state/)).toBeVisible();
  await expect(status).toHaveText(/^Project validation passed\. \d+ scope items?, \d+ estimates?, \d+ phases?\.$/);
  expect(await status.evaluate((node, original) => node === original, statusNode)).toBe(true);
  await expect(status.getByRole("button")).toHaveCount(0);
  const savedState = dialog.getByRole("button", { name: /^Saved state \d+$/ });
  await dialog.getByLabel("Version label").focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(savedState).toBeFocused();
  await expect(dialog.getByRole("tooltip")).toContainText("Shows which saved version of the project you are viewing");
  await page.getByRole("button", { name: "Confirm creation", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(/changed|stale|sequence/i);
  await expect(page.getByRole("button", { name: "Confirm creation", exact: true })).toBeDisabled();
  await page.unroute(preflightUrl);
  await page.getByRole("button", { name: "Validate project", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Confirm creation", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: "Synthetic browser creation" })).toBeVisible();
  await page.getByRole("button", { name: "Create baseline", exact: true }).click();
  await page.getByRole("button", { name: "Validate project", exact: true }).click();
  await expect(page.getByText(/already captures this project sequence/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm creation", exact: true })).toBeDisabled();
  await expectOtherProjectsUnchanged(page.request, projects, ["DEMO-LINE", "DEMO-REVIEW"]);
});

test("measures baseline creation and historical comparison on 3,000 work packages", async ({ request }) => {
  // Measure the complete request, including deferred membership-integrity checks.
  test.setTimeout(30_000);
  const projects = await (await request.get("/api/projects")).json();
  const project = projects.find((item: { code: string }) => item.code === "PERF-3000");
  const base = `/api/projects/${project.id}/baselines`;
  const start = performance.now();
  const headers = { "X-ScopeSigma-Actor-Key": "2b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Baseline%20performance%20author" };
  const preflightResponse = await request.post(`${base}/preflight`, { data: {}, headers });
  expect(preflightResponse.ok()).toBe(true); const preflight = await preflightResponse.json();
  expect(preflight.valid).toBe(true); const preflightMs = performance.now() - start;
  const creationStart = performance.now();
  const response = await request.post(base, { data: { name: "Synthetic 3000 performance snapshot", observedSequence: preflight.snapshotSequence }, headers, timeout: 30_000 });
  expect(response.ok()).toBe(true); const baseline = await response.json(); const creationMs = performance.now() - creationStart;
  const compareStart = performance.now();
  const compareResponse = await request.get(`${base}/compare?a=${baseline.baselineId}&b=${baseline.baselineId}`);
  expect(compareResponse.ok()).toBe(true); const comparison: BaselineComparison = await compareResponse.json(); const comparisonMs = performance.now() - compareStart;
  expect(comparison.reconciled).toBe(true); expect(comparison.delta).toBe("0.000000");
  expect(comparison.items.filter(item => item.nodeType === "WORK_PACKAGE")).toHaveLength(3000);
  if (process.env.BROWSER_EVIDENCE_DIR) await writeFile(path.join(process.env.BROWSER_EVIDENCE_DIR, "baseline-performance.json"), JSON.stringify({ fixture: "SYNTHETIC_POSTGRESQL_3000_LEAVES", preflightMs, creationMs, comparisonMs, scopeCount: comparison.items.length, legCount: comparison.legs.length, delta: comparison.delta, sameBaseline: true }, null, 2));
});
