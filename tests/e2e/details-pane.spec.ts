import { chooseChangeSet, pickChangeSet, createChangeSet, expectWorkingChangeSet, changeSetChooser, paneEditor, retirementReview } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { enterEditMode } from "./app-bar";
import { expect, test, type Page } from "./attributed-test";
import type { EditingSnapshot } from "../../src/contracts/editing";
import type { ScopeWorkspace } from "../../src/contracts/scope-workspace";
import { expectFixedPaneFooter } from "./pane-footer-check";
import { selectProject } from "./project-switcher";
import { createPracticeProject, DETAILS_PANE_LAYOUT_KEY as layoutKey, detailsToggle as toggle, editingSnapshot, paneSplitter as splitter, paneWidth, savedNotice } from "./browser-helpers";
import { detailsPane as pane } from "./details-pane";

/**
 * Docked details pane (D-137 / ADR-075 §3, §5; slice 7): non-modal region, opening and closing, focus, F6,
 * splitter pointer and keyboard resizing, per-activity width persistence, clamping without a write, storage
 * failure, the full-width view and the pane footer. Read-only on DEMO-LINE.
 */
const storedLayout = (page: Page) => page.evaluate(key => localStorage.getItem(key), layoutKey).then(raw => raw === null ? null : JSON.parse(raw) as Record<string, unknown>);

