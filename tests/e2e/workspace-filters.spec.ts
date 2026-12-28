import { expect, test, type Page } from "./attributed-test";
import { selectHiddenProject, selectProject } from "./project-switcher";
import { enterEditMode } from "./app-bar";
import { chooseChangeSet, paneEditor } from "./change-set";
import type { EditingSnapshot } from "../../src/contracts/editing";
import { detailsPane } from "./details-pane";
import { actorHeaders, detailsToggle, editingSnapshot, openDemoLineScope as openLine, postPracticeProject } from "./browser-helpers";
import { chooseValues, filterChip, filterPanel, openFilterFromMenu, setFilter } from "./filters";
import { deriveWorkspace, emptyFilters, indexWorkspace, type WorkspaceFilters } from "../../src/domain/workspace/project-view";
import { reviewProfiles } from "../../src/domain/workspace/calculation-review";
import type { ScopeWorkspace } from "../../src/contracts/scope-workspace";

// D-137 / ADR-075 §6–§7 (slice 11): multi-select Excel-style filters. Read-only: DEMO-LINE is never written.
const filterLabels = ["Estimate", "Validation", "Department/Expertise", "Contract type", "Machine", "Resources", "Phase (allocations or resources)", "Features", "Status"];

/** The expected number of matching work packages, from the pure domain filter. */
function matching(scope: ScopeWorkspace, filters: Partial<WorkspaceFilters>, profile?: string) {
  const index = indexWorkspace(scope.items);
  return deriveWorkspace(scope, index, { ...emptyFilters, ...filters }, index.groups, profile).matching.length;
}
const total = (scope: ScopeWorkspace) => scope.items.filter(item => item.nodeType === "WORK_PACKAGE").length;
const valueOf = (scope: ScopeWorkspace, label: string) => {
  for (const item of scope.items) for (const value of item.dimensions) if (value.label === label) return `value:${value.valueId}`;
  throw new Error(`No dimension value ${label}`);
};
const activeFilters = (page: Page) => page.getByRole("group", { name: "Active filters", exact: true });
const focusedName = (page: Page) => page.evaluate(() => {
  const element = document.activeElement as HTMLElement | null;
  return element?.getAttribute("aria-label") ?? element?.closest("label")?.textContent ?? element?.textContent ?? "";
});

