import AxeBuilder from "@axe-core/playwright";
import type { Page, Route } from "./base-test";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import type { ProgressInput, ProgressResponse } from "@/contracts/progress";
import { progressNoBaselineFixture, progressNothingRecordedFixture, progressReadyFixture } from "@/contracts/progress.fixture";
import { progressFigures } from "@/domain/progress/figures";
import { hoursText } from "@/features/progress/progress-presentation";
import { enterEditMode, setTheme } from "./app-bar";
import { expect, test } from "./attributed-test";
import { primaryTab } from "./browser-helpers";
import { selectProject } from "./project-switcher";
import { textBelowIn } from "./text-size";

// #792 Progress tab, redesigned by #1020 (D-218 / ADR-115). This spec serves the typed contract fixture
// (src/contracts/progress.fixture.ts) through page.route, so it checks the screen against the ProgressResponse contract
// with fixed figures; progress-route.spec.ts covers the real route on seeded data. The tab computes no figure.
type Ready = Extract<ProgressResponse, { status: "READY" }>;
let projectId: string;

test.beforeAll(async ({ request }) => {
  const projects: WorkspaceProject[] = await (await request.get("/api/projects")).json();
  projectId = projects.find(project => project.status === "ACTIVE" && !project.hidden)!.id;
});

/** The older baseline plans less Build effort: switching changes planned figures. */
function olderBaseline(): Ready {
  const ready = structuredClone(progressReadyFixture) as Ready;
  ready.baseline = ready.baselines[1]!;
  ready.figures.totals.plannedHours = "1300";
  ready.figures.phases[1]!.plannedHours = "528";
  ready.figures.withoutPlanned = [];
  return ready;
}
/** The Fixed price share of the fixture. */
function fixedPrice(): Ready {
  const ready = structuredClone(progressReadyFixture) as Ready;
  Object.assign(ready.figures, { contractType: "FIXED_PRICE" });
  Object.assign(ready.figures.totals, { plannedHours: "1000", spentHours: "500", completedHours: "450", completePercent: "45",
    overForCompletedHours: "50", spentNotRecorded: 0, completionNotRecorded: 0 });
  return ready;
}
function withStatusDate(statusDate: string): Ready {
  const ready = structuredClone(progressReadyFixture) as Ready;
  ready.figures.statusDate = statusDate;
  return ready;
}

async function serve(page: Page, pick: (url: URL) => ProgressResponse) {
  const requests: URL[] = [];
  await page.route(/\/api\/projects\/[^/]+\/progress\?/, async (route: Route) => {
    const url = new URL(route.request().url()); requests.push(url);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(pick(url)) });
  });
  return requests;
}

async function openProgress(page: Page) {
  await page.goto("/");
  await selectProject(page, projectId);
  await primaryTab(page, "Progress").click();
  await expect(primaryTab(page, "Progress")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: "Progress", exact: true, level: 1 })).toHaveClass(/sr-only/);
}

const plan = (page: Page) => page.getByRole("table", { name: "Plan by phase and scope item" });
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A Gantt row by its title (the code and the expand button are separate). */
const ganttRow = (page: Page, title: string) => plan(page).getByRole("row").filter({ has: page.locator(".progress-gantt__title", { hasText: new RegExp(`^${escape(title)}$`) }) });

