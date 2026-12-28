import AxeBuilder from "@axe-core/playwright";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { APIRequestContext, Page, Route } from "./base-test";
import type { EditingSnapshot } from "@/contracts/editing";
import type { ProgressResponse } from "@/contracts/progress";
import { progressReadyFixture } from "@/contracts/progress.fixture";
import type { WeeklyHoursInput, WeeklyHoursItemInput, WeeklyHoursResponse, WorkbookBillingPackage } from "@/contracts/weekly-hours";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import { billingPackageFigures, type BillingPackageEntry } from "@/domain/billing-packages";
import { isoWeek, weeklyCellText, weeklyHours, weeklyHoursCsv, weeklyHoursText } from "@/domain/progress/weekly-hours";
import { enterEditMode, enterViewMode, setTheme } from "./app-bar";
import { expect, test } from "./attributed-test";
import { primaryTab } from "./browser-helpers";
import { chooseChangeSet } from "./change-set";
import { detailsPane } from "./details-pane";
import { selectProject } from "./project-switcher";

// #1021 Hours by week (D-219 / ADR-116). The first tests serve figures computed by the domain module through
// page.route, so the screen and its CSV are checked against the WeeklyHoursResponse contract; the last test runs the
// real Jira import with the week question and reads the real route on seeded data.
const TODAY = "2026-12-08";
const W46 = "2026-11-09", W48 = "2026-11-23", W49 = "2026-11-30";
const axeTags = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];
const item = (scopeItemId: string, parentId: string | null, title: string, departmentName: string | null,
  contractType: WeeklyHoursItemInput["contractType"] = "EFFORT_BASED"): WeeklyHoursItemInput =>
  ({ scopeItemId, parentId, sortOrder: Number(scopeItemId.split(".").at(-1)), code: scopeItemId, title, departmentName, contractType });
const revision = (scopeItemId: string, projectSequence: number, actualEffortHours: string) => ({ scopeItemId, projectSequence, actualEffortHours });
const base: Omit<WeeklyHoursInput, "settingEnabled" | "level"> = {
  today: TODAY,
  items: [item("1", null, "Line 4", null), item("1.1", "1", "Controls", null), item("1.1.1", "1.1", "PLC code", "Software"),
    item("1.1.2", "1.1", "HMI screens", "Software", "FIXED_PRICE"), item("1.2", "1", "Mechanics", null),
    item("1.2.1", "1.2", "Frame", "Mechanical"), item("1.2.2", "1.2", "Wiring", null, "NOT_SET")],
  // W46 opens at sequence 2, W47 has no import, W48 at 4 (HMI screens lower: a correction); 6 is not imported yet.
  revisions: [revision("1.1.1", 2, "10"), revision("1.1.2", 2, "4"), revision("1.2.1", 2, "6"), revision("1.1.1", 4, "18.5"),
    revision("1.1.2", 4, "3"), revision("1.2.1", 4, "9"), revision("1.2.2", 4, "1.25"), revision("1.1.1", 6, "22"), revision("1.2.1", 6, "12")],
  snapshots: [{ weekStart: W46, projectSequence: 2 }, { weekStart: W48, projectSequence: 4 }],
};
function figures(url: URL, extra: Partial<WeeklyHoursInput> = {}, workbookPackages: WorkbookBillingPackage[] = []): WeeklyHoursResponse {
  const from = url.searchParams.get("from"), to = url.searchParams.get("to"), contract = url.searchParams.get("contract");
  return { ...weeklyHours({ ...base, settingEnabled: true, level: url.searchParams.get("level") === "3" ? 3 : 2, ...extra,
    ...(from ? { fromWeek: from } : {}), ...(to ? { toWeek: to } : {}),
    ...(contract && contract !== "ALL" ? { contractType: contract as WeeklyHoursItemInput["contractType"] } : {}) }), workbookPackages };
}