test("multi-select filters OR values within a filter, AND filters, and keep the pane open", { tag: "@core" }, async ({ page }) => {
  const { scope } = await openLine(page);
  const n = total(scope), count = page.getByTestId("matching-count");
  // The hint's full form (shown, shortened or hidden by the available width; see the hint test below).
  await expect(page.locator(".filter-chips--empty .filter-hint__full")).toHaveText("No filters. Use the column headers to filter.");
  await expect(page.getByRole("button", { name: "Clear all", exact: true })).toHaveCount(0);

  // A selected item that the filters hide stays in the pane; filters never close it and are not guarded.
  await page.getByRole("button", { name: "Sequence control", exact: true }).first().click();
  await expect(detailsPane(page).getByRole("heading", { name: "Sequence control" })).toBeVisible();

  await setFilter(page, "Department/Expertise", ["PLC"]);
  await expect(count).toHaveText(`${matching(scope, { discipline: ["value:PLC"] })} / ${n}`);
  await expect(filterChip(page, "Department/Expertise")).toHaveText("Department/Expertise: PLC");
  await expect(page.getByRole("button", { name: "Filter Department/Expertise (1 active)", exact: true })).toBeVisible();
  await expect(detailsPane(page).getByText("Hidden by current filters.")).toBeVisible();

  // The chip edits the same checklist: OR within the filter.
  await filterChip(page, "Department/Expertise").click();
  const panel = filterPanel(page);
  await expect(panel).toHaveAccessibleName("Filter Department/Expertise");
  await expect(filterChip(page, "Department/Expertise")).toHaveAttribute("aria-expanded", "true");
  await panel.getByRole("checkbox", { name: "Software", exact: true }).check();
  await panel.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(filterChip(page, "Department/Expertise")).toHaveText("Department/Expertise: PLC, Software");
  await expect(filterChip(page, "Department/Expertise")).toBeFocused();
  const both = { discipline: ["value:PLC", "value:Software"] };
  expect(matching(scope, both)).toBeGreaterThan(matching(scope, { discipline: ["value:PLC"] }));
  await expect(count).toHaveText(`${matching(scope, both)} / ${n}`);

  // AND across filters.
  const assembly = valueOf(scope, "Assembly cell");
  await setFilter(page, "Machine", ["Assembly cell"]);
  await expect(count).toHaveText(`${matching(scope, { ...both, machine: [assembly] })} / ${n}`);
  await expect(page.getByRole("button", { name: "Filters (2 active)", exact: true })).toBeVisible();
  await expect(page.getByRole("contentinfo", { name: "Status bar" })).toContainText(/rows · filtered/);

  // Removing a chip moves focus to the next chip; Clear all to Filters ▾.
  await page.getByRole("button", { name: "Remove filter Department/Expertise: PLC, Software", exact: true }).click();
  await expect(filterChip(page, "Department/Expertise")).toHaveCount(0);
  await expect(filterChip(page, "Machine")).toBeFocused();
  await expect(count).toHaveText(`${matching(scope, { machine: [assembly] })} / ${n}`);
  await page.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(activeFilters(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Filters", exact: true })).toBeFocused();
  await expect(count).toHaveText(`${n} / ${n}`);

  // Unassigned, and every value checked stores "not filtered".
  await setFilter(page, "Resources", ["Unassigned"]);
  await expect(count).toHaveText(`${matching(scope, { resource: ["unassigned"] })} / ${n}`);
  const resources = await openFilterFromMenu(page, "Resources");
  await resources.getByRole("checkbox", { name: "(Select all)", exact: true }).check();
  await resources.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(activeFilters(page)).toHaveCount(0);
  await expect(count).toHaveText(`${n} / ${n}`);

  // Estimate None / Direct (leaves only); an unestimated leaf shows Estimate "None".
  await setFilter(page, "Estimate", ["None"]);
  await expect(count).toHaveText(`${matching(scope, { estimate: ["none"] })} / ${n}`);
  const row = page.getByTestId("scope-row").filter({ has: page.getByRole("button", { name: "Customer interface clarification", exact: true }) });
  await expect(row.locator('[data-column-id="type"]')).toHaveText("None");
  await setFilter(page, "Estimate", ["Direct"]);
  await expect(count).toHaveText(`${matching(scope, { estimate: ["direct"] })} / ${n}`);
  await expect(filterChip(page, "Estimate")).toHaveText("Estimate: Direct");
  // The Estimate checklist explains that Direct covers any stored estimate.
  const estimate = await openFilterFromMenu(page, "Estimate");
  await expect(estimate).toContainText("Direct shows work packages with a saved estimate from any calculator (including Legacy PSP).");
  await page.keyboard.press("Escape");
  await expect(detailsPane(page)).toBeVisible();
});

test("Scope and Estimates share the same filters, and Estimates keeps full access through Filters ▾", { tag: "@core" }, async ({ page }) => {
  const { scope } = await openLine(page);
  const filters = { discipline: ["value:PLC"], validation: ["ready"] };
  await setFilter(page, "Department/Expertise", ["PLC"]);
  await setFilter(page, "Validation", ["Ready"]);
  await expect(page.getByTestId("matching-count")).toHaveText(`${matching(scope, filters)} / ${total(scope)}`);

  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  await expect(page.getByRole("treegrid", { name: "Estimates", exact: true })).toBeVisible();
  await expect(filterChip(page, "Department/Expertise")).toHaveText("Department/Expertise: PLC");
  await expect(filterChip(page, "Validation")).toHaveText("Validation: Ready");
  const profile = reviewProfiles(scope.items)[0]!.key;
  await expect(page.getByTestId("matching-count")).toHaveText(`${matching(scope, filters, profile)} / ${total(scope)}`);
  // Different columns: no header funnels, but Filters ▾ lists every filter.
  await expect(page.getByRole("button", { name: /^Filter / })).toHaveCount(0);
  await page.getByRole("button", { name: "Filters (2 active)", exact: true }).click();
  const menu = page.getByRole("group", { name: "Filters", exact: true });
  for (const label of filterLabels) await expect(menu.getByRole("button", { name: new RegExp(`^${label.replace(/[()]/g, "\\$&")}( 1 selected)?$`) })).toBeVisible();
  await page.keyboard.press("Escape");

  // A change made on Estimates is the same filter on Scope.
  await filterChip(page, "Validation").click();
  await filterPanel(page).getByRole("checkbox", { name: "Warnings", exact: true }).check();
  await filterPanel(page).getByRole("button", { name: "Apply", exact: true }).click();
  await expect(filterChip(page, "Validation")).toHaveText("Validation: Ready, Warnings");
  await page.getByRole("button", { name: "Scope", exact: true }).click();
  await expect(filterChip(page, "Validation")).toHaveText("Validation: Ready, Warnings");
  await expect(page.getByTestId("matching-count")).toHaveText(`${matching(scope, { ...filters, validation: ["ready", "warnings"] })} / ${total(scope)}`);
  await expect(page.getByRole("button", { name: "Filter Validation (2 active)", exact: true })).toBeVisible();
});

test("a selected value that a refresh removed stays as a removable chip", { tag: "@core" }, async ({ page }) => {
  const { id, scope } = await openLine(page);
  let strip = false;
  await page.route(`**/api/projects/${id}/scope`, async route => {
    const response = await route.fetch(); const json: ScopeWorkspace = await response.json();
    if (strip) for (const item of json.items) item.dimensions = item.dimensions.filter(value => value.label !== "Assembly cell");
    await route.fulfill({ response, json });
  });
  await setFilter(page, "Machine", ["Assembly cell"]);
  strip = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(filterChip(page, "Machine")).toHaveText("Machine: Assembly cell (not in project)");
  await expect(page.getByTestId("matching-count")).toHaveText(`0 / ${total(scope)}`);
  await expect(page.getByRole("heading", { name: "No matching work packages" })).toBeVisible();
  // The checklist keeps the stale value, checked, so it can be removed on its own.
  await filterChip(page, "Machine").click();
  const panel = filterPanel(page);
  await expect(panel.getByRole("checkbox", { name: "Assembly cell (not in project)", exact: true })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "Assembly cell", exact: true })).toHaveCount(0);
  await panel.getByRole("checkbox", { name: "Assembly cell (not in project)", exact: true }).uncheck();
  await expect(panel.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await expect(panel.getByRole("status")).toHaveText("Select at least one value.");
  await panel.getByRole("checkbox", { name: "Packing cell", exact: true }).check();
  await panel.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(filterChip(page, "Machine")).toHaveText("Machine: Packing cell");
  await page.getByRole("button", { name: "Remove filter Machine: Packing cell", exact: true }).click();
  await expect(activeFilters(page)).toHaveCount(0);
});

test("header funnels share one Tab stop and open accessible checklists from the keyboard", { tag: "@core" }, async ({ page }) => {
  await openLine(page);
  const funnels = page.locator(".column-filter");
  await expect(funnels).toHaveCount(filterLabels.length);
  await expect(page.locator(".column-filter[tabindex='0']")).toHaveCount(1);
  await expect(page.locator(".column-resizer[tabindex='0']")).toHaveCount(1);
  await page.getByLabel("Search scope").focus();
  for (let step = 0; step < 30 && !(await focusedName(page)).startsWith("Filter "); step++) await page.keyboard.press("Tab");
  expect(await focusedName(page)).toBe("Filter Estimate");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "Filter Validation", exact: true })).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: "Filter Status", exact: true })).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
  const discipline = page.getByRole("button", { name: "Filter Department/Expertise", exact: true });
  await expect(discipline).toBeFocused();
  await expect(discipline).toHaveAttribute("aria-expanded", "false");
  // The next Tab leaves the funnels (one stop for all of them).
  await page.keyboard.press("Tab");
  expect(await focusedName(page)).not.toMatch(/^Filter /);
  await discipline.focus();

  // Alt+↓ opens; focus starts on (Select all); Escape closes and returns focus without a change.
  await page.keyboard.press("Alt+ArrowDown");
  const panel = filterPanel(page);
  await expect(panel).toHaveAccessibleName("Filter Department/Expertise");
  await expect(discipline).toHaveAttribute("aria-expanded", "true");
  await expect(discipline).toHaveAttribute("aria-controls", "filter-panel");
  await expect(panel.getByRole("checkbox", { name: "(Select all)", exact: true })).toBeFocused();
  // Tab stays inside the open checklist.
  await page.keyboard.press("Shift+Tab");
  await expect(panel.getByRole("button", { name: "Apply", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(discipline).toBeFocused();
  await expect(discipline).toHaveAttribute("aria-expanded", "false");

  // Space clears (Select all); ↓ moves between values; Enter applies.
  await page.keyboard.press("Alt+ArrowDown");
  await page.keyboard.press("Space");
  await expect(panel.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await page.keyboard.press("ArrowDown");
  await expect(panel.getByRole("checkbox", { name: "Unassigned", exact: true })).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");
  await expect(panel).toHaveCount(0);
  const active = page.getByRole("button", { name: "Filter Department/Expertise (1 active)", exact: true });
  await expect(active).toBeFocused();
  await expect(filterChip(page, "Department/Expertise")).toHaveText("Department/Expertise: Unassigned");

  // Header help stays keyboard reachable and shows on focus.
  const help = page.getByRole("columnheader", { name: "Department/Expertise", exact: true }).getByRole("button", { name: "Help: Department/Expertise", exact: true });
  await page.mouse.move(0, 0);
  await page.getByLabel("Search scope").focus();
  await expect(help).toHaveCSS("opacity", "0");
  await help.focus();
  await expect(help).toHaveCSS("opacity", "1");
  await page.keyboard.press("Escape");
});

for (const pane of ["closed", "open"] as const) {
  test(`active filter chips keep the 1280×720 grid usable with the pane ${pane}`, pane === "open" ? { tag: "@core" } : {}, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openLine(page);
    if (pane === "closed") await detailsToggle(page).click();
    await expect(detailsPane(page)).toHaveCount(pane === "open" ? 1 : 0);
    await setFilter(page, "Department/Expertise", ["PLC", "Software"]);
    await setFilter(page, "Validation", ["Ready", "Warnings"]);
    const panel = await openFilterFromMenu(page, "Machine");
    await chooseValues(panel, ["Assembly cell", "Packing cell"]);
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    const layout = await page.evaluate(() => {
      const grid = document.querySelector(".scope-grid")!.getBoundingClientRect(), heading = document.querySelector(".grid-heading")!.getBoundingClientRect();
      // One row: every toolbar item starts at or after the previous item's right edge (no wrap, no overlap).
      const boxes = [...document.querySelectorAll(".grid-toolbar > *")].map(element => element.getBoundingClientRect());
      return {
        overflow: document.documentElement.scrollWidth > innerWidth, oneRow: boxes.every((box, index) => !index || box.left >= boxes[index - 1]!.right - 1),
        body: Math.min(grid.bottom, innerHeight) - heading.bottom,
        rows: [...document.querySelectorAll(".grid-body > [role=row]")].filter(row => { const box = row.getBoundingClientRect(); return box.bottom <= grid.bottom && box.top >= heading.bottom; }).length,
      };
    });
    expect(layout.overflow).toBe(false);
    if (pane === "closed") expect(layout.oneRow, "one toolbar row with three chips").toBe(true);
    expect(layout.body).toBeGreaterThanOrEqual(120);
    expect(layout.rows).toBeGreaterThanOrEqual(3);
    // Every chip stays reachable: the chip list scrolls sideways when it is narrower than the chips.
    for (const label of ["Validation", "Department/Expertise", "Machine"] as const) {
      await filterChip(page, label).focus();
      await expect(filterChip(page, label)).toBeInViewport();
    }
  });
}

// Review fixes (slice 11 dual review).

test("Select all after a value disappeared stores no filter, so a value added later is not hidden", { tag: "@core" }, async ({ page }) => {
  const { id, scope } = await openLine(page);
  let stage: "normal" | "stripped" | "added" = "normal";
  await page.route(`**/api/projects/${id}/scope`, async route => {
    const response = await route.fetch(); const json: ScopeWorkspace = await response.json();
    if (stage !== "normal") for (const item of json.items) item.dimensions = item.dimensions.filter(value => value.label !== "Assembly cell");
    if (stage === "added") {
      const leaf = json.items.find(item => item.nodeType === "WORK_PACKAGE" && !item.dimensions.some(value => value.key.toUpperCase() === "MACHINE"))!;
      const template = json.items.flatMap(item => item.dimensions).find(value => value.key.toUpperCase() === "MACHINE")!;
      leaf.dimensions = [...leaf.dimensions, { ...template, valueId: "01a1aee8-0000-7000-8000-00000000c0de", valueKey: "new-cell", label: "New cell" }];
    }
    await route.fulfill({ response, json });
  });
  const n = total(scope), count = page.getByTestId("matching-count");
  await setFilter(page, "Machine", ["Assembly cell"]);
  stage = "stripped";
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(filterChip(page, "Machine")).toHaveText("Machine: Assembly cell (not in project)");
  await filterChip(page, "Machine").click();
  const panel = filterPanel(page);
  // (Select all) checks every offered value and the stale one: that is "not filtered".
  await panel.getByRole("checkbox", { name: "(Select all)", exact: true }).check();
  await panel.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(activeFilters(page)).toHaveCount(0);
  await expect(count).toHaveText(`${n} / ${n}`);
  stage = "added";
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  const machine = await openFilterFromMenu(page, "Machine");
  await expect(machine.getByRole("checkbox", { name: "New cell", exact: true })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(activeFilters(page)).toHaveCount(0);
  await expect(count).toHaveText(`${n} / ${n}`);
});

test("Visible rows (.csv) on Estimates lists exactly the multi-value filtered grid rows in order", { tag: "@core" }, async ({ page }) => {
  const { id } = await openLine(page);
  let warned = "";
  await page.route(`**/api/projects/${id}/scope`, async route => {
    const response = await route.fetch(); const json: ScopeWorkspace = await response.json();
    const item = json.items.find(row => row.nodeType === "WORK_PACKAGE" && row.estimate && row.discipline === "PLC")!;
    warned = item.id;
    item.estimate!.warnings = [{ code: "SYNTHETIC_FILTER_WARNING", message: "Synthetic warning for the CSV parity check." }];
    await route.fulfill({ response, json });
  });
  await page.reload();
  await selectProject(page, id);
  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  await expect(page.getByRole("treegrid", { name: "Estimates", exact: true })).toBeVisible();
  await setFilter(page, "Validation", ["Ready", "Warnings"]);
  await setFilter(page, "Department/Expertise", ["PLC"]);
  const grid = page.getByRole("treegrid", { name: "Estimates", exact: true });
  // Closing Apply precedes the deferred grid render; read count and IDs from one settled snapshot.
  await expect(page.locator(".grid-frame")).toHaveAttribute("aria-busy", "false");
  const { rowCount, gridIds } = await grid.evaluate(element => ({
    rowCount: Number(element.getAttribute("aria-rowcount")) - 1,
    gridIds: [...element.querySelectorAll('[data-testid="scope-row"]')].map(row => row.getAttribute("data-item-id")),
  }));
  expect(gridIds).toHaveLength(rowCount);
  // The Warnings value contributes: the warned work package is a visible row.
  expect(warned).not.toBe("");
  expect(gridIds).toContain(warned);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Visible rows (.csv)", exact: true }).click();
  const text = await (await import("node:fs/promises")).readFile((await (await download).path())!, "utf8");
  // Minimal RFC 4180 record parsing: every cell is quoted and may hold commas and doubled quotes.
  const cells = (line: string) => [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)].slice(0, -1).map(match => match[1]!.replace(/^"|"$/g, "").replace(/""/g, '"'));
  const lines = text.replace(/^\uFEFF/, "").trim().split("\r\n");
  const idColumn = cells(lines[0]!).indexOf("Item ID");
  expect(idColumn).toBeGreaterThanOrEqual(0);
  expect(lines.slice(1).map(line => cells(line)[idColumn])).toEqual(gridIds);
});

test("focused header controls are never hidden under the pinned columns at 1280×720 with the pane open", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openLine(page);
  await expect(detailsPane(page)).toBeVisible();
  const unobscured = () => page.evaluate(() => {
    const active = document.activeElement as HTMLElement, box = active.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return { name: active.getAttribute("aria-label"), visible: !!hit && (hit === active || active.contains(hit)) };
  });
  const inUnpinnedHeader = () => page.evaluate(() => {
    const cell = (document.activeElement as HTMLElement).closest<HTMLElement>(".grid-heading [data-column-id]");
    return !!cell && !["code", "title"].includes(cell.dataset.columnId!);
  });
  const expectVisible = async () => {
    const name = (await unobscured()).name;
    await expect.poll(async () => (await unobscured()).visible, { message: `${name} is unobscured` }).toBe(true);
  };
  // Funnels: End, then ← back to the first.
  await page.getByRole("button", { name: "Filter Estimate", exact: true }).focus();
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: "Filter Status", exact: true })).toBeFocused();
  await expectVisible();
  for (let step = 0; step < filterLabels.length - 1; step++) { await page.keyboard.press("ArrowLeft"); await expectVisible(); }
  await expect(page.getByRole("button", { name: "Filter Estimate", exact: true })).toBeFocused();
  // Reverse Tab navigation from the last funnel through the header help buttons.
  await page.keyboard.press("End");
  let checked = 0;
  for (let step = 0; step < 20; step++) {
    await page.keyboard.press("Shift+Tab");
    if (!(await inUnpinnedHeader())) break;
    await expectVisible(); checked++;
  }
  expect(checked).toBeGreaterThanOrEqual(8);
  // Resize separators: Ctrl+→ to the last, then Ctrl+← back.
  await page.getByRole("separator", { name: "Resize Outline column", exact: true }).focus();
  const separators = page.locator(".column-resizer");
  for (let step = 0, last = await separators.count() - 1; step < last; step++) { await page.keyboard.press("Control+ArrowRight"); if (await inUnpinnedHeader()) await expectVisible(); }
  await expect(page.getByRole("separator", { name: "Resize Status column", exact: true })).toBeFocused();
  for (let step = 0; step < 9; step++) { await page.keyboard.press("Control+ArrowLeft"); if (await inUnpinnedHeader()) await expectVisible(); }
});

