import { expectFixedPaneFooter } from "./pane-footer-check";
import { expectWorkingChangeSet, changeSetButton, changeSetChooser, paneEditor } from "./change-set";
import { addMenuItem } from "./grid-toolbar";
import { appMenuButton, expectMode, modeButton } from "./app-bar";
import { expectFixedDialogFooter } from "./dialog-footer-check";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, test, type Locator } from "./attributed-test";
import { projectPurgeTables } from "../../src/shared/project-purge-tables";
import type { WorkspaceProject } from "../../src/contracts/scope-workspace";
import { expectSelectedProject, projectSwitcher, projectSwitcherPopup, selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";

function readFocus(target: Element | null) {
  const element = document.activeElement;
  const position = {
    reached: element !== null && element === target,
    inside: target?.contains(element) ?? false,
    atStart: element?.hasAttribute("data-e4-first") ?? false,
    inChrome: element === document.body && !document.hasFocus(),
  };
  if (!element || element === document.body) return { ...position, focus: null };
  const ring = (node: Element) => {
    const style = getComputedStyle(node);
    return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 && !["transparent", "rgba(0, 0, 0, 0)"].includes(style.outlineColor);
  };
  // Search draws its focus ring on the enclosing label.
  const label = element.closest("label");
  return { ...position, focus: {
    tag: element.tagName, name: element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 80),
    visible: element.matches(':focus-visible, input[type="date"]:focus-within'), ring: ring(element) || !!label && ring(label),
    html: element.outerHTML.slice(0, 350),
  } };
}

function assertVisibleFocus(focus: ReturnType<typeof readFocus>["focus"]) {
  expect(focus, "Keyboard focus must be on a page control, not body").not.toBeNull();
  if (focus) {
    expect(focus.visible, JSON.stringify(focus)).toBe(true);
    expect(focus.ring, JSON.stringify(focus)).toBe(true);
  }
  return focus;
}

