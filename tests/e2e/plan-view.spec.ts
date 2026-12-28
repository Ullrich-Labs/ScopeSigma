import { editingBar, enterEditMode, expectMode, modeButton, modeDisabledReason, modeMenu, setTheme } from "./app-bar";
import { changeSetChooser, phaseList, pickChangeSet } from "./change-set";
import { expect, test } from "./attributed-test";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import type { ProjectPlan } from "@/contracts/project-plan";
import { selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { detailsToggle, primaryTab } from "./browser-helpers";

// The complete Plan assertions run for every width and theme combination (desktop and compact laptop, light and dark).
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) for (const theme of ["light", "dark"] as const) {
  test(`recorded phase plan at ${viewport.width} × ${viewport.height}, ${theme}`, viewport.width === 1280 && theme === "light" ? { tag: "@smoke" } : {}, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.clock.setFixedTime(new Date("2026-10-10T12:00:00Z"));
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
    const project = projects.find(value => value.code === "DEMO-PLAN")!;
    const before = await (await page.request.get(`/api/projects/${project.id}/plan`)).json();
    await page.goto("/");
    await selectProject(page, project.id);
    await setTheme(page, theme);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await enterEditMode(page);
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    // Shared frame (D-137 / ADR-075 §2): sr-only h1, no title row, timeline toolbar, no Export or Details.
    await expect(page.getByRole("heading", { name: "Plan", exact: true, level: 1 })).toHaveClass(/sr-only/);
    await expect(page.locator(".workspace-title")).toHaveCount(0);
    const toolbar = page.locator(".plan-card [data-region=toolbar]");
    await expect(toolbar.getByRole("button")).toHaveCount(1);
    await expect(toolbar.getByRole("button", { name: "Refresh plan", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Export/ })).toHaveCount(0);
    await expect(detailsToggle(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Plan", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expectMode(page, "Editing paused");
    await expect(modeMenu(page)).toBeDisabled();
    await expect(modeDisabledReason(page)).toHaveText("Plan is read-only");
    await expect(modeDisabledReason(page)).toBeVisible();
    await expect(page.getByRole("group", { name: "Editing tools" })).toHaveCount(0);
    const summary = page.getByLabel("Project plan summary");
    await expect(summary).toContainText("1 Oct 2026");
    await expect(summary).toContainText("13 Nov 2026");
    await expect(summary).toContainText("44 calendar days, ~6.3 weeks");
    await expect(summary).toContainText("2 of 4");
    await expect(summary.locator("dt")).toHaveText(["Start", "Finish", "Length", "Scheduled"]);
    // The summary bar sits above the timeline card (content order: messages, summary, card).
    const [summaryBox, cardBox] = await Promise.all([summary.boundingBox(), page.locator(".plan-card").boundingBox()]);
    expect(summaryBox!.y + summaryBox!.height).toBeLessThanOrEqual(cardBox!.y);
    // D-137 / ADR-075 status bar on Plan, with the Edit session paused.
    const status = page.getByRole("contentinfo", { name: "Status bar" });
    await expect(status).toContainText(/^4 phases · 2 not scheduled/);
    await expect(status.getByTestId("status-mode")).toHaveText("Editing paused");
    await expect(status.getByTestId("status-snapshot")).toHaveCount(0);
    await expect(page.locator(".message-stack")).toContainText("Editing is paused on this read-only tab.");
    await expect(page.locator(".message-stack").getByRole("note")).toHaveText(["Shows saved phase dates only. Dependencies and automatic scheduling are not calculated."]);
    await expect(page.getByTestId("plan-bar")).toHaveCount(2);
    await expect(page.getByTestId("plan-bar").first()).toBeVisible();
    await expect(page.getByTestId("plan-bar").first()).toContainText("1 Oct 2026 → 13 Nov 2026");
    await expect(page.getByText("Today", { exact: true })).toBeVisible();
    await expect(page.locator(".plan-tick").filter({ hasText: /^2026-KW40$/ })).toBeVisible();
    await expect(page.locator(".plan-bar-parent")).toHaveCount(1);
    await expect(page.locator(".plan-phase-label")).toHaveText(["P1 · Recorded deliveryParent phase", "P1.1 · Recorded implementation", "P2 · Awaiting finish", "P3 · Dates not recorded"]);
    const missing = page.getByRole("region", { name: "Not scheduled (2)", exact: true });
    await expect(missing).toContainText("Awaiting finish — Missing end date");
    await expect(missing).toContainText("Dates not recorded — Missing start date and end date");
    const timeline = page.getByRole("region", { name: "Phase timeline, scroll horizontally to see all weeks" });
    await timeline.focus(); await page.keyboard.press("ArrowRight");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.getByText("Recorded phase dates and durations", { exact: true }).click();
    const table = page.getByRole("table", { name: "Recorded phase plan · calendar days are inclusive" });
    const parent = table.getByRole("row").filter({ hasText: "Recorded delivery" });
    await expect(parent).toContainText("2026-10-01"); await expect(parent).toContainText("2026-11-13");
    await expect(parent).toContainText("44"); await expect(parent.getByRole("cell").nth(3)).toHaveText("32 working days");
    await expect(parent).toContainText("Recorded synthetic calendar");
    // The view scrolls inside the workspace: the page itself never scrolls and the status bar stays in view.
    await table.scrollIntoViewIfNeeded();
    await expect(table).toBeInViewport();
    await expect(status).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
    await expect(table.getByRole("row").filter({ hasText: "Dates not recorded" }).getByRole("cell").nth(3)).toHaveText("—");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await expect(modeButton(page, "Editing")).toBeEnabled();
    await expect(editingBar(page)).toBeVisible();
    const after = await (await page.request.get(`/api/projects/${project.id}/plan`)).json();
    expect(after).toEqual(before); expect(errors).toEqual([]);
  });
}

test("Plan renders no details pane and handles empty, undated and failed reads", async ({ page }) => {
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const project = projects.find(value => value.code === "DEMO-LINE")!;
  await page.goto("/"); await selectProject(page, project.id);
  await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
  await expect(detailsPane(page)).toBeVisible();
  // The docked pane is non-modal: the tab is clicked for real. Plan renders no pane and no Details toggle
  // (ADR-075 §3.5), and leaves the pane's open state unchanged for the return to Scope.
  await primaryTab(page, "Plan").click();
  await expect(detailsPane(page)).toHaveCount(0);
  await expect(detailsToggle(page)).toHaveCount(0);
  await expect(page.getByTestId("plan-bar").first()).toBeVisible();
  await page.route(`**/api/projects/${project.id}/plan`, route => route.fulfill({ status: 503, json: { error: { message: "Plan temporarily unavailable" } } }));
  await page.getByRole("button", { name: "Refresh plan", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Plan could not be loaded" })).toContainText("Plan temporarily unavailable");
  await page.route(`**/api/projects/${project.id}/plan`, route => route.fulfill({ json: { project, sequence: project.changeSequence, phases: [] } }));
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No phases yet", exact: true })).toBeVisible();
  await page.route(`**/api/projects/${project.id}/plan`, route => route.fulfill({ json: { project, sequence: project.changeSequence,
    phases: [{ id: "undated", revisionId: "undated-r1", revisionNumber: 1, parentPhaseId: null, code: "P1", name: "Undated phase",
      sortOrder: 0, startDate: null, finishDate: null, workingDurationMinutes: "480", calendarName: null }] } }));
  await page.getByRole("button", { name: "Refresh plan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No scheduled phases", exact: true })).toBeVisible();
  // One next step, in the timeline card; the Not scheduled list adds none while nothing is scheduled (#767).
  await expect(page.getByRole("button", { name: "Set phase dates", exact: true })).toHaveCount(1);
  await expect(page.locator(".plan-card").getByRole("button", { name: "Set phase dates", exact: true })).toBeVisible();
  await expect(page.getByLabel("Project plan summary")).toContainText("0 of 1");
});

test("F6 cycles the Plan regions forward and backward", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  await page.goto("/"); await selectProject(page, projects.find(value => value.code === "DEMO-PLAN")!.id);
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page.getByTestId("plan-bar").first()).toBeVisible();
  const region = () => page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-region]")?.dataset.region ?? null);
  await page.getByRole("button", { name: /^Project:/ }).focus();
  expect(await region()).toBe("app-bar");
  // Plan has no pane; the message stack shows the recorded-dates info bar, so it takes part.
  const forward = ["tabs", "messages", "toolbar", "grid", "status", "app-bar"];
  for (const expected of forward) {
    await page.keyboard.press("F6");
    expect(await region()).toBe(expected);
    if (expected === "toolbar") await expect(page.getByRole("combobox", { name: "Timeline" })).toBeFocused();
    if (expected === "grid") await expect(page.getByRole("region", { name: "Phase timeline, scroll horizontally to see all weeks" })).toBeFocused();
  }
  for (const expected of ["status", "grid", "toolbar", "messages", "tabs", "app-bar"]) {
    await page.keyboard.press("Shift+F6");
    expect(await region()).toBe(expected);
  }
});