test("default widths keep filtered column labels whole, and 56 px columns keep distinct help and funnel targets", async ({ page }) => {
  await openLine(page);
  // One value unchecked in every filter, so each funnel shows a count.
  for (const label of filterLabels) {
    const panel = await openFilterFromMenu(page, label as Parameters<typeof openFilterFromMenu>[1]);
    await panel.getByRole("group", { name: /values$/ }).getByRole("checkbox").last().uncheck();
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(panel).toBeHidden();
  }
  await expect(page.getByTestId("scope-row").first()).toBeVisible();
  const headers = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".grid-heading [data-column-id]")].filter(cell => cell.querySelector(".column-filter")).map(cell => {
    const label = cell.querySelector<HTMLElement>(".column-label")!, count = cell.querySelector<HTMLElement>(".column-filter__count");
    return { id: cell.dataset.columnId, truncated: label.scrollWidth > label.clientWidth, count: !!count && count.getBoundingClientRect().width > 0 };
  }));
  expect(headers).toHaveLength(filterLabels.length);
  for (const header of headers) expect(header, header.id).toEqual({ id: header.id, truncated: false, count: true });

  // The minimum width: label and count give way, help and funnel stay separate, fully inside the cell and hittable.
  const separator = page.getByRole("separator", { name: "Resize Department/Expertise column", exact: true });
  // Closing the last filter panel returns focus to its funnel asynchronously (#526): keep focusing until it holds.
  await expect(async () => {
    await separator.focus(); await expect(separator).toBeFocused({ timeout: 500 }); await page.keyboard.press("Home");
    await expect(separator).toHaveAttribute("aria-valuenow", "56", { timeout: 500 });
  }).toPass();
  const cell = page.getByRole("columnheader", { name: "Department/Expertise", exact: true });
  await expect(cell).toHaveAttribute("data-narrow", "");
  const help = cell.getByRole("button", { name: "Help: Department/Expertise", exact: true }), funnel = cell.getByRole("button", { name: /^Filter Department\/Expertise/ });
  await help.focus();
  const boxes = await Promise.all([cell, help, funnel].map(locator => locator.boundingBox()));
  const [c, h, f] = boxes.map(box => box!) as [NonNullable<typeof boxes[number]>, NonNullable<typeof boxes[number]>, NonNullable<typeof boxes[number]>];
  expect(h.x).toBeGreaterThanOrEqual(c.x); expect(f.x + f.width).toBeLessThanOrEqual(c.x + c.width);
  expect(f.x - (h.x + h.width), "help and funnel touch without overlap").toBeCloseTo(0, 1);
  expect(h.width).toBeGreaterThanOrEqual(24); expect(h.height).toBeGreaterThanOrEqual(24);
  expect(f.width).toBeGreaterThanOrEqual(24); expect(f.height).toBeGreaterThanOrEqual(24);
  for (const target of [help, funnel]) {
    expect(await target.evaluate(element => { const box = element.getBoundingClientRect(); const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2); return !!hit && (hit === element || element.contains(hit)); })).toBe(true);
  }
});