async function serve(page: Page, extra: Partial<WeeklyHoursInput> = {}, hold?: (url: URL) => Promise<void>) {
  const requests: URL[] = [];
  await page.route(/\/api\/projects\/[^/]+\/progress\?/, (route: Route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(progressReadyFixture satisfies ProgressResponse) }));
  await page.route(/\/api\/projects\/[^/]+\/weekly-hours\?/, async (route: Route) => {
    const url = new URL(route.request().url()); requests.push(url);
    await hold?.(url);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(figures(url, extra)) });
  });
  return requests;
}

const hoursView = (page: Page) => page.getByRole("region", { name: "Hours by week", exact: true });
const viewButton = (page: Page) => page.getByRole("group", { name: "View" }).getByRole("button", { name: "Hours by week" });
async function openHours(page: Page, projectId: string) {
  await page.goto("/");
  await selectProject(page, projectId);
  await primaryTab(page, "Progress").click();
  await viewButton(page).click();
}
async function firstActiveProject(request: APIRequestContext) {
  const projects: WorkspaceProject[] = await (await request.get("/api/projects")).json();
  return projects.find(project => project.status === "ACTIVE" && !project.hidden)!.id;
}

for (const theme of ["light", "dark"] as const) {
  test(`Hours by week: blocked week, figures, corrections, CSV and keyboard at 1280 × 720, ${theme}`, async ({ page, request }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width: 1280, height: 720 });
    const projectId = await firstActiveProject(request);
    const requests = await serve(page);
    await openHours(page, projectId);
    await setTheme(page, theme);

    // Last week (W49) is not imported while the setting is on: notice, blocked view and blocked export.
    await expect(page.getByTestId("progress-weekly-missing")).toContainText("Hours for week 49 (30 Nov – 4 Dec) are not imported yet");
    const blocked = page.getByTestId("progress-hours-blocked");
    await expect(blocked.getByRole("heading", { name: "Week 49 (30 Nov – 4 Dec) is not imported yet" })).toBeVisible();
    await expect(blocked.getByRole("button", { name: "Import hours for week 49" })).toBeVisible();
    const exportButton = hoursView(page).getByRole("button", { name: "Export hours (.csv)" });
    await expect(exportButton).toHaveAttribute("aria-disabled", "true");
    await expect(exportButton).toHaveAccessibleDescription("Blocked until week 49 is imported");
    expect((await new AxeBuilder({ page }).include(".progress-workspace").withTags(axeTags).analyze()).violations).toEqual([]);
    await blocked.getByRole("button", { name: "Show earlier weeks" }).click();
    await expect(blocked).toHaveCount(0);
    await expect.poll(() => requests.at(-1)!.searchParams.get("to")).toBe(W48);
    const shown = figures(requests.at(-1)!);
    expect(shown.blocked).toBe(false);

    // Figures: Department/Expertise rows, level 2 items under them, the opening balance and the week with no import.
    const table = hoursView(page).getByRole("table");
    await expect(table.getByRole("columnheader")).toHaveCount(2 + shown.columns.length);
    await expect(table.getByRole("columnheader").nth(2)).toContainText("opening");
    await expect(table.getByRole("columnheader").nth(3)).toContainText("no import");
    await expect(table.getByRole("rowheader")).toHaveCount(shown.rows.length);
    const rowNames = (await table.getByRole("rowheader").allTextContents()).map(name => name.replace(/\s+/g, " ").trim());
    expect(rowNames).toEqual(shown.rows.map(row => row.code ? `${row.code} ${row.label}` : row.label));
    expect(rowNames.at(-2)).toBe("No Department/Expertise");
    const software = shown.rows.find(row => row.kind === "DEPARTMENT" && row.label === "Software")!;
    const softwareRow = table.getByRole("row").filter({ has: page.getByRole("button", { name: "Collapse Software" }) });
    await expect(softwareRow.getByRole("cell").first()).toHaveText(weeklyHoursText(software.periodHours));
    const correction = software.cells.findIndex(cell => cell?.correction);
    expect(correction).toBeGreaterThan(0);
    await expect(softwareRow.getByRole("cell").nth(1 + correction)).toHaveText(`${weeklyCellText(software.cells[correction]!)} (includes a correction)`);
    await expect(softwareRow.getByRole("cell").nth(2)).toHaveText("–No import");
    const foot = hoursView(page).locator(".progress-hours__foot");
    await expect(foot).toContainText("* Includes a correction: a work package’s total was lower than at the import before.");
    await expect(foot).toContainText("Opening: everything recorded up to the first weekly import, not that week’s hours. It is included in In period and in the sums above.");
    await expect(table.getByRole("columnheader").nth(0)).toHaveText("Department/Expertise · scope item");
    await expect(table.getByRole("columnheader").nth(3)).toHaveAccessibleName(/^W47\s*, no import$/);
    await expect(hoursView(page).getByRole("combobox", { name: "To week" })).toHaveValue(W48);
    await expect(foot).toContainText("– No import for that week; its hours are in the next imported week.");
    await expect(foot).toContainText(`${weeklyHoursText(shown.sinceLatestImport)} h recorded since the latest import`);
    const sums = hoursView(page).getByRole("definition");
    await expect(sums.first()).toHaveText(`${weeklyHoursText(shown.contractTotals.EFFORT_BASED)} h`);
    await expect(sums.nth(2)).toContainText("1 work package: set the type in Scope");
    expect((await new AxeBuilder({ page }).include(".progress-workspace").withTags(axeTags).analyze()).violations).toEqual([]);

    // Keyboard: a Department/Expertise row collapses and expands with the arrow keys.
    await table.getByRole("button", { name: "Collapse Software" }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(table.getByRole("button", { name: "Expand Software" })).toHaveAttribute("aria-expanded", "false");
    await expect(table.getByRole("rowheader", { name: /Controls$/ })).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(table.getByRole("rowheader", { name: /Controls$/ })).toHaveCount(1);

    // The CSV holds the screen's figures.
    await expect(exportButton).not.toHaveAttribute("aria-disabled");
    const [download] = await Promise.all([page.waitForEvent("download"), exportButton.click()]);
    expect(download.suggestedFilename()).toMatch(/-hours-2026-W46-to-2026-W48\.csv$/);
    const csv = await readFile((await download.path())!, "utf8");
    expect(csv).toBe(weeklyHoursCsv(shown));
    expect(csv).toContain('"Software","1.1","Controls","Fixed price"');

    // Level 3 and the presets ask the route again.
    await hoursView(page).getByRole("button", { name: "Level 3" }).click();
    await expect(table.getByRole("rowheader", { name: /PLC code$/ })).toHaveCount(1);
    await hoursView(page).getByRole("button", { name: "Last week" }).click();
    await expect.poll(() => requests.at(-1)!.searchParams.get("from")).toBe(W49);
    await expect(page.getByTestId("progress-hours-blocked")).toBeVisible();
    expect(errors).toEqual([]);
  });
}