for (const { viewport, theme } of [{ width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1280, height: 720 }].flatMap(viewport =>
  (["light", "dark"] as const).map(theme => ({ viewport, theme })))) {
  test(`tiles, Gantt, filter, lists and accessibility at ${viewport.width} × ${viewport.height}, ${theme}`, viewport.width === 1280 && theme === "light" ? { tag: "@smoke" } : {}, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize(viewport);
    const requests = await serve(page, url => url.searchParams.get("contract") === "FIXED_PRICE" ? fixedPrice()
      : url.searchParams.get("baselineId") === progressReadyFixture.baselines[1]!.id ? olderBaseline() : progressReadyFixture);
    await openProgress(page);
    await setTheme(page, theme);
    expect(requests[0]!.searchParams.get("today")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(requests[0]!.searchParams.has("baselineId")).toBe(false);
    expect(requests[0]!.searchParams.has("contract")).toBe(false);

    // Toolbar: the status date, end of last week.
    await expect(page.getByTestId("progress-status-date")).toHaveText("Status date20 Nov 2026· end of last week");

    // Four tiles with the new labels; the retired words appear nowhere in the view.
    const summary = page.locator('dl[aria-label="Progress summary"]');
    await expect(summary.locator("dt")).toHaveText(["Complete", "Hours spent", "Forecast at finish", "Timeline"]);
    // Commissioning has planned hours but no dates: the tile compares the shares of the dated planned hours.
    await expect(summary).toContainText("43% dated work: 48% done, 50% planned by 20 Nov · partly calc. from hours spent");
    await expect(summary.getByText("Calculated from hours spent ÷ planned hours for 1 work package; entered for 7")).toBeAttached();
    await expect(summary).toContainText("Behind plan in dated work");
    await expect(summary).toContainText(`818 h of ${hoursText("1552")} h planned`);
    await expect(summary).toContainText("147 h over for the completed work");
    await expect(summary).toContainText(`${hoursText("1892")} h`);
    await expect(summary).toContainText("+340 h vs. plan (+22%)");
    await expect(summary).toContainText("56% elapsed");
    await expect(summary).toContainText("Day 89 of 158 · finish 5 Feb 2027");
    for (const retired of ["Work done", "Effort used", "Time used", "Each phase", "Back to Progress"]) {
      await expect(page.locator(".progress-workspace")).not.toContainText(retired);
    }
    await expect(page.getByRole("note").filter({ hasText: "Figures are incomplete" }))
      .toHaveText("Figures are incomplete: completion missing for 2 work packages, hours missing for 3. Only work that should have started is counted. Rows with a gap say “partial”.");

    // Gantt: phases only by name, every status in icon and words, rows open per phase and per level.
    const rows = plan(page).getByRole("rowheader");
    await expect(rows).toHaveText(["Design", "Build and software", "Verification", "Commissioning", "Warranty support"]);
    await expect(ganttRow(page, "Design")).toContainText("Finished");
    await expect(ganttRow(page, "Build and software")).toContainText("On track· partial");
    await expect(ganttRow(page, "Verification")).toContainText("Not started");
    await expect(ganttRow(page, "Commissioning")).toContainText("Not scheduled");
    await expect(ganttRow(page, "Warranty support")).toContainText("No planned hours");
    await expect(ganttRow(page, "Design").locator(".progress-status svg")).toHaveCount(1);
    await expect(page.getByTestId("progress-status-marker")).toHaveText("Status 20 Nov");

    const twisty = page.getByRole("button", { name: "Expand Build and software", exact: true });
    await twisty.focus();
    await twisty.press("Enter");
    await expect(page.getByRole("button", { name: "Collapse Build and software", exact: true })).toBeFocused();
    await expect(rows).toHaveText(["Design", "Build and software", "1 Machine", "Verification", "Commissioning", "Warranty support"]);
    await page.keyboard.press("ArrowLeft");
    await expect(rows).toHaveCount(5);
    await page.getByRole("group", { name: "Expand to" }).getByRole("button", { name: "Level 3" }).click();
    await expect(ganttRow(page, "Conveyors")).toContainText("No completion yet");
    // Design and Build both plan "Machine"; the Build row is the one with 780 h planned.
    await expect(ganttRow(page, "Machine")).toHaveCount(2);
    await expect(ganttRow(page, "Machine").filter({ hasText: "780" })).toContainText("Behind· partial");
    // Level 2 rows add up to their level 1 parent in the served figures (420 + 360 = 780).
    await expect(ganttRow(page, "Mechanical")).toContainText("420");
    await expect(ganttRow(page, "Software")).toContainText("360");
    // D-221 / ADR-117: calculated completion is marked in words; level 2 and 3 rows carry no Behind / On track verdict.
    await expect(ganttRow(page, "Control software")).toContainText("33% calc.");
    await expect(ganttRow(page, "Control software").getByText("Calculated from hours spent ÷ planned hours for 1 work package; entered for 1")).toBeAttached();
    await expect(ganttRow(page, "Control software")).toContainText("No verdict at this level");
    await expect(ganttRow(page, "Control software")).not.toContainText("Behind");
    await expect(ganttRow(page, "Mechanical")).not.toContainText("On track");
    await page.getByRole("group", { name: "Expand to" }).getByRole("button", { name: "Phases" }).click();
    await expect(rows).toHaveCount(5);

    // Lists at the bottom are collapsed; the unplanned list names each reason.
    const without = page.getByTestId("progress-without-planned");
    await expect(without.locator("summary")).toHaveText("3 work packages without planned hours in this baseline (15.5 h spent, not in the figures above)");
    await without.locator("summary").click();
    await expect(without.getByRole("row", { name: /Safety PLC changes/ })).toContainText("Added after this baseline");
    await expect(without.getByRole("row", { name: /Customer interface clarification/ })).toContainText("No estimate in this baseline");
    await expect(without.getByRole("row", { name: /Spare parts list/ })).toContainText("No hours allocated to phases in this baseline");
    await page.getByText("How these figures are calculated", { exact: true }).click();
    await expect(page.locator(".progress-footer")).toContainText("reported one week behind");

    // The contract filter changes the figures together; "Not set" shows only when such packages exist.
    const filter = page.getByRole("group", { name: "Show" });
    await expect(filter.getByRole("button")).toHaveText(["All work 14", "Effort based 5", "Fixed price 9"]);
    await filter.getByRole("button", { name: /^Fixed price/ }).click();
    await expect(filter.getByRole("button", { name: /^Fixed price/ })).toHaveAttribute("aria-pressed", "true");
    await expect(summary).toContainText(`500 h of ${hoursText("1000")} h planned`);
    expect(requests.at(-1)!.searchParams.get("contract")).toBe("FIXED_PRICE");
    await expect(page.getByRole("note").filter({ hasText: "Figures are incomplete" })).toHaveCount(0);
    await filter.getByRole("button", { name: /^All work/ }).click();
    await expect(summary).toContainText(`818 h of ${hoursText("1552")} h planned`);

    // Keyboard reaches the baseline choice with a visible focus ring; switching changes planned figures.
    const baseline = page.getByLabel("Baseline", { exact: true });
    await baseline.focus();
    expect(await baseline.evaluate(element => getComputedStyle(element).outlineStyle)).not.toBe("none");
    await baseline.selectOption(progressReadyFixture.baselines[1]!.id);
    await expect(summary).toContainText(`of ${hoursText("1300")} h planned`);
    await expect(ganttRow(page, "Build and software")).toContainText("528");
    await expect(page.getByTestId("progress-without-planned")).toHaveCount(0);
    expect(requests.at(-1)!.searchParams.get("baselineId")).toBe(progressReadyFixture.baselines[1]!.id);

    expect((await new AxeBuilder({ page }).include(".progress-workspace").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);

    // Trend: the same lines, relabelled, with the status date.
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Trend" }).click();
    await expect(page.getByRole("img", { name: /Planned 1.?400 hours at finish\. Status date 20 Nov 2026\./ })).toBeVisible();
    await expect(page.locator(".progress-chart")).toContainText("Status 20 Nov");
    await expect(page.locator(".progress-chart")).toContainText("● Spent 818 h");
    await expect(page.locator(".progress-chart")).toContainText("■ Completed 671 h");
    await page.getByText("Show as table", { exact: true }).click();
    await expect(page.getByRole("table").filter({ has: page.getByRole("columnheader", { name: "Completed h" }) })).toContainText("2026-11-25");
    expect((await new AxeBuilder({ page }).include(".progress-workspace").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);

    // Switching tabs keeps the chosen baseline.
    await primaryTab(page, "Plan").click();
    await primaryTab(page, "Progress").click();
    await expect(page.getByLabel("Baseline", { exact: true })).toHaveValue(progressReadyFixture.baselines[1]!.id);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
    expect(errors).toEqual([]);
  });
}

test("the Gantt stays responsive with 1 015 work packages and keeps its rows virtualised", async ({ page }) => {
  const phases = Array.from({ length: 8 }, (_, index) => ({ phaseId: `phase-${index}`, name: `Phase ${index + 1}`, code: `P${index + 1}`, sortOrder: index,
    startDate: `2026-${String(index + 1).padStart(2, "0")}-01`, finishDate: `2027-${String(index + 1).padStart(2, "0")}-28` }));
  const baselineItems: NonNullable<ProgressInput["baselineItems"]> = [];
  const planned: ProgressInput["planned"] = [];
  const current: ProgressInput["current"] = [];
  let packages = 0;
  for (let one = 0; one < 5; one++) {
    baselineItems.push({ scopeItemId: `g${one}`, parentId: null, sortOrder: one, title: `Area ${one + 1}`, code: `${one + 1}` });
    for (let two = 0; two < 7; two++) {
      baselineItems.push({ scopeItemId: `g${one}.${two}`, parentId: `g${one}`, sortOrder: two, title: `Section ${one + 1}.${two + 1}`, code: `${one + 1}.${two + 1}` });
      for (let three = 0; three < 29; three++) {
        const scopeItemId = `w${one}.${two}.${three}`;
        packages++;
        baselineItems.push({ scopeItemId, parentId: `g${one}.${two}`, sortOrder: three, title: `Package ${packages}`, code: `${one + 1}.${two + 1}.${three + 1}` });
        planned.push({ scopeItemId, expectedEffortHours: "20", allocations: [{ phaseId: `phase-${packages % 8}`, hours: "12" }, { phaseId: `phase-${(packages + 3) % 8}`, hours: "8" }] });
        current.push({ scopeItemId, code: null, title: `Package ${packages}`, lifecycleState: "ACTIVE", stateAtBaseline: "WORK_PACKAGE",
          contractType: packages % 3 ? "FIXED_PRICE" : "EFFORT_BASED", actualEffortHours: String(packages % 17), completionPercent: packages % 11 ? String(packages % 100) : null });
      }
    }
  }
  expect(packages).toBe(1015);
  const ready = structuredClone(progressReadyFixture) as Ready;
  ready.figures = progressFigures({ today: "2026-12-08", phases, baselineItems, planned, current, histories: [] });
  await serve(page, () => ready);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openProgress(page);
  await expect(plan(page).getByRole("rowheader")).toHaveCount(8);
  const started = Date.now();
  await page.getByRole("group", { name: "Expand to" }).getByRole("button", { name: "Level 3" }).click();
  await expect(plan(page)).toHaveAttribute("aria-rowcount", String(1 + ready.figures.phases.reduce((sum, phase) => sum + 1 + phase.rows.length, 0)));
  expect(Date.now() - started).toBeLessThan(1500);
  // Only the visible window is in the document.
  expect(await plan(page).getByRole("row").count()).toBeLessThan(120);
  const frame = page.getByRole("region", { name: "Plan, scroll to see all rows and dates" });
  await frame.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(ganttRow(page, "Package 1015").first()).toBeVisible();
});

test("a slow baseline switch keeps the selector focused and says what is loading (#792 review)", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/api\/projects\/[^/]+\/progress\?/, async (route: Route) => {
    const older = new URL(route.request().url()).searchParams.get("baselineId") === progressReadyFixture.baselines[1]!.id;
    if (older) await held;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(older ? olderBaseline() : progressReadyFixture) });
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await openProgress(page);
  const baseline = page.getByLabel("Baseline", { exact: true });
  await baseline.focus();
  await baseline.selectOption(progressReadyFixture.baselines[1]!.id);
  await expect(baseline).toHaveValue(progressReadyFixture.baselines[1]!.id);
  await expect(page.getByRole("status").filter({ hasText: /^Loading / })).toBeVisible();
  await expect(baseline).toBeFocused();
  release();
  await expect(page.locator('dl[aria-label="Progress summary"]')).toContainText(`of ${hoursText("1300")} h planned`);
  await expect(page.getByRole("status").filter({ hasText: /^Loading / })).toHaveCount(0);
  await expect(baseline).toBeFocused();
});