async function openLine(page: Page) {
  await page.goto("/");
  const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
  const project = projects.find(row => row.code === "DEMO-LINE")!;
  await selectProject(page, project.id);
  const scope: ScopeWorkspace = await (await page.request.get(`/api/projects/${project.id}/scope`)).json();
  const item = (title: string) => scope.items.find(row => row.title === title)!;
  return { project, plc: item("PLC hardware & network configuration"), root: scope.items.find(row => row.parentId === null)! };
}

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`pane opens without trapping focus and resizes by keyboard and pointer at ${viewport.name}`, viewport.width === 1280 ? { tag: "@core" } : {}, async ({ page }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
    await page.setViewportSize(viewport);
    // Enlarged saved D-092 column widths: the grid scrolls sideways beside the pane; the widths are kept.
    const enlarged = JSON.stringify({ code: 300, title: 800, resource: 700, phases: 600 });
    await page.addInitScript(({ key, value, paneKey }) => {
      if (!sessionStorage.getItem("pane-spec-init")) { localStorage.setItem(key, value); sessionStorage.setItem("pane-spec-init", "1"); }
      const original = Storage.prototype.setItem;
      (window as unknown as { paneWrites: string[] }).paneWrites = [];
      Storage.prototype.setItem = function (name: string, data: string) {
        if (name === paneKey) (window as unknown as { paneWrites: string[] }).paneWrites.push(data);
        return original.call(this, name, data);
      };
    }, { key: "scopesigma.dailyGrid.columnSizing.v1", value: enlarged, paneKey: layoutKey });
    const { plc, root } = await openLine(page);
    const writes = () => page.evaluate(() => (window as unknown as { paneWrites: string[] }).paneWrites.length);

    // Open by default on first use, without a selection, and non-modal.
    await expect(pane(page)).toBeVisible();
    await expect(pane(page).getByRole("heading", { name: "No item selected", exact: true })).toBeVisible();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await paneWidth(page)).toBe(560);
    expect(await storedLayout(page)).toBeNull();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const grid = page.getByRole("treegrid");
    expect(await grid.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    expect(await grid.evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThanOrEqual(520);
    // Outline (300) + title (800) would cover the whole grid beside the pane: only Outline stays pinned, so the
    // other columns stay reachable; the saved widths are kept (checked below).
    await expect(grid).toHaveAttribute("data-pinned", "code");

    // A pointer click on a row opens it and keeps focus in the grid.
    const plcRow = page.locator(`[data-item-id="${plc.id}"]`);
    await plcRow.locator('[data-column-id="type"]').click();
    await expect(pane(page).getByRole("heading", { name: plc.title, exact: true })).toBeVisible();
    await expect(plcRow).toHaveAttribute("aria-selected", "true");
    expect(await grid.evaluate(node => node.contains(document.activeElement))).toBe(true);

    // Arrow keys only move focus; Enter opens and moves focus to the active pane tab.
    await plcRow.focus();
    await page.keyboard.press("ArrowUp");
    await expect(pane(page).getByRole("heading", { name: plc.title, exact: true })).toBeVisible();
    const previous = page.locator('[role="row"]:focus');
    await expect(previous).not.toHaveAttribute("data-item-id", plc.id);
    const previousId = await previous.getAttribute("data-item-id");
    await page.keyboard.press("Enter");
    await expect(pane(page).getByRole("tab", { name: "Overview", exact: true })).toBeFocused();
    await expect(pane(page).getByRole("heading", { level: 2 })).not.toHaveText(plc.title);
    // Escape closes only from inside the pane, and focus returns to the row.
    await page.keyboard.press("Escape");
    await expect(pane(page)).toHaveCount(0);
    await expect(page.locator(`[data-item-id="${previousId}"]`)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator(`[data-item-id="${previousId}"]`)).toBeFocused();
    expect(await storedLayout(page)).toBeNull();
    await page.keyboard.press("Enter");
    await expect(pane(page)).toBeVisible();

    // Splitter: its own Tab stop, outside the column-resizer group.
    await splitter(page).focus();
    await expect(splitter(page)).toHaveAttribute("aria-valuemin", "400");
    const max = viewport.width - 8 - 520 - 40;
    await expect(splitter(page)).toHaveAttribute("aria-valuemax", String(max));
    await expect(splitter(page)).toHaveAttribute("aria-valuenow", "560");
    await page.keyboard.press("ArrowLeft");
    await expect(splitter(page)).toHaveAttribute("aria-valuenow", "576");
    expect(await paneWidth(page)).toBe(576);
    await page.keyboard.press("Shift+ArrowRight");
    await expect(splitter(page)).toHaveAttribute("aria-valuenow", "512");
    expect(await storedLayout(page)).toEqual({ open: true, viewWidth: 512 });
    await page.keyboard.press("Home");
    await expect(splitter(page)).toHaveAttribute("aria-valuenow", "400");
    await page.keyboard.press("End");
    await expect(splitter(page)).toHaveAttribute("aria-valuenow", String(max));
    expect(await storedLayout(page)).toEqual({ open: true, viewWidth: max });
    // Enter restores the saved preferred width without writing.
    const before = await writes();
    await page.keyboard.press("Enter");
    await expect(splitter(page)).toHaveAttribute("aria-valuenow", String(max));
    expect(await writes()).toBe(before);
    await page.keyboard.press("Home");

    // Pointer drag: capture, rAF-throttled preview, one write on release.
    const box = (await splitter(page).boundingBox())!;
    const startWrites = await writes();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 60, box.y + 200, { steps: 6 });
    await page.mouse.move(box.x + box.width / 2 - 120, box.y + 220, { steps: 6 });
    await expect.poll(() => paneWidth(page)).toBe(520);
    expect(await writes()).toBe(startWrites);
    await page.mouse.up();
    expect(await writes()).toBe(startWrites + 1);
    expect(await storedLayout(page)).toEqual({ open: true, viewWidth: 520 });
    // A plain click on the splitter writes nothing.
    await splitter(page).click();
    expect(await writes()).toBe(startWrites + 1);

    // The saved column widths are untouched by the pane.
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("scopesigma.dailyGrid.columnSizing.v1")!))).toMatchObject({ code: 300, title: 800, resource: 700, phases: 600 });

    // Reload restores the addressed selection and the saved pane width.
    await page.reload();
    await expect(page.locator(`[data-item-id="${previousId}"]`)).toHaveAttribute("aria-selected", "true");
    await expect(pane(page).getByRole("heading", { level: 2 })).toBeVisible();
    expect(await paneWidth(page)).toBe(520);

    // A group opens too; the pane footer stays fixed while the body scrolls.
    await page.locator(`[data-item-id="${root.id}"]`).locator('[data-column-id="type"]').click();
    await expect(pane(page).getByRole("heading", { name: root.title, exact: true })).toBeVisible();
    await pane(page).getByRole("tab", { name: "History", exact: true }).click();
    await expect(pane(page).getByText("Loading item details…")).toHaveCount(0);
    await expectFixedPaneFooter(pane(page));
    expect(errors).toEqual([]);
  });
}

