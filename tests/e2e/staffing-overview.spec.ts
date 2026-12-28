import { PROJECT_TRANSFER_VERSION } from "../../src/contracts/project-transfer";
import type { Page } from "@playwright/test";
import { expect, test } from "./base-test";
import { selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { enterEditMode } from "./app-bar";
import { createChangeSet, paneEditor } from "./change-set";
import { editingSnapshot, expectSavedEditor } from "./browser-helpers";
import { decimal } from "../../src/domain/decimal";

/** Calculated Staffing (D-209 / ADR-110, #929): every project, from its own work packages. Synthetic data only. */

const headers = () => ({ "X-ScopeSigma-Actor-Key": crypto.randomUUID(), "X-ScopeSigma-Actor-Name": "Staffing%20test" });
const changeSet = { reasonCode: "OTHER", internalReason: "Staffing browser fixture" };

async function importProject(page: Page, name: string, phases: unknown[], children: unknown[]) {
  const project = { code: `STAFFING-${crypto.randomUUID()}`, name };
  const content = JSON.stringify({
    format: "scopesigma.project-transfer", formatVersion: PROJECT_TRANSFER_VERSION, source: { kind: "DRAFT" }, project, changeSet, phases,
    scope: { ref: "root", title: name, type: "GROUP", children },
  });
  const actor = headers();
  const preview = await (await page.request.post("/api/projects/import/preview", { headers: actor, data: { content } })).json();
  expect(preview.errors).toEqual([]);
  const imported = await page.request.post("/api/projects/import/commit", {
    headers: actor, data: { content, requestId: crypto.randomUUID(), ...project, changeSet, sha256: preview.sha256,
      fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map((warning: { id: string }) => warning.id) },
  });
  expect(imported.ok()).toBe(true);
  return (await imported.json()).projectId as string;
}

const workPackage = (ref: string, title: string, discipline: string | null, hours: string, rows: Array<[string, string]>) => ({
  ref, outlineCode: ref, title, type: "WORK_PACKAGE", ...(discipline ? { discipline } : {}),
  estimate: { model: "direct_hours", inputs: { directEffortHours: hours, commercialMode: "EFFORT_DRIVEN" },
    phaseAllocation: { mode: "HOURS", rows: rows.map(([phase, value]) => ({ phase, value })) } },
});

const staffingTab = (page: Page) => page.getByRole("button", { name: "Staffing", exact: true });

test("a new project shows the Staffing tab with an empty-state hint", async ({ page }) => {
  const projectId = await importProject(page, "Synthetic empty staffing", [], []);
  await page.goto("/");
  await selectProject(page, projectId);
  await expect(staffingTab(page)).toBeVisible();
  await staffingTab(page).click();
  await expect(page.getByRole("heading", { name: "No phases yet" })).toBeVisible();
  await expect(page.getByTestId("staffing-productive-hours")).toContainText("7.1 h");
  await expect(page.getByRole("table", { name: "Department/Expertise × phase" })).toHaveCount(0);
});

for (const viewport of [{ name: "desktop", width: 1920, height: 1080 }, { name: "compact", width: 1280, height: 720 }]) {
  test(`Staffing calculates hours and FTE per department and phase (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    // Design has 10 working days, Build 20, and Release is one Saturday. Test has no dates.
    const projectId = await importProject(page, "Synthetic calculated staffing", [
      { ref: "design", phaseCode: "P1", name: "Design", startDate: "2026-01-05", finishDate: "2026-01-16" },
      { ref: "build", phaseCode: "P2", name: "Build", startDate: "2026-01-19", finishDate: "2026-02-13" },
      { ref: "test", phaseCode: "P3", name: "Test" },
      { ref: "release", phaseCode: "P4", name: "Release", startDate: "2026-02-14", finishDate: "2026-02-14" },
    ], [
      workPackage("wp-1", "Layout", "Engineering", "100", [["design", "71"], ["build", "29"]]),
      workPackage("wp-2", "Drawings", "Engineering", "42", [["design", "35.5"], ["build", "6.5"]]),
      workPackage("wp-3", "Controls code", "Software", "300", [["build", "284"], ["test", "16"]]),
    ]);
    await page.goto(`/?project=${projectId}&view=staffing`);
    const table = page.getByRole("table", { name: "Department/Expertise × phase" });
    await expect(table).toBeVisible();
    await expect(page.getByTestId("staffing-productive-hours")).toContainText("7.1 h");
    const design = table.getByRole("columnheader", { name: "Design", exact: true });
    await expect(design).toHaveText("Design");
    await expect(design).toHaveAttribute("title", "P1");
    const duration = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Working days", exact: true }) });
    await expect(duration.getByRole("cell")).toHaveText(["10", "20", "—", ""]);
    const timeline = page.getByRole("region", { name: "Machine timeline", exact: true });
    await expect(timeline.getByRole("img", { name: "Date axis: 2026-01-05 to 2026-02-14" })).toBeVisible();
    expect(await timeline.getByRole("region", { name: "Scrollable machine timeline" })
      .evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
    // Without machine prefixes all phases share a band. Release is a bar even though it is one day long.
    const bands = timeline.locator(".staffing-lane");
    await expect(bands).toHaveCount(1);
    await expect(bands.locator(".staffing-lane-label")).toHaveText("Phases1 phase without dates");
    const bars = timeline.locator(".staffing-bar");
    await expect(bars).toHaveCount(3);
    await expect(bars.nth(0)).toHaveAccessibleName("Phases: Design, 2026-01-05 to 2026-01-16");
    await expect(timeline.getByRole("img", { name: "Phases: Release, 2026-02-14 to 2026-02-14, no allocated hours", exact: true })).toBeVisible();
    await expect(timeline.locator(".staffing-milestone")).toHaveCount(0);
    await expect(table.getByRole("columnheader", { name: "Release", exact: true })).toHaveCount(0);
    const designColor = await design.evaluate(element => getComputedStyle(element).backgroundColor);
    const buildColor = await table.getByRole("columnheader", { name: "Build" }).evaluate(element => getComputedStyle(element).backgroundColor);
    expect(buildColor).not.toBe(designColor);
    await expect(bars.nth(0)).toHaveCSS("background-color", designColor);
    await expect(bars.nth(1)).toHaveCSS("background-color", buildColor);
    const spans = await bars.evaluateAll(elements => elements.map(element => {
      const bar = element.getBoundingClientRect();
      const track = element.parentElement!.getBoundingClientRect();
      return [(bar.left - track.left) / track.width, (bar.right - track.left) / track.width];
    }));
    // The axis covers 41 calendar days, including weekends and the final day.
    for (const [index, span] of [[0, [0, 12]], [1, [14, 40]]] as const) {
      expect(spans[index]?.[0]).toBeCloseTo(span[0] / 41, 3);
      expect(spans[index]?.[1]).toBeCloseTo(span[1] / 41, 3);
    }
    // No Plan-style controls on the timeline (#955).
    await expect(timeline.getByRole("combobox")).toHaveCount(0);
    await timeline.getByText("Timeline dates as a table").click();
    await expect(timeline.getByRole("row", { name: /Test/ })).toContainText("Not shown: no dates");
    const engineering = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Engineering" }) });
    await expect(engineering.getByRole("button", { name: "Engineering, Design: 106.5 h, 1.5 FTE", exact: true })).toHaveText("107");
    await expect(engineering.getByRole("cell").last()).toHaveText("142");
    await expect(table.getByRole("columnheader", { name: "Total h" })).toBeVisible();
    await expect(table.getByRole("columnheader", { name: "Peak FTE" })).toHaveCount(0);
    // Import always requires phase allocations; "Not allocated to a phase" is covered by the unit and database tests.
    await expect(table.getByRole("columnheader", { name: /Not allocated to a phase/ })).toHaveCount(0);

    await page.getByRole("group", { name: "Measure" }).getByRole("button", { name: "FTE", exact: true }).click();
    await expect(engineering.getByRole("button", { name: "Engineering, Build: 35.5 h, 0.25 FTE", exact: true })).toHaveText("0.25");
    await expect(engineering.getByRole("cell").last()).toContainText("1.5");
    const software = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Software" }) });
    await expect(software.getByRole("button", { name: "Software, Build: 284 h, 2 FTE", exact: true })).toHaveText("2");
    const test = software.getByRole("button", { name: /^Software, Test: 16 h, FTE —/ });
    await expect(test).toHaveText("—");

    await test.click();
    const pane = detailsPane(page);
    await expect(pane.getByRole("heading", { name: "Software · Test" })).toBeVisible();
    await expect(pane).toContainText("The phase has no start or end date.");
    await expect(pane.getByRole("row").filter({ hasText: "Controls code" })).toContainText("16");

    await expect(page.locator("body")).not.toHaveCSS("overflow-x", "scroll");
  });
}

test("Staffing groups interleaved phases and fits a multi-year timeline at desktop width (#961)", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const projectId = await importProject(page, "Synthetic machine timeline", [
    { ref: "m1-design", phaseCode: "P1", name: "M1 - Design", startDate: "2026-01-10", finishDate: "2026-12-04" },
    { ref: "m2-design", phaseCode: "P2", name: "M2 - Design", startDate: "2027-01-03", finishDate: "2027-12-08" },
    { ref: "m1-build", phaseCode: "P3", name: "M1 - Build", startDate: "2026-10-01", finishDate: "2028-06-30", endsWithMilestone: true, milestoneLabel: "Approval" },
    { ref: "m1-fat", phaseCode: "P4", name: "M1 - FAT", startDate: "2028-07-03", finishDate: "2028-12-07" },
    { ref: "m1-sat", phaseCode: "P5", name: "M1 - SAT1", endsWithMilestone: true },
    { ref: "m2-ship", phaseCode: "P6", name: "M2 - Ship", startDate: "2029-08-23", finishDate: "2031-08-28", endsWithMilestone: true },
  ], [workPackage("wp-1", "Layout", "Engineering", "100.5", [["m1-design", "10.2"], ["m2-design", "70"],
    ["m1-build", "0.1"], ["m2-ship", "20.2"]])]);

  await page.goto(`/?project=${projectId}&view=staffing`);
  const table = page.getByRole("table", { name: "Department/Expertise × phase" });
  await expect(table.locator('th[scope="colgroup"]')).toHaveText(["Machine 1", "Machine 2"]);
  await expect(table.locator('th[data-phase]')).toHaveText(["Design", "Build", "Design", "Ship"]);
  const engineering = table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Engineering", exact: true }) });
  await expect(engineering.getByRole("cell")).toHaveText(["10", "<1", "70", "20", "101"]);
  await expect(engineering.getByRole("button", { name: /^Engineering, M1 - Build: 0.1 h,/ })).toHaveText("<1");
  await expect(table.getByRole("button", { name: /^Phase total, M1 - Build: 0.1 h,/ })).toHaveText("<1");
  await expect(page.getByText(/Totals are calculated from exact hours before rounding/)).toBeVisible();
  await expect(table.getByLabel("Project grand total: 101 h")).toHaveText("101");
  const measure = page.getByRole("group", { name: "Measure" });
  await measure.getByRole("button", { name: "FTE", exact: true }).click();
  await expect(engineering.getByRole("cell").last()).toContainText("M2 Design");
  await expect(engineering.getByRole("button", { name: /^Engineering, M1 - Build: 0.1 h,/ })).toBeVisible();
  await measure.getByRole("button", { name: "Hours", exact: true }).click();

  const timeline = page.getByRole("region", { name: "Machine timeline", exact: true });
  const scroller = timeline.getByRole("region", { name: "Scrollable machine timeline" });
  const axis = timeline.getByRole("img", { name: "Date axis: 2026-01-10 to 2031-08-28" });
  await expect(axis).toBeVisible();
  await expect(axis.locator(".staffing-year-tick")).toHaveText(["2026", "2027", "2028", "2029", "2030", "2031"]);
  expect(await axis.locator(".staffing-month-tick").allTextContents()).toEqual(expect.arrayContaining(["J", "F", "M", "A"]));
  expect((await axis.locator(".staffing-month-tick").allTextContents()).every(text => /^[A-Z]$/.test(text))).toBe(true);

  const machine1 = timeline.getByRole("group", { name: "Machine 1 phases" });
  await expect(machine1.getByRole("img")).toHaveCount(3);
  const tops = await machine1.locator(".staffing-bar").evaluateAll(elements => elements.map(element => element.getBoundingClientRect().top));
  expect(tops[1]).toBeGreaterThan(tops[0]!);
  const milestone = timeline.getByRole("img", { name: "Machine 1: milestone Approval, 2028-06-30", exact: true });
  await expect(milestone).toContainText("30.06.28");
  await expect(timeline.locator(".staffing-milestone")).toHaveCount(2);
  const singleLane = timeline.getByRole("group", { name: "Machine 2 phases" });
  await expect(singleLane).toHaveCSS("height", "26px");
  const extraWidth = () => scroller.evaluate(element => element.scrollWidth - element.clientWidth);
  await expect.poll(extraWidth).toBe(0);
  const build = machine1.getByRole("img", { name: /^Machine 1: Build,/ });
  const barRight = () => build.evaluate(element => element.getBoundingClientRect().right);
  const markerCenter = () => milestone.locator("i").evaluate(element => {
    const { left, width } = element.getBoundingClientRect();
    return left + width / 2;
  });
  expect(Math.abs(await barRight() - await markerCenter())).toBeLessThan(1);
  expect((await milestone.locator("i").boundingBox())!.y).toBeGreaterThan((await build.boundingBox())!.y);

  await page.setViewportSize({ width: 1510, height: 900 });
  await expect.poll(extraWidth).toBe(0);
  await table.getByRole("button", { name: /^Engineering, M1 - Design:/ }).click();
  await expect(detailsPane(page).getByRole("heading", { name: "Engineering · M1 - Design" })).toBeVisible();
  await expect.poll(extraWidth).toBeGreaterThan(0);
  await detailsPane(page).getByRole("button", { name: "Close cell details" }).click();

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(extraWidth).toBeGreaterThan(0);
  await expect.poll(async () => Math.abs(await barRight() - await markerCenter())).toBeLessThan(1);
  await scroller.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => scroller.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  await timeline.getByText("Timeline dates as a table").click();
  await expect(timeline.getByRole("row", { name: /M1 - SAT1/ })).toContainText("SAT1 · date n/a");
});

test("Staffing downloads the project Excel workbook", async ({ page }) => {
  const projectId = await importProject(page, "Synthetic staffing workbook", [
    { ref: "design", phaseCode: "P1", name: "Design", startDate: "2026-01-05", finishDate: "2026-01-16" },
  ], [workPackage("wp-1", "Layout", "Engineering", "71", [["design", "71"]])]);
  await page.goto(`/?project=${projectId}&view=staffing`);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export to Excel" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^STAFFING-.*-staffing-\d{4}-\d{2}-\d{2}\.xlsx$/);
  expect(await download.failure()).toBeNull();
});

test("productive hours per FTE day are changed in Project setup (Edit mode) and drive FTE", async ({ page }) => {
  const projectId = await importProject(page, "Synthetic staffing setting", [
    { ref: "design", phaseCode: "P1", name: "Design", startDate: "2026-01-05", finishDate: "2026-01-16" },
  ], [workPackage("wp-1", "Layout", "Engineering", "80", [["design", "80"]])]);
  await page.goto(`/?project=${projectId}&view=staffing`);
  const table = page.getByRole("table", { name: "Department/Expertise × phase" });
  await expect(table.getByRole("button", { name: "Engineering, Design: 80 h, 1.13 FTE", exact: true })).toBeVisible();
  // Staffing itself is read-only (Edit is unavailable there); setup is reached from an editable view.
  await page.getByRole("button", { name: "Scope", exact: true }).click();
  await enterEditMode(page);
  const profile = page.getByRole("dialog", { name: "Your name", exact: true });
  await profile.getByLabel("Your name", { exact: true }).fill("Staffing setting author");
  await profile.getByRole("button", { name: "Save name", exact: true }).click();
  await createChangeSet(page, { internal: "Staffing setting browser test" });
  await page.getByRole("button", { name: "Project setup", exact: true }).click();
  const setup = page.getByRole("dialog", { name: "Project setup", exact: true });
  await expect(setup.getByTestId("setup-productive-hours")).toContainText("7.1 h (default)");
  await setup.getByTestId("setup-productive-hours").getByRole("button", { name: "Change", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Productive hours per FTE day", exact: true });
  await editor.getByLabel("Productive hours per FTE day", { exact: true }).fill("8");
  await editor.getByRole("button", { name: "Save hours", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // As with vocabulary renames, a save closes setup; reopening shows the saved value.
  await page.getByRole("button", { name: "Project setup", exact: true }).click();
  await expect(setup.getByTestId("setup-productive-hours")).toContainText("8 h");
  await expect(setup.getByTestId("setup-productive-hours")).not.toContainText("(default)");
  await setup.getByRole("button", { name: /^(Close|Cancel)$/ }).first().click();
  await staffingTab(page).click();
  await expect(page.getByTestId("staffing-productive-hours")).toContainText("8 h");
  // 80 h ÷ (10 working days × 8 h) = 1 FTE.
  await expect(table.getByRole("button", { name: "Engineering, Design: 80 h, 1 FTE", exact: true })).toBeVisible();
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`allocation percentages, remaining hours and fixed saved values at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const projectId = await importProject(page, "Synthetic allocation editing", [
      { ref: "design", name: "Design", startDate: "2026-01-05", finishDate: "2026-01-16" },
      { ref: "build", name: "Build", startDate: "2026-01-19", finishDate: "2026-02-13" },
    ], [workPackage("wp-1", "Layout", "Engineering", "40", [["design", "40"], ["build", "0"]])]);
    await page.goto(`/?project=${projectId}&view=staffing`);
    const table = page.getByRole("table", { name: "Department/Expertise × phase" });
    await table.getByRole("button", { name: /^Engineering, Design:/ }).click();
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await enterEditMode(page);
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await profile.getByLabel("Your name", { exact: true }).fill("Allocation editor");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await createChangeSet(page, { internal: "Check phase allocations" });
    const openEstimate = async () => {
      await page.getByRole("button", { name: "Layout", exact: true }).click();
      await detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true }).click();
    };
    await openEstimate();
    const editor = paneEditor(page, "Edit estimate");
    const firstPercent = editor.getByRole("textbox", { name: "Allocation 1 percent of expected hours", exact: true });
    const firstHours = editor.getByRole("textbox", { name: "Allocation 1 hours", exact: true });
    const secondHours = editor.getByRole("textbox", { name: "Allocation 2 hours", exact: true });
    const fillSecond = editor.getByRole("button", { name: "Allocate remaining to allocation 2", exact: true });
    const preview = editor.getByRole("button", { name: "Validate calculation" });
    const save = editor.getByRole("button", { name: "Save estimate" });
    const effort = editor.getByRole("textbox", { name: "Direct expected effort · h", exact: true });
    await editor.getByRole("button", { name: "Split evenly", exact: true }).click();
    await expect(firstHours).toHaveValue("20");
    await expect(secondHours).toHaveValue("20");
    await secondHours.fill("0");
    await firstPercent.fill("125");
    await expect(firstHours).toHaveValue("50");
    await expect(editor.getByText("Over-allocated by 10 h", { exact: false })).toBeVisible();
    await expect(fillSecond).toBeDisabled();

    await firstPercent.fill("60");
    await expect(firstHours).toHaveValue("24");
    await expect(editor.getByText("Allocated: 24 h · Expected: 40 h · Remaining: 16 h", { exact: true })).toBeVisible();
    await effort.fill("50");
    await expect(firstHours).toHaveValue("24");
    await expect(firstPercent).toHaveValue("48");
    await expect(editor.getByText("Allocated: 24 h · Expected: 50 h · Remaining: 26 h", { exact: true })).toBeVisible();
    await fillSecond.click();
    await expect(secondHours).toHaveValue("26");
    await preview.click();
    await expect(save).toBeEnabled();
    await save.click();
    await expectSavedEditor(page);
    const persisted = (await editingSnapshot(page, projectId)).items.find(item => item.values.title === "Layout")?.estimate;
    expect(persisted?.values.allocations.map(row => decimal(row.hours).toFixed())).toEqual(["24", "26"]);

    // A selected phase remains in the matrix when its last allocated hours move elsewhere.
    await openEstimate();
    await firstHours.fill("0");
    await fillSecond.click();
    await expect(secondHours).toHaveValue("50");
    await preview.click();
    await expect(save).toBeEnabled();
    await save.click();
    await expectSavedEditor(page);
    await staffingTab(page).click();
    await expect(table.getByRole("button", { name: /^Engineering, Design: 0 h,/ })).toHaveAttribute("aria-pressed", "true");
    await expect(table.getByRole("button", { name: /^Engineering, Build: 50 h,/ })).toBeVisible();
  });
}
