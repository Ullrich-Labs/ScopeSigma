import { expect, test, type Page } from "./attributed-test";
import type { BaselineComparison } from "../../src/contracts/baseline-delta";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { enterEditMode, enterViewMode, expectMode, modeMenu } from "./app-bar";
import { selectProject } from "./project-switcher";
import { expectFixedPaneFooter } from "./pane-footer-check";
import { DETAILS_PANE_LAYOUT_KEY } from "./browser-helpers";
import { detailsPane } from "./details-pane";
import { expectSavedStateHelp } from "./saved-state-help";
import { textBelowIn } from "./text-size";

/**
 * D-137 / ADR-075 slice 13b: on Baselines the details pane shows only Baseline details (viewing width) and the
 * Contributions ledger (wide activity). Both are non-modal, bound to what they show, never change the Scope pane's
 * stored open state, and keep the grid column usable beside them at 1440×900 and 1280×720. Read-only: no writes.
 */

async function openBaselines(page: Page, code: string) {
  const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
  const project = projects.find(item => item.code === code)!;
  await selectProject(page, project.id);
  await page.getByRole("button", { name: "Baselines", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Baselines", level: 1, exact: true })).toBeAttached();
  return project;
}

async function geometry(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().width ?? null;
    return { pane: box("#details-pane"), column: box(".workspace-column"), scrolls: document.documentElement.scrollWidth > innerWidth };
  });
}

