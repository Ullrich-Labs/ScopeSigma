import { enterEditMode, expectMode, modeMenu, setTheme } from "./app-bar";
import { expect, test, type Page } from "./attributed-test";
import { detailsPane } from "./details-pane";
import { changeSetChooser, paneEditor } from "./change-set";
import { selectHiddenProject, selectProject, selectedProjectId } from "./project-switcher";
import type { WorkspaceProject } from "../../src/contracts/scope-workspace";
import { actorHeaders, createPracticeProject, DETAILS_PANE_LAYOUT_KEY, editingSnapshot, primaryTab } from "./browser-helpers";

/**
 * Compact shell (D-137 / ADR-075 amendment 2026-11-06, slice 9). Below 900 px window width the app bar stays one row
 * (switcher narrows); at ≤ 560 px height the tabs, the amber bar and the status bar are slimmer.
 * 1280×720 and larger must be unchanged: the geometry below is the origin/main baseline (screenshot hashes in
 * reports/delivery/2026-11-06/ui-pane-estimate-editor/compact-shell-identity.txt), except the brand: since D-150 the
 * app bar shows the wordmark alone, vertically centred in the 72 px bar (it replaced the attribution-line box here).
 */
type Box = [number, number, number, number];
const selectors = [".app-header", ".brand__wordmark", ".primary-nav", ".editing-bar", ".status-bar", ".project-switcher"] as const;
const geometry = (page: Page) => page.evaluate(list => Object.fromEntries(list.map(selector => {
  const element = document.querySelector(selector);
  if (!element) return [selector, null];
  const rect = element.getBoundingClientRect();
  return [selector, [rect.x, rect.y, rect.width, rect.height].map(Math.round)];
})), [...selectors]) as Promise<Record<(typeof selectors)[number], Box | null>>;

/** A fresh practice project in Edit (no Change Set chosen), optionally with Control logic open in the details pane. */
async function shellInEdit(page: Page, theme: "light" | "dark", openItem = true) {
  await page.goto("/");
  await page.evaluate(key => localStorage.removeItem(key), DETAILS_PANE_LAYOUT_KEY);
  await createPracticeProject(page);
  await setTheme(page, theme);
  await enterEditMode(page);
  if (!openItem) return;
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
}

const baselines: Array<{ width: number; height: number; theme: "light" | "dark"; expected: Record<(typeof selectors)[number], Box> }> = [
  { width: 1280, height: 720, theme: "light", expected: { ".app-header": [0, 0, 1280, 72], ".brand__wordmark": [18, 22, 160, 26], ".primary-nav": [0, 72, 1280, 42], ".editing-bar": [24, 119, 676, 30], ".status-bar": [0, 698, 1280, 22], ".project-switcher": [192, 18, 520, 35] } },
  { width: 1280, height: 720, theme: "dark", expected: { ".app-header": [0, 0, 1280, 72], ".brand__wordmark": [18, 22, 160, 26], ".primary-nav": [0, 72, 1280, 42], ".editing-bar": [24, 119, 676, 30], ".status-bar": [0, 698, 1280, 22], ".project-switcher": [192, 18, 520, 35] } },
  { width: 1440, height: 900, theme: "light", expected: { ".app-header": [0, 0, 1440, 72], ".brand__wordmark": [18, 22, 160, 26], ".primary-nav": [0, 72, 1440, 42], ".editing-bar": [24, 122, 836, 38], ".status-bar": [0, 878, 1440, 22], ".project-switcher": [192, 18, 520, 35] } },
];
for (const baseline of baselines) {
  test(`the shell at ${baseline.width}×${baseline.height} ${baseline.theme} is unchanged by the compact rules`, async ({ page }) => {
    await page.setViewportSize({ width: baseline.width, height: baseline.height });
    await shellInEdit(page, baseline.theme);
    await expect.poll(() => geometry(page)).toEqual(baseline.expected);
    // D-150: wordmark only, no attribution element in the header.
    await expect(page.locator(".brand__wordmark")).toHaveText("ScopeΣ");
    await expect(page.locator(".brand__attribution")).toHaveCount(0);
  });
}