test("Progress switches both timeline axes and shares the saved choice with Plan (#933)", async ({ page }) => {
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const other = projects.find(project => project.id !== projectId && project.code === "DEMO-PLAN")
    ?? projects.find(project => project.id !== projectId && project.status === "ACTIVE" && !project.hidden)!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page, () => progressReadyFixture);
  await openProgress(page);

  const resolution = page.getByRole("combobox", { name: "Timeline" });
  const ganttTicks = page.locator(".progress-gantt__tick-label");
  await expect(resolution).toHaveValue("months");
  await expect(ganttTicks.first()).toHaveText("Sep 2026");
  await resolution.selectOption("weeks");
  await expect(ganttTicks.first()).toHaveText("2026-KW36");
  await resolution.selectOption("years");
  await expect(ganttTicks).toHaveText(["2026", "2027"]);
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Trend" }).click();
  await expect(page.locator('.progress-chart text[data-axis="time"]')).toHaveText(["2026", "2027"]);

  await primaryTab(page, "Plan").click();
  await expect(page.getByRole("combobox", { name: "Timeline" })).toHaveValue("years");
  await selectProject(page, other.id);
  await primaryTab(page, "Progress").click();
  await expect(resolution).toHaveValue("months");
  await selectProject(page, projectId);
  await primaryTab(page, "Progress").click();
  await expect(resolution).toHaveValue("years");
});