// E-4: real Tab/Shift+Tab/Enter/Space/arrow navigation, no mouse or locator.focus().
// Native selects are operated with keys; evaluation only observes DOM/CSS. All
// drafts are discarded. The only download is synthetic project data.
for (const viewport of [{ width: 1920, height: 1080, theme: "light" }, { width: 1280, height: 720, theme: "dark" }] as const) {
  test(`E-4 keyboard workflow and every modal ${viewport.width} ${viewport.theme}`, async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const evidence: unknown[] = [];
    const captured = new Set<string>();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: viewport.theme, reducedMotion: "reduce" });
    await page.goto("/");
    const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();

    async function visibleFocus() {
      return assertVisibleFocus((await page.evaluate(readFocus, null)).focus);
    }
    async function tabTo(target: Locator) {
      await expect(target).toBeVisible(); await expect(target).toBeEnabled();
      // Use the direction toward the target; do not silently cross browser chrome
      // or accept body as a successful focus stop when wrapping the page.
      const key = await target.evaluate(element => document.activeElement !== document.body
        && !!(document.activeElement!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING) ? "Shift+Tab" : "Tab");
      if (await target.evaluate(element => element === document.activeElement)) { await visibleFocus(); return; }
      for (let i = 1; i < 400; i++) {
        await page.keyboard.press(key);
        // Resolve the locator again after each real keypress, and read the ring
        // and whether we reached the target in the same browser round trip.
        const { focus, reached } = await target.evaluate(readFocus);
        assertVisibleFocus(focus);
        if (reached) return;
      }
      throw new Error(`Not keyboard reachable: ${await target.evaluate(element => element.outerHTML)}`);
    }
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    async function activate(target: Locator) { await tabTo(target); await page.keyboard.press("Enter"); }
    /**
     * Open a scope item the documented keyboard way (#123, ADR-075 §5 amendment): the grid body is one roving Tab stop
     * and in-row buttons are never Tab stops, so Tab to the grid, return to row mode, arrow to the row, then Enter.
     */
    async function openRow(name: string) {
      await tabTo(page.locator('[role="treegrid"] .grid-body [tabindex="0"]'));
      if (await page.evaluate(() => document.activeElement?.getAttribute("role") === "gridcell")) { await page.keyboard.press("Escape"); await visibleFocus(); }
      await page.keyboard.press("Home"); await visibleFocus();
      const label = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
      for (let i = 0; i < 100 && await label() !== name; i++) { await page.keyboard.press("ArrowDown"); await visibleFocus(); }
      expect(await label(), `Row "${name}" must be reachable with the arrow keys`).toBe(name);
      await page.keyboard.press("Enter");
    }
    /** Keyboard selection in the project switcher listbox (D-137): Enter opens, Home/↓ move, Enter selects. */
    async function switchProject(projectId: string) {
      const trigger = projectSwitcher(page);
      await tabTo(trigger); await page.keyboard.press("Enter");
      const listbox = projectSwitcherPopup(page).getByRole("listbox", { name: "Projects", exact: true });
      await expect(listbox).toBeFocused(); await visibleFocus();
      const ids = await listbox.getByRole("option").evaluateAll(options => options.map(option => option.getAttribute("data-project-id")));
      const index = ids.indexOf(projectId);
      expect(index).toBeGreaterThanOrEqual(0);
      await page.keyboard.press("Home");
      for (let i = 0; i < index; i++) await page.keyboard.press("ArrowDown");
      const optionId = await listbox.locator(`[role=option][data-project-id="${projectId}"]`).getAttribute("id");
      await expect(listbox).toHaveAttribute("aria-activedescendant", optionId!);
      await page.keyboard.press("Enter");
      await expect(trigger).toBeFocused(); await visibleFocus();
      await expectSelectedProject(page, projectId);
    }
    async function choose(code: string) {
      const project = projects.find(project => project.code === code)!;
      await switchProject(project.id);
      await expect(page.getByRole("heading", { name: "Scope", level: 1, exact: true })).toBeVisible();
      return project;
    }
    async function landmarks() {
      await expect(page.getByRole("main")).toHaveCount(1);
      await expect(page.getByRole("banner")).toHaveCount(1);
      await expect(page.getByRole("navigation", { name: "Workspace views" })).toHaveCount(1);
      await expect(page.locator("h1")).toHaveCount(1);
      expect(await page.locator("[tabindex]").evaluateAll(nodes => nodes.some(node => (node as HTMLElement).tabIndex > 0))).toBe(false);
    }
    async function boundary(label: string) {
      const dialog = page.getByRole("dialog");
      await expect(dialog).toHaveCount(1);
      expect(await dialog.evaluate(node => node.matches(":modal"))).toBe(true);
      await expect(dialog.getByRole("banner")).toHaveCount(0);
      await expect(dialog.getByRole("contentinfo")).toHaveCount(0);
      // Walk every Tab stop in the modal until the initial element is revisited.
      await dialog.evaluate(node => { node.querySelectorAll("[data-e4-first]").forEach(element => element.removeAttribute("data-e4-first")); document.activeElement?.setAttribute("data-e4-first", ""); });
      const first = dialog.locator("[data-e4-first]");
      await expect(first).toHaveCount(1);
      let position = await dialog.evaluate(readFocus);
      let stops = 0;
      for (; stops < 160; stops++) {
        const focus = assertVisibleFocus(position.focus);
        if (label === "Edit phase" && focus?.name === "Start date" && process.env.BROWSER_EVIDENCE_DIR && !captured.has("date")) {
          captured.add("date");
          await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/date-focus-${viewport.width}-${viewport.theme}.png` });
        }
        await page.keyboard.press("Tab");
        position = await dialog.evaluate(readFocus);
        if (!position.inside) {
          expect(position.inChrome).toBe(true);
          await page.keyboard.press("Tab");
          position = await dialog.evaluate(readFocus);
        }
        expect(position.inside).toBe(true);
        if (position.atStart) break;
      }
      expect(stops).toBeLessThan(160);
      await page.keyboard.press("Shift+Tab");
      position = await dialog.evaluate(readFocus);
      if (position.inChrome) {
        await page.keyboard.press("Shift+Tab");
        position = await dialog.evaluate(readFocus);
      }
      expect(position.inside).toBe(true);
      assertVisibleFocus(position.focus);
      await expectFixedDialogFooter(dialog);
      evidence.push({ dialog: label, tabStops: stops + 1, confinement: "PASS", visibleFocus: "PASS" });
    }
    async function modal(launcher: Locator, title: string, returnFocus = launcher) {
      await activate(launcher);
      if (["Edit item", "Edit estimate", "Add group", "Add work package", "New Change Set"].includes(title)) {
        const editor = paneEditor(page, title);
        await expect(editor).toBeVisible();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(editor.getByLabel(title === "New Change Set" ? "Change Set code" : title === "Edit estimate" ? "Calculator version" : "Title", { exact: true })).toBeFocused();
        if (title !== "New Change Set") {
          // Exercise a real scroll even for the shorter group form at the tall desktop viewport.
          await page.setViewportSize({ width: viewport.width, height: 600 });
          await expectFixedPaneFooter(detailsPane(page));
          await page.setViewportSize(viewport);
        }
        await tabTo(editor.getByRole("button", { name: "Cancel", exact: true }));
        await page.keyboard.press("Enter");
        await expect(editor).toBeHidden();
        evidence.push({ pane: title, keyboardReachable: "PASS", visibleFocus: "PASS" });
      } else if (title === "Retire scope" || title === "Project phases") {
        // The retirement review and the phase list are pane activities too (D-137 slice 10). The review focuses its
        // destructive warning; the list focuses its first Edit action.
        const editor = paneEditor(page, title);
        await expect(editor).toBeVisible();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        if (title === "Retire scope") {
          await expect(editor.locator(".editing-notice--destructive")).toBeFocused();
          await expect(editor).toContainText("checked at Saved state");
          await page.setViewportSize({ width: viewport.width, height: 600 });
          await expectFixedPaneFooter(detailsPane(page));
          await page.setViewportSize(viewport);
        } else await expect(editor.getByRole("button", { name: /^Edit / }).first()).toBeFocused();
        await expect(editor.locator(".pane-editor__footer").getByRole("button")).toHaveText(title === "Retire scope"
          ? ["Refresh preview", "Cancel", "Confirm retirement"] : ["Close", "Add phase"]);
        await tabTo(editor.getByRole("button", { name: title === "Retire scope" ? "Cancel" : "Close", exact: true }));
        await page.keyboard.press("Enter");
        await expect(editor).toBeHidden();
        evidence.push({ pane: title, keyboardReachable: "PASS", visibleFocus: "PASS" });
      } else {
        await expect(page.getByRole("dialog", { name: title, exact: true })).toBeVisible();
        await boundary(title); await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      }
      await expect(returnFocus).toBeFocused();
    }
    const project = await choose("DEMO-EDIT-A11Y");
    await landmarks();
    for (const [menu, item, title] of [
      ["Profile", "Your name", "Your name"], ["Help", "About ScopeΣ", "About ScopeΣ"],
      ["Settings", "Download backup", "Download backup"], ["Help", "Guided tour", "Start guided tour"],
    ] as const) {
      const trigger = appMenuButton(page, menu);
      await activate(trigger);
      await expect(page.getByRole("group", { name: menu, exact: true })).toBeVisible();
      await modal(button(item), title, trigger);
    }
    // Item details open in the docked, non-modal pane (ADR-075 §3): keyboard opening focuses the active tab,
    // Escape from inside closes it and returns focus to the row; no dialog is involved.
    await openRow("1.1 Control logic");
    await expect(detailsPane(page).getByRole("heading", { name: "Control logic", level: 2, exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(detailsPane(page).getByRole("tab", { name: "Overview", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(detailsPane(page)).toHaveCount(0);
    await expect(page.getByRole("row", { name: "1.1 Control logic", exact: true })).toBeFocused();
    await expect(page.getByRole("row", { name: /Control logic/ })).toHaveAttribute("aria-selected", "true");
    await expect(button("Control logic")).toHaveCSS("text-decoration-style", "double");
    await activate(page.locator(".demand-summary > summary"));
    await tabTo(page.getByRole("region", { name: "Project phase-scoped demand", exact: true }));
    await page.keyboard.press("ArrowDown");
    if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/fte-focus-${viewport.width}-${viewport.theme}.png` });
    await activate(page.locator(".demand-summary > summary"));
    await activate(button("Estimates")); await landmarks();
    await expect(button("Estimates")).toHaveAttribute("aria-pressed", "true");
    await activate(button("Scope"));
    const viewing = modeButton(page, "Viewing");
    await tabTo(viewing); await page.keyboard.press("Space");
    const modeChoices = page.getByRole("group", { name: "Mode", exact: true });
    const viewChoice = modeChoices.getByRole("button", { name: "Viewing", exact: true });
    const editChoice = modeChoices.getByRole("button", { name: "Editing", exact: true });
    await expect(viewChoice).toBeFocused();
    await expect(viewChoice).toHaveAttribute("aria-pressed", "true");
    for (const [key, choice] of [["ArrowDown", editChoice], ["ArrowUp", viewChoice], ["End", editChoice], ["Home", viewChoice]] as const) {
      await page.keyboard.press(key); await expect(choice).toBeFocused(); await visibleFocus();
    }
    await page.keyboard.press("Escape"); await expect(viewing).toBeFocused();
    await page.keyboard.press("Enter"); await expect(viewChoice).toBeFocused();
    await page.keyboard.press("ArrowDown"); await expect(editChoice).toBeFocused();
    await page.keyboard.press("Enter"); await expectMode(page, "Editing");
    await activate(changeSetButton(page));
    const chooser = changeSetChooser(page);
    await expect(chooser).toBeVisible();
    const change = chooser.getByRole("radio", { name: "EDITING-SETUP", exact: true });
    const radios = chooser.getByRole("radio");
    await expect(radios.first()).toBeFocused();
    for (let index = 0; index < await radios.count(); index++) {
      if (await change.evaluate(node => node === document.activeElement)) break;
      await page.keyboard.press("ArrowDown");
    }
    await expect(change).toBeFocused();
    await page.keyboard.press("Space");
    await expect(change).toBeChecked();
    await activate(chooser.getByRole("button", { name: "Use Change Set", exact: true }));
    await expect(chooser).toBeHidden();
    await expect(changeSetButton(page)).toBeFocused();
    await expectWorkingChangeSet(page, "EDITING-SETUP");
    // Project actions live in the project switcher (D-137); their modals return focus to its trigger.
    for (const [name, title] of [
      ["Hide from project list…", "Hide project"], ["New project…", "Create project"], ["Import project…", "Import project"], ["Refresh from file…", "Refresh from file"],
    ]) {
      await activate(projectSwitcher(page));
      await modal(projectSwitcherPopup(page).getByRole("button", { name: name!, exact: true }), title!, projectSwitcher(page));
    }
    for (const [kind, title] of [["Group", "Add group"], ["Work package", "Add work package"]]) {
      await activate(button("Add"));
      await modal(addMenuItem(page, kind as "Group" | "Work package", "at top level"), title!, button("Add"));
    }
    for (const [name, title] of [["Edit item", "Edit item"], ["Edit estimate", "Edit estimate"], ["Retire item", "Retire scope"]]) {
      await openRow("1.1 Control logic");
      // The editors open from the docked details pane, which stays; focus returns to the pane action (ADR-075 §5.3).
      await modal(detailsPane(page).getByRole("button", { name: name!, exact: true }), title!);
    }
    await activate(changeSetButton(page));
    await modal(changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }), "New Change Set");
    await activate(changeSetChooser(page).getByRole("button", { name: "Cancel", exact: true }));
    await expect(changeSetButton(page)).toBeFocused();
    for (const [name, title] of [["Project setup", "Project setup"], ["Phases", "Project phases"]]) await modal(button(name!), title!);

    // Editors that replace their parent modal must return to a logical parent control.
    await activate(button("Project setup"));
    for (const action of ["Rename", "Retire"]) {
      const opener = page.getByRole("dialog").getByRole("button", { name: new RegExp(`^${action} `) }).first();
      const name = await opener.getAttribute("aria-label");
      await activate(opener); await boundary(`${action} choice`);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "Project setup", exact: true })).toBeVisible();
      // Parent is remounted; focus stays confined, and its original action is reachable.
      expect(await page.getByRole("dialog").evaluate(node => node.contains(document.activeElement))).toBe(true);
      await tabTo(page.getByRole("button", { name: name!, exact: true }));
    }
    await page.keyboard.press("Escape"); await expect(button("Project setup")).toBeFocused();
    // The phase editor replaces the phase list in the pane (D-137 slice 10). Escape is its cancel request: it returns
    // to the list with focus on the launching Edit action; the list's Escape then returns to the Phases launcher.
    await activate(button("Phases"));
    const phaseEdit = paneEditor(page, "Project phases").getByRole("button", { name: /^Edit / }).first();
    await activate(phaseEdit);
    const phaseEditor = paneEditor(page, "Edit phase");
    await expect(phaseEditor.getByLabel("Phase name", { exact: true })).toBeFocused();
    await tabTo(phaseEditor.getByLabel("Start date", { exact: true }));
    if (process.env.BROWSER_EVIDENCE_DIR && !captured.has("date")) {
      captured.add("date");
      await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/date-focus-${viewport.width}-${viewport.theme}.png` });
    }
    await visibleFocus();
    await tabTo(phaseEditor.getByRole("button", { name: "Cancel", exact: true }));
    await page.setViewportSize({ width: viewport.width, height: 600 });
    await expectFixedPaneFooter(detailsPane(page));
    await page.setViewportSize(viewport);
    await page.keyboard.press("Escape");
    await expect(phaseEditor).toHaveCount(0);
    await expect(phaseEdit).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(paneEditor(page, "Project phases")).toHaveCount(0);
    await expect(button("Phases")).toBeFocused();
    evidence.push({ pane: "Edit phase", keyboardReachable: "PASS", visibleFocus: "PASS" });

    const download = page.waitForEvent("download", { timeout: 10_000 });
    await activate(button("Export")); await activate(button("Project file (.json)")); await download;
    await expect(page.getByRole("status").filter({ hasText: "Export download started." })).toHaveText("Export download started.");
    await expect(button("Export")).toBeFocused();
    await page.route(`**/api/projects/${project.id}/export`, route => route.fulfill({ status: 503, json: { error: { message: "Synthetic export unavailable" } } }));
    await activate(button("Export")); await activate(button("Project file (.json)")); await expect(page.locator(".message-stack").getByRole("alert")).toContainText("Synthetic export unavailable"); // D-137 message stack
    await expect(button("Export")).toBeFocused();
    await page.unroute(`**/api/projects/${project.id}/export`);
    await page.route(`**/api/projects/${project.id}/export`, route => route.fulfill({
      headers: { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="SYNTHETIC-seq1.scopesigma.json"', "X-ScopeSigma-Export-Warnings": '["SIZE_LIMIT_EXCEEDED"]' }, body: "{}",
    }));
    const warningDownload = page.waitForEvent("download", { timeout: 10_000 });
    await activate(button("Export")); await activate(button("Project file (.json)")); await warningDownload;
    await expect(page.locator(".project-export-action").getByRole("status")).toBeEmpty();
    await expect(page.getByRole("status").filter({ hasText: "Export download started." })).toHaveCount(1);
    await expect(page.getByRole("status").filter({ hasText: "Export download started." })).toContainText("is larger than the import limits");
    await page.unroute(`**/api/projects/${project.id}/export`);
    await activate(modeButton(page, "Editing"));
    await expect(page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: "Viewing", exact: true })).toBeFocused();
    await page.keyboard.press("Enter"); await expectMode(page, "Viewing");
    await choose("DEMO-PLAN"); await activate(button("Plan")); await landmarks();
    await expect(button("Plan")).toHaveAttribute("aria-pressed", "true");
    await activate(page.locator(".plan-records > summary"));
    await tabTo(page.getByRole("region", { name: "Recorded phase table, scroll horizontally" }));
    await page.keyboard.press("ArrowRight");
    await activate(button("Scope"));
    await choose("DEMO-M5"); await activate(button("Baselines")); await landmarks();
    await expect(page.getByTestId("delta-net")).toHaveText("+97.5");
    const summary = page.getByRole("tab", { name: "Summary", exact: true });
    await tabTo(summary);
    for (const name of ["Work packages", "Components", "Phases", "Resources", "Change Sets", "Summary"]) {
      await page.keyboard.press("ArrowRight");
      await expect(page.getByRole("tab", { name, exact: true })).toBeFocused();
      await expect(page.getByRole("tab", { name, exact: true })).toHaveAttribute("aria-selected", "true");
      await visibleFocus();
    }
    // Contributions and Baseline details open in the docked, non-modal pane (D-137 slice 13b): the heading takes
    // focus, the pane's controls are keyboard reachable, Escape from inside closes it and returns focus.
    async function paneActivity(launcher: Locator, region: Locator) {
      await activate(launcher);
      await expect(region).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(region.getByRole("heading", { level: 2 })).toBeFocused();
      await tabTo(region.locator("footer").getByRole("button", { name: "Close", exact: true }));
      await page.keyboard.press("Escape");
      await expect(detailsPane(page)).toHaveCount(0);
      await expect(launcher).toBeFocused();
    }
    const contribution = page.locator(".delta-panel .text-action").first();
    await paneActivity(contribution, detailsPane(page).locator(".delta-ledger"));
    await activate(page.locator(".baseline-library > summary"));
    await paneActivity(page.getByRole("button", { name: /^Inspect / }).first(), detailsPane(page).locator(".baseline-details"));
    await activate(button("Scope"));
    await activate(page.getByRole("button", { name: "Viewing: switch to Editing", exact: true }));
    await expect(modeButton(page, "Editing")).toBeVisible();
    await activate(button("Baselines"));
    await modal(button("Create baseline"), "Create whole-project baseline"); // clean only; draft Escape decision unchanged
    // Export ▾ → Open customer report (new tab): a link in the menu, reached with ↓ after Enter opens the menu.
    await activate(button("Export"));
    const reportLink = page.getByRole("link", { name: "Open customer report (new tab)", exact: true });
    await expect(reportLink).toBeFocused(); await visibleFocus();
    const opened = page.context().waitForEvent("page"); await page.keyboard.press("Enter"); const report = await opened;
    await expect(report.locator("h1")).toHaveCount(1);
    await expect(report.getByRole("main")).toHaveCount(1);
    const contentLabels = ["Headline and totals", "Notes", "What changed the total",
      "Where it changed · largest work-package changes (up to five)", "Detail tables",
      "Values at saved baselines", "Group values at saved baselines"];
    const contents = report.getByRole("group", { name: "Report contents", exact: true });
    for (const control of [report.getByRole("button", { name: "Print or save as PDF" }), report.getByRole("link", { name: "Download Excel (.xlsx)" }),
      report.getByLabel("Branch depth"), report.getByLabel("Include internal reasons"),
      ...contentLabels.map(name => contents.getByRole("checkbox", { name, exact: true })),
      report.getByRole("button", { name: "Apply options" })]) {
      await report.keyboard.press("Tab"); await expect(control).toBeFocused();
      expect(await control.evaluate(node => node.matches(":focus-visible") && getComputedStyle(node).outlineStyle !== "none")).toBe(true);
    }
    evidence.push({ workflow: "Customer report", tabOrder: ["Print", "Excel", "Branch depth", "Internal reasons", ...contentLabels, "Apply"].join(" → "), visibleFocus: "PASS" });
    await report.close();
    // Read-only admin UI fixture; no real session or destructive operation.
    await page.route("**/api/admin/status", route => route.fulfill({ json: { configured: true } }));
    await page.route("**/api/admin/session", route => route.fulfill({ json: { token: "e4-ui-only" } }));
    await page.route("**/api/admin/projects", route => route.fulfill({ json: { projects: [{ ...project, hidden: true,
      createdAt: "2026-11-04T00:00:00Z", rowCounts: Object.fromEntries(projectPurgeTables.map(table => [table, 0])), baselines: [] }], purges: [] } }));
    await page.goto("/admin");
    await tabTo(page.getByLabel("Admin password", { exact: true })); await page.keyboard.insertText("ui-only");
    await activate(button("Enter super admin"));
    await modal(button("Purge…"), "Purge project");
    expect(errors).toEqual([]);
    const directory = process.env.BROWSER_EVIDENCE_DIR;
    if (directory) {
      await mkdir(directory, { recursive: true });
      await writeFile(`${directory}/keyboard-${viewport.width}-${viewport.theme}.json`, JSON.stringify({ viewport, evidence, errors }, null, 2));
      await page.screenshot({ path: `${directory}/keyboard-${viewport.width}-${viewport.theme}.png` });
    }
    await testInfo.attach("keyboard", { body: JSON.stringify(evidence), contentType: "application/json" });
  });
}


test("E-4 empty and failed directory retain the page heading and alert", async ({ page }) => {
  await page.route("**/api/projects", route => route.fulfill({ json: [] }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No projects yet", level: 1 })).toBeVisible();
  await expect(page.locator("h1")).toHaveCount(1);
  await page.route("**/api/projects", route => route.fulfill({ status: 422, json: { error: { message: "Synthetic directory unavailable" } } }));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Projects could not be loaded", level: 1 })).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Synthetic directory unavailable");
});

test("E-4 loading and failed views retain one page heading and announce their state", async ({ page }) => {
  await page.goto("/");
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const project = projects.find(project => project.code === "DEMO-PLAN")!;
  await selectProject(page, project.id);
  await expect(page.getByRole("heading", { name: "Scope", level: 1, exact: true })).toBeVisible();
  for (const view of [
    { button: "Plan", path: "plan", loading: "Loading phase plan…", failed: "Plan could not be loaded" },
    { button: "Baselines", path: "baselines", loading: "Loading baselines…", failed: "Baselines" },
  ]) {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/projects/${project.id}/${view.path}`, async route => {
      await pending;
      await route.fulfill({ status: 422, json: { error: { message: "Synthetic view unavailable" } } });
    });
    await page.getByRole("button", { name: view.button, exact: true }).click();
    try {
      await expect(page.getByRole("status").getByRole("heading", { name: view.loading, level: 1 })).toBeVisible();
      await expect(page.locator("h1")).toHaveCount(1);
    } finally { release(); }
    await expect(page.getByRole("heading", { name: view.failed, level: 1, exact: true })).toBeAttached();
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.getByRole("main").getByRole("alert")).toContainText("Synthetic view unavailable");
  }
});

