import { expectFixedDialogFooter } from "./dialog-footer-check";
import { expect, test, type Page } from "./base-test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ScopeItemDetail } from "@/contracts/scope-workspace";
import { projectSwitcher, selectProject as switchProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { expectSavedStateHelp } from "./saved-state-help";
import { clearAllFilters, filterChip, resetView, setFilter } from "./filters";

const evidence = process.env.BROWSER_EVIDENCE_DIR;
async function screenshot(page: Page, name: string) {
  if (evidence) { await mkdir(evidence, { recursive: true }); await page.screenshot({ path: path.join(evidence, name + ".png"), fullPage: false }); }
}
async function selectProject(page: Page, code: string) {
  const projects = await (await page.request.get("/api/projects")).json();
  const project = projects.find((project: { code: string }) => project.code === code);
  await switchProject(page, project.id);
  await expect(page.getByRole("heading", { name: "Scope", level: 1, exact: true })).toBeVisible();
  return project;
}

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`scope to calculation, resources, history and keyboard at ${viewport.name}`, viewport.width === 1440 ? { tag: "@smoke" } : {}, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
    await page.setViewportSize(viewport);
    await page.goto("/");
    const project = await selectProject(page, "DEMO-LINE");
    await expect(page).toHaveTitle("ScopeΣ");
    await expect(page).toHaveURL(`/?project=${project.id}&view=scope`);
    await expect(page.getByTestId("matching-count")).toHaveText("25 / 25");
    await expect(page.getByTestId("expected-summary")).toContainText("744 h");
    await expect(page.locator("nextjs-portal")).toHaveCount(0);
    await screenshot(page, `scope-${viewport.name}`);
    await page.getByRole("button", { name: "Collapse all", exact: true }).click();
    await expect(page.getByTestId("scope-row")).toHaveCount(1);
    await page.getByRole("button", { name: "Expand all", exact: true }).click();
    await expect(page.getByRole("button", { name: "PLC hardware & network configuration", exact: true })).toBeVisible();
    const grid = page.getByRole("treegrid");
    await expect(grid.getByRole("columnheader", { name: "Quoted (h)", exact: true })).toHaveCount(1);
    expect(await grid.getByRole("columnheader").allTextContents()).toEqual(expect.arrayContaining(["Expected (h)", "Quoted (h)"]));
    const resourceHandle = grid.getByRole("separator", { name: "Resize Resources / FTE column", exact: true });
    await resourceHandle.focus(); await page.keyboard.press("Home");
    const reveal = grid.getByRole("button", { name: /\. Show full Resources \/ FTE for PLC hardware & network configuration$/ });
    const revealRow = reveal.locator('xpath=ancestor::*[@role="row"]');
    const selectedBefore = await revealRow.getAttribute("aria-selected");
    const heightBefore = await revealRow.evaluate(element => element.getBoundingClientRect().height);
    await reveal.scrollIntoViewIfNeeded();
    await expect(reveal).toHaveAttribute("title", /FTE/);
    await reveal.locator('xpath=ancestor::*[@role="gridcell"]').focus(); await page.keyboard.press("Enter");
    const fullValue = page.getByRole("dialog", { name: "Resources / FTE · PLC hardware & network configuration", exact: true });
    await expect(fullValue.getByRole("region", { name: "Full cell value" })).toContainText("2 FTE");
    await expect(fullValue.getByRole("button", { name: "Close full value" })).toBeFocused();
    await expectFixedDialogFooter(fullValue);
    await page.keyboard.press("Tab");
    // Close now follows the content in DOM order; native wrapping may visit browser chrome.
    if (await page.evaluate(() => document.activeElement === document.body && !document.hasFocus())) await page.keyboard.press("Tab");
    await expect(fullValue.getByRole("region", { name: "Full cell value" })).toBeFocused();
    await page.keyboard.press("Tab");
    if (await page.evaluate(() => document.activeElement === document.body && !document.hasFocus())) await page.keyboard.press("Tab");
    await expect(fullValue.getByRole("button", { name: "Close full value" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    if (await page.evaluate(() => document.activeElement === document.body && !document.hasFocus())) await page.keyboard.press("Shift+Tab");
    await expect(fullValue.getByRole("region", { name: "Full cell value" })).toBeFocused();
    await page.keyboard.press("Escape"); await expect(reveal.locator('xpath=ancestor::*[@role="gridcell"]')).toBeFocused();
    await expect(revealRow).toHaveAttribute("aria-selected", selectedBefore!);
    expect(await revealRow.evaluate(element => element.getBoundingClientRect().height)).toBe(heightBefore);
    await reveal.click(); await fullValue.getByRole("button", { name: "Close full value" }).click(); await expect(revealRow).toBeFocused();
    await expect(grid.locator(".cell-reveal-mark")).toHaveCount(0);
    await resourceHandle.focus(); await page.keyboard.press("End");
    await expect(reveal).toHaveCount(0);
    await grid.evaluate(element => { element.scrollLeft = 0; });
    const outlineBefore = await grid.locator(".data-row .cell-code").first().boundingBox();
    await grid.evaluate(element => { element.scrollLeft = 700; });
    const outlineAfter = await grid.locator(".data-row .cell-code").first().boundingBox();
    expect(Math.abs(outlineBefore!.x - outlineAfter!.x)).toBeLessThan(1);
    await grid.evaluate(element => { element.scrollLeft = 0; });
    await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
    const dialog = detailsPane(page);
    await expect(dialog.getByRole("heading", { name: "PLC hardware & network configuration", exact: true })).toBeVisible();
    await expect(dialog.getByText("8 h", { exact: true })).toBeVisible();
    await dialog.getByRole("tab", { name: "Calculation", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Saved inputs" })).toBeVisible();
    await expect(dialog.getByText("Direct expected effort · h", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Saved breakdown" })).toBeVisible();
    await screenshot(page, `calculation-${viewport.name}`);
    await dialog.getByRole("tab", { name: "Phases", exact: true }).click();
    await expect(dialog.getByText("Commissioning", { exact: true })).toBeVisible();
    await dialog.getByRole("tab", { name: "Tags & Dimensions", exact: true }).click();
    await expect(dialog.getByText("No dimension values chosen yet.", { exact: false })).toBeVisible();
    await dialog.getByRole("tab", { name: "Resources", exact: true }).click();
    await expect(dialog.getByRole("cell", { name: /^2 FTE/ })).toBeVisible();
    await expect(dialog.getByText("200% assignment", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("cell", { name: /^142(?![\d.])/ })).toBeVisible();
    await expect(dialog.getByText("10 working days × 7.1 h/day", { exact: true })).toBeVisible();
    await screenshot(page, `resources-${viewport.name}`);
    await dialog.getByRole("tab", { name: "History", exact: true }).click();
    await expect(dialog.getByText("EXAMPLE-CLARIFICATION", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Example planning baseline", { exact: true })).toBeVisible();
    await expectSavedStateHelp(page, dialog.getByText("Example planning baseline", { exact: true }).locator(".."));
    await expect(dialog.locator(".history-change:not([open])")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Collapse all", exact: true }).click();
    await expect(dialog.locator(".history-change[open]")).toHaveCount(0);
    await expect(dialog.locator(".history-change-summary").first()).toContainText(/Scope|Estimate/);
    await dialog.getByRole("button", { name: "Expand all", exact: true }).click();
    await expect(dialog.locator(".history-change:not([open])")).toHaveCount(0);
    const revision = dialog.locator('.history-entry[data-comparison="REVISION"]').first();
    await expect(revision.locator(".history-fields")).toHaveAttribute("open", "");
    const titleChange = revision.getByRole("row", { name: /^Title/ });
    await expect(titleChange.getByRole("rowheader")).toContainText("Changed");
    await expect(titleChange.getByRole("cell").nth(0)).toHaveText("PLC hardware configuration");
    await expect(titleChange.getByRole("cell").nth(1)).toHaveText("PLC hardware & network configuration");
    await expect(revision.getByRole("columnheader", { name: "Before", exact: true })).toBeVisible();
    await expect(revision.getByRole("columnheader", { name: "After", exact: true })).toBeVisible();
    const carried = revision.locator(".history-carried");
    await expect(carried).not.toHaveAttribute("open");
    await expect(carried.locator("summary")).toContainText("Unchanged · carried forward");
    await carried.locator("summary").click();
    await expect(carried.locator(".history-carried-values")).toBeVisible();
    await expect(carried.locator(".history-carried-values")).not.toContainText("Value not included");
    await revision.locator(".history-identities > summary").click();
    await expect(revision.getByText("Revision ID", { exact: true })).toBeVisible();
    await expect(revision.getByText("Previous revision ID", { exact: true })).toBeVisible();
    const creation = dialog.locator('.history-entry[data-comparison="CREATION"]').first();
    await expect(creation.getByText("Created (no earlier version)", { exact: true })).toBeVisible();
    await creation.locator(".history-fields > summary").click();
    await expect(creation.locator(".history-status-added").first()).toContainText("Added");
    await expect(creation.getByText("No previous value", { exact: true }).first()).toBeVisible();
    expect(await dialog.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await screenshot(page, `history-${viewport.name}`);
    // Escape inside the docked pane closes it and returns focus to the item's row (ADR-075 §5.3).
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(page.getByRole("row", { name: "1.1.1 PLC hardware & network configuration", exact: true })).toBeFocused();
    await page.getByTestId("scope-row").first().focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(detailsPane(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Sequence control", exact: true }).first().click();
    await dialog.getByRole("tab", { name: "Resources", exact: true }).click();
    await expect(dialog.getByRole("cell", { name: /^0.2 FTE/ })).toBeVisible();
    await expect(dialog.getByRole("cell", { name: /^28\.4(?![\d.])/ })).toBeVisible();
    await expect(dialog.getByRole("cell", { name: /^14\.2(?![\d.])/ })).toBeVisible();
    await expect(dialog.getByText("20% assignment", { exact: true })).toBeVisible();
    await screenshot(page, `resources-known-${viewport.name}`);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Robot pick-and-place", exact: true }).first().click();
    await dialog.getByRole("tab", { name: "Resources", exact: true }).click();
    await expect(dialog.getByRole("cell", { name: "Qualitative", exact: true })).toBeVisible();
    await expect(dialog.getByRole("cell", { name: "Excluded", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    const demandSummary = page.locator(".demand-summary > summary");
    await demandSummary.click();
    await expect(page.locator(".demand-popover")).toBeVisible();
    await expect(page.locator(".demand-popover").getByRole("row")).toHaveCount(4);
    await expect(page.locator(".demand-popover").getByRole("row").filter({ hasText: "Service" })).toContainText("852");
    await expect(page.locator(".demand-popover").getByRole("row").filter({ hasText: "PLC" })).toContainText("227.2");
    await expect(page.locator(".demand-popover").getByRole("row").filter({ hasText: "Admin" })).toContainText("113.6");
    await demandSummary.click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    expect(errors).toEqual([]);
  });

  test(`bounded large history and empty history at ${viewport.name}`, async ({ page }) => {
    let empty = false;
    let templateFieldCount: number | undefined;
    await page.setViewportSize(viewport);
    await page.route("**/scope/*?sequence=*", async route => {
      const response = await route.fetch();
      const detail: ScopeItemDetail = await response.json();
      const template = detail.history.find(entry => entry.kind === "Estimate")!;
      templateFieldCount = template.fields.length;
      detail.history = empty ? [] : Array.from({ length: 50 }, (_, index) => ({ ...template,
        revisionId: `synthetic-revision-${index}`, revisionNumber: 51 - index, comparison: "REVISION",
        previousRevision: { revisionId: `synthetic-revision-${index + 1}`, revisionNumber: 50 - index, sequence: 50 - index },
        change: { ...template.change, sequence: 51 - index, explanation: "Long synthetic explanation ".repeat(75) },
        changedFields: template.fields.map(field => field.field), carriedForwardFields: [], incompleteFields: [],
        fields: template.fields.map((field, fieldIndex) => ({ ...field, status: "CHANGED", previous: { present: true, value: fieldIndex === 0 ? "x".repeat(350) : "Before", preview: null, truncated: false, collectionTruncated: false },
          next: { present: true, value: null, preview: '[{"partial":"' + "x".repeat(2035), truncated: true, collectionTruncated: false } })),
      }));
      detail.historyWindow = { limit: 50, hasMore: !empty, oldestSequence: empty ? null : 2,
        oldestKey: empty ? null : { sequence: 2, kind: "Estimate", revisionId: "synthetic-revision-49" } };
      detail.baselines = [];
      detail.baselinesWindow = { limit: 50, hasMore: !empty };
      await route.fulfill({ response, json: detail });
    });
    await page.goto("/");
    await selectProject(page, "DEMO-LINE");
    await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
    const dialog = detailsPane(page);
    await dialog.getByRole("tab", { name: "History", exact: true }).click();
    await expect(dialog.locator(".history-entry")).toHaveCount(50);
    expect(templateFieldCount).toBe(15);
    await expect(dialog.locator(".history-fields[open]")).toHaveCount(1);
    await expect(dialog.getByText(/Showing only the newest 50 saved changes/)).not.toContainText("sequence");
    await expect(dialog.getByText(/Showing only the newest 50 baselines that include this item/)).toBeVisible();
    const first = dialog.locator(".history-entry").first();
    await expect(first.locator(".history-comparison tbody tr")).toHaveCount(15);
    const wrappingValue = first.locator(".history-comparison tbody td").first().locator(".history-value");
    await expect(wrappingValue).not.toHaveAttribute("tabindex");
    expect(await wrappingValue.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(false);
    await expect(first.getByText("Shortened preview: the full text is not shown here.").first()).toBeVisible();
    const explanationDefinition = first.getByText("Explanation", { exact: true }).locator("..").locator("dd");
    const explanation = explanationDefinition.getByRole("group", { name: /Estimate change.*Change Set explanation/ });
    await expect(explanation).toHaveAttribute("tabindex", "0");
    await expect(explanation).toHaveAttribute("aria-label", /Estimate change.*Change Set explanation/);
    await explanation.focus();
    await page.keyboard.press("End");
    await expect.poll(() => explanation.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    await dialog.locator(".history-entry").nth(1).locator(".history-fields > summary").click();
    await expect(dialog.locator(".history-fields[open]")).toHaveCount(2);
    await expect(dialog.locator(".history-entry").nth(1).locator(".history-comparison tbody tr")).toHaveCount(15);
    await dialog.locator(".history-entry").nth(1).locator(".history-fields > summary").click();
    await expect(dialog.locator(".history-entry").nth(1).locator(".history-comparison")).toHaveCount(0);
    expect(await dialog.locator(".details-pane__scroll").evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
    expect(await first.locator(".history-value").evaluateAll(elements => elements.some(element => element.scrollWidth > element.clientWidth))).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await screenshot(page, `history-large-${viewport.name}`);
    empty = true;
    await page.reload();
    await selectProject(page, "DEMO-LINE");
    await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
    await dialog.getByRole("tab", { name: "History", exact: true }).click();
    await expect(dialog.getByText("No saved history for this item yet.", { exact: true })).toBeVisible();
    await expect(dialog.getByText("This item is not in any saved baseline yet.", { exact: true })).toBeVisible();
  });
}

test("filters preserve ancestor context, partial totals and state across projects", async ({ page }) => {
  await page.goto("/");
  await selectProject(page, "DEMO-LINE");
  // D-137 / ADR-075: one status bar and a non-dismissible incomplete-totals message bar.
  const status = page.getByRole("contentinfo", { name: "Status bar" });
  const partial = page.locator(".message-stack .partial-totals-message");
  await expect(status).toContainText(/^\d+ rows · whole project/);
  await expect(status.getByTestId("status-snapshot")).toHaveText(/^Saved state \d+$/);
  const savedState = status.getByRole("button", { name: /^Saved state \d+$/ });
  await savedState.focus();
  const explanation = page.getByRole("tooltip").filter({ hasText: "Shows which saved version of the project you are viewing." });
  await expect(explanation).toBeVisible();
  await expect(savedState).toHaveAccessibleDescription(/the number goes up by 1 each time a change is saved/i);
  await page.keyboard.press("Escape");
  await expect(explanation).toHaveCount(0);
  await expect(savedState).toBeFocused();
  await expect(status.getByTestId("status-mode")).toHaveText("Viewing");
  await expect(status).not.toContainText("up to date");
  await expect(partial.locator(".message-bar__text")).toHaveText("Totals are incomplete. 1 of 25 work packages has no estimate.");
  await expect(partial.getByRole("button", { name: "Dismiss message" })).toHaveCount(0);
  await expect(page.getByTestId("expected-summary")).toContainText("partial");
  // Estimate coverage (D-137 slice 5): whole percent rounded down, "n of m", and the bar repeats the text.
  await expect(page.getByTestId("coverage-summary")).toHaveText("96%24 of 25");
  await expectCoverageConsistent(page);
  await partial.getByRole("button", { name: "Show missing", exact: true }).click();
  await expect(filterChip(page, "Validation")).toHaveText("Validation: No estimate");
  // The button hides once the filter applies; with no other bar control, focus moves to the active tab.
  await expect(page.getByRole("button", { name: "Scope", exact: true })).toBeFocused();
  await expect(page.getByTestId("matching-count")).toHaveText("1 / 25");
  await expect(status).toContainText(/^\d+ rows · filtered/);
  await expect(partial.locator(".message-bar__text")).toHaveText("Totals are incomplete. 1 of 1 matching work package has no estimate.");
  await expect(page.getByTestId("coverage-summary")).toHaveText("0%0 of 1");
  await expect(partial.getByRole("button", { name: "Show missing", exact: true })).toHaveCount(0);
  await clearAllFilters(page);
  await expect(page.getByTestId("matching-count")).toHaveText("25 / 25");
  await setFilter(page, "Machine", ["Assembly cell"]);
  await expect(page.getByTestId("matching-count")).toHaveText("6 / 25");
  await expectCoverageConsistent(page);
  await expect(page.getByRole("button", { name: "Assembly cell", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Packing cell", exact: true })).not.toBeVisible();
  await selectProject(page, "DEMO-NEW");
  await expect(page.getByRole("heading", { name: "This project has no scope yet" })).toBeVisible();
  await screenshot(page, "empty-project");
  await selectProject(page, "DEMO-LINE");
  // Filters are per project view state: DEMO-LINE keeps its machine filter after the round trip.
  await expect(filterChip(page, "Machine")).toHaveText("Machine: Assembly cell");
  await expect(page.getByTestId("matching-count")).toHaveText("6 / 25");
  await clearAllFilters(page);
  await setFilter(page, "Resources", ["Unassigned"]);
  await expect(page.getByTestId("matching-count")).toHaveText("5 / 25");
  await expectCoverageConsistent(page);
  await setFilter(page, "Validation", ["No estimate"]);
  await expect(page.getByTestId("matching-count")).toHaveText("1 / 25");
  await page.getByRole("button", { name: "Customer interface clarification", exact: true }).click();
  const dialog = detailsPane(page);
  await expect(dialog.getByText("Not estimated", { exact: true })).toHaveCount(4);
  await dialog.getByRole("tab", { name: "Calculation", exact: true }).click();
  await expect(dialog.getByText("This work package does not have a saved estimate yet", { exact: false })).toBeVisible();
  await page.keyboard.press("Escape");
  await screenshot(page, "missing-estimate");
  await page.getByLabel("Search scope").fill("NO SUCH PACKAGE");
  await expect(page.getByRole("heading", { name: "No matching work packages" })).toBeVisible();
  await expect(page.getByText("Change the search or clear filters to see the project scope.")).toBeVisible();
  await resetView(page);
  await page.getByLabel("Search scope").fill("Coordination of the extended");
  await page.getByRole("button", { name: /^Coordination of the extended/ }).click();
  await expect(detailsPane(page).getByRole("heading", { name: /^Coordination of the extended/ })).toBeVisible();
  await expect(detailsPane(page).locator(".details-code")).toContainText("1.3.8.VERY-LONG-CUSTOMER-REFERENCE-2026");
});

test("read-only APIs reject bad requests and cross-project items without changing sequence", async ({ request }) => {
  const projects = await (await request.get("/api/projects")).json();
  const project = projects.find((project: { code: string }) => project.code === "DEMO-LINE");
  const other = projects.find((project: { code: string }) => project.code === "DEMO-NEW");
  const snapshot = await (await request.get(`/api/projects/${project.id}/scope`)).json();
  const item = snapshot.items[0].id;
  expect((await request.get(`/api/projects/${other.id}/scope/${item}?sequence=${other.changeSequence}`)).status()).toBe(404);
  expect((await request.get(`/api/projects/${project.id}/scope/${item}`)).status()).toBe(400);
  expect((await request.get(`/api/projects/${project.id}/scope?sequence=1&sequence=2`)).status()).toBe(400);
  expect((await request.get(`/api/projects/${project.id}/scope?sequence=999999`)).status()).toBe(422);
  expect((await request.post(`/api/projects/${project.id}/scope`, { data: { title: "Not allowed" } })).status()).toBe(405);
  const after = await (await request.get(`/api/projects/${project.id}/scope`)).json();
  expect(after.sequence).toBe(snapshot.sequence);
});

test("renders loading and retryable error states", async ({ page }) => {
  let failed = true;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/projects/*/scope", async route => {
    if (!failed) return route.continue();
    await blocked;
    await route.fulfill({ status: 503, json: { error: { message: "Temporary test outage" } } });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Loading project scope…" })).toBeVisible();
  release();
  await expect(page.getByRole("heading", { name: "Scope could not be loaded" })).toBeVisible();
  await expect(page.getByText("Temporary test outage", { exact: true })).toBeVisible();
  await screenshot(page, "retryable-error");
  failed = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("treegrid")).toBeVisible();
});

test("renders an empty project directory and a retryable details error", async ({ page }) => {
  await page.route("**/api/projects", route => route.fulfill({ json: [] }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No projects yet" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create project", exact: true })).toBeVisible();
  await expect(page.getByText("Create a project to start building your scope and project choices.", { exact: true })).toBeVisible();
  await expect(projectSwitcher(page)).toBeDisabled();
  await page.unroute("**/api/projects");
  let failed = true;
  await page.route("**/scope/*?sequence=*", async route => {
    if (!failed) return route.continue();
    await route.fulfill({ status: 503, json: { error: { message: "Temporary item outage" } } });
  });
  await page.reload();
  await selectProject(page, "DEMO-LINE");
  await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
  const dialog = detailsPane(page);
  await dialog.getByRole("tab", { name: "History", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Item details could not be loaded.");
  await expect(dialog.getByText("Temporary item outage", { exact: true })).toBeVisible();
  failed = false;
  await dialog.getByRole("button", { name: "Retry item details", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Revision history & change context", exact: true })).toBeVisible();
});

test("shows read-model warnings with a label and an icon", async ({ page }) => {
  await page.route("**/api/projects/*/scope", async route => {
    const response = await route.fetch(); const snapshot = await response.json();
    const item = snapshot.items.find((item: { nodeType: string; estimate: unknown }) => item.nodeType === "WORK_PACKAGE" && item.estimate);
    item.estimate.warnings = [{ code: "SYNTHETIC_REVIEW_WARNING", message: "Synthetic warning display proof." }];
    await route.fulfill({ response, json: snapshot });
  });
  await page.goto("/");
  await selectProject(page, "DEMO-LINE");
  await setFilter(page, "Validation", ["Warnings"]);
  await expect(page.getByTestId("matching-count")).toHaveText("1 / 25");
  await expect(page.getByRole("treegrid").getByText("1 warning", { exact: true }).last()).toBeVisible();
  await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
  await detailsPane(page).getByRole("tab", { name: "Calculation", exact: true }).click();
  const dialog = detailsPane(page);
  await expect(dialog.getByText("Synthetic warning display proof.", { exact: true })).toBeVisible();
  await expect(dialog.locator(".warning-note svg")).toBeVisible();
  const evidence = dialog.locator(".warning-note details");
  await expect(evidence).not.toHaveAttribute("open");
  await evidence.getByText("Technical details", { exact: true }).click();
  await expect(evidence).toHaveAttribute("open", "");
  await expect(evidence.locator("pre")).toContainText("SYNTHETIC_REVIEW_WARNING");
  await expect(evidence.locator("pre")).toContainText("Synthetic warning display proof.");
});

test("virtualizes a 3,000-leaf PostgreSQL project and records measured performance", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await selectProject(page, "DEMO-LINE");
  await expect(page.getByTestId("matching-count")).toHaveText("25 / 25");
  const projects = await (await page.request.get("/api/projects")).json();
  const project = projects.find((project: { code: string }) => project.code === "PERF-3000");
  const started = performance.now();
  await switchProject(page, project.id);
  await expect(page.getByTestId("matching-count")).toHaveText("3000 / 3000");
  await expect(page.getByRole("treegrid")).toHaveAttribute("aria-rowcount", "3032");
  const loadMs = performance.now() - started;
  const mountedRows = await page.getByTestId("scope-row").count();
  expect(mountedRows).toBeLessThan(100);
  const grid = page.getByRole("treegrid");
  await grid.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(page.getByRole("button", { name: "Synthetic package 3000", exact: true })).toBeVisible();
  const filteredAt = performance.now();
  await page.getByLabel("Search scope").fill("Synthetic package 3000");
  await expect(page.getByTestId("matching-count")).toHaveText("1 / 3000");
  const filterMs = performance.now() - filteredAt;
  await expect(page.getByRole("button", { name: "Synthetic package 3000", exact: true })).toBeVisible();
  const drawerAt = performance.now();
  await page.getByRole("button", { name: "Synthetic package 3000", exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: "Scope", exact: true })).toBeVisible();
  const drawerMs = performance.now() - drawerAt;
  await page.keyboard.press("Escape");
  await resetView(page);
  const reviewAt = performance.now();
  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  await expect(page.getByRole("treegrid", { name: "Estimates", exact: true })).toBeVisible();
  await expect(page.getByTestId("matching-count")).toHaveText("3000 / 3000");
  const reviewSwitchMs = performance.now() - reviewAt;
  const reviewMountedRows = await page.getByTestId("scope-row").count();
  expect(reviewMountedRows).toBeLessThan(100);
  const metrics = { fixture: "SYNTHETIC_POSTGRESQL_3000_LEAVES", browser: "Chromium", viewport: "1440x900", loadMs, filterMs, drawerMs, reviewSwitchMs, reviewMountedRows, mountedRows, fullHierarchyRows: 3031 };
  console.log("M4A measured performance: " + JSON.stringify(metrics));
  if (evidence) await writeFile(path.join(evidence, "grid-performance.json"), JSON.stringify(metrics, null, 2));
  await screenshot(page, "large-project-filtered");
});

/** The coverage tile's percentage is floor(estimated × 100 / matching) and its bar width repeats it. */
async function expectCoverageConsistent(page: Page) {
  const tile = page.locator(".summary-coverage");
  const text = (await page.getByTestId("coverage-summary").textContent()) ?? "";
  const [, percent, estimated, total] = /^(\d+)%(\d+) of (\d+)$/.exec(text) ?? [];
  expect(percent, text).toBeDefined();
  expect(Number(percent)).toBe(Math.floor((Number(estimated) * 100) / Number(total)));
  await expect(tile.locator(".coverage-bar > span")).toHaveAttribute("style", `width: ${percent}%;`);
}

test.describe("Saved state on touch screens", () => {
  test.use({ hasTouch: true });

  test("a tap opens the explanation", async ({ page }) => {
    await page.goto("/");
    await selectProject(page, "DEMO-LINE");
    await page.getByRole("contentinfo", { name: "Status bar" }).getByRole("button", { name: /^Saved state \d+$/ }).tap();
    await expect(page.getByRole("tooltip").filter({ hasText: "Shows which saved version of the project you are viewing." })).toBeVisible();
  });
});