test("trend labels render at 12 px or more at compact widths (#764 review)", async ({ page }) => {
  for (const viewport of [{ width: 960, height: 700 }, { width: 640, height: 360 }]) {
    await page.setViewportSize(viewport);
    await serve(page, () => progressReadyFixture);
    await openProgress(page);
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Trend" }).click();
    await expect(page.locator(".progress-chart text").first()).toBeVisible();
    // Rendered size = computed font size × the SVG's screen scale.
    expect(await textBelowIn(page, ".progress-chart", 12), `${viewport.width}px chart labels`).toEqual([]);
    expect(await textBelowIn(page, ".progress-gantt, .progress-tiles", 12), `${viewport.width}px Gantt and tiles`).toEqual([]);
  }
});

test("the status-date marker pins to the nearer edge with its date when it lies outside the plan", async ({ page }) => {
  let statusDate = "2027-05-07";
  await serve(page, () => withStatusDate(statusDate));
  await page.setViewportSize({ width: 1280, height: 720 });
  await openProgress(page);
  await page.getByRole("combobox", { name: "Timeline" }).selectOption("months");
  await expect(page.getByTestId("progress-status-marker")).toHaveText("Status 7 May 2027 →");
  await expect(page.getByTestId("progress-status-marker")).toHaveClass(/is-after/);
  statusDate = "2026-07-31";
  await page.getByRole("button", { name: "Refresh progress", exact: true }).click();
  await expect(page.getByTestId("progress-status-marker")).toHaveText("← Status 31 Jul 2026");
  await expect(page.getByTestId("progress-status-marker")).toHaveClass(/is-before/);
  // The trend widens to keep a status date before its first point visible (#1022 review).
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Trend" }).click();
  await expect(page.locator(".progress-chart__status-label")).toHaveText("Status 31 Jul");
});