test("comparison saved-state help works with a keyboard and touch", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await openBaselines(page, "DEMO-M5");
    const pair = page.getByRole("group", { name: "Compared baselines" });
    const trigger = pair.getByRole("button", { name: "Help: Saved state" });
    const tooltip = pair.getByRole("tooltip");
    await expect(pair.getByLabel("Baseline B")).toBeVisible();
    const bounds = await trigger.boundingBox();
    expect(bounds?.width).toBeGreaterThanOrEqual(24);
    expect(bounds?.height).toBeGreaterThanOrEqual(24);
    await trigger.focus();
    await expect(tooltip).toContainText("The number goes up by 1 each time a change is saved.");
    await expect(trigger).toHaveAccessibleDescription(/Shows which saved version of the project you are viewing/);
    await trigger.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await trigger.tap();
    await expect(tooltip).toBeVisible();
    await expect(page.locator(".baseline-library > summary")).toContainText("saved states");
  } finally {
    await context.close();
  }
});

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`creating another baseline requires Editing at ${viewport.name} width`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await openBaselines(page, "DEMO-M5");
    await expect(page.getByTestId("delta-net")).toBeVisible();
    const create = page.getByRole("button", { name: "Create baseline", exact: true });
    const hint = page.getByText("Switch to Editing to create a baseline.", { exact: true });
    await expect(hint).toBeInViewport();
    await expect(create).toHaveCount(0);

    await expect(modeMenu(page)).toBeEnabled();
    await enterEditMode(page);
    await expectMode(page, "Editing");
    await expect(page.getByRole("button", { name: "Baselines", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(hint).toHaveCount(0);
    await expect(create).toBeInViewport();
    await create.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Create whole-project baseline" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await enterViewMode(page);
    await expect(create).toHaveCount(0);
    await expect(hint).toBeVisible();
  });
}

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`Baselines shows Baseline details and Contributions in the details pane at ${viewport.name} width`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.setViewportSize(viewport);
    await page.goto("/");
    const project = await openBaselines(page, "DEMO-M5");
    const before = await (await page.request.get(`/api/projects/${project.id}/baselines`)).json();
    const pane = detailsPane(page);
    await expect(page.getByTestId("delta-net")).toHaveText("+97.5");
    // The Scope pane is open by default, but Baselines renders it only for an explicit activity (ADR-075 §3.5).
    await expect(pane).toHaveCount(0);
    // Toolbar (no visible title row), summary bar and status bar.
    await expect(page.locator(".workspace-title")).toHaveCount(0);
    const toolbar = page.locator(".baseline-toolbar");
    for (const name of ["Baseline A", "Baseline B", "Comparison metric"]) await expect(toolbar.getByLabel(name, { exact: true })).toBeVisible();
    for (const name of ["Refresh", "Export"]) await expect(toolbar.getByRole("button", { name, exact: true })).toBeVisible();
    const summary = page.getByRole("group", { name: "Comparison summary", exact: true });
    await expect(summary).toContainText("The change adds up exactly");
    await expect(page.locator("details.baseline-library")).not.toHaveAttribute("open");

    // Export ▾: the customer report opens in a new tab and says so; the downloads are unchanged.
    await toolbar.getByRole("button", { name: "Export", exact: true }).click();
    const report = page.getByRole("link", { name: "Open customer report (new tab)", exact: true });
    await expect(report).toHaveAttribute("target", "_blank"); await expect(report).toHaveAttribute("rel", "noopener");
    await expect(report).toHaveAttribute("href", /\/baselines\/report\?a=.+&b=.+&metric=EXPECTED_EFFORT$/);
    await expect(page.getByRole("button", { name: "Download comparison report (.md)", exact: true })).toBeVisible();
    const csv = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download resource CSV", exact: true }).click();
    expect((await csv).suggestedFilename()).toBe("ScopeSigma-resource-demand.csv");
    await expect(toolbar.getByRole("button", { name: "Export", exact: true })).toBeFocused();

    // Contributions: wide, non-modal pane activity with its heading focused, × "Close contributions" and footer Close.
    const all = summary.getByRole("button", { name: "View all contributions" });
    await all.click();
    const ledger = pane.getByRole("region", { name: "All project contributions", exact: true });
    await expect(ledger).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(ledger.getByRole("heading", { level: 2 })).toBeFocused();
    await expect(ledger.locator("[data-tour='contributions-read']")).toContainText("Exact match");
    await expect(pane.getByRole("button", { name: "Close contributions", exact: true })).toBeVisible();
    await expect(ledger.locator("footer").getByRole("button", { name: "Close", exact: true })).toBeVisible();
    // Beside the wide pane the comparison stays usable: Metric shares a row with the end-group buttons, the six
    // sub-tabs share one row, and at least one comparison row is visible.
    const top = async (locator: ReturnType<Page["locator"]>) => Math.round((await locator.boundingBox())!.y);
    expect(Math.abs(await top(toolbar.getByLabel("Comparison metric", { exact: true })) - await top(toolbar.getByRole("button", { name: "Export", exact: true })))).toBeLessThanOrEqual(4);
    const tabTops = await page.getByRole("tab").evaluateAll(tabs => tabs.map(tab => Math.round(tab.getBoundingClientRect().top)));
    expect(tabTops).toHaveLength(6); expect(new Set(tabTops).size).toBe(1);
    await expect(page.getByRole("table", { name: "Comparison summaries", exact: true }).getByRole("button").first()).toBeInViewport();
    // D-135 fixed footer: the long ledger scrolls while the footer and the × stay in place.
    await expectFixedPaneFooter(pane, "Close contributions");
    let size = await geometry(page);
    expect(size.pane).toBeGreaterThanOrEqual(640); expect(size.pane).toBeLessThanOrEqual(960);
    expect(size.column).toBeGreaterThanOrEqual(520); expect(size.scrolls).toBe(false);
    const evidence = process.env.BROWSER_EVIDENCE_DIR;
    if (evidence) { await mkdir(evidence, { recursive: true }); await page.screenshot({ path: path.join(evidence, `baselines-contributions-pane-${viewport.name}.png`) }); }
    // Escape inside the pane closes it and returns focus to the launcher.
    await page.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await expect(all).toBeFocused();

    // Binding: a sub-tab change keeps the ledger; a change of selection replaces it; A, B or metric clears it.
    await all.click();
    await page.getByRole("tab", { name: "Components", exact: true }).click();
    await expect(ledger).toBeVisible();
    await page.getByRole("tab", { name: "Summary", exact: true }).click();
    const firstSummary = page.getByRole("table", { name: "Comparison summaries", exact: true }).getByRole("button").first();
    const firstName = (await firstSummary.innerText()).trim();
    await firstSummary.click();
    await expect(pane.getByRole("region", { name: `Contributions: ${firstName}`, exact: true })).toBeVisible();
    await expect(ledger).toHaveCount(0);
    await page.getByLabel("Comparison metric", { exact: true }).selectOption("QUOTED_EFFORT");
    await expect(pane).toHaveCount(0);
    await expect(page.getByTestId("delta-net")).toHaveText("+114.46875");
    await page.getByLabel("Comparison metric", { exact: true }).selectOption("EXPECTED_EFFORT");
    await expect(page.getByTestId("delta-net")).toHaveText("+97.5");
    await expect(pane).toHaveCount(0);
    await all.click();
    await expect(ledger).toBeVisible();
    const a = page.getByLabel("Baseline A", { exact: true });
    const original = await a.inputValue();
    const other = await a.locator("option").evaluateAll((options, current) => options.map(option => (option as HTMLOptionElement).value).find(value => value !== current), original);
    await a.selectOption(other!);
    await expect(pane).toHaveCount(0);
    await a.selectOption(original);
    await expect(page.getByTestId("delta-net")).toHaveText("+97.5");
    await expect(pane).toHaveCount(0);

    // Baseline details: viewing width, exact revision membership, footer Close returns focus to Inspect.
    await page.locator("details.baseline-library > summary").click();
    const inspect = page.getByRole("button", { name: "Inspect SYNTHETIC-A", exact: true });
    await inspect.click();
    const details = pane.getByRole("region", { name: /SYNTHETIC-A/ });
    await expect(details).toContainText("Saved state ");
    await expect(details.getByRole("heading", { level: 2 })).toBeFocused();
    await expectSavedStateHelp(page, details);
    await expect(pane.getByRole("button", { name: "Close details", exact: true })).toBeVisible();
    await details.locator(".baseline-membership summary").click();
    await expect(details.getByRole("table").last()).toContainText("Scope:");
    // #764: pinned revision ids and every membership cell are table-body values at 13 px.
    expect(await textBelowIn(page, ".baseline-membership .detail-table tbody", 13, "small, summary"), "membership text below 13 px").toEqual([]);
    await expectFixedPaneFooter(pane);
    size = await geometry(page);
    expect(size.pane).toBeGreaterThanOrEqual(400); expect(size.pane).toBeLessThanOrEqual(600);
    expect(size.column).toBeGreaterThanOrEqual(520); expect(size.scrolls).toBe(false);
    if (evidence) await page.screenshot({ path: path.join(evidence, `baselines-details-pane-${viewport.name}.png`) });
    // Opening Contributions replaces Baseline details (one pane activity at a time).
    await all.click();
    await expect(ledger).toBeVisible(); await expect(details).toHaveCount(0);
    await inspect.click();
    await expect(details).toBeVisible();
    await details.locator("footer").getByRole("button", { name: "Close", exact: true }).click();
    await expect(pane).toHaveCount(0);
    await expect(inspect).toBeFocused();

    // The Scope pane's stored open state is untouched; Scope still shows its (open-by-default) pane.
    expect(await page.evaluate(key => localStorage.getItem(key), DETAILS_PANE_LAYOUT_KEY)).toBeNull();
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await expect(pane).toBeVisible();
    await expect(pane).toContainText("No item selected");

    const after = await (await page.request.get(`/api/projects/${project.id}/baselines`)).json();
    expect(after).toEqual(before);
    await expect(page.locator("nextjs-portal")).toHaveCount(0);
    expect(errors).toEqual([]);
    if (evidence) await writeFile(path.join(evidence, `baselines-pane-checks-${viewport.name}.json`), JSON.stringify({ viewport, contributionsWide: true, detailsViewing: true, binding: true, focusReturn: true, scopePaneUnchanged: true }, null, 2));
  });
}

