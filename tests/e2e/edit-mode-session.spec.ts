import { chooseChangeSet, expectWorkingChangeSet, createChangeSet, changeSetButton, changeSetChooser, paneEditor } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { actorStatus, editingBar, enterEditMode, enterViewMode, expectMode, fieldHelpToggle, modeDisabledReason, modeMenu, openYourName, setFieldHelp } from "./app-bar";
import { expect, test, type Page } from "./attributed-test";
import { mkdir } from "node:fs/promises";
import type { EditingCommand, EditingSnapshot } from "../../src/contracts/editing";
import { chooseProjectAction, closeProjectSwitcher, listedProjectIds, projectAction, projectSwitcher, selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { createPracticeProject, editingSnapshot, paneSplitter, savedNotice } from "./browser-helpers";

async function expectEditing(page: Page, name = "EDITING-SETUP") {
  await expectMode(page, "Editing");
  await expect(editingBar(page)).toBeVisible();
  await expectWorkingChangeSet(page, name);
  await expect(page.getByRole("contentinfo", { name: "Status bar" }).getByTestId("status-mode")).toHaveText("Editing");
}
async function expectView(page: Page, paused = false) {
  await expectMode(page, paused ? "Editing paused" : "Viewing");
  await expect(editingBar(page)).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Editing tools" })).toHaveCount(0);
}

test("Baselines keeps Editing and read-only Contributions usable at 1280×720", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  const projects: { id: string; code: string }[] = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find(project => project.code === "DEMO-M5")!.id);
  await enterEditMode(page);
  await page.getByRole("button", { name: "Baselines", exact: true }).click();
  await expectMode(page, "Editing");
  await expect(page.getByTestId("delta-reconciled")).toContainText("The change adds up exactly");
  await expect(page.getByRole("group", { name: "Editing tools" })).toHaveCount(0);
  await page.getByRole("button", { name: "View all contributions", exact: true }).click();
  await expect(detailsPane(page)).toBeVisible();
  const splitter = paneSplitter(page);
  await splitter.focus();
  await page.keyboard.press("End"); // Real pane resize leaves the workspace at its minimum width.
  await expect(page.getByRole("button", { name: "Create baseline", exact: true })).toBeInViewport();
  if (process.env.BROWSER_EVIDENCE_DIR) {
    await mkdir(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
    await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/baselines-editing-pane-open-1280.png` });
  }
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`Edit session persists through saves, closes and views at ${viewport.width}`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    await page.goto("/");
    const projectId = await createPracticeProject(page);
    // The project switcher shows the selected project's name in View mode (D-137 replaced the PROJECT label).
    await expect(projectSwitcher(page).locator(".project-switcher__name")).toHaveText("Guided tour practice · synthetic");
    const state = () => editingSnapshot(page, projectId);
    const initial = await state(), changeSetId = initial.changeSets.find(change => change.code === "EDITING-SETUP")!.id;
    const control = initial.items.find(item => item.values.title === "Control logic")!;
    const saves: EditingCommand[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && request.url().endsWith(`/api/projects/${projectId}/editing`)) saves.push(request.postDataJSON());
    });
    await enterEditMode(page);
    await chooseChangeSet(page, changeSetId);
    await expect(editingBar(page)).toBeVisible();
    const projectSelect = await projectSwitcher(page).boundingBox();
    const headerStatus = await page.locator(".header-status").boundingBox();
    expect(projectSelect).not.toBeNull(); expect(headerStatus).not.toBeNull();
    expect(projectSelect!.width).toBeGreaterThanOrEqual(140);
    expect(projectSelect!.x + projectSelect!.width).toBeLessThanOrEqual(headerStatus!.x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
    // D-099 field-help preference and D-100 Edit intent remain independent.
    const fieldHelp = await fieldHelpToggle(page);
    await expect(fieldHelp).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await setFieldHelp(page, false);
    await expect(page.getByRole("button", { name: /^Help: / })).toHaveCount(0);
    await expectEditing(page);
    await setFieldHelp(page, true);
    await expectEditing(page);
    await page.getByRole("button", { name: "Control logic", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await page.getByLabel("Title", { exact: true }).fill("First consecutive edit");
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    await expect(paneEditor(page, "Edit item")).toHaveCount(0);
    await expectEditing(page);
    await expect(savedNotice(page)).toBeVisible();
    // No mode toggle or Change Set reselection between these two real commits.
    await page.getByRole("button", { name: "First consecutive edit", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("First consecutive edit");
    await page.getByLabel("Title", { exact: true }).fill("Second consecutive edit");
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    await expect(paneEditor(page, "Edit item")).toHaveCount(0);
    await expectEditing(page);
    const after = await state(), revised = after.items.find(item => item.id === control.id)!;
    expect(after.sequence).toBe(initial.sequence + 2);
    expect(revised.revisionNumber).toBe(control.revisionNumber + 2);
    expect(revised.values.title).toBe("Second consecutive edit");
    const revisions = saves.filter(command => command.action === "scope.revise");
    expect(revisions).toHaveLength(2);
    expect(revisions.map(command => command.changeSetId)).toEqual([changeSetId, changeSetId]);
    expect(revisions[0]!.baseRevisionId).toBe(control.revisionId);
    expect(revisions[1]!.baseRevisionId).not.toBe(control.revisionId);

    // Every editor's clean cancel/close preserves the same session and reason.
    for (const action of ["Edit item", "Edit estimate", "Phases", "Project setup", "New project…", "New Change Set", "Group", "Work package", "Retire item"]) {
      // New project moved into the project switcher (D-137).
      if (action === "New project…") await chooseProjectAction(page, action);
      else if (action === "Group" || action === "Work package") await addScopeItem(page, action, "at top level");
      else if (["Edit item", "Edit estimate", "Retire item"].includes(action)) {
        await page.getByRole("button", { name: "Second consecutive edit", exact: true }).click();
        await detailsPane(page).getByRole("button", { name: action, exact: true }).click();
      }
      else if (action === "New Change Set") {
        await changeSetButton(page).click();
        await changeSetChooser(page).getByRole("button", { name: action, exact: true }).click();
      } else await page.getByRole("button", { name: action, exact: true }).click();
      const paneTitle = action === "Group" ? "Add group" : action === "Work package" ? "Add work package"
        : action === "Phases" ? "Project phases" : action === "Retire item" ? "Retire scope" : action;
      // The phase list and the retirement review are pane activities too (D-137 slice 10); the list closes with Close.
      const paneActivity = ["Edit item", "Edit estimate", "New Change Set", "Group", "Work package", "Phases", "Retire item"].includes(action);
      const editor = paneActivity ? paneEditor(page, paneTitle) : page.getByRole("dialog");
      await editor.getByRole("button", { name: action === "Phases" ? "Close" : "Cancel", exact: true }).click();
      await expect(editor).toBeHidden();
      if (action === "New Change Set") {
        await changeSetChooser(page).getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(changeSetChooser(page)).toBeHidden();
      }
      await expectEditing(page);
    }
    await page.getByRole("button", { name: "Second consecutive edit", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await page.getByLabel("Title", { exact: true }).fill("Discard this draft");
    await detailsPane(page).getByRole("button", { name: "Close details", exact: true }).click();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expectEditing(page);

    // New Change Sets become visible selections; existing choices stay changeable.
    await createChangeSet(page, { code: "NEXT-SESSION-REASON", internal: "Different reason for the next save" });
    await expect(paneEditor(page, "New Change Set")).toHaveCount(0);
    const nextChangeSetId = (await state()).changeSets.find(change => change.code === "NEXT-SESSION-REASON")!.id;
    await expectEditing(page, "NEXT-SESSION-REASON");
    await page.getByRole("button", { name: "Second consecutive edit", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await page.getByLabel("Description", { exact: true }).fill("Saved under the newly selected reason");
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    await expect(paneEditor(page, "Edit item")).toHaveCount(0);
    await expectEditing(page, "NEXT-SESSION-REASON");
    expect(saves.filter(command => command.action === "scope.revise").at(-1)!.changeSetId).toBe(nextChangeSetId);
    await chooseChangeSet(page, changeSetId);

    await page.getByRole("button", { name: "Estimates", exact: true }).click();
    await expectEditing(page);
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await expectEditing(page);
    for (const view of ["Plan", "Baselines"]) {
      await page.getByRole("button", { name: view, exact: true }).click();
      if (view === "Plan") {
        await expectView(page, true);
        await expect(modeMenu(page)).toBeDisabled();
        await expect(modeDisabledReason(page)).toHaveText("Plan is read-only");
        await expect(page.locator(".message-stack").getByText("Editing is paused on this read-only tab.", { exact: false })).toBeVisible();
        await expect(page.getByRole("contentinfo", { name: "Status bar" }).getByTestId("status-mode")).toHaveText("Editing paused");
      } else {
        await expectMode(page, "Editing");
        await expect(modeMenu(page)).toBeEnabled();
        await page.getByRole("button", { name: "Create baseline", exact: true }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
        await page.getByRole("button", { name: "Create baseline", exact: true }).click();
        await page.getByLabel("Baseline name", { exact: true }).fill("Persistent Edit session");
        await page.getByRole("button", { name: "Validate project", exact: true }).click();
        await expect(page.getByRole("button", { name: "Confirm creation", exact: true })).toBeEnabled();
        await page.getByRole("button", { name: "Confirm creation", exact: true }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(savedNotice(page)).toBeVisible();
      }
      await page.getByRole("button", { name: "Scope", exact: true }).click();
      await expectEditing(page);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await expect(await fieldHelpToggle(page)).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await page.locator(".app-header").evaluate(header => {
      const boxes = [...header.children].map(child => child.getBoundingClientRect());
      return boxes.every((box, index) => box.left >= 0 && box.right <= innerWidth
        && (index === 0 || box.left >= boxes[index - 1]!.right));
    })).toBe(true);
    if (process.env.BROWSER_EVIDENCE_DIR) {
      await mkdir(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
      await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/edit-session-${viewport.width}.png` });
    }
    await enterViewMode(page);
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await expectView(page);
    await enterEditMode(page);
    const otherProjectId = (await listedProjectIds(page)).find(value => value !== projectId);
    await selectProject(page, otherProjectId!);
    await expectView(page);
    await selectProject(page, projectId);
    await expectView(page);
    await enterEditMode(page);
    await expect(editingBar(page)).toContainText("Reason for change: none chosen yet");
    await chooseChangeSet(page, changeSetId);
    await page.getByRole("button", { name: "Second consecutive edit", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    const other = await context.newPage();
    await other.goto("/");
    await other.evaluate(() => localStorage.removeItem("scopesigma:local-actor"));
    await expectView(page);
    await expect(paneEditor(page, "Edit item")).toBeHidden();
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await expectView(page);
    // Profile loss while paused must clear the saved intent too.
    await openYourName(page);
    await page.getByRole("dialog").getByLabel("Your name", { exact: true }).fill("Restored session author");
    await page.getByRole("button", { name: "Save name", exact: true }).click();
    await expectView(page);
    await enterEditMode(page);
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    await other.evaluate(() => localStorage.clear());
    await expect(await actorStatus(page)).toHaveText("Name required to edit");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await expectView(page);
    await other.close();
  });
}