for (const size of [{ width: 640, height: 360 }, { width: 800, height: 600 }]) {
  test(`at ${size.width}×${size.height} the app bar stays one row with the original wordmark`, async ({ page }) => {
    await page.setViewportSize(size);
    // The shell is measured without opening an item: the grid itself is compacted in slice 11.
    await shellInEdit(page, "light", false);
    // The Mode popup lives under .header-status in the DOM. Its buttons still have boxes until it closes.
    await expectMode(page, "Editing");
    await expect(modeMenu(page)).toHaveAttribute("aria-expanded", "false");
    await page.evaluate(async () => { await document.fonts.ready; });
    const header = page.locator(".app-header");
    await expect.poll(async () => (await header.boundingBox())!.height).toBe(56);
    // One row: the wordmark, switcher and controls stay inside the 56 px bar.
    await expect(async () => {
      const rows = await header.evaluate(node => Array.from(node.querySelectorAll<HTMLElement>(".brand__wordmark, .project-switcher, .header-status button"))
        .filter(element => element.getClientRects().length).map(element => { const rect = element.getBoundingClientRect(); return [rect.top, rect.bottom]; }));
      expect(rows.length).toBeGreaterThan(3);
      for (const [top, bottom] of rows) { expect(top).toBeGreaterThanOrEqual(0); expect(bottom).toBeLessThanOrEqual(56); }
    }).toPass({ timeout: 5000 });
    // The wordmark keeps its text, size and colours; the brand group is named "ScopeΣ" (D-150).
    const wordmark = page.locator(".brand__wordmark");
    await expect(wordmark).toHaveText("ScopeΣ");
    await expect(wordmark).toHaveCSS("font-size", "25px");
    await expect(page.locator(".brand__attribution")).toHaveCount(0);
    await expect(page.getByRole("group", { name: "ScopeΣ", exact: true })).toBeVisible();
    const short = size.height <= 560;
    await expect.poll(async () => (await page.locator(".primary-nav").boundingBox())!.height).toBe(short ? 32 : 42);
    await expect.poll(async () => (await page.locator(".status-bar").boundingBox())?.height).toBe(short ? 18 : 22);
    await expect.poll(async () => (await page.locator(".editing-bar").boundingBox())?.height ?? Infinity).toBeLessThanOrEqual(short ? 26 : 30);
    // The bar itself never overflows (the grid area below is compacted in slice 11).
    await expect.poll(() => header.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth)).toBe(true);
  });
}