test("Details toggle and × persist open, clamping is never persisted, and the full-width view returns to the grid", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(key => {
    if (!sessionStorage.getItem("pane-spec-init")) { localStorage.setItem(key, JSON.stringify({ open: true, viewWidth: 900 })); sessionStorage.setItem("pane-spec-init", "1"); }
  }, layoutKey);
  const { plc } = await openLine(page);
  // A saved 900 px is clamped to the space beside the 520 px grid minimum, and storage keeps 900.
  expect(await paneWidth(page)).toBe(712);
  await page.setViewportSize({ width: 1100, height: 720 });
  await expect.poll(() => paneWidth(page)).toBe(532);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => paneWidth(page)).toBe(872);
  expect(await storedLayout(page)).toEqual({ open: true, viewWidth: 900 });

  // The toggle closes (keeping the selection and its own focus) and writes open: false.
  const plcRow = page.locator(`[data-item-id="${plc.id}"]`);
  await plcRow.locator('[data-column-id="type"]').click();
  await toggle(page).click();
  await expect(pane(page)).toHaveCount(0);
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(toggle(page)).toBeFocused();
  await expect(plcRow).toHaveAttribute("aria-selected", "true");
  expect(await storedLayout(page)).toEqual({ open: false, viewWidth: 900 });
  // The addressed item opens on reload without writing the saved open preference.
  await page.reload();
  await expect(pane(page).getByRole("heading", { name: plc.title, exact: true })).toBeVisible();
  expect(await storedLayout(page)).toEqual({ open: false, viewWidth: 900 });
  await openLine(page);
  await expect(pane(page)).toHaveCount(0);
  // Opening from a row does not write open; the toggle does.
  await plcRow.locator('[data-column-id="type"]').click();
  await expect(pane(page).getByRole("heading", { name: plc.title, exact: true })).toBeVisible();
  expect(await storedLayout(page)).toEqual({ open: false, viewWidth: 900 });
  await pane(page).getByRole("button", { name: "Close details", exact: true }).click();
  await expect(plcRow).toBeFocused();
  await toggle(page).click();
  await expect(pane(page).getByRole("heading", { name: plc.title, exact: true })).toBeVisible();
  expect(await storedLayout(page)).toEqual({ open: true, viewWidth: 900 });
  await pane(page).getByRole("button", { name: "Close details", exact: true }).click();
  expect(await storedLayout(page)).toEqual({ open: false, viewWidth: 900 });
  await toggle(page).click();

  // Hidden by current filters: filters never close the pane.
  await page.getByLabel("Search scope").fill("Safety");
  await expect(plcRow).toHaveCount(0);
  await expect(pane(page).getByRole("note")).toContainText("Hidden by current filters.");
  await page.getByLabel("Search scope").fill("");
  await expect(pane(page).getByRole("note")).toHaveCount(0);

  // Below both minima the pane is a full-width in-layout view; Back to grid hides it without a write.
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(pane(page)).toHaveAttribute("data-full", "true");
  await expect(splitter(page)).toHaveCount(0);
  await expect(page.getByRole("treegrid")).toBeHidden();
  await expect(page.getByRole("region", { name: "Messages" })).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expectFixedPaneFooter(pane(page));
  await pane(page).getByRole("button", { name: "Back to grid", exact: true }).click();
  await expect(pane(page)).toHaveCount(0);
  await expect(page.getByRole("treegrid")).toBeVisible();
  await expect(plcRow).toBeFocused();
  expect(await storedLayout(page)).toEqual({ open: true, viewWidth: 900 });
  // An explicit open presents the full-width view again and moves focus into it.
  await plcRow.locator('[data-column-id="type"]').click();
  await expect(pane(page).getByRole("tab", { name: "Overview", exact: true })).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(pane(page)).not.toHaveAttribute("data-full", "true");
  await expect(page.getByRole("treegrid")).toBeVisible();
});