test("Refresh plan keeps focus during a delayed request and ignores repeated activation", async ({ page }) => {
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const project = projects.find(value => value.code === "DEMO-PLAN")!;
  await page.goto("/"); await selectProject(page, project.id);
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page.getByTestId("plan-bar").first()).toBeVisible();
  let requests = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/projects/${project.id}/plan`, async route => { requests++; await held; await route.continue(); });
  const refresh = page.getByRole("button", { name: "Refresh plan", exact: true });
  await refresh.focus();
  await page.keyboard.press("Enter");
  await expect(refresh).toHaveAttribute("aria-disabled", "true");
  await expect(refresh).toBeFocused();
  // Repeated activation while the request is pending neither starts another request nor moves focus.
  await page.keyboard.press("Enter"); await page.keyboard.press("Space");
  await refresh.click({ force: true });
  await expect(refresh).toBeFocused();
  expect(requests).toBe(1);
  release();
  await expect(refresh).not.toHaveAttribute("aria-disabled", "true");
  await expect(refresh).toBeFocused();
  await expect(page.getByTestId("plan-bar").first()).toBeVisible();
  expect(requests).toBe(1);
});

// Narrow windows (320–425 px): the four summary tiles take two rows with their words whole (no hidden sideways scroll),
// the read-only note is shown whole, the timeline shows its first week beside the phase column, and the page never
// scrolls sideways.
for (const width of [320, 375, 425]) {
  test(`at ${width} px the Plan summary keeps every tile whole and the page does not scroll sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    // Today inside DEMO-PLAN, so the summary has no Today tile (#767 adds one outside the plan's dates).
    await page.clock.setFixedTime(new Date("2026-10-10T12:00:00Z"));
    const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
    const project = projects.find(value => value.code === "DEMO-PLAN")!;
    await page.goto("/");
    await selectProject(page, project.id);
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    const summary = page.getByLabel("Project plan summary");
    await expect(summary).toContainText("44 calendar days, ~6.3 weeks");
    const box = (await summary.boundingBox())!;
    const tiles = await summary.locator(".summary-tile").evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, clipped: node.scrollWidth > node.clientWidth + 1 };
    }));
    expect(tiles).toHaveLength(4);
    for (const tile of tiles) {
      expect(tile.left).toBeGreaterThanOrEqual(box.x - 0.5);
      expect(tile.right).toBeLessThanOrEqual(box.x + box.width + 0.5);
      expect(tile.clipped).toBe(false);
    }
    expect(await summary.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    // The narrow summary size applies (it is not overridden by the ≤ 1300 px rule).
    expect(await summary.locator("dd").first().evaluate(node => getComputedStyle(node).fontSize)).toBe("16px");
    // The read-only note wraps to several lines on a phone and is shown whole: the capped message area does not cut it.
    const note = page.locator(".message-stack").getByRole("note").filter({ hasText: "Shows saved phase dates only. Dependencies and automatic scheduling are not calculated." });
    await expect(note).toBeVisible();
    const fit = await note.evaluate(node => {
      const area = node.closest(".message-stack__scroll") as HTMLElement | null;
      const text = node.getBoundingClientRect(), box = area?.getBoundingClientRect();
      return { lines: Math.round(text.height / 18), scrolls: area ? area.scrollHeight > area.clientHeight + 1 : false,
        inside: !box || (text.top >= box.top - 0.5 && text.bottom <= box.bottom + 0.5) };
    });
    expect(fit.scrolls, `message area scrolls with one ${fit.lines}-line note`).toBe(false);
    expect(fit.inside).toBe(true);
    // The phase column leaves room for the timeline inside the scroll region.
    const timeline = (await page.getByRole("region", { name: /^Phase timeline/ }).boundingBox())!;
    const heading = (await page.locator(".plan-chart-heading").boundingBox())!;
    expect(timeline.x + timeline.width - (heading.x + heading.width)).toBeGreaterThanOrEqual(100);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}