for (const kind of ["item", "estimate"] as const) {
  test(`details pane ${kind} waits for the saved editing revision, including stale refresh recovery`, kind === "estimate" ? { tag: "@core" } : {}, async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto("/");
    const projectId = await createPracticeProject(page);
    const endpoint = `/api/projects/${projectId}/editing`;
    const initial = await editingSnapshot(page, projectId);
    const changeSetId = initial.changeSets.find(change => change.code === "EDITING-SETUP")!.id;
    const control = initial.items.find(item => item.values.title === "Control logic")!;
    const commands: EditingCommand[] = [];
    const statuses: number[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && request.url().endsWith(endpoint)) commands.push(request.postDataJSON());
    });
    page.on("response", response => {
      if (response.request().method() === "POST" && response.url().endsWith(endpoint)) statuses.push(response.status());
    });
    await enterEditMode(page);
    await chooseChangeSet(page, changeSetId);
    await page.getByRole("button", { name: "Control logic", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: `Edit ${kind}`, exact: true }).click();
    const fillAndSave = async (save: number) => {
      if (kind === "item") await page.getByLabel("Description", { exact: true }).fill(`Drawer save ${save}`);
      else {
        await page.getByLabel("Direct expected effort · h", { exact: true }).fill(String(40 + save));
        await page.getByLabel("Allocation 1 hours", { exact: true }).fill(String(40 + save));
        await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
      }
      await page.getByRole("button", { name: `Save ${kind}`, exact: true }).click();
      await expect(kind === "item" ? paneEditor(page, "Edit item") : paneEditor(page, "Edit estimate")).toBeHidden();
    };
    let release!: () => void, held!: () => void, releaseCatchUp!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const responseHeld = new Promise<void>(resolve => { held = resolve; });
    const catchUpHold = new Promise<void>(resolve => { releaseCatchUp = resolve; });
    let gets = 0;
    await page.route(`**${endpoint}`, async route => {
      if (route.request().method() !== "GET") { await route.continue(); return; }
      gets++;
      if (gets !== 1) { await catchUpHold; await route.continue(); return; }
      held(); await hold;
      // Even a completed GET must not unlock editors if its sequence predates the save.
      await route.fulfill({ json: initial });
    });
    try {
      await fillAndSave(1);
      await responseHeld;
      await expectEditing(page); // This helper deliberately does not wait for editor readiness.
      await expect(await projectAction(page, "New project…")).toBeDisabled();
      await expect(await projectAction(page, "Import project…")).toBeDisabled();
      await closeProjectSwitcher(page);
      const entryPoints = ["Add", "Phases", "Project setup"];
      await expect(changeSetButton(page)).toBeDisabled();
      for (const name of entryPoints) {
        await expect(page.getByRole("button", { name, exact: true })).toBeDisabled();
      }
      await page.getByRole("button", { name: "Control logic", exact: true }).click();
      const drawer = detailsPane(page);
      for (const name of ["Edit item", "Edit estimate", "Retire item"]) await expect(drawer.getByRole("button", { name, exact: true })).toBeDisabled();
      // Dispatch a click too: an attempted quick reopen cannot mount a stale form.
      await drawer.getByRole("button", { name: `Edit ${kind}`, exact: true }).dispatchEvent("click");
      await expect(drawer.getByRole("tab", { name: "Overview", exact: true })).toBeVisible();
      const staleRead = page.waitForResponse(response => response.request().method() === "GET" && response.url().endsWith(endpoint));
      release();
      expect((await (await staleRead).json()).sequence).toBe(initial.sequence);
      // The automatic catch-up GET proves the stale response was processed.
      // Hold it too so readiness cannot race these assertions.
      await expect.poll(() => gets).toBe(2);
      await expect(page.getByTestId("status-snapshot")).toHaveText(`Saved state ${initial.sequence + 1}`);
      await expect(page.getByText("Refreshing editing data…", { exact: true })).toBeVisible();
      // The completed stale read still leaves every entry point locked.
      await expect(changeSetButton(page)).toBeDisabled();
      for (const name of entryPoints) await expect(page.getByRole("button", { name, exact: true, includeHidden: true })).toBeDisabled();
      for (const name of ["Edit item", "Edit estimate", "Retire item"]) await expect(drawer.getByRole("button", { name, exact: true })).toBeDisabled();
      await drawer.getByRole("button", { name: `Edit ${kind}`, exact: true }).dispatchEvent("click");
      await expect(drawer.getByRole("tab", { name: "Overview", exact: true })).toBeVisible();
      await expect((kind === "item" ? paneEditor(page, "Edit item") : paneEditor(page, "Edit estimate"))).toHaveCount(0);
      await drawer.getByRole("button", { name: "Close details", exact: true }).click();
      const freshRead = page.waitForResponse(response => response.request().method() === "GET" && response.url().endsWith(endpoint));
      releaseCatchUp();
      const afterFirst: EditingSnapshot = await (await freshRead).json();
      expect(afterFirst.sequence).toBe(initial.sequence + 1);
      const revised = afterFirst.items.find(item => item.id === control.id)!;
      const firstRevision = kind === "item" ? revised.revisionId : revised.estimate!.revisionId;
      await page.getByRole("button", { name: "Control logic", exact: true }).click();
      await drawer.getByRole("button", { name: `Edit ${kind}`, exact: true }).click();
      await fillAndSave(2);
      await expectEditing(page);
      const saves = commands.filter(command => command.action === "scope.revise" || command.action === "estimate.revise");
      expect(saves).toHaveLength(2);
      expect(saves[1]!.baseRevisionId).toBe(firstRevision);
      expect(statuses).not.toContain(409);
      expect(statuses.every(status => status >= 200 && status < 300)).toBe(true);
      const after = await editingSnapshot(page, projectId);
      expect(after.sequence).toBe(initial.sequence + 2);
    } finally {
      release(); releaseCatchUp();
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}