test("storage failure keeps the pane usable with default widths, and Enter restores the default", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(paneKey => {
    for (const method of ["getItem", "setItem"] as const) {
      const original = Storage.prototype[method] as (...args: string[]) => unknown;
      Storage.prototype[method] = function (this: Storage, ...args: string[]) {
        if (args[0] === paneKey) throw new DOMException("Blocked for this test", "SecurityError");
        return original.apply(this, args);
      } as never;
    }
  }, layoutKey);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const { plc } = await openLine(page);
  await expect(pane(page)).toBeVisible();
  expect(await paneWidth(page)).toBe(560);
  await splitter(page).focus();
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(splitter(page)).toHaveAttribute("aria-valuenow", "624");
  // Nothing could be saved, so Enter and double-click restore the default.
  await page.keyboard.press("Enter");
  await expect(splitter(page)).toHaveAttribute("aria-valuenow", "560");
  await page.keyboard.press("Shift+ArrowLeft");
  await splitter(page).dblclick();
  await expect(splitter(page)).toHaveAttribute("aria-valuenow", "560");
  await page.locator(`[data-item-id="${plc.id}"]`).locator('[data-column-id="type"]').click();
  await toggle(page).click();
  await expect(pane(page)).toHaveCount(0);
  await toggle(page).click();
  await expect(pane(page).getByRole("heading", { name: plc.title, exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("F6 cycles the shell regions and pane footer stays fixed at 1920 light and 1280 dark", async ({ page }) => {
  test.setTimeout(90_000);
  for (const [width, height, colorScheme] of [[1920, 1080, "light"], [1280, 720, "dark"]] as const) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height });
    const { plc } = await openLine(page);
    // Resting splitter grip: ≥3:1 against the workspace and the pane background in both themes.
    const contrast = await page.locator(".details-splitter").evaluate(element => {
      const rgb = (value: string) => value.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
      const luminance = (value: string) => { const [r, g, b] = rgb(value).map(channel => { const c = channel / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
      const ratio = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
      const grip = getComputedStyle(element, "::before").backgroundColor;
      return { workspace: ratio(grip, getComputedStyle(document.body).backgroundColor), pane: ratio(grip, getComputedStyle(document.querySelector("#details-pane")!).backgroundColor) };
    });
    expect(contrast.workspace).toBeGreaterThanOrEqual(3);
    expect(contrast.pane).toBeGreaterThanOrEqual(3);
    // An overflowing body (History of the long-title item) proves the footer stays fixed while it scrolls.
    await page.getByLabel("Search scope").fill("Coordination of the extended");
    await page.getByRole("button", { name: /^Coordination of the extended/ }).click();
    await page.getByLabel("Search scope").fill("");
    await pane(page).getByRole("tab", { name: "History", exact: true }).click();
    await expect(pane(page).getByText("Loading item details…")).toHaveCount(0);
    await expectFixedPaneFooter(pane(page));
    await page.locator(`[data-item-id="${plc.id}"]`).locator('[data-column-id="type"]').click();
    await pane(page).getByRole("tab", { name: "Calculation", exact: true }).click();
    await page.getByRole("button", { name: /^Project:/ }).focus();
    const region = () => page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-region]")?.dataset.region ?? null);
    const seen = [await region()];
    for (let step = 0; step < 7; step++) { await page.keyboard.press("F6"); seen.push(await region()); }
    // The message stack takes part only when it shows a message.
    expect(seen.filter(name => name !== "messages")).toEqual(["app-bar", "tabs", "toolbar", "grid", "pane", "status", "app-bar", "tabs"].slice(0, seen.filter(name => name !== "messages").length));
    await page.keyboard.press("Shift+F6");
    expect(await region()).toBe(seen.at(-2));
    // F6 into the pane lands on its active tab; F6 into the grid on its roving row.
    while (await region() !== "pane") await page.keyboard.press("F6");
    await expect(pane(page).getByRole("tab", { name: "Calculation", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+F6");
    await expect(page.locator('[role="row"][tabindex="0"]')).toBeFocused();
  }
});

test("the four effort amounts are separate and exact", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
  const project = projects.find(row => row.code === "DEMO-LINE")!;
  // Read-response fixture with four distinct fractional amounts (no seeded estimate has all four).
  const amounts = { expectedEffortHours: "12.345678", contingencyHours: "1.234567", commercialBufferHours: "2.500001", quotedEffortHours: "16.080246" };
  const scope: ScopeWorkspace = await (await page.request.get(`/api/projects/${project.id}/scope`)).json();
  const target = scope.items.find(row => row.title === "PLC hardware & network configuration")!.id;
  await page.route(`**/api/projects/${project.id}/scope`, async route => {
    const response = await route.fetch(); const json: ScopeWorkspace = await response.json();
    Object.assign(json.items.find(row => row.id === target)!.estimate!, amounts);
    await route.fulfill({ response, json });
  });
  await page.goto("/"); await selectProject(page, project.id);
  await page.locator(`[data-item-id="${target}"]`).locator('[data-column-id="type"]').click();
  const effort = pane(page).getByRole("tabpanel", { name: "Overview" }).locator(".numeric-list");
  const value = (label: string) => effort.locator("div").filter({ has: page.locator("dt").filter({ hasText: new RegExp(`^${label}$`) }) }).locator("dd");
  await expect(value("Expected effort")).toHaveText("12.345678 h");
  await expect(value("Contingency")).toHaveText("1.234567 h");
  await expect(value("Commercial buffer")).toHaveText("2.500001 h");
  await expect(value("Quoted effort")).toHaveText("16.080246 h");
  await expect(pane(page)).not.toContainText(/buffer \+|\+10%/i);
});

test("each pane request applies once, and Space opens without moving focus", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plc } = await openLine(page);
  const row = page.locator(`[data-item-id="${plc.id}"]`);
  const heading = pane(page).getByRole("heading", { name: plc.title, exact: true });
  const overview = pane(page).getByRole("tab", { name: "Overview", exact: true });
  await row.locator('[data-column-id="type"]').click();
  await toggle(page).click();
  await expect(pane(page)).toHaveCount(0);
  // Space opens the pane and keeps focus on the row.
  await row.focus();
  await page.keyboard.press(" ");
  await expect(heading).toBeVisible();
  await expect(row).toBeFocused();
  // Enter moves focus once; reopening with the Details toggle does not replay it.
  await page.keyboard.press("Enter");
  await expect(overview).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await toggle(page).click();
  await expect(heading).toBeVisible();
  await expect(toggle(page)).toBeFocused();
  // Nor does a Plan → Scope round trip, which remounts the pane.
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(overview).toBeFocused();
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(pane(page)).toHaveCount(0);
  const scopeTab = page.getByRole("button", { name: "Scope", exact: true });
  await scopeTab.click();
  await expect(heading).toBeVisible();
  await expect(scopeTab).toBeFocused();
  // A calculation-cell request opens Calculation once; reopening shows the item's default tab, not a stale one.
  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  await page.getByRole("button", { name: /^Expected \(h\): .*Inspect PLC hardware & network configuration$/ }).first().click();
  await expect(pane(page).getByRole("tab", { name: "Calculation", exact: true })).toHaveAttribute("aria-selected", "true");
  await pane(page).getByRole("tab", { name: "Phases", exact: true }).click();
  await page.getByRole("button", { name: "Scope", exact: true }).click();
  await toggle(page).click(); await toggle(page).click();
  await expect(overview).toHaveAttribute("aria-selected", "true");
});

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`FTE demand breakdown is not clipped beside the open pane at ${viewport.name}`, viewport.width === 1280 ? { tag: "@core" } : {}, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openLine(page);
    await expect(pane(page)).toBeVisible();
    const summary = page.locator(".demand-summary > summary");
    await summary.focus();
    await page.keyboard.press("Enter");
    const breakdown = page.getByRole("region", { name: "Project phase-scoped demand", exact: true });
    await expect(breakdown).toBeVisible();
    const bounds = await breakdown.evaluate(element => {
      const box = element.getBoundingClientRect();
      const inside = (x: number, y: number) => element.contains(document.elementFromPoint(x, y));
      return { inViewport: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
        corners: [inside(box.left + 6, box.top + 6), inside(box.right - 6, box.top + 6), inside(box.left + 6, box.bottom - 6), inside(box.right - 6, box.bottom - 6)] };
    });
    expect(bounds.inViewport).toBe(true);
    expect(bounds.corners).toEqual([true, true, true, true]);
    await page.keyboard.press("Tab");
    await expect(breakdown).toBeFocused();
    const details = breakdown.getByText("Technical details", { exact: true }).first();
    const sequence = breakdown.getByText(/^Phase change sequence \d+$/).first();
    await expect(sequence).toBeHidden();
    await details.press("Enter");
    await expect(sequence).toBeVisible();
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(breakdown).toBeHidden();
  });
}