async function expectDisabledWeeks(page: Page, reason: string) {
  const view = hoursView(page);
  for (const control of [
    view.getByRole("combobox", { name: "From week" }), view.getByRole("combobox", { name: "To week" }),
    view.getByRole("button", { name: "Last week", exact: true }), view.getByRole("button", { name: "Last 4 weeks" }),
  ]) {
    await expect(control).toBeDisabled();
    await expect(control).toHaveAccessibleDescription(reason);
  }
}

test("Hours by week with no recorded week explains the next step and disables date controls (#1065)", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await serve(page, { snapshots: [], revisions: [] });
  await openHours(page, await firstActiveProject(request));

  const view = hoursView(page);
  const reason = "No week recorded yet. Import last week’s Jira file or close the week by hand.";
  await expectDisabledWeeks(page, reason);
  await expect(view.getByText(reason, { exact: true })).toBeVisible();
  await expect(page.getByTestId("progress-weekly-missing")).toHaveCount(0);
  await expect(view.getByRole("button", { name: "Import hours for week 49" })).toBeEnabled();
  await expect(view.getByRole("button", { name: "Close week 49 with the hours entered by hand" })).toBeEnabled();
  const csv = view.getByRole("button", { name: "Export hours (.csv)" });
  await expect(csv).toBeDisabled();
  await expect(csv).toHaveAccessibleDescription(reason);
  expect((await new AxeBuilder({ page }).include(".progress-workspace").withTags(axeTags).analyze()).violations).toEqual([]);
  await workbookTrigger(page).click();
  await expect(timeSheetAction(page)).toBeDisabled();
  await expect(timeSheetAction(page)).toHaveAccessibleDescription(reason);
});