test("the no-filters hint shows its full or short text, never a fragment, and F6 closes an open checklist", { tag: "@core" }, async ({ page }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(viewport);
    await openLine(page);
    for (const tab of ["Scope", "Estimates"]) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      const state = await page.locator(".filter-chips--empty").evaluate(hint => ({
        fits: hint.scrollWidth <= hint.clientWidth,
        shown: [...hint.querySelectorAll("span")].filter(span => getComputedStyle(span).display !== "none").map(span => span.textContent),
      }));
      expect(state.fits, `${viewport.width} ${tab} hint fits`).toBe(true);
      expect(state.shown.length, `${viewport.width} ${tab} shows at most one form`).toBeLessThanOrEqual(1);
      for (const text of state.shown) expect(["No filters. Use the column headers to filter.", "No filters. Use Filters to filter.", "No filters."]).toContain(text);
    }
    await page.getByRole("button", { name: "Scope", exact: true }).click();
  }
  // Focus leaving a checklist (F6 to the next region) closes it without a change and without pulling focus back.
  const funnel = page.getByRole("button", { name: "Filter Estimate", exact: true });
  await funnel.focus(); await page.keyboard.press("Alt+ArrowDown");
  await expect(filterPanel(page)).toBeVisible();
  await page.keyboard.press("F6");
  await expect(filterPanel(page)).toHaveCount(0);
  await expect(funnel).not.toBeFocused();
  await expect(funnel).toHaveAttribute("aria-expanded", "false");
  await expect(activeFilters(page)).toHaveCount(0);
});