test("period lines sit under the bars; only the status-date line crosses them (Fable fix 3)", async ({ page }) => {
  await serve(page, () => progressReadyFixture);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openProgress(page);
  await page.getByRole("combobox", { name: "Timeline" }).selectOption("months");
  // Build and software runs 16 Oct → 15 Jan, so the 1 Nov period line crosses its bar.
  const hits = await ganttRow(page, "Build and software").evaluate(row => {
    const bar = row.querySelector(".progress-gantt__bar")!.getBoundingClientRect();
    const ticks = [...document.querySelectorAll(".progress-gantt__grid:not(.progress-gantt__grid--status) .progress-gantt__tick")]
      .map(tick => tick.getBoundingClientRect().left).filter(left => left > bar.left + 2 && left < bar.right - 2);
    const status = document.querySelector(".progress-gantt__status-line")!.getBoundingClientRect().left;
    // The layers ignore the pointer; let them take hit tests so elementFromPoint reports the paint order.
    document.querySelectorAll<HTMLElement>(".progress-gantt__grid").forEach(layer => { layer.style.pointerEvents = "auto"; });
    const top = (x: number) => document.elementFromPoint(x + 0.5, bar.top + bar.height / 2)!.className;
    return { tick: ticks.length ? top(ticks[0]!) : null, status: top(status + 0.5) };
  });
  expect(hits.tick).not.toBeNull();
  expect(hits.tick).not.toContain("progress-gantt__tick");
  expect(hits.status).toContain("progress-gantt__status-line");
});