test("Hours by week with the setting off explains where to turn it on and disables date controls", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await serve(page, { settingEnabled: false, snapshots: [], revisions: [] });
  await openHours(page, await firstActiveProject(request));
  const reason = "Weekly hours import is off. To turn it on, switch to Editing in Scope, then open Project setup and change Weekly hours import.";
  await expect(hoursView(page).getByText(reason, { exact: true })).toBeVisible();
  await expectDisabledWeeks(page, reason);
  await expect(page.getByTestId("progress-weekly-missing")).toHaveCount(0);
  await expect(hoursView(page).getByRole("button", { name: /^Close week/ })).toHaveCount(0);
});

test("Export stays disabled while a new selection loads, so it never saves the previous figures (review fix 3)", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await serve(page, { settingEnabled: false }, url => url.searchParams.get("level") === "3" ? held : Promise.resolve());
  await openHours(page, await firstActiveProject(request));
  const exportButton = hoursView(page).getByRole("button", { name: "Export hours (.csv)" });
  await expect(exportButton).not.toHaveAttribute("aria-disabled");
  await hoursView(page).getByRole("button", { name: "Level 3" }).click();
  await expect(exportButton).toHaveAttribute("aria-disabled", "true");
  await expect(exportButton).toHaveAccessibleDescription("Loading the chosen weeks…");
  await workbookTrigger(page).click();
  await expect(timeSheetAction(page)).toHaveAccessibleDescription("Loading the chosen weeks…");
  await expect(timeSheetAction(page)).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  let downloaded = false;
  page.on("download", () => { downloaded = true; });
  await exportButton.press("Enter");
  release();
  await expect(hoursView(page).getByRole("table").getByRole("rowheader", { name: /PLC code$/ })).toHaveCount(1);
  await expect(exportButton).not.toHaveAttribute("aria-disabled");
  expect(downloaded).toBe(false);
});

test("Import hours from Progress asks which week the Jira file covers and unblocks Hours by week", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const projects: WorkspaceProject[] = await (await request.get("/api/projects")).json();
  const project = projects.find(item => item.code === "DEMO-EDIT-JIRA-WEEKLY")!;
  const snapshot: EditingSnapshot = await (await request.get(`/api/projects/${project.id}/editing`)).json();
  const control = snapshot.items.find(item => item.values.title === "Control logic")!;
  const changeSetId = snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id;
  const headers = { "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Browser workflow author" };
  expect(snapshot.weeklyHoursSetting.enabled).toBe(false);
  const switched = await request.post(`/api/projects/${project.id}/editing`, { headers,
    data: { action: "weeklyHoursSetting.set", requestId: crypto.randomUUID(), changeSetId, baseRevisionId: snapshot.weeklyHoursSetting.revisionId, enabled: true } });
  expect(switched.ok(), await switched.text()).toBe(true);

  // The browser's calendar date decides "last week".
  await page.goto("/");
  const today: string = await page.evaluate(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  });
  const before: WeeklyHoursResponse = await (await request.get(`/api/projects/${project.id}/weekly-hours?today=${today}&level=2`)).json();
  const last = isoWeek(before.lastWeek.weekStart);
  const weekNumber = last.label.replace(/^W0?/, "");
  expect(before).toMatchObject({ settingEnabled: true, missingLastWeek: true, hasImports: false });

  await selectProject(page, project.id);
  await enterEditMode(page);
  await chooseChangeSet(page, changeSetId);
  await primaryTab(page, "Progress").click();
  await expect(page.getByTestId("progress-weekly-missing")).toContainText(`Hours for week ${weekNumber}`);
  await viewButton(page).click();
  await hoursView(page).getByRole("button", { name: `Import hours for week ${weekNumber}` }).press("Enter");

  const dialog = page.getByRole("dialog", { name: "Read logged effort from Jira" });
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), dialog.getByRole("button", { name: "Choose file", exact: true }).press("Enter")]);
  await chooser.setFiles({ name: "jira-export.csv", mimeType: "text/csv",
    buffer: Buffer.from(["Summary,Issue key,Time Spent,Labels", `Logic,SYN-1,${3 * 3600 + 1800},wpid-${control.id}`].join("\r\n")) });
  await dialog.getByRole("button", { name: "Preview Jira file", exact: true }).press("Enter");
  await expect(dialog.getByLabel("This import covers week")).toHaveValue(last.weekStart);
  await expect(dialog.getByTestId("jira-effort-week")).toContainText("This is the first weekly import: it sets the opening balance.");
  expect((await new AxeBuilder({ page }).include(".jira-effort-preview").withTags(axeTags).analyze()).violations).toEqual([]);
  await dialog.getByRole("button", { name: `Confirm import for week ${weekNumber}`, exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);

  const after: WeeklyHoursResponse = await (await request.get(`/api/projects/${project.id}/weekly-hours?today=${today}&level=2`)).json();
  expect(after).toMatchObject({ settingEnabled: true, missingLastWeek: false, blocked: false, latestImportedWeek: last.weekStart, hasImports: true });
  expect(after.columns.at(-1)).toMatchObject({ weekStart: last.weekStart, status: "OPENING" });
  expect(after.rows[0]).toMatchObject({ kind: "TOTAL" });
  expect(weeklyHoursText(after.rows[0]!.periodHours)).toBe("3.50");
});