test("Plan pins Today to the nearer edge outside the shown weeks and Set phase dates opens the phase list in Editing (#767)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const project = projects.find(value => value.code === "DEMO-PLAN")!;
  await page.goto("/"); await selectProject(page, project.id);
  await primaryTab(page, "Plan").click();
  // DEMO-PLAN finishes on 13 Nov 2026; its last shown week ends on 15 Nov 2026.
  const edge = page.getByTestId("plan-today-edge");
  await expect(edge).toHaveText("Today · 1 Dec 2026, after the shown weeks");
  await expect(edge).toHaveClass(/plan-today-label--end/);
  await expect(page.locator(".plan-axis").getByText("Today", { exact: true })).toHaveCount(0);
  const summary = page.getByLabel("Project plan summary");
  await expect(summary.locator("dt")).toHaveText(["Start", "Finish", "Length", "Scheduled", "Today"]);
  await expect(page.getByTestId("plan-today-offset")).toContainText("Finished 18 days ago · 1 Dec 2026");
  // The Not scheduled list offers the next step; it switches to Editing and opens the phase list in Scope.
  await page.getByRole("region", { name: "Not scheduled (2)", exact: true }).getByRole("button", { name: "Set phase dates", exact: true }).click();
  await expectMode(page, "Editing");
  await expect(primaryTab(page, "Scope")).toHaveAttribute("aria-pressed", "true");
  // Without a chosen Change Set the chooser opens first, then the phase list (ADR-075 §3.5).
  await expect(changeSetChooser(page)).toContainText("Then: Phases.");
});

