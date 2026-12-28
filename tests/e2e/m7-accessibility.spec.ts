import { expectFixedPaneFooter } from "./pane-footer-check";
import { chooseChangeSet, pickChangeSet, changeSetButton, changeSetChooser, paneEditor } from "./change-set";
import { addMenuItem } from "./grid-toolbar";
import { modeButton } from "./app-bar";
import { expect, test, type Locator, type Page } from "./attributed-test";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EditingSnapshot } from "../../src/contracts/editing";
import type { WorkspaceProject } from "../../src/contracts/scope-workspace";
import { projectSwitcher, selectProject as switchProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { editingSnapshot, paneSplitter } from "./browser-helpers";

// Targeted keyboard/semantics regressions, not a screen-reader audit or WCAG certificate.
// Every test uses a separate synthetic fixture and discards drafts without saving.
async function selectProject(page: Page) {
  await page.goto("/");
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const project = projects.find(project => project.code === "DEMO-EDIT-A11Y")!;
  expect(project).toBeDefined();
  await switchProject(page, project.id);
  await expect(page.getByRole("button", { name: "Control logic", exact: true })).toBeVisible();
  const snapshot: EditingSnapshot = await editingSnapshot(page, project.id);
  return snapshot;
}
async function pressEnter(locator: Locator) {
  await locator.focus();
  await locator.press("Enter");
}
async function namedFormControls(dialog: Locator) {
  for (const control of await dialog.locator("button, input:not([type=hidden]), select, textarea").all()) {
    await expect(control).toHaveAccessibleName(/\S/);
  }
}
/**
 * The docked details pane is a non-modal region (ADR-075 §3.3): keyboard focus moves between the grid column
 * and the pane through the splitter, and Tab leaves the pane after its last control (no focus trap).
 */
async function paneKeyboardReachability(page: Page, pane: Locator) {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const inPane = () => pane.evaluate(node => node.contains(document.activeElement));
  if (await pane.getAttribute("data-full") !== null) {
    // The D1 full-width view (the estimate editor on a compact laptop) has no splitter: "Back to grid" leads the pane.
    const back = pane.getByRole("button", { name: "Back to grid", exact: true });
    await back.focus();
    await page.keyboard.press("Tab");
    await expect(pane.getByRole("button", { name: "Close details", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(back).toBeFocused();
  } else {
    const splitter = paneSplitter(page);
    await splitter.focus();
    // #124 adds two focusable width controls before Close, including at a bound.
    for (const name of ["Narrow details pane", "Widen details pane", "Close details"]) {
      await page.keyboard.press("Tab");
      await expect(pane.getByRole("button", { name, exact: true })).toBeFocused();
    }
    for (const name of ["Widen details pane", "Narrow details pane"]) {
      await page.keyboard.press("Shift+Tab");
      await expect(pane.getByRole("button", { name, exact: true })).toBeFocused();
    }
    await page.keyboard.press("Shift+Tab");
    await expect(splitter).toBeFocused();
  }
  await page.keyboard.press("Shift+Tab");
  expect(await inPane()).toBe(false);
  expect(await page.evaluate(() => !!document.activeElement?.closest(".workspace-column"))).toBe(true);
  await pane.locator(".details-pane__footer button:not(:disabled)").last().focus();
  await page.keyboard.press("Tab");
  expect(await inPane()).toBe(false);
}
async function modalKeyboardBoundary(page: Page, dialog: Locator) {
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(element => element.matches(":modal"))).toBe(true);
  const controls = dialog.locator("a[href], button, input, select, textarea, summary, [tabindex]");
  const positions = await controls.evaluateAll(elements => elements.flatMap((element, index) => {
    const control = element as HTMLElement;
    return control.tabIndex >= 0 && !control.matches(":disabled") && control.getClientRects().length ? [index] : [];
  }));
  expect(positions.length).toBeGreaterThan(0);
  const first = controls.nth(positions[0]!), last = controls.nth(positions.at(-1)!);
  const crossBoundary = async (key: "Tab" | "Shift+Tab", destination: Locator) => {
    await page.keyboard.press(key);
    const focused = await dialog.evaluate(element => ({ inside: element.contains(document.activeElement),
      browserChrome: document.activeElement === document.body && !document.hasFocus() }));
    // Chromium includes browser chrome in native dialog tab order. It may visit
    // chrome at the boundary, but must never focus a background page control.
    if (!focused.inside) {
      expect(focused.browserChrome).toBe(true);
      await page.keyboard.press(key);
    }
    await expect(destination).toBeFocused();
  };
  await first.focus();
  await crossBoundary("Shift+Tab", last);
  await crossBoundary("Tab", first);
  // Native showModal makes the workspace inert, including programmatic focus.
  await projectSwitcher(page).evaluate(element => (element as HTMLElement).focus());
  expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await namedFormControls(dialog);
}
async function proof(page: Page, directory: string, label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
  await page.screenshot({ path: path.join(directory, `${label}.png`) });
}

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`M7 keyboard names, modal boundaries and focus return at ${viewport.name}`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    const directory = path.join(process.env.BROWSER_EVIDENCE_DIR ?? "reports/private/m7-accessibility", "accessibility", viewport.name);
    await mkdir(directory, { recursive: true });
    const runtimeIssues: string[] = [];
    page.on("pageerror", error => runtimeIssues.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) runtimeIssues.push(message.text()); });
    const initial = await selectProject(page), projectId = initial.project.id;
    const checks: string[] = [];

    await test.step("Named workspace controls and keyboard item inspection", async () => {
      await expect(page).toHaveTitle("ScopeΣ");
      await expect(page.getByRole("heading", { name: "Scope", level: 1, exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Viewing: switch to Editing", exact: true })).toHaveText("Viewing");
      // The project switcher is a button named by its visible content (D-137), not a labelled select.
      await expect(projectSwitcher(page)).toHaveAccessibleName(/^Project: Editing practice · synthetic example DEMO-EDIT-A11Y$/);
      await expect(page.getByLabel("Search scope", { exact: true })).toHaveAccessibleName("Search scope");
      // Filters ▾ and one header funnel per filtered column (ADR-075 §6), named by their filter.
      await expect(page.getByRole("button", { name: "Filters", exact: true })).toHaveAttribute("aria-expanded", "false");
      for (const label of ["Estimate", "Validation", "Department/Expertise", "Contract type", "Machine", "Resources", "Phase (allocations or resources)", "Features", "Status"]) {
        await expect(page.getByRole("button", { name: `Filter ${label}`, exact: true })).toHaveAttribute("aria-haspopup", "dialog");
      }
      const grid = page.getByRole("treegrid", { name: "Scope", exact: true });
      await expect(grid).toHaveAttribute("aria-colcount", "13");
      await expect(grid.getByRole("columnheader")).toHaveCount(13);
      const contractHeader = grid.getByRole("columnheader", { name: "Contract type", exact: true });
      const item = page.getByRole("button", { name: "Control logic", exact: true });
      const contractCell = grid.getByRole("row").filter({ has: item }).getByRole("gridcell", { name: "Effort based", exact: true });
      await expect(contractCell).toHaveAttribute("aria-colindex", (await contractHeader.getAttribute("aria-colindex"))!);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await pressEnter(item);
      const drawer = detailsPane(page);
      await expect(drawer.getByRole("heading", { name: "Control logic", level: 2, exact: true })).toBeVisible();
      await expect(drawer.getByRole("heading", { name: "Scope", exact: true })).toBeVisible();
      // Keyboard activation moves focus to the active pane tab (ADR-075 §5.2).
      await expect(drawer.getByRole("tab", { name: "Overview", exact: true })).toBeFocused();
      await paneKeyboardReachability(page, drawer);
      checks.push("Named workspace controls and grid-to-pane keyboard reachability without a focus trap");
    });

    await test.step("Details pane tabs expose selection and support Arrow, Home and End keys", async () => {
      const drawer = detailsPane(page);
      const tab = (name: string) => drawer.getByRole("tab", { name, exact: true });
      await tab("Overview").focus();
      for (const [key, name] of [["ArrowRight", "Calculation"], ["End", "History"], ["ArrowRight", "Overview"], ["ArrowLeft", "History"], ["Home", "Overview"]]) {
        await page.keyboard.press(key!);
        await expect(tab(name!)).toBeFocused();
        await expect(tab(name!)).toHaveAttribute("aria-selected", "true");
        await expect(drawer.locator('[role="tab"][aria-selected="true"]')).toHaveCount(1);
        await expect(drawer.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
        await expect(drawer.getByRole("tabpanel")).toHaveAccessibleName(name!);
        if (name === "History") {
          const identities = drawer.locator(".history-entry").first().locator(".history-identities");
          await identities.locator("summary").focus();
          await page.keyboard.press("Enter");
          await expect(identities).toHaveAttribute("open", "");
          await expect(identities.getByText("Revision ID", { exact: true })).toBeVisible();
          await page.keyboard.press("Enter");
          await expect(identities).not.toHaveAttribute("open");
          // Resume the roving-tab loop from the selected tab.
          await tab(name!).focus();
        }
      }
      await page.keyboard.press("Tab");
      await expect(drawer.getByRole("tabpanel")).toBeFocused();
      await proof(page, directory, "drawer-keyboard");
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      await expect(page.getByRole("row", { name: "1.1 Control logic", exact: true })).toBeFocused();
      checks.push("Details pane roving tab selection, labelled panels and Escape return to the item's row");
    });

    await test.step("Editors retain keyboard focus through clean and dirty cancellation", async () => {
      await pressEnter(modeButton(page, "Viewing"));
      await expect(page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: "Viewing", exact: true })).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: "Editing", exact: true })).toBeFocused();
      await page.keyboard.press("Enter");
      await chooseChangeSet(page, initial.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
      const item = page.getByRole("button", { name: "Control logic", exact: true });
      const openEditor = async () => {
        const edit = detailsPane(page).getByRole("button", { name: "Edit item", exact: true });
        // Selecting the item with Enter is idempotent: repeat it if a late focus return swallowed the key (#526).
        await expect(async () => { await pressEnter(item); await expect(edit).toBeEnabled({ timeout: 1500 }); }).toPass();
        await pressEnter(edit);
      };
      await openEditor();
      const dialog = paneEditor(page, "Edit item");
      await expect(dialog.getByLabel("Title", { exact: true })).toBeFocused();
      await namedFormControls(dialog);
      await paneKeyboardReachability(page, detailsPane(page));
      await expectFixedPaneFooter(detailsPane(page));
      await expect(dialog.getByRole("button", { name: "Save item", exact: true })).toBeDisabled();
      await dialog.getByLabel("Title", { exact: true }).focus();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      // Focus returns to the launching pane action, which stays in the docked pane (ADR-075 §5.3).
      await expect(detailsPane(page).getByRole("button", { name: "Edit item", exact: true })).toBeFocused();

      await openEditor();
      const title = dialog.getByLabel("Title", { exact: true });
      await title.fill("Unsaved keyboard draft");
      await page.keyboard.press("Escape");
      await expect(dialog.getByRole("alert")).toContainText("Discard unsaved changes?");
      const keep = dialog.getByRole("button", { name: "Keep editing", exact: true });
      await expect(keep).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(title).toHaveValue("Unsaved keyboard draft");
      await expect(title).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(keep).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(dialog.getByRole("button", { name: "Discard changes", exact: true })).toBeFocused();
      await proof(page, directory, "discard-keyboard");
      await page.keyboard.press("Enter");
      await expect(dialog).toHaveCount(0);
      // Focus returns to the launching pane action, which stays in the docked pane (ADR-075 §5.3).
      await expect(detailsPane(page).getByRole("button", { name: "Edit item", exact: true })).toBeFocused();
      checks.push("Clean Escape, dirty confirmation, Keep editing field restoration and discard return");
    });

    await test.step("Estimate, Change Set and phase controls have names and appropriate focus", async () => {
      for (const [launcher, title, field] of [
        ["Edit estimate", "Edit estimate", "Direct expected effort · h"],
        ["New Change Set", "New Change Set", "Internal reason"],
        ["Phases", "Project phases", null],
        ["Add", "Add work package", "Title"],
      ] as const) {
        const item = page.getByRole("button", { name: "Control logic", exact: true });
        if (launcher === "Edit estimate") await pressEnter(item);
        if (launcher === "New Change Set") await pressEnter(changeSetButton(page));
        const button = page.getByRole("button", { name: launcher, exact: true });
        await pressEnter(button);
        if (launcher === "Add") await pressEnter(addMenuItem(page, "Work package", "at top level"));
        // Every one of these is a details-pane activity (D-137 slices 8–10); the phase list closes with Close.
        const dialog = paneEditor(page, title);
        await expect(dialog).toBeVisible();
        await namedFormControls(dialog);
        await paneKeyboardReachability(page, detailsPane(page));
        if (field) await expect(dialog.getByLabel(field, { exact: true })).toHaveAccessibleName(field);
        await pressEnter(dialog.getByRole("button", { name: title === "Project phases" ? "Close" : "Cancel", exact: true }));
        await expect(dialog).toHaveCount(0);
        await expect(button).toBeFocused();
        if (launcher === "New Change Set") {
          await pressEnter(changeSetChooser(page).getByRole("button", { name: "Cancel", exact: true }));
          await expect(changeSetButton(page)).toBeFocused();
        }
      }
      checks.push("Named phase list, Change Set, item and estimate panes; Cancel and Close return");
    });

    await test.step("Baseline details pane and Create baseline modal remain keyboard reachable and return to their launcher", async () => {
      await pressEnter(modeButton(page, "Editing"));
      await expect(page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: "Viewing", exact: true })).toBeFocused();
      await page.keyboard.press("Enter");
      await pressEnter(page.getByRole("button", { name: "Baselines", exact: true }));
      // Baseline details is a non-modal pane activity (D-137 slice 13b): heading focus, pane reachability, Escape return.
      const inspect = page.getByRole("button", { name: "Inspect EDIT-START", exact: true });
      await pressEnter(inspect);
      const details = detailsPane(page).getByRole("region", { name: /EDIT-START/ });
      await expect(details).toContainText("3 work packages · 3 estimates");
      await expect(details.getByRole("heading", { level: 2 })).toBeFocused();
      await paneKeyboardReachability(page, detailsPane(page));
      await proof(page, directory, "baseline-details-keyboard");
      await details.getByRole("heading", { level: 2 }).focus();
      await page.keyboard.press("Escape");
      await expect(detailsPane(page)).toHaveCount(0);
      await expect(inspect).toBeFocused();
      await pressEnter(page.getByRole("button", { name: "Scope", exact: true }));
      await pressEnter(page.getByRole("button", { name: "Viewing: switch to Editing", exact: true }));
      await expect(modeButton(page, "Editing")).toBeVisible();
      await pressEnter(page.getByRole("button", { name: "Baselines", exact: true }));
      const create = page.getByRole("button", { name: "Create baseline", exact: true });
      await pressEnter(create);
      const dialog = page.getByRole("dialog", { name: "Create whole-project baseline", exact: true });
      await modalKeyboardBoundary(page, dialog);
      await proof(page, directory, "baseline-create-keyboard");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(create).toBeFocused();
      checks.push("Baseline details pane reachability and Escape return; Create baseline modal boundary, name and Escape return");
    });
    const after: EditingSnapshot = await editingSnapshot(page, projectId);
    expect(after).toEqual(initial);
    expect(runtimeIssues).toEqual([]);
    await expect(page.locator("nextjs-portal")).toHaveCount(0);
    const output = path.join(directory, "keyboard-checks.json");
    await writeFile(output, JSON.stringify({ result: "PASS", viewport, browser: "Chromium", fixture: "DEMO-EDIT-A11Y", checks,
      projectSequenceUnchanged: after.sequence === initial.sequence, noWrites: true, runtimeIssues,
      limitation: "Focused automated keyboard and accessible-name checks; no WCAG conformance or screen-reader certification claim." }, null, 2));
    await testInfo.attach(`M7 keyboard ${viewport.name}`, { path: output, contentType: "application/json" });
  });
}