for (const width of [899, 900, 901]) {
  test(`the compact app bar starts only below 900 px, with the wordmark alone at every width (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const header = page.locator(".app-header");
    await expect(header).toBeVisible();
    await expect(page.locator(".brand__wordmark")).toBeVisible();
    await expect(page.locator(".brand__attribution")).toHaveCount(0);
    await expect.poll(async () => (await header.boundingBox())!.height).toBe(width >= 900 ? 72 : 56);
  });
}

test("the wordmark keeps its colours at 640×360 in light and dark", async ({ page }) => {
  const colours = () => page.evaluate(() => {
    const wordmark = document.querySelector(".brand__wordmark")!, delta = wordmark.querySelector("span")!;
    return { scope: getComputedStyle(wordmark).color, delta: getComputedStyle(delta).color,
      text: getComputedStyle(document.documentElement).getPropertyValue("--text").trim(), accent: getComputedStyle(document.documentElement).getPropertyValue("--brand-accent").trim() };
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  for (const theme of ["light", "dark"] as const) {
    await setTheme(page, theme);
    await page.setViewportSize({ width: 1280, height: 720 });
    const wide = await colours();
    await page.setViewportSize({ width: 640, height: 360 });
    const compact = await colours();
    expect(compact.scope).toBe(wide.scope);
    expect(compact.delta).toBe(wide.delta);
    expect(compact.delta).not.toBe(compact.scope);
    if (theme === "light") {
      expect(compact.delta).toBe("rgb(35, 90, 199)");
      expect(compact.accent.toLowerCase()).toBe("#235ac7");
    }
  }
});

/** Every app-bar part inside the bar, none overlapping another (the wordmark, switcher, mode button, reason, menus). */
async function expectContainedHeader(page: Page) {
  const layout = await page.evaluate(() => {
    const header = document.querySelector(".app-header")!.getBoundingClientRect();
    const parts = [
      ["wordmark", document.querySelector(".brand__wordmark")], ["switcher", document.querySelector(".project-switcher")],
      ["mode", document.querySelector(".mode-trigger")], ["reason", document.querySelector(".mode-menu__reason")],
      ...Array.from(document.querySelectorAll(".header-status > *")).slice(1).map((element, index) => [`menu ${index + 1}`, element] as const),
    ] as Array<readonly [string, Element | null]>;
    const boxes = parts.filter(([, element]) => element && element.getClientRects().length).map(([name, element]) => {
      const rect = element!.getBoundingClientRect();
      return { name, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    });
    const outside = boxes.filter(box => box.left < header.left - 0.5 || box.right > header.right + 0.5 || box.top < header.top - 0.5 || box.bottom > header.bottom + 0.5).map(box => box.name);
    const overlaps: string[] = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!, b = boxes[j]!;
      if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlaps.push(`${a.name} × ${b.name}`);
    }
    return { names: boxes.map(box => box.name), outside, overlaps, switcher: (document.querySelector(".project-switcher")!.getBoundingClientRect()).width,
      headerRight: header.right };
  });
  expect(layout.names).toEqual(expect.arrayContaining(["wordmark", "switcher", "mode", "reason", "menu 1", "menu 2", "menu 3"]));
  expect(layout.outside, "app-bar parts outside the bar").toEqual([]);
  expect(layout.overlaps, "overlapping app-bar parts").toEqual([]);
  expect(layout.switcher).toBeGreaterThanOrEqual(120);
  expect(layout.headerRight).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
  // Tabs may scroll on narrow windows (Tabs guideline); each remains keyboard reachable.
  const tabs = page.locator(".primary-nav > button");
  // Scope · Estimates · Baselines · Plan · Progress · Calculators · Staffing · History (#792, #760; D-209).
  const tabCount = 8;
  await expect(tabs).toHaveCount(tabCount);
  await tabs.first().focus();
  for (let index = 0; index < tabCount; index++) {
    const tab = tabs.nth(index);
    await expect(tab).toBeFocused();
    await expect.poll(() => tab.evaluate(button => {
      const tab = button.getBoundingClientRect(), strip = button.parentElement!.getBoundingClientRect();
      return tab.left >= strip.left - 0.5 && tab.right <= strip.right + 0.5;
    }), { message: "keyboard-focused workspace tab is visible within the scrolling strip" }).toBe(true);
    if (index + 1 < tabCount) await page.keyboard.press("Tab");
  }
}

for (const width of [320, 640, 800]) {
  test(`at ${width} px a hidden, archived project with the disabled-mode reason fits the app bar without overlap`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/");
    const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
    const target = projects.find(project => !project.hidden && project.status === "ACTIVE")!;
    await page.route("**/api/projects", async route => {
      if (route.request().method() !== "GET") return route.continue();
      await route.fulfill({ json: projects.map(project => project.id === target.id ? { ...project, hidden: true, status: "ARCHIVED", name: `${project.name} with a much longer name for the narrow bar` } : project) });
    });
    await page.reload();
    await selectHiddenProject(page, target.id);
    await expect(page.getByTestId("mode-disabled-reason")).toHaveText("Archived projects are read-only");
    // Hidden and Archived stay in the switcher's accessible name and in the status bar.
    await expect(page.locator("button[data-project-switcher-trigger]")).toHaveAccessibleName(/Hidden.*Archived/);
    await expect(page.locator(".status-bar")).toContainText("Hidden");
    await expect(page.locator(".status-bar")).toContainText("Archived");
    await expectContainedHeader(page);
  });

  test(`at ${width} px the paused Edit state with its reason fits the app bar without overlap`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await shellInEdit(page, "light", false);
    await page.setViewportSize({ width, height: 700 });
    await primaryTab(page, "Plan").click();
    await expect(page.getByTestId("mode-disabled-reason")).toHaveText("Plan is read-only");
    await expect(page.locator(".mode-trigger")).toContainText("Editing paused");
    await expectContainedHeader(page);
  });
}

// R3 follow-up e and slice 11 review 3/6: at 320–425 px the page never scrolls sideways. Workspace content (summary,
// toolbar, chips, grid, pane, Baselines, Plan, Calculators) scrolls inside its own region; the amber bar's Change Set part, the status
// bar items, the Edit tools and the message bars wrap instead of widening the page or breaking words.
for (const width of [320, 375, 425]) {
  test(`at ${width} px no workspace view widens the page, and the status bar keeps every item whole`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 800 });
    await shellInEdit(page, "light", false);
    // One work package without an estimate, so "Totals are incomplete." with Show missing is shown.
    const projectId = await selectedProjectId(page);
    const snapshot = await editingSnapshot(page, projectId) as { changeSets: Array<{ id: string; code: string }>; departments: Array<{ id: string }>; items: Array<{ id: string; values: { title: string; parentScopeItemId: string | null } }> };
    const control = snapshot.items.find(item => item.values.title === "Control logic")!;
    const added = await page.request.post(`/api/projects/${projectId}/editing`, { headers: await actorHeaders(page), data: { action: "scope.create", requestId: crypto.randomUUID(),
      changeSetId: snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id, values: { nodeType: "WORK_PACKAGE", contractType: "EFFORT_BASED", parentScopeItemId: control.values.parentScopeItemId,
        title: "Unestimated narrow package", outlineCode: null, description: null, departmentId: snapshot.departments[0]!.id, statusCode: null, sortOrder: 99, tagIds: [], dimensionValueIds: [], resourceAssignments: [] } } });
    expect(added.ok()).toBe(true);
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const message = page.locator(".message-bar__text").filter({ hasText: "Totals are incomplete." });
    await expect(message).toBeVisible();
    // The warning text is never broken inside a word: its box is at least as wide as its longest word.
    const fits = await message.evaluate(element => {
      const longest = (element.textContent ?? "").split(/\s+/).reduce((a, b) => b.length > a.length ? b : a, "");
      const probe = document.createElement("span");
      probe.textContent = longest; probe.style.whiteSpace = "nowrap"; probe.style.position = "absolute"; probe.style.visibility = "hidden";
      element.appendChild(probe);
      const word = probe.getBoundingClientRect().width; probe.remove();
      return { word: Math.ceil(word), box: element.clientWidth };
    });
    expect(fits.box, `message text ${fits.box} px vs its longest word ${fits.word} px`).toBeGreaterThanOrEqual(fits.word);
    await expect(page.getByRole("button", { name: "Show missing", exact: true })).toBeInViewport({ ratio: 1 });
    const pageWidth = async (view: string) => {
      // The overflow amount and the elements that reach past the viewport, so a failure names its cause.
      const overflow = () => page.evaluate(() => {
        const viewport = document.documentElement.clientWidth;
        const past = [...document.querySelectorAll("body *")].filter(element => element.getBoundingClientRect().right > viewport + 0.5)
          .slice(0, 6).map(element => `${element.tagName.toLowerCase()}.${[...element.classList].join(".")}@${Math.round(element.getBoundingClientRect().right)}`);
        return `${document.documentElement.scrollWidth - viewport} ${past.join(" ")}`.trim();
      });
      await expect.poll(overflow, { message: `${view} at ${width} px` }).toMatch(/^0( |$)/);
      const bar = await page.locator(".status-bar").boundingBox();
      const items = await page.locator(".status-bar__items > *").evaluateAll(nodes => nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return { right: rect.right, clipped: node.scrollWidth > node.clientWidth + 1 };
      }));
      for (const item of items) { expect(item.right, `${view}: status item inside the bar`).toBeLessThanOrEqual(bar!.x + bar!.width + 0.5); expect(item.clipped).toBe(false); }
      // Toolbar controls stay inside the toolbar on both sides (a right-aligned group can overflow to the left, which
      // the page width never shows).
      const outside = await page.locator(".grid-toolbar").evaluateAll(toolbars => toolbars.flatMap(toolbar => {
        const box = toolbar.getBoundingClientRect();
        return [...toolbar.querySelectorAll<HTMLElement>("button, input")].filter(control => control.getClientRects().length > 0 && !control.closest(".filter-chips__list"))
          .filter(control => { const rect = control.getBoundingClientRect(); return rect.left < box.left - 0.5 || rect.right > box.right + 0.5; })
          .map(control => control.getAttribute("aria-label") ?? control.textContent?.trim());
      }));
      expect(outside, `${view}: toolbar controls inside the toolbar`).toEqual([]);
    };
    // The amber bar's Choose button appears once editing information has loaded; it must fit too.
    await expect(page.getByTestId("editing-bar").getByRole("button", { name: "Choose reason", exact: true })).toBeVisible();
    await pageWidth("Scope in Edit");
    await page.getByRole("button", { name: /^Filters/ }).click();
    await page.getByRole("group", { name: "Filters", exact: true }).getByRole("button", { name: /^Estimate/ }).click();
    const panel = page.getByRole("dialog", { name: /^Filter / });
    await panel.getByRole("checkbox", { name: "None", exact: true }).uncheck();
    await pageWidth("open checklist");
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.getByRole("group", { name: "Active filters", exact: true })).toBeVisible();
    // The filter result has settled (the grid is no longer busy and the status bar says filtered).
    await expect(page.locator(".grid-frame")).toHaveAttribute("aria-busy", "false");
    await expect(page.locator(".status-bar")).toContainText("filtered");
    await pageWidth("Scope with a chip");
    await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
    await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
    await pageWidth("details pane");
    // Without a working Change Set, Edit item opens the chooser first; measure it, then the item editor itself.
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await expect(changeSetChooser(page)).toBeVisible();
    await pageWidth("Change Set chooser");
    await changeSetChooser(page).getByRole("radio", { name: "EDITING-SETUP", exact: true }).check();
    await changeSetChooser(page).getByRole("button", { name: "Use and continue", exact: true }).click();
    const itemEditor = paneEditor(page, "Edit item");
    await expect(itemEditor.getByLabel("Title", { exact: true })).toBeVisible();
    await pageWidth("item editor");
    // Leave the pane, so each tab is measured with its own toolbar and content on screen (not hidden behind a
    // full-width pane activity).
    await itemEditor.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(itemEditor).toHaveCount(0);
    await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
    await expect(detailsPane(page)).toHaveCount(0);
    await expect(page.getByRole("treegrid", { name: "Scope", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Filters/ })).toBeVisible();
    await pageWidth("Scope without the pane");
    const tabs: Array<[RegExp, () => Promise<void>]> = [
      [/^Estimates$/, async () => {
        await expect(page.getByRole("treegrid", { name: "Estimates", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: /^Filters/ })).toBeVisible();
        await expect(page.getByLabel("Search scope")).toBeVisible();
      }],
      [/^Baselines/, () => expect(page.getByRole("button", { name: "Create baseline", exact: true })).toBeVisible()],
      [/^Plan$/, () => expect(page.getByRole("heading", { name: "Plan", level: 1, exact: true })).toBeVisible()],
      [/^Calculators$/, () => expect(page.getByRole("heading", { name: "Calculators", level: 1, exact: true })).toBeVisible()],
    ];
    for (const [tab, visible] of tabs) {
      await primaryTab(page, tab).click();
      await expect(primaryTab(page, tab)).toHaveAttribute("aria-pressed", "true");
      await expect(detailsPane(page)).toHaveCount(0);
      await visible();
      await pageWidth(String(tab));
    }
  });
}

/** #122: use the shared read-only seed; these checks never mutate a project. */
async function scopeReflowSeed(page: Page, theme: "light" | "dark") {
  await page.goto("/");
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find(project => project.code === "DEMO-LINE")!.id);
  await setTheme(page, theme);
  await expect(page.locator(".grid-frame")).toHaveAttribute("aria-busy", "false");
}

for (const size of [
  { width: 320, height: 180, theme: "light" },
  { width: 320, height: 256, theme: "light" },
  { width: 320, height: 180, theme: "dark" },
] as const) {
  test(`#122 reflow at ${size.width}×${size.height} ${size.theme} gives content a viewport and reveals keyboard rows`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await scopeReflowSeed(page, size.theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Bring the column to the top of the viewport: it must then fill the viewport exactly, top and bottom edges,
    // and never scroll sideways itself (the grid scrolls inside its own frame).
    await page.locator(".workspace-column").evaluate(column => column.scrollIntoView({ block: "start" }));
    const column = await page.locator(".workspace-column").evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, sideways: element.scrollWidth - element.clientWidth };
    });
    expect(Math.abs(column.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(column.bottom - size.height)).toBeLessThanOrEqual(1);
    expect(column.sideways).toBeLessThanOrEqual(0);

    await page.locator(".app-header button[data-project-switcher-trigger]").focus();
    for (let press = 0; press < 8; press++) {
      if (await page.evaluate(() => document.activeElement?.getAttribute("role") === "row")) break;
      await page.keyboard.press("F6");
    }
    const focusedRow = page.locator('[role="row"]:focus');
    await expect(focusedRow).toHaveCount(1);
    for (let step = 0; step < 2; step++) {
      const previous = await focusedRow.getAttribute("id");
      await page.keyboard.press("ArrowDown");
      await expect(focusedRow).not.toHaveAttribute("id", previous!);
      // The grid scrolls the newly focused row into view after the key: wait until it is inside the viewport.
      await expect.poll(() => focusedRow.evaluate((row, height) => {
        const rect = row.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= height;
      }, size.height)).toBe(true);
      const visibility = await focusedRow.evaluate(row => {
        const rect = row.getBoundingClientRect();
        const title = row.querySelector('[data-column-id="title"]')!.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, uncovered: row.contains(document.elementFromPoint(
          title.left + title.width / 2, title.top + title.height / 2)) };
      });
      expect(visibility.top).toBeGreaterThanOrEqual(0);
      expect(visibility.bottom).toBeLessThanOrEqual(size.height);
      expect(visibility.uncovered, "focused title is not covered by messages, chrome or the grid heading").toBe(true);
    }
  });
}