test("Set phase dates restores focus and logs only an actual Editing choice", { tag: "@core" }, async ({ page }) => {
  const events: { action: string; label?: string }[] = [];
  await page.route("**/api/diagnostics/client-events", route => {
    events.push(...route.request().postDataJSON().events);
    return route.fulfill({ status: 200, json: { accepted: true } });
  });
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  await page.goto("/");
  const projectId = projects.find(project => project.code === "DEMO-PLAN")!.id;
  await selectProject(page, projectId);
  await enterEditMode(page);
  await expectMode(page, "Editing");
  await primaryTab(page, "Plan").click();
  await expectMode(page, "Editing paused");
  await page.getByRole("region", { name: "Not scheduled (2)", exact: true }).getByRole("button", { name: "Set phase dates", exact: true }).click();
  await expectMode(page, "Editing");
  const { changeSets } = await (await page.request.get(`/api/projects/${projectId}/editing`)).json();
  await pickChangeSet(page, changeSets[0].id);
  const phases = phaseList(page);
  await phases.getByRole("button", { name: "Close", exact: true }).click();
  await expect(phases).toBeHidden();
  await expect.soft(page.getByRole("button", { name: "Phases", exact: true })).toBeFocused();
  const editingSwitches = () => events.filter(event => event.action === "mode.switched" && event.label === "Editing");
  await expect.poll(() => events.filter(event => event.action === "view.opened" && event.label === "Scope").length,
    { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  expect(editingSwitches()).toHaveLength(1);
});

// #932: a timeline wider than the window keeps the Phase column frozen, with the grid's sticky shadow, and Today aligned.
for (const theme of ["light", "dark"] as const) {
  test(`Plan keeps the Phase column frozen while the timeline scrolls sideways at 1280, ${theme} (#932)`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.clock.setFixedTime(new Date("2027-01-20T12:00:00Z"));
    // Test-only widening of the served plan (nothing is written): the parent phase runs into mid 2027.
    await page.route("**/api/projects/*/plan", async route => {
      const response = await route.fetch();
      const plan: ProjectPlan = await response.json();
      await route.fulfill({ response, json: { ...plan, phases: plan.phases.map(phase => phase.code === "P1" ? { ...phase, finishDate: "2027-06-30" } : phase) } });
    });
    const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
    await page.goto("/"); await selectProject(page, projects.find(value => value.code === "DEMO-PLAN")!.id);
    await setTheme(page, theme);
    await primaryTab(page, "Plan").click();
    await page.getByRole("combobox", { name: "Timeline" }).selectOption("weeks");
    const timeline = page.getByRole("region", { name: "Phase timeline, scroll horizontally to see all weeks" });
    const label = page.locator(".plan-phase-label").filter({ hasText: "Recorded implementation" });
    const heading = page.locator(".plan-chart-heading");
    await expect(label).toBeVisible();
    const scrollable = await timeline.evaluate(region => region.scrollWidth - region.clientWidth);
    expect(scrollable).toBeGreaterThan(1500);
    const todayLine = page.locator(".plan-today-line").first(), todayLabel = page.locator(".plan-axis .plan-today-label");
    const lineOffset = async () => (await todayLine.boundingBox())!.x - (await todayLabel.boundingBox())!.x;
    const before = await lineOffset();
    await timeline.evaluate(region => { region.scrollLeft = 1500; });
    await expect.poll(() => timeline.evaluate(region => region.scrollLeft)).toBe(1500);
    const region = (await timeline.boundingBox())!;
    for (const frozen of [label, heading]) {
      const box = (await frozen.boundingBox())!;
      expect(Math.abs(box.x - region.x)).toBeLessThanOrEqual(1);
      await expect(frozen).toHaveCSS("position", "sticky");
      expect(await frozen.evaluate(node => getComputedStyle(node).boxShadow)).not.toBe("none");
    }
    await expect(label).toBeInViewport();
    // The bars pass under the opaque column: the label's top-left point hits the label, not a bar.
    expect(await label.evaluate(node => { const box = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(box.left + 4, box.top + 4)); })).toBe(true);
    // Today's label and line keep their relative position after the scroll.
    expect(Math.abs((await lineOffset()) - before)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath(`plan-frozen-phase-${theme}.png`) });
  });
}