test("M7 editing loading and retry preserve the view and do not mutate project state", async ({ page }) => {
  const initial = await selectProject(page);
  const url = `/api/projects/${initial.project.id}/editing`;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let fail = true;
  await page.route(`**${url}`, async route => {
    if (!fail) return route.continue();
    await blocked;
    await route.fulfill({ status: 503, json: { error: { message: "Editing data temporarily unavailable. Try again.", code: "TEST_OUTAGE" } } });
  });
  await pressEnter(modeButton(page, "Viewing"));
  await expect(page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: "Viewing", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: "Editing", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Loading editing data…" })).toBeVisible();
  await expect(page.getByRole("treegrid", { name: "Scope", exact: true })).toBeVisible();
  release();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Editing data temporarily unavailable. Try again.");
  await expect(page.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);
  fail = false;
  await pressEnter(page.getByRole("button", { name: "Retry editing", exact: true }));
  await expect(changeSetButton(page)).toBeEnabled();
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
  await pressEnter(page.getByRole("button", { name: "Control logic", exact: true }));
  await pressEnter(detailsPane(page).getByRole("button", { name: "Edit item", exact: true }));
  await expect(changeSetChooser(page)).toBeVisible();
  await pickChangeSet(page, initial.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
  await expect(paneEditor(page, "Edit item").getByLabel("Title", { exact: true })).toBeFocused();
  await pressEnter(paneEditor(page, "Edit item").getByRole("button", { name: "Cancel", exact: true }));
  await expect(page.getByRole("button", { name: "Control logic", exact: true })).toBeVisible();
  const after: EditingSnapshot = await (await page.request.get(url)).json();
  expect(after).toEqual(initial);
});