test("the baseline library is open when fewer than two baselines exist", { tag: "@smoke" }, async ({ page }) => {
  await page.goto("/");
  const projects: Array<{ id: string; code: string; hidden: boolean }> = await (await page.request.get("/api/projects")).json();
  for (const code of ["DEMO-LINE", "DEMO-M5"]) {
    const project = projects.find(item => item.code === code)!;
    const list = await (await page.request.get(`/api/projects/${project.id}/baselines`)).json();
    await openBaselines(page, code);
    const library = page.locator("details.baseline-library");
    await expect(library).toBeVisible();
    expect(await library.evaluate(element => (element as HTMLDetailsElement).open)).toBe(list.baselines.length < 2);
    if (list.baselines.length < 2) {
      await expect(page.getByLabel("Baseline A", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Export", exact: true })).toBeDisabled();
      await expect(page.getByRole("contentinfo", { name: "Status bar" })).toContainText(/^\d baselines?/);
    }
  }
});

test("closing a Baselines pane activity restores focus after the layout updates, also for hidden and removed launchers", async ({ page }) => {
  // 1100×720: Contributions (minimum 640 px) does not fit beside the grid minimum, so it is the full-width view that
  // hides its launcher; Baseline details (minimum 400 px) stays docked.
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.goto("/");
  await openBaselines(page, "DEMO-M5");
  const pane = detailsPane(page);
  const all = page.getByRole("group", { name: "Comparison summary", exact: true }).getByRole("button", { name: "View all contributions" });
  await expect(page.getByTestId("delta-net")).toHaveText("+97.5");
  const closers: Array<[string, () => Promise<void>]> = [
    ["Back to grid", () => pane.getByRole("button", { name: "Back to grid", exact: true }).click()],
    ["×", () => pane.getByRole("button", { name: "Close contributions", exact: true }).click()],
    ["Close", () => pane.locator("footer").getByRole("button", { name: "Close", exact: true }).click()],
    ["Escape", () => page.keyboard.press("Escape")],
  ];
  for (const [name, close] of closers) {
    await all.click();
    await expect(pane).toHaveAttribute("data-full");
    await expect(all).toBeHidden();
    await expect(pane.getByRole("heading", { level: 2 })).toBeFocused();
    await close();
    await expect(pane, name).toHaveCount(0);
    await expect(all, `${name} returns focus to the hidden launcher once it is shown again`).toBeFocused();
  }
  // A removed launcher (another sub-tab replaced the drill-down link): focus goes to View all contributions.
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [name, close] of closers.filter(([label]) => label !== "Back to grid")) {
    await page.getByRole("tab", { name: "Summary", exact: true }).click();
    await page.getByRole("table", { name: "Comparison summaries", exact: true }).getByRole("button").first().click();
    await expect(pane).toBeVisible();
    await page.getByRole("tab", { name: "Components", exact: true }).click();
    await expect(pane).toBeVisible();
    await pane.getByRole("heading", { level: 2 }).focus();
    await close();
    await expect(pane, name).toHaveCount(0);
    await expect(all, `${name} falls back to View all contributions`).toBeFocused();
  }
  // Baseline details whose Inspect button was hidden by collapsing the library: the same fallback.
  const library = page.locator("details.baseline-library > summary");
  await library.click();
  await page.getByRole("button", { name: "Inspect SYNTHETIC-B", exact: true }).click();
  await expect(pane.getByRole("region", { name: /SYNTHETIC-B/ })).toBeVisible();
  await library.click();
  await pane.getByRole("heading", { level: 2 }).focus();
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(all).toBeFocused();
  // Focus the user moved elsewhere is not taken back: a metric change clears the ledger and focus stays on Metric.
  await all.click();
  const metric = page.getByLabel("Comparison metric", { exact: true });
  await metric.focus(); // the user moves to Metric (selectOption alone does not move focus)
  await metric.selectOption("QUOTED_EFFORT");
  await expect(pane).toHaveCount(0);
  await expect(metric).toBeFocused();
});

test("F6 cycles through the Baselines comparison as the grid region, with the pane closed and open", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await openBaselines(page, "DEMO-M5");
  await expect(page.getByTestId("delta-net")).toHaveText("+97.5");
  const region = () => page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-region]")?.dataset.region ?? null);
  const cycle = async (key: "F6" | "Shift+F6") => {
    await page.getByRole("button", { name: /^Project:/ }).focus();
    const seen: Array<string | null> = [];
    for (let step = 0; step < 7; step++) { await page.keyboard.press(key); seen.push(await region()); }
    return seen.filter(name => name !== "messages");
  };
  const closed = await cycle("F6");
  expect(closed).toEqual(["tabs", "toolbar", "grid", "status", "app-bar", "tabs", "toolbar"].slice(0, closed.length));
  const closedReverse = await cycle("Shift+F6");
  expect(closedReverse).toEqual(["status", "grid", "toolbar", "tabs", "app-bar", "status", "grid"].slice(0, closedReverse.length));
  // F6 into the comparison lands on the selected sub-tab.
  await page.getByRole("button", { name: /^Project:/ }).focus();
  while (await region() !== "grid") await page.keyboard.press("F6");
  await expect(page.getByRole("tab", { name: "Summary", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "View all contributions" }).click();
  await expect(detailsPane(page)).toBeVisible();
  const forward = await cycle("F6");
  expect(forward).toEqual(["tabs", "toolbar", "grid", "pane", "status", "app-bar", "tabs"].slice(0, forward.length));
  const reverse = await cycle("Shift+F6");
  expect(reverse).toEqual(["status", "pane", "grid", "toolbar", "tabs", "app-bar", "status"].slice(0, reverse.length));
});