// Slice 11 review item 8 (at integration with R2): filters and search with a dirty details-pane editor. They are not
// guarded and never close the pane or the editor (ADR-075 §3, §4.3): real pointer and keyboard input keeps the draft
// and keeps focus on the control the user operated. Show missing changes the editor's context, so it stays guarded.
// Writes only to its own fresh hidden practice project.
test("filters and search with a dirty pane editor keep the draft and focus; Show missing stays guarded", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const headers = await actorHeaders(page);
  const { projectId } = await postPracticeProject(page, headers);
  const snapshot: EditingSnapshot = await editingSnapshot(page, projectId);
  const changeSet = snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!;
  const control = snapshot.items.find(item => item.values.title === "Control logic")!;
  // One work package without an estimate, so "Totals are incomplete." offers Show missing.
  const added = await page.request.post(`/api/projects/${projectId}/editing`, { headers, data: { action: "scope.create", requestId: crypto.randomUUID(), changeSetId: changeSet.id,
    values: { nodeType: "WORK_PACKAGE", contractType: "EFFORT_BASED", parentScopeItemId: control.values.parentScopeItemId, title: "Unestimated filter package", outlineCode: null, description: null,
      departmentId: snapshot.departments[0]!.id, statusCode: null, sortOrder: 99, tagIds: [], dimensionValueIds: [], resourceAssignments: [] } } });
  expect(added.ok()).toBe(true);
  await page.reload();
  await selectHiddenProject(page, projectId);
  await enterEditMode(page);
  await chooseChangeSet(page, changeSet.id);
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  const editor = paneEditor(page, "Edit item");
  const title = editor.getByLabel("Title", { exact: true });
  await title.fill("Draft kept while filtering");
  const guard = page.locator("dialog.editor-guard-dialog");
  const draftKept = async () => {
    await expect(guard).toHaveCount(0);
    await expect(editor).toBeVisible();
    await expect(title).toHaveValue("Draft kept while filtering");
  };

  // Pointer: a header funnel opens its checklist beside the editor; Apply filters the grid and returns focus to the funnel.
  const estimateFunnel = page.getByRole("button", { name: /^Filter Estimate/ });
  await estimateFunnel.click();
  let panel = filterPanel(page);
  await expect(panel).toBeVisible();
  await panel.getByRole("checkbox", { name: "None", exact: true }).uncheck();
  await panel.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(filterChip(page, "Estimate")).toHaveText("Estimate: Direct");
  await expect(page.getByRole("treegrid").getByRole("button", { name: "Unestimated filter package", exact: true })).toHaveCount(0);
  await expect(estimateFunnel).toBeFocused();
  await draftKept();

  // Keyboard only from the search box: Tab to Filters ▾, Enter opens the menu on its first item, ↓ to Validation,
  // Enter opens the checklist on (Select all), ↓ through the values to Warnings, Space toggles, Enter applies; focus
  // returns to Filters ▾.
  const filtersButton = page.getByRole("button", { name: /^Filters( \(\d+ active\))?$/ });
  const tabTo = async (target: ReturnType<Page["getByRole"]>, key: "Tab" | "Shift+Tab" = "Tab", limit = 60) => {
    for (let step = 0; step < limit && !(await target.evaluate(element => element === document.activeElement)); step++) await page.keyboard.press(key);
    await expect(target).toBeFocused();
  };
  await page.getByLabel("Search scope").click();
  await tabTo(filtersButton);
  await page.keyboard.press("Enter");
  const menu = page.getByRole("group", { name: "Filters", exact: true });
  await expect(menu.getByRole("button", { name: /^Estimate/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("button", { name: /^Validation/ })).toBeFocused();
  await page.keyboard.press("Enter");
  panel = filterPanel(page);
  await expect(panel).toHaveAccessibleName("Filter Validation");
  await expect(panel.getByRole("checkbox", { name: "(Select all)", exact: true })).toBeFocused();
  const warnings = panel.getByRole("checkbox", { name: "Warnings", exact: true });
  for (const name of ["Ready", "No estimate", "Warnings"]) {
    await page.keyboard.press("ArrowDown");
    await expect(panel.getByRole("checkbox", { name, exact: true })).toBeFocused();
  }
  await page.keyboard.press("Space");
  await expect(warnings).not.toBeChecked();
  await page.keyboard.press("Enter");
  await expect(filterPanel(page)).toHaveCount(0);
  await expect(filterChip(page, "Validation")).toHaveText("Validation: Ready, No estimate");
  await expect(filtersButton).toBeFocused();
  await draftKept();

  // Keyboard on a funnel, reached with Tab (the header funnels share one roving Tab stop, last on Estimate): Alt+↓
  // opens, Escape closes without a change; focus stays on the funnel.
  await tabTo(estimateFunnel);
  await page.keyboard.press("Alt+ArrowDown");
  await expect(filterPanel(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(filterPanel(page)).toHaveCount(0);
  await expect(estimateFunnel).toBeFocused();
  await draftKept();

  // Search: typing filters the grid while focus stays in the search box; Clear search returns focus to the box.
  const search = page.getByLabel("Search scope");
  await search.click();
  await page.keyboard.type("Control");
  await expect(search).toHaveValue("Control");
  await expect(search).toBeFocused();
  await expect(page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true })).toBeVisible();
  await draftKept();
  await page.getByRole("button", { name: "Clear search", exact: true }).click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await draftKept();

  // Chips: remove one with the pointer, then Clear all from the keyboard; focus moves to the next chip, then Filters ▾.
  await page.getByRole("button", { name: "Remove filter Estimate: Direct", exact: true }).click();
  await expect(filterChip(page, "Estimate")).toHaveCount(0);
  await expect(filterChip(page, "Validation")).toBeFocused();
  await draftKept();
  // From the focused chip, Tab passes its × and reaches Clear all.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Remove filter Validation: Ready, No estimate", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Clear all", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(activeFilters(page)).toHaveCount(0);
  await expect(filtersButton).toBeFocused();
  await draftKept();
  // Back to the draft: the editor still holds the typed value and takes focus normally.
  await title.click();
  await expect(title).toBeFocused();

  // Show missing replaces the filters and is guarded: Keep editing returns to the draft, focus in the editor.
  const showMissing = page.getByRole("button", { name: "Show missing", exact: true });
  await showMissing.click();
  await expect(guard).toBeVisible();
  await expect(guard).toContainText("Discard unsaved changes?");
  await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await draftKept();
  await expect(title).toBeFocused();
  await expect(activeFilters(page)).toHaveCount(0);
  // Discard and continue applies Validation: No estimate.
  await showMissing.click();
  await guard.getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(filterChip(page, "Validation")).toHaveText("Validation: No estimate");
  await expect(page.getByRole("treegrid").getByRole("button", { name: "Unestimated filter package", exact: true })).toBeVisible();
  expect((await editingSnapshot(page, projectId)).sequence).toBe(snapshot.sequence + 1);
});

// Slice 11 integration review 2: in a widened column (D-092) the focused control, not its cell's left edge, is brought
// into the unpinned part of the grid. At 1280×720 beside the docked pane with Estimate at 600 px, its funnel, header
// help and right-edge resize separator are each fully visible and hittable when focused from the keyboard.
test("focused controls of a widened column are scrolled into the unpinned grid area at 1280×720 with the pane open", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ type: 600 })), "scopesigma.dailyGrid.columnSizing.v1");
  await openLine(page);
  await expect(detailsPane(page)).toBeVisible();
  await expect(page.getByRole("separator", { name: "Resize Estimate column", exact: true })).toHaveAttribute("aria-valuenow", "600");
  const shown = () => page.evaluate(() => {
    const active = document.activeElement as HTMLElement, box = active.getBoundingClientRect();
    const grid = active.closest<HTMLElement>("[role=treegrid]")!, area = grid.getBoundingClientRect();
    const pinned = [...grid.querySelectorAll<HTMLElement>(".grid-heading .cell-code, .grid-heading .cell-title")]
      .filter(cell => getComputedStyle(cell).position === "sticky").reduce((right, cell) => Math.max(right, cell.getBoundingClientRect().right), area.left);
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return { name: active.getAttribute("aria-label"), inside: box.left >= pinned - 0.5 && box.right <= area.left + grid.clientWidth + 0.5, hit: !!hit && (hit === active || active.contains(hit)) };
  });
  const expectShown = async (name: string) => {
    await expect(page.getByRole(name.startsWith("Resize") ? "separator" : "button", { name, exact: true })).toBeFocused();
    await expect.poll(shown, { message: `${name} is inside the unpinned area and hittable` }).toMatchObject({ inside: true, hit: true });
  };
  // Funnel: from the last funnel (scrolled far right), Home back to Estimate's funnel at the right of its 600 px cell.
  await page.getByRole("button", { name: "Filter Status", exact: true }).focus();
  await page.keyboard.press("Home");
  await expectShown("Filter Estimate");
  // Header help: reverse Tab from the funnel reaches Estimate's help.
  await page.keyboard.press("Shift+Tab");
  await expectShown("Help: Estimate");
  // Resize separator at the right edge of the 600 px cell: from the Outline separator with Ctrl+→.
  await page.getByRole("separator", { name: "Resize Outline column", exact: true }).focus();
  for (let step = 0; step < 6; step++) {
    await page.keyboard.press("Control+ArrowRight");
    if (await page.getByRole("separator", { name: "Resize Estimate column", exact: true }).evaluate(element => element === document.activeElement)) break;
  }
  await expectShown("Resize Estimate column");
  // And back from the far right: scroll to the end first, then Ctrl+← to the Estimate separator again.
  await page.getByRole("separator", { name: "Resize Status column", exact: true }).focus();
  for (let step = 0; step < 12; step++) {
    await page.keyboard.press("Control+ArrowLeft");
    if (await page.getByRole("separator", { name: "Resize Estimate column", exact: true }).evaluate(element => element === document.activeElement)) break;
  }
  await expectShown("Resize Estimate column");
});