test("narrow window: a restored open pane is not presented, and the full-width view takes focus it hides", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 900, height: 700 });
  const { plc } = await openLine(page);
  // Stored open (the default) does not take over the grid on a narrow window; the toggle is not pressed.
  await expect(pane(page)).toHaveCount(0);
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("treegrid")).toBeVisible();
  // The toggle presents the full-width view and hides itself: focus moves to Back to grid (no selection yet).
  await toggle(page).click();
  await expect(pane(page)).toHaveAttribute("data-full", "true");
  await expect(pane(page).getByRole("button", { name: "Back to grid", exact: true })).toBeFocused();
  await pane(page).getByRole("button", { name: "Back to grid", exact: true }).click();
  await expect(toggle(page)).toBeFocused();
  // A resize that hides the focused grid moves focus to the active pane tab.
  await page.setViewportSize({ width: 1440, height: 900 });
  const row = page.locator(`[data-item-id="${plc.id}"]`);
  await row.locator('[data-column-id="type"]').click();
  await expect(row).toBeFocused();
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(pane(page)).toHaveAttribute("data-full", "true");
  await expect(pane(page).getByRole("tab", { name: "Overview", exact: true })).toBeFocused();
});

test("full-width edit action opens the chooser and resumes the item editor", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 900, height: 700 });
  const projectId = await practiceProject(page);
  await enterEditMode(page);
  await page.getByRole("button", { name: "Control logic", exact: true }).click();
  await expect(pane(page)).toHaveAttribute("data-full", "true");
  const edit = pane(page).getByRole("button", { name: "Edit item", exact: true });
  await expect(edit).toBeEnabled();
  await edit.click();
  const chooser = changeSetChooser(page);
  await expect(chooser).toBeVisible();
  await expect(chooser.getByRole("button", { name: "Use and continue", exact: true })).toBeDisabled();
  await chooser.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(chooser).toBeHidden();
  await expect(edit).toBeFocused();
  await edit.click();
  const snapshot: EditingSnapshot = await editingSnapshot(page, projectId);
  await pickChangeSet(page, snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
  await expect(paneEditor(page, "Edit item").getByLabel("Title", { exact: true })).toBeFocused();
  await paneEditor(page, "Edit item").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(edit).toBeFocused();
});