for (const size of [{ width: 640, height: 360 }, { width: 1280, height: 720 }]) {
  test(`#122 reflow leaves the fixed shell unchanged at ${size.width}×${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await scopeReflowSeed(page, "light");
    expect((await page.locator(".app-shell").boundingBox())!.height).toBe(size.height);
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
  });
}

/** #122 review: a keyboard-opened full-width pane gets its own viewport and shows its focused tab. */
for (const size of [{ width: 320, height: 180 }, { width: 320, height: 256 }]) {
  test(`#122 keyboard-opened details pane at ${size.width}×${size.height} shows its focused tab`, async ({ page }) => {
    await page.setViewportSize(size);
    await scopeReflowSeed(page, "light");
    await page.locator(".app-header button[data-project-switcher-trigger]").focus();
    for (let press = 0; press < 8; press++) {
      if (await page.evaluate(() => document.activeElement?.getAttribute("role") === "row")) break;
      await page.keyboard.press("F6");
    }
    await expect(page.locator('[role="row"]:focus')).toHaveCount(1);
    await page.keyboard.press("Enter");
    const tab = detailsPane(page).locator('[role="tab"][aria-selected="true"]');
    await expect(tab).toBeFocused();
    await expect.poll(() => tab.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.top >= -1 && rect.bottom <= innerHeight + 1
        && element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    })).toBe(true);
    const pane = await detailsPane(page).boundingBox();
    expect(pane!.height).toBeGreaterThanOrEqual(size.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

/** #122 review: every tab follows the ≤ 320 px rule without sideways page scroll. */
for (const view of ["Baselines", "Plan", "Calculators"] as const) {
  test(`#122 ${view} at 320×180 keeps a viewport-tall column without sideways page scroll`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 180 });
    await scopeReflowSeed(page, "light");
    await page.getByRole("button", { name: view, exact: true }).click();
    await expect(page.getByRole("button", { name: view, exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.locator(".workspace-column").evaluate(column => column.scrollIntoView({ block: "start" }));
    const column = await page.locator(".workspace-column").evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    });
    expect(Math.abs(column.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(column.bottom - 180)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