for (const removeSelected of [false, true]) test(`E-4 confirmed hide restores focus after delayed refresh${removeSelected ? " with picker fallback" : ""}`, async ({ page }) => {
  await page.goto("/");
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const project = projects.find(project => project.code === "DEMO-EDIT-A11Y")!;
  await selectProject(page, project.id);
  await expect(page.getByRole("heading", { name: "Scope", level: 1, exact: true })).toBeVisible();
  const reach = async (target: Locator) => {
    const key = await target.evaluate(element => document.activeElement !== document.body
      && !!(document.activeElement!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING) ? "Shift+Tab" : "Tab");
    for (let index = 0; index < 100; index++) {
      if (await target.evaluate(element => element === document.activeElement)) return;
      await page.keyboard.press(key);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
    }
    throw new Error("Hide workflow control was not keyboard reachable");
  };
  await reach(modeButton(page, "Viewing"));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: "Viewing", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: "Editing", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expectMode(page, "Editing");
  let submissions = 0;
  let release!: () => void, refreshing!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const refreshStarted = new Promise<void>(resolve => { refreshing = resolve; });
  await page.route(`**/api/projects/${project.id}/visibility`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    expect(route.request().postDataJSON()).toMatchObject({ hidden: true, expectedHidden: false });
    submissions++;
    await route.fulfill({ json: { hidden: true } }); // No shared fixture is changed.
  });
  await page.route("**/api/projects", async route => {
    refreshing(); await pending;
    await route.fulfill({ json: removeSelected ? projects.filter(item => item.id !== project.id)
      : projects.map(item => item.id === project.id ? { ...item, hidden: true } : item) });
  });
  await reach(projectSwitcher(page));
  await page.keyboard.press("Enter");
  await reach(projectSwitcherPopup(page).getByRole("button", { name: "Hide from project list…", exact: true }));
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Hide project", exact: true });
  await reach(dialog.getByRole("button", { name: "Hide project", exact: true }));
  await page.keyboard.press("Enter");
  await refreshStarted;
  try {
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Hiding…", exact: true })).toBeDisabled();
    // The Hide launcher sits in the closed switcher popup behind the modal, so it cannot be pressed again.
    await expect(projectSwitcherPopup(page)).toHaveCount(0);
  } finally { release(); }
  await expect(dialog).toHaveCount(0);
  // Focus returns to the switcher trigger, the dialog's opener, also when the refresh removed the project.
  const returned = projectSwitcher(page);
  await expect(returned).toBeEnabled(); await expect(returned).toBeFocused();
  expect(await returned.evaluate(node => node.matches(":focus-visible") && getComputedStyle(node).outlineStyle !== "none")).toBe(true);
  if (!removeSelected) await expectSelectedProject(page, project.id);
  expect(submissions).toBe(1);
  const unchanged: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  expect(unchanged.find(item => item.id === project.id)?.hidden).toBe(false);
});