test("no baseline names the next step; nothing recorded still shows the plan with a hint; works in Edit mode", async ({ page }) => {
  let response: ProgressResponse = progressNoBaselineFixture;
  await serve(page, () => response);
  await page.setViewportSize({ width: 1280, height: 720 });
  await openProgress(page);
  await expect(page.getByRole("heading", { name: "No baseline yet", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Go to Baselines", exact: true }).click();
  await expect(primaryTab(page, "Baselines")).toHaveAttribute("aria-pressed", "true");

  // Edit mode is requested on Scope; Progress stays read-only and still renders.
  response = progressNothingRecordedFixture;
  await primaryTab(page, "Scope").click();
  await enterEditMode(page);
  await primaryTab(page, "Progress").click();
  const hint = page.getByRole("note").filter({ hasText: "Nothing recorded yet." });
  await expect(hint).toContainText("Switch to Editing in Scope and enter Actual effort and Completion");
  // One notice only: the missing-entries notice gives way to the hint.
  await expect(page.getByRole("note").filter({ hasText: "Figures are incomplete" })).toHaveCount(0);
  const summary = page.locator('dl[aria-label="Progress summary"]');
  await expect(summary).toContainText("No completion recorded yet");
  await expect(summary).toContainText("No hours recorded yet");
  await expect(summary).toContainText("Appears once work is completed");
  await expect(ganttRow(page, "Build and software")).toContainText("No completion yet");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Trend" }).click();
  await expect(page.locator(".progress-chart")).toContainText("No hours recorded yet");
});

test("the unplanned list shows only recorded packages retired before the baseline", async ({ page }) => {
  let completionPercent: string | null = null;
  await serve(page, () => {
    const fixture = progressNothingRecordedFixture as Ready;
    const retiree = { code: null, stateAtBaseline: "RETIRED", lifecycleState: "RETIRED",
      actualEffortHours: null, completionPercent: null } as const;
    const { withoutPlanned, nothingRecorded } = progressFigures({
      today: fixture.figures.today, phases: [], planned: [], histories: [],
      current: [
        { ...retiree, scopeItemId: "old", title: "Earlier retired package" },
        { ...retiree, scopeItemId: "recorded", title: "Retired package with completion", completionPercent },
      ],
    });
    return { ...fixture, figures: { ...fixture.figures, withoutPlanned, nothingRecorded } };
  });
  await openProgress(page);
  const hint = page.getByRole("note").filter({ hasText: "Nothing recorded yet." });
  await expect(hint).toBeVisible();
  await expect(page.getByTestId("progress-without-planned")).toHaveCount(0);

  completionPercent = "0";
  await page.getByRole("button", { name: "Refresh progress" }).click();
  const list = page.getByTestId("progress-without-planned");
  await expect(list.locator("summary")).toHaveText("1 work package without planned hours in this baseline (0 h spent, not in the figures above)");
  await list.locator("summary").click();
  await expect(list.getByRole("row", { name: /Retired package with completion/ })).toContainText("Retired before this baseline");
  await expect(list.getByRole("row", { name: /Earlier retired package/ })).toHaveCount(0);
  await expect(hint).toHaveCount(0);
});