test("a long contributions heading is capped so the ledger and its fixed footer stay visible at 1280×720", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const path = Array.from({ length: 12 }, (_, index) => `G${index + 1} Synthetic intermediate engineering group with a long descriptive name`).join(" / ");
  await page.route("**/baselines/compare**", async route => {
    const response = await route.fetch(); const body: BaselineComparison = await response.json();
    body.summaries.hierarchy = body.summaries.hierarchy.map((row, index) => index === 0 ? { ...row, label: `${row.label} / ${path}` } : row);
    await route.fulfill({ response, json: body });
  });
  await page.goto("/");
  await openBaselines(page, "DEMO-M5");
  await page.getByLabel("Group comparison", { exact: true }).selectOption("hierarchy");
  await page.getByRole("table", { name: "Comparison summaries", exact: true }).getByRole("button").first().click();
  const pane = detailsPane(page);
  const ledger = pane.locator(".delta-ledger");
  const heading = ledger.getByRole("heading", { level: 2 });
  await expect(heading).toContainText("G12 Synthetic intermediate engineering group");
  expect((await heading.boundingBox())!.height).toBeLessThanOrEqual(56);
  // The complete path is repeated at the top of the scrolling body while the heading is cut.
  await expect(ledger.locator(".pane-activity__full-title")).toContainText("G12 Synthetic intermediate engineering group");
  await expect(ledger.locator("[data-tour='contributions-read']")).toBeInViewport();
  await expectFixedPaneFooter(pane, "Close contributions");
});