test("after a retirement focus moves to the surviving ancestor's row, or for the root to the Details toggle", { tag: "@core" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const projectId = await practiceProject(page);
  const snapshot: EditingSnapshot = await editingSnapshot(page, projectId);
  const root = snapshot.items.find(item => item.values.parentScopeItemId === null)!;
  await enterEditMode(page);
  await chooseChangeSet(page, snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
  const retire = async () => {
    await pane(page).getByRole("button", { name: "Retire item", exact: true }).click();
    // The retirement review is a pane activity (D-137 slice 10).
    const review = retirementReview(page);
    await review.getByLabel("I reviewed every listed item and understand that retirement cannot be undone.", { exact: true }).check();
    await review.getByRole("button", { name: "Confirm retirement", exact: true }).click();
    await expect(review).toBeHidden();
    await expect(savedNotice(page)).toBeVisible();
  };
  // A subtree: the parent group is selected and its row takes focus.
  await page.getByRole("button", { name: "Retirement practice", exact: true }).click();
  await retire();
  await expect(pane(page).getByRole("heading", { name: root.values.title, exact: true })).toBeVisible();
  await expect(page.locator(`[data-item-id="${root.id}"]`)).toBeFocused();
  // The root: nothing survives, so the selection clears and focus goes to the Details toggle.
  await retire();
  await expect(pane(page).getByRole("heading", { name: "No item selected", exact: true })).toBeVisible();
  await expect(toggle(page)).toBeFocused();
});

/** A fresh hidden tour practice project (writable, isolated per test). */
async function practiceProject(page: Page) {
  await page.goto("/");
  return createPracticeProject(page);
}


test("creating a Change Set for Edit item waits for fresh editing information before resuming", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const projectId = await practiceProject(page);
  await enterEditMode(page);
  await page.getByRole("button", { name: "Control logic", exact: true }).click();
  const edit = pane(page).getByRole("button", { name: "Edit item", exact: true });
  await edit.click();
  await expect(changeSetChooser(page)).toBeVisible();
  let release!: () => void, held!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const readHeld = new Promise<void>(resolve => { held = resolve; });
  await page.route(`**/api/projects/${projectId}/editing`, async route => {
    if (route.request().method() === "GET") { held(); await gate; }
    await route.continue();
  });
  const created = createChangeSet(page, { code: "RESUME-ITEM", internal: "Synthetic chooser continuation check" });
  try {
    await readHeld;
    await expect(changeSetChooser(page)).toContainText("Refreshing editing data…");
    await expect(changeSetChooser(page).getByRole("button", { name: "Opening…", exact: true })).toBeDisabled();
    await expect(paneEditor(page, "Edit item")).toBeHidden();
    release();
    const changeSetId = await created;
    await expectWorkingChangeSet(page, "RESUME-ITEM");
    const editor = paneEditor(page, "Edit item");
    await expect(editor.getByLabel("Title", { exact: true })).toBeFocused();
    await expect(editor.getByLabel("Title", { exact: true })).toHaveValue("Control logic");
    const snapshot: EditingSnapshot = await editingSnapshot(page, projectId);
    expect(snapshot.changeSets.find(change => change.id === changeSetId)?.code).toBe("RESUME-ITEM");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(edit).toBeFocused();
  } finally {
    release();
    await created;
    await page.unrouteAll({ behavior: "wait" });
  }
});