test("Close a week by hand, correct the hours, then close it again and export the corrected week (#1052)", { tag: "@core" }, async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const projects: WorkspaceProject[] = await (await request.get("/api/projects")).json();
  const project = projects.find(item => item.code === "DEMO-EDIT-HAND-WEEKLY")!;
  const snapshot: EditingSnapshot = await (await request.get(`/api/projects/${project.id}/editing`)).json();
  const control = snapshot.items.find(item => item.values.title === "Control logic")!;
  const changeSetId = snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id;
  const headers = { "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Browser workflow author" };
  const post = async (data: Record<string, unknown>) => {
    const response = await request.post(`/api/projects/${project.id}/editing`, { headers, data: { requestId: crypto.randomUUID(), changeSetId, ...data } });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await post({ action: "weeklyHoursSetting.set", baseRevisionId: snapshot.weeklyHoursSetting.revisionId, enabled: true });
  // Hours typed by hand, as a team without Jira does.
  await post({ action: "scope.revise", scopeItemId: control.id, baseRevisionId: control.revisionId, patch: { actualEffortHours: "6.5" } });

  await page.goto("/");
  const today: string = await page.evaluate(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  });
  const before: WeeklyHoursResponse = await (await request.get(`/api/projects/${project.id}/weekly-hours?today=${today}&level=2`)).json();
  const last = isoWeek(before.lastWeek.weekStart);
  const weekNumber = last.label.replace(/^W0?/, "");
  expect(before).toMatchObject({ missingLastWeek: true, blocked: true, hasImports: false });

  await selectProject(page, project.id);
  await setTheme(page, "light");
  await enterEditMode(page);
  await chooseChangeSet(page, changeSetId);
  await primaryTab(page, "Progress").click();
  // Offered in Plan's missing-week notice and in the Hours by week empty state.
  await expect(page.getByTestId("progress-weekly-missing").getByRole("button", { name: `Close week ${weekNumber} with the hours entered by hand` })).toBeVisible();
  await viewButton(page).click();
  const exportButton = hoursView(page).getByRole("button", { name: "Export hours (.csv)" });
  await expect(exportButton).toHaveAttribute("aria-disabled", "true");
  await hoursView(page).getByRole("button", { name: `Close week ${weekNumber} with the hours entered by hand` }).press("Enter");

  const dialog = page.getByRole("dialog", { name: "Close a week by hand" });
  await expect(dialog.getByLabel("Close week")).toHaveValue(last.weekStart);
  await expect(dialog.getByTestId("close-week-choice")).toContainText("This is the first recorded week: it sets the opening balance");
  expect((await new AxeBuilder({ page }).include('[data-testid="close-week-choice"]').withTags(axeTags).analyze()).violations).toEqual([]);
  await dialog.getByRole("button", { name: `Close week ${weekNumber}`, exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);

  const after: WeeklyHoursResponse = await (await request.get(`/api/projects/${project.id}/weekly-hours?today=${today}&level=2`)).json();
  expect(after).toMatchObject({ missingLastWeek: false, blocked: false, latestImportedWeek: last.weekStart, hasImports: true });
  expect(weeklyHoursText(after.rows[0]!.periodHours)).toBe("6.50");

  // Back on Progress the block is lifted and the CSV exports that week.
  await primaryTab(page, "Progress").click();
  await expect(page.getByTestId("progress-weekly-missing")).toHaveCount(0);
  await viewButton(page).click();
  await expect(hoursView(page).getByRole("combobox", { name: "From week" })).toBeEnabled();
  await expect(hoursView(page).getByRole("button", { name: "Last week", exact: true })).toBeEnabled();
  await expect(exportButton).not.toHaveAttribute("aria-disabled");
  const [download] = await Promise.all([page.waitForEvent("download"), exportButton.click()]);
  const csv = await readFile((await download.path())!, "utf8");
  expect(csv).toContain(last.isoLabel);
  expect(csv).toContain("6.50");

  await primaryTab(page, "Scope").click();
  await page.getByRole("button", { name: "Control logic", exact: true }).click();
  const pane = detailsPane(page);
  await pane.getByRole("button", { name: "Edit item", exact: true }).click();
  await pane.getByLabel("Actual effort (h)", { exact: true }).fill("9.25");
  await pane.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(pane.locator(".pane-editor")).toBeHidden();

  const closeAgainName = `Close week ${weekNumber} again with the hours entered by hand`;
  await enterViewMode(page);
  await primaryTab(page, "Progress").click();
  await viewButton(page).click();
  const foot = hoursView(page).locator(".progress-hours__foot");
  await expect(foot).toContainText("2.75 h recorded since the latest import count in the next imported week.");
  await expect(hoursView(page).getByRole("button", { name: closeAgainName, exact: true })).toHaveCount(0);

  await primaryTab(page, "Scope").click();
  await enterEditMode(page);
  await primaryTab(page, "Progress").click();
  await viewButton(page).click();
  await expect(foot).toContainText("2.75 h recorded since the latest import count in the next imported week.");
  const closeAgain = foot.getByRole("button", { name: closeAgainName, exact: true });
  await expect(closeAgain).toBeVisible();
  await closeAgain.press("Enter");
  await expect(dialog.getByLabel("Close week").getByRole("option")).toHaveCount(1);
  await expect(dialog.getByLabel("Close week")).toHaveValue(last.weekStart);
  await expect(dialog.getByTestId("close-week-choice")).toContainText(`This replaces the earlier import of week ${weekNumber}; the latest import of a week counts.`);
  await expect(dialog.getByTestId("close-week-choice")).toContainText("2.75 h have been entered since the latest recorded week.");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(closeAgain).toBeFocused();

  await closeAgain.press("Enter");
  await dialog.getByRole("button", { name: `Close week ${weekNumber}`, exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(closeAgain).toBeFocused();
  const totalRow = hoursView(page).getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Total, all work", exact: true }) });
  await expect(totalRow.getByRole("cell").last()).toHaveText("9.25");
  await expect(foot).not.toContainText("recorded since the latest import");
  const [correctedDownload] = await Promise.all([page.waitForEvent("download"), exportButton.click()]);
  expect(correctedDownload.suggestedFilename()).toContain(`-hours-${last.isoLabel}-to-${last.isoLabel}.csv`);
  const correctedCsv = await readFile((await correctedDownload.path())!, "utf8");
  expect(correctedCsv.split("\r\n")[1]).toMatch(/,"9\.25","9\.25"$/);
});

const workbookPackages: BillingPackageEntry[] = [
  { id: "ap1", code: "AP-001", name: "Package one", modul: "M1", lifecycleState: "ACTIVE" },
  { id: "ap2", code: "AP-002", name: "Package two", modul: "M1", lifecycleState: "ACTIVE" },
];

const workbookItem = { ...item("1.2.3", null, "Item one", "Software", "FIXED_PRICE"), billingPackageId: "ap1" };
const workbookTrigger = (page: Page) => hoursView(page).getByRole("button", { name: "Copy for workbook" });
const timeSheetAction = (page: Page) => page.getByRole("button", { name: "Copy time-sheet rows", exact: true });
const remainingAction = (page: Page) => page.getByRole("button", { name: "Copy remaining effort", exact: true });
const workbookStatus = (page: Page) => hoursView(page).locator(".progress-workbook__status");

async function serveWorkbook(page: Page, work: WeeklyHoursItemInput = workbookItem, settingEnabled = false) {
  await page.route(/\/api\/projects\/[^/]+\/progress\?/, (route: Route) => {
    const contractType = new URL(route.request().url()).searchParams.get("contract") as WeeklyHoursItemInput["contractType"] | null;
    return route.fulfill({ json: { ...progressReadyFixture, billingPackages: billingPackageFigures({
      packages: workbookPackages, items: [{ id: work.scopeItemId, parentId: null, billingPackageId: work.billingPackageId ?? null }],
      workPackages: [{
        id: work.scopeItemId, code: work.code, title: work.title, contractType: "FIXED_PRICE",
        plannedHours: "20", spentHours: "8", completionPercent: null,
      }],
      ...(contractType ? { contractType } : {}),
    }) } });
  });
  await page.route(/\/api\/projects\/[^/]+\/weekly-hours\?/, (route: Route) => route.fulfill({ json: figures(new URL(route.request().url()), {
    settingEnabled, items: [work], revisions: [revision(work.scopeItemId, 2, "1.5"), revision(work.scopeItemId, 4, "8")],
  }, workbookPackages) }));
}

async function initWorkbookView(page: Page, projectId: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openHours(page, projectId);
  await setTheme(page, "light");
}

async function captureWorkbook(page: Page, name: string) {
  const dir = process.env.WORKBOOK_EVIDENCE_DIR;
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled" });
}

test("copies time-sheet rows and current remaining effort, with confirmation and focus return", { tag: "@core" }, async ({ page, request, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.clock.install();
  await serveWorkbook(page);
  await initWorkbookView(page, await firstActiveProject(request));
  await workbookTrigger(page).click();
  await expect(timeSheetAction(page)).toHaveAccessibleDescription(/2 rows · weeks 46–49 · All work · columns A–L.*Opening balance not copied/);
  await expect(remainingAction(page)).toHaveAccessibleDescription(/2 billing packages · All work.*Current remaining effort.*independent of the chosen weeks/);
  await captureWorkbook(page, "workbook-menu");
  await timeSheetAction(page).click();
  await expect(workbookStatus(page)).toContainText("Copied 2 time-sheet rows for weeks 46–49. Paste into column A of the first empty row.");
  await expect(workbookTrigger(page)).toBeFocused();
  await captureWorkbook(page, "workbook-confirmation");
  expect((await page.evaluate(() => navigator.clipboard.readText())).split(/\r?\n/).map(row => row.split("\t"))).toEqual([
    ["Nov-26", "", "", "23.11.2026", "M1", "AP-001", "", "Software", "Item one", "", "", "6.5"],
    ["Nov-26", "", "", "23.11.2026", "M1", "AP-002", "", "n/a", "n/a", "", "", "0"],
  ]);
  await hoursView(page).getByRole("button", { name: "Last week", exact: true }).click();
  await expect(workbookStatus(page)).toBeEmpty();
  await workbookTrigger(page).click();
  await expect(timeSheetAction(page)).toHaveAccessibleDescription("No hours to copy for this selection");
  await remainingAction(page).click();
  await expect(workbookStatus(page)).toContainText("Copied remaining effort for 2 billing packages.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^AP-001\t12\r?\nAP-002\t0$/);

  await page.getByRole("group", { name: "Show", exact: true }).getByRole("button", { name: /Effort based/ }).click();
  await workbookTrigger(page).click();
  await expect(remainingAction(page)).toHaveAccessibleDescription(/2 billing packages · Effort based/);
  await remainingAction(page).click();
  await expect(workbookStatus(page)).toContainText("Copied remaining effort for 2 billing packages.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^AP-001\t0\r?\nAP-002\t0$/);
  await page.clock.fastForward(8000);
  await expect(workbookStatus(page)).toBeEmpty();
});

test("clipboard denial shows selected text in a modal with focus return", { tag: "@core" }, async ({ page, request }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      value: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
    });
  });
  await serveWorkbook(page);
  await initWorkbookView(page, await firstActiveProject(request));
  await workbookTrigger(page).click();
  await timeSheetAction(page).click();
  const modal = page.getByRole("dialog", { name: "Copy time-sheet rows" });
  await expect(modal.getByText("Your browser did not allow automatic copying.", { exact: false })).toBeVisible();
  const textarea = modal.getByRole("textbox", { name: "Text for the customer workbook" });
  await expect(textarea).toBeFocused();
  await expect(textarea).toHaveAttribute("readonly", "");
  expect(await textarea.evaluate((element: HTMLTextAreaElement) => element.value.slice(element.selectionStart, element.selectionEnd)))
    .toContain("Nov-26\t\t\t23.11.2026\tM1\tAP-001");
  await expect(workbookStatus(page)).toBeEmpty();
  await captureWorkbook(page, "workbook-clipboard-fallback");
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(workbookTrigger(page)).toBeFocused();

  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await workbookTrigger(page).click();
  await remainingAction(page).click();
  const remainingModal = page.getByRole("dialog", { name: "Copy remaining effort" });
  await expect(remainingModal.getByRole("textbox")).toHaveValue(/^AP-001\t12\nAP-002\t0$/);
  await remainingModal.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(workbookTrigger(page)).toBeFocused();
});

test("unassigned work blocks both copies and can be opened in Scope", { tag: "@core" }, async ({ page, request }) => {
  const projectId = await firstActiveProject(request);
  const snapshot: EditingSnapshot = await (await request.get(`/api/projects/${projectId}/editing`)).json();
  const scopeItem = snapshot.items.find(entry => entry.values.nodeType === "WORK_PACKAGE")!;
  await serveWorkbook(page, { ...workbookItem, scopeItemId: scopeItem.id, billingPackageId: null });
  await initWorkbookView(page, projectId);
  await workbookTrigger(page).click();
  await expect(remainingAction(page)).toHaveAccessibleDescription(/1 work package has no billing package.*independent of the chosen weeks/);
  await remainingAction(page).press("Enter");
  const modal = page.getByRole("dialog", { name: "Assign billing packages first" });
  await expect(modal.getByRole("listitem")).toContainText("1.2.3 Item one · 12 h");
  await modal.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(workbookTrigger(page)).toBeFocused();

  await workbookTrigger(page).click();
  await expect(timeSheetAction(page)).toHaveAttribute("aria-disabled", "true");
  await expect(timeSheetAction(page)).toHaveAccessibleDescription(/1 work package has no billing package/);
  await timeSheetAction(page).press("Enter");
  await expect(modal.getByRole("listitem")).toContainText("1.2.3 Item one · 6.5 h");
  await expect(modal.getByText("Set Billing package on the item or on a group above it (Edit mode).")).toBeVisible();
  await captureWorkbook(page, "workbook-unassigned");
  await modal.getByRole("button", { name: "Open 1.2.3 Item one in Scope" }).click();
  await expect(primaryTab(page, "Scope")).toHaveAttribute("aria-pressed", "true");
  await expect(detailsPane(page)).toContainText(scopeItem.values.title);
});

test("an unrecorded last week blocks time-sheet copy and leaves current remaining effort available", { tag: "@core" }, async ({ page, request }) => {
  await serveWorkbook(page, workbookItem, true);
  await initWorkbookView(page, await firstActiveProject(request));
  await workbookTrigger(page).click();
  await expect(timeSheetAction(page)).toHaveAttribute("aria-disabled", "true");
  await expect(timeSheetAction(page)).toHaveAccessibleDescription("Blocked until week 49 is imported");
  await timeSheetAction(page).press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(remainingAction(page)).not.toHaveAttribute("aria-disabled");
});