// Narrow windows (320–425 px): the toolbar stacks Baseline A, Baseline B and Metric on their own rows so the baseline
// names stay readable, the buttons wrap below them, the summary gives the reconciliation words and View all
// contributions full rows, the library table scrolls inside its own region, and nothing overlaps or widens the page
// (slice 13b integration, seen by slice 11 at 320 px).
for (const width of [320, 375, 425]) {
  test(`at ${width} px the Baselines toolbar and summary neither overlap nor truncate the baseline choices`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await openBaselines(page, "DEMO-M5");
    await expect(page.getByTestId("delta-net")).toBeVisible();
    const toolbar = page.locator(".baseline-toolbar");
    const controls = toolbar.locator("select, button");
    const boxes = await controls.evaluateAll(nodes => nodes.filter(node => node.checkVisibility()).map(node => {
      const rect = node.getBoundingClientRect();
      return { name: node.getAttribute("aria-label") ?? node.textContent?.trim() ?? node.tagName, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    }));
    expect(boxes.length).toBeGreaterThanOrEqual(8);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const p = boxes[i]!, q = boxes[j]!;
      const overlap = Math.min(p.right, q.right) - Math.max(p.left, q.left) > 0.5 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 0.5;
      expect(overlap, `${p.name} overlaps ${q.name}`).toBe(false);
    }
    for (const box of boxes) expect(box.right, `${box.name} inside the window`).toBeLessThanOrEqual(width);
    // Each baseline choice gets its own row and enough width to show its code.
    const a = (await page.getByLabel("Baseline A", { exact: true }).boundingBox())!;
    const b = (await page.getByLabel("Baseline B", { exact: true }).boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(a.y + a.height);
    expect(a.width).toBeGreaterThanOrEqual(140);
    expect(b.width).toBeGreaterThanOrEqual(140);
    // The summary keeps View all contributions whole and inside the summary bar.
    const summary = (await page.locator(".baseline-summary").boundingBox())!;
    const drill = (await page.getByRole("button", { name: "View all contributions" }).boundingBox())!;
    expect(drill.x).toBeGreaterThanOrEqual(summary.x);
    expect(drill.x + drill.width).toBeLessThanOrEqual(summary.x + summary.width + 0.5);
    await expect(page.getByTestId("delta-reconciled")).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    // The library table keeps readable columns and scrolls sideways inside its own keyboard-reachable region, which
    // stays inside the card; the page still does not scroll.
    await page.locator("details.baseline-library > summary").click();
    const region = page.getByRole("region", { name: "Baseline library table, scroll horizontally to see all columns" });
    await expect(region).toBeVisible();
    const card = (await page.locator(".baseline-card__body").boundingBox())!;
    const area = (await region.boundingBox())!;
    expect(area.x).toBeGreaterThanOrEqual(card.x - 0.5);
    expect(area.x + area.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
    expect(await region.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    await region.focus();
    await expect(region).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => region.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}

// ADR-075 amendment (e), Baselines (R3 release review, UI lead decision): at ≤ 560 px height and below 640 px width the
// Baselines column scrolls once and its card grows to its content, instead of a few-row inner scroll window.
for (const [width, height] of [[640, 360], [320, 640]] as const) {
  test(`at ${width}×${height} Baselines scrolls as one column and keeps the comparison reachable`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await openBaselines(page, "DEMO-M5");
    await expect(page.getByTestId("delta-net")).toBeVisible();
    const column = page.locator("main.workspace");
    expect(await column.evaluate(element => getComputedStyle(element).overflowY)).toBe("auto");
    // The card body does not scroll inside itself: its whole content is part of the column's one scroll.
    const body = page.locator(".baseline-card__body");
    expect(await body.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    expect(await column.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    // A comparison sub-tab below the fold is reached by keyboard focus, which scrolls the column to it.
    const summaryTab = page.getByRole("tab", { name: "Summary", exact: true });
    await summaryTab.focus();
    await expect(summaryTab).toBeInViewport();
    const [tab, area] = await Promise.all([summaryTab.boundingBox(), column.boundingBox()]);
    expect(tab!.y).toBeGreaterThanOrEqual(area!.y - 1);
    expect(tab!.y + tab!.height).toBeLessThanOrEqual(area!.y + area!.height + 1);
    // The status bar stays in the window and the page never scrolls sideways.
    await expect(page.getByRole("contentinfo", { name: "Status bar" })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