// 900 px opens the pane full width, where the pane's own rescue moves focus while the editor closes.
for (const width of [1440, 1280, 900]) {
  for (const moveFocus of width === 900 ? [false] : [false, true]) {
    test(`deferred details focus ${moveFocus ? "yields to focus without key or pointer events" : "survives session-end rescues"} at ${width}`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: 720 });
      const projectId = await practiceProject(page);
      const snapshot: EditingSnapshot = await editingSnapshot(page, projectId);
      await enterEditMode(page);
      await chooseChangeSet(page, snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
      await addScopeItem(page, "Work package", "at top level");
      await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
      const title = "Deferred focus practice task";
      await page.getByLabel("Title", { exact: true }).fill(title);
      await page.getByLabel("Parent group", { exact: true }).selectOption({ label: "1 Engineering" });
      let release!: () => void, readHeld!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const held = new Promise<void>(resolve => { readHeld = resolve; });
      await page.route(`**/api/projects/${projectId}/scope`, async route => {
        readHeld();
        await gate;
        await route.continue();
      });
      try {
        await page.getByRole("button", { name: "Create item", exact: true }).click();
        await expect(savedNotice(page)).toBeVisible();
        await expect(paneEditor(page, "Add work package")).toBeHidden();
        await held;
        // Let session-end rescues settle, then emulate an assistive-technology focus move.
        // No locator.click(), keyboard action or value change should cancel the pending request.
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const search = page.getByRole("textbox", { name: "Search scope", exact: true });
        if (moveFocus) {
          const presses = await page.evaluate(() => {
            let presses = 0;
            const mark = () => { presses++; };
            window.addEventListener("keydown", mark, true);
            window.addEventListener("pointerdown", mark, true);
            document.querySelector<HTMLInputElement>('input[aria-label="Search scope"]')!.focus();
            window.removeEventListener("keydown", mark, true);
            window.removeEventListener("pointerdown", mark, true);
            return presses;
          });
          expect(presses).toBe(0);
          await expect(search).toBeFocused();
        }
        release();
        await expect(pane(page).getByRole("heading", { name: title, exact: true })).toBeVisible();
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const overview = pane(page).getByRole("tab", { name: "Overview", exact: true });
        await expect(overview).toHaveAttribute("aria-selected", "true");
        await expect(moveFocus ? search : overview).toBeFocused();
      } finally {
        release();
        await page.unrouteAll({ behavior: "wait" });
      }
    });
  }
}

// #125 (a11y audit F-6): the splitter sits inside the Details landmark. Escape during a pointer drag cancels the
// drag instead of closing the pane, and no resize state is left behind; F6 still enters the pane at a tab.
test("splitter inside the Details landmark: Escape cancels a drag, F6 skips the splitter", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLine(page);
  await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
  await expect(pane(page)).toBeVisible();
  expect(await splitter(page).evaluate(node => node.closest('section[aria-label="Details"]') !== null)).toBe(true);
  const before = await paneWidth(page);
  const box = (await splitter(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2, { steps: 6 });
  await expect.poll(() => paneWidth(page)).toBeGreaterThan(before);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(pane(page)).toBeVisible();
  await expect(page.locator(".workspace-body[data-resizing]")).toHaveCount(0);
  await expect.poll(() => paneWidth(page)).toBe(before);
  await page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).focus();
  await page.keyboard.press("F6");
  await expect(pane(page).getByRole("tab", { selected: true })).toBeFocused();
});