test("phase filter restricts expected hours and group sums to selected phases, keeps resource-only rows visible at 0 h, and marks whole-WP figures (#1038)", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const mrr = { id: "phase-mrr", revisionId: "phase-mrr-r1", revisionNumber: 1, name: "MRR", code: "MRR", startDate: "2026-10-01", finishDate: "2026-10-14", calendarName: null, workingDurationMinutes: null };
  const fat = { id: "phase-fat", revisionId: "phase-fat-r1", revisionNumber: 1, name: "FAT", code: "FAT", startDate: "2026-10-15", finishDate: "2026-10-28", calendarName: null, workingDurationMinutes: null };
  const change = { sequence: 1, changeSetId: "cs-1", code: "CS-1", reason: "OTHER", explanation: "Fixture", sourceType: "SYSTEM", sourceReference: null, actorName: "Tester", at: "2026-10-01T00:00:00.000Z" };
  await page.route("**/api/projects/*/scope", async route => {
    const response = await route.fetch();
    const json: ScopeWorkspace = await response.json();
    const synthetic: ScopeWorkspace = {
      ...json,
      items: [
        { id: "root", revisionId: "root-r1", revisionNumber: 1, projectSequence: 1, nodeType: "GROUP", parentId: null, sortOrder: 0, code: "1", title: "Phase filter root", description: null, actualEffortHours: null, completionPercent: null, contractType: null, departmentId: null, discipline: null, status: null, tags: [], dimensions: [], resources: [], estimate: null, lastChange: change },
        { id: "grp", revisionId: "grp-r1", revisionNumber: 1, projectSequence: 1, nodeType: "GROUP", parentId: "root", sortOrder: 0, code: "1.1", title: "Automation", description: null, actualEffortHours: null, completionPercent: null, contractType: null, departmentId: null, discipline: null, status: null, tags: [], dimensions: [], resources: [], estimate: null, lastChange: change },
        { id: "wp-split", revisionId: "wp-split-r1", revisionNumber: 1, projectSequence: 1, nodeType: "WORK_PACKAGE", parentId: "grp", sortOrder: 0, code: "1.1.1", title: "Split work package", description: null, actualEffortHours: "15", completionPercent: null, contractType: "FIXED_PRICE", departmentId: "dept-plc", discipline: "PLC", status: "Active", tags: [], dimensions: [],
          resources: [{ resourceTypeId: "res-plc", name: "PLC", assignmentUnits: "0.5", phase: mrr, resourceDemandHours: "35.5" }, { resourceTypeId: "res-sw", name: "SW", assignmentUnits: "1", phase: fat, resourceDemandHours: "71" }],
          estimate: { id: "e-split", revisionId: "er-split", revisionNumber: 1, projectSequence: 1, expectedEffortHours: "100.000000", contingencyHours: "0.000000", commercialBufferHours: "20.000000", quotedEffortHours: "120.000000", modelName: "Direct Hours", modelVersion: "260722-v2", modelFamilyKey: "direct_hours", review: { inputs: { directEffortHours: "100.000000", commercialMode: "FIXED", commercialBufferRate: "0.2" }, components: [{ key: "direct_hours/direct_effort", label: "Direct effort", hours: "100.000000" }], lookups: [], trace: {} }, warnings: [], overrideSummary: null,
            allocations: [{ target: "direct_hours/direct_effort", hours: "60.000000", phase: mrr }, { target: "direct_hours/direct_effort", hours: "40.000000", phase: fat }] }, lastChange: change },
        { id: "wp-res", revisionId: "wp-res-r1", revisionNumber: 1, projectSequence: 1, nodeType: "WORK_PACKAGE", parentId: "grp", sortOrder: 1, code: "1.1.2", title: "Resource-only work package", description: null, actualEffortHours: "5", completionPercent: null, contractType: "EFFORT_BASED", departmentId: "dept-plc", discipline: "PLC", status: "Active", tags: [], dimensions: [],
          resources: [{ resourceTypeId: "res-plc", name: "PLC", assignmentUnits: "0.25", phase: mrr, resourceDemandHours: "17.75" }],
          estimate: { id: "e-res", revisionId: "er-res", revisionNumber: 1, projectSequence: 1, expectedEffortHours: "50.000000", contingencyHours: "0.000000", commercialBufferHours: "0.000000", quotedEffortHours: "50.000000", modelName: "Direct Hours", modelVersion: "260722-v2", modelFamilyKey: "direct_hours", review: { inputs: { directEffortHours: "50.000000", commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null }, components: [{ key: "direct_hours/direct_effort", label: "Direct effort", hours: "50.000000" }], lookups: [], trace: {} }, warnings: [], overrideSummary: null,
            allocations: [{ target: "direct_hours/direct_effort", hours: "50.000000", phase: fat }] }, lastChange: change },
      ],
    };
    await route.fulfill({ response, json: synthetic });
  });

  await openLine(page);
  const grid = page.getByRole("treegrid", { name: "Scope", exact: true });
  const summary = page.getByRole("group", { name: "Scope summary", exact: true });
  await expect(page.getByTestId("expected-summary")).toHaveText("150 h");
  await expect(page.getByTestId("quoted-summary")).toHaveText("170 h");

  await setFilter(page, "Phase (allocations or resources)", ["MRR"]);
  await expect(summary.getByText("Expected effort in MRR", { exact: true })).toBeVisible();
  await expect(page.getByTestId("expected-summary")).toHaveText("60 h");
  await expect(summary.getByText("Quoted effort · whole WP", { exact: true })).toBeVisible();
  await expect(page.getByTestId("quoted-summary")).toHaveText("— Not split by phase");
  await expect(grid.getByRole("columnheader", { name: "Expected in MRR (h)", exact: true })).toBeVisible();
  await expect(grid.getByRole("columnheader", { name: "Quoted · whole WP (h)", exact: true })).toBeVisible();

  const groupRow = page.locator('[data-item-id="grp"]');
  const splitRow = page.locator('[data-item-id="wp-split"]');
  const resRow = page.locator('[data-item-id="wp-res"]');
  await expect(groupRow.locator('[data-column-id="hours"]')).toHaveText("60");
  await expect(groupRow.locator('[data-column-id="quoted"] [aria-hidden="true"]')).toHaveText("—");
  await expect(splitRow.locator('[data-column-id="hours"]')).toHaveText("60");
  await expect(splitRow.locator('[data-column-id="quoted"]')).toHaveText("120");
  await expect(resRow.locator('[data-column-id="hours"]')).toContainText("0");
  await expect(resRow.locator('[data-column-id="hours"]')).toContainText("resource");
  await expect(resRow.locator('[data-column-id="quoted"]')).toHaveText("50");

  // Opening the 60/40 row under a phase filter labels the details pane headline as whole work package (#1038).
  await splitRow.getByRole("button", { name: "Split work package", exact: true }).click();
  await expect(detailsPane(page).locator(".details-effort")).toContainText("whole work package");

  // Estimates tab follows the same phase-share rule.
  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  const estimates = page.getByRole("treegrid", { name: "Estimates", exact: true });
  await expect(estimates.getByRole("columnheader", { name: "Result: Expected in MRR (h)", exact: true })).toBeVisible();
  await expect(estimates.getByRole("columnheader", { name: "Result: Quoted · whole WP (h)", exact: true })).toBeVisible();
  await expect(estimates.locator('[data-item-id="grp"] [data-column-id="result:expectedEffortHours"]')).toHaveText("60");
  await expect(estimates.locator('[data-item-id="grp"] [data-column-id="result:quotedEffortHours"]')).toHaveText("—");
  await page.getByRole("button", { name: "Scope", exact: true }).click();

  // Selecting both MRR and FAT restores full 100 h on the split WP and 150 h total.
  await setFilter(page, "Phase (allocations or resources)", ["MRR", "FAT"]);
  await expect(summary.getByText("Expected effort in 2 phases", { exact: true })).toBeVisible();
  await expect(page.getByTestId("expected-summary")).toHaveText("150 h");
  await expect(splitRow.locator('[data-column-id="hours"]')).toHaveText("100");
  await expect(groupRow.locator('[data-column-id="hours"]')).toHaveText("150");

  // Clearing filters restores unfiltered totals and headers.
  await page.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(grid.getByRole("columnheader", { name: "Expected (h)", exact: true })).toBeVisible();
  await expect(grid.getByRole("columnheader", { name: "Quoted (h)", exact: true })).toBeVisible();
  await expect(page.getByTestId("expected-summary")).toHaveText("150 h");
  await expect(page.getByTestId("quoted-summary")).toHaveText("170 h");
});