test("Plan zooms a multi-year timeline and keeps its dates and Today aligned (#933)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.setFixedTime(new Date("2027-01-20T12:00:00Z"));
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const project = projects.find(value => value.code === "DEMO-PLAN")!;
  await page.route(`**/api/projects/${project.id}/plan`, async route => {
    const response = await route.fetch();
    const plan: ProjectPlan = await response.json();
    await route.fulfill({ response, json: { ...plan, phases: plan.phases.map(phase => phase.code === "P1" ? { ...phase, finishDate: "2029-09-12" } : phase) } });
  });
  await page.goto("/");
  await selectProject(page, project.id);
  await primaryTab(page, "Plan").click();
  const resolution = page.getByRole("combobox", { name: "Timeline" });
  const timeline = page.getByRole("region", { name: /^Phase timeline/ });
  const firstBar = page.getByTestId("plan-bar").first();
  const scrollableWidth = () => timeline.evaluate(region => region.scrollWidth - region.clientWidth);
  await expect(resolution).toHaveValue("months");
  await expect(timeline.locator(".plan-tick").first()).toHaveText("Oct 2026");
  const monthlyScroll = await scrollableWidth();
  expect(monthlyScroll).toBeGreaterThan(0);

  await resolution.focus();
  await page.keyboard.press("ArrowDown");
  await expect(resolution).toBeFocused();
  await expect(resolution).toHaveValue("quarters");
  await expect(timeline.locator(".plan-tick").first()).toHaveText("Q4 2026");
  expect(await scrollableWidth()).toBeLessThan(monthlyScroll);
  await page.keyboard.press("ArrowDown");
  await expect(resolution).toHaveValue("years");
  await expect(timeline.locator(".plan-tick")).toHaveText(["2026", "2027", "2028", "2029"]);
  expect(await scrollableWidth()).toBe(0);
  await expect(firstBar).toContainText("1 Oct 2026 → 12 Sep 2029");
  await expect(timeline.locator(".plan-chart-heading")).toHaveCSS("position", "sticky");
  const [label, line] = await Promise.all([
    timeline.getByText("Today", { exact: true }).boundingBox(),
    timeline.locator(".plan-today-line").first().boundingBox(),
  ]);
  expect(label!.x).toBeCloseTo(line!.x, 0);

  await page.reload();
  await expect(resolution).toHaveValue("years");
  await expect(timeline.locator(".plan-tick").last()).toHaveText("2029");
});

test("Plan pins Today to the start edge before the shown weeks and counts the days until the start (#767)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.setFixedTime(new Date("2026-09-20T12:00:00Z"));
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  await page.goto("/"); await selectProject(page, projects.find(value => value.code === "DEMO-PLAN")!.id);
  await primaryTab(page, "Plan").click();
  await expect(page.getByTestId("plan-today-edge")).toHaveText("Today · 20 Sep 2026, before the shown weeks");
  await expect(page.getByTestId("plan-today-edge")).toHaveClass(/plan-today-label--start/);
  await expect(page.getByTestId("plan-today-offset")).toContainText("Starts in 11 days · 20 Sep 2026");
});
