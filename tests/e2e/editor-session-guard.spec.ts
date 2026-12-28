import { chooseChangeSet, changeSetButton, changeSetChooser, paneEditor, retirementReview } from "./change-set";
import { addMenuItem } from "./grid-toolbar";
import { appMenuButton, enterEditMode, expectMode, modeMenu } from "./app-bar";
import { expect, test, type BrowserContext, type Page, type Route } from "./attributed-test";
import type { EditingSnapshot } from "../../src/contracts/editing";
import { expectSelectedProject, projectSwitcher, projectSwitcherPopup, selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { filterChip, setFilter } from "./filters";
import { editingSnapshot, primaryTab, savedNotice } from "./browser-helpers";

// D-137 / ADR-075 decision 4: one editor session with a transition guard.
// The item editor and the retirement review are non-modal pane activities. Real outside clicks exercise
// their navigation guard.
// Serial: the tests share DEMO-EDIT-GUARD and rename its items in order:
// "Control logic" → "Recovered by the guard" → "Checked after reload" →
// "Retried after failed reload" → "Inline retry" → "Left without checking";
// "Interface integration" → "Saved under the first name" → "Late completion".
test.describe.configure({ mode: "serial" });

const code = "DEMO-EDIT-GUARD";
type Sent = { body: Record<string, unknown>; actor: string | undefined };

async function open(page: Page) {
  await page.goto("/");
  const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
  const id = projects.find(project => project.code === code)!.id;
  await selectProject(page, id);
  await expect(page.getByRole("button", { name: "Engineering", exact: true })).toBeVisible();
  const snapshot: EditingSnapshot = await editingSnapshot(page, id);
  await enterEditMode(page);
  await chooseChangeSet(page, snapshot.changeSets[0]!.id);
  return id;
}
async function editItem(page: Page, title: string) {
  await page.getByRole("treegrid").getByRole("button", { name: title, exact: true }).click();
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  await expect(editor(page)).toBeVisible();
}
/** Record scope.revise commands with their actor header; lose (commit, then drop the response) the next `lose()` sends. */
async function recordSaves(page: Page, id: string) {
  const sent: Sent[] = [];
  let lost = 0, hold: Promise<void> | null = null;
  await page.route(`**/api/projects/${id}/editing`, async (route: Route) => {
    if (route.request().method() !== "POST" || route.request().postDataJSON().action !== "scope.revise") return route.continue();
    sent.push({ body: route.request().postDataJSON(), actor: route.request().headers()["x-scopesigma-actor-key"] });
    if (hold) await hold;
    if (lost > 0) { lost--; const response = await route.fetch(); expect(response.ok()).toBe(true); await route.abort("failed"); }
    else await route.continue();
  });
  return {
    sent,
    lose: (count = 1) => { lost = count; },
    hold: () => { let release!: () => void; hold = new Promise<void>(resolve => { release = resolve; }); return () => { hold = null; release(); }; },
  };
}
async function changeActorFromSecondPage(context: BrowserContext, displayName: string) {
  const other = await context.newPage();
  await other.goto("/");
  await other.evaluate(name => localStorage.setItem("scopesigma:local-actor", JSON.stringify({ actorKey: crypto.randomUUID(), displayName: name, email: "", initials: "" })), displayName);
  return other;
}
const planButton = (page: Page) => primaryTab(page, "Plan");
const guardDialog = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });
/**
 * Opens the project switcher and activates an option or project action beside the non-modal item editor.
 */
async function switcherChoose(page: Page, target: { project: string } | { action: string }) {
  await projectSwitcher(page).click();
  const popup = projectSwitcherPopup(page);
  await expect(popup).toBeAttached();
  await ("project" in target ? popup.locator(`[role=option][data-project-id="${target.project}"]`) : popup.getByRole("button", { name: target.action, exact: true })).click();
}
const editor = (page: Page) => paneEditor(page, "Edit item");
const editorAlert = (page: Page, text: string) => editor(page).getByRole("alert").filter({ hasText: text });
/** The mode menu trigger and its guarded Viewing action beside the item pane. */
const modeTrigger = (page: Page) => modeMenu(page);
async function chooseViewing(page: Page) {
  await modeTrigger(page).click();
  await page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: "Viewing", exact: true }).click();
}
const saved = (page: Page) => expect(savedNotice(page)).toBeVisible();

test("half-typed numeric text counts as unsaved in the editor and on unload", { tag: "@core" }, async ({ page }) => {
  await open(page); await editItem(page, "Control logic");
  const position = editor(page).getByLabel("Position", { exact: true });
  await position.fill("");
  await editor(page).getByRole("button", { name: "Cancel", exact: true }).click();
  const discard = editorAlert(page, "Discard unsaved changes?");
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(discard).toHaveCount(0);
  await expect(position).toHaveValue("");
  // Leaving the page asks too (the session owns beforeunload for its editors).
  const prompted = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  const dialog = await prompted;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
});

test("outside navigation asks for a dirty editor and leaves a clean editor at once", { tag: "@smoke" }, async ({ page }) => {
  await open(page); await editItem(page, "Control logic");
  const title = editor(page).getByLabel("Title", { exact: true });
  await title.fill("Guarded draft");
  await planButton(page).click();
  const guard = guardDialog(page, "Discard unsaved changes?");
  await expect(guard).toBeVisible();
  await expect(guard).toContainText("Your saved project will stay as it is.");
  await expect(guard.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(guard).toHaveCount(0);
  await expect(title).toHaveValue("Guarded draft");
  await expect(title).toBeFocused();
  await expect(planButton(page)).toHaveAttribute("aria-pressed", "false");

  // Escape on the guard is Keep editing too.
  await planButton(page).click();
  await expect(guard).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(guard).toHaveCount(0);
  await expect(editor(page)).toBeVisible();

  await planButton(page).click();
  await guard.getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(planButton(page)).toHaveAttribute("aria-pressed", "true");

  // Edit resumes on Scope. A clean form can leave at once.
  await primaryTab(page, "Scope").click();
  await editItem(page, "Control logic");
  await planButton(page).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Discard unsaved changes?" })).toHaveCount(0);
  await expect(planButton(page)).toHaveAttribute("aria-pressed", "true");
});

test("choosing another project in the switcher asks first; Keep editing returns focus to the editor (slice 4)", { tag: "@core" }, async ({ page }) => {
  const id = await open(page);
  const projects: Array<{ id: string; hidden: boolean }> = await (await page.request.get("/api/projects")).json();
  const otherProject = projects.find(project => project.id !== id && !project.hidden)!.id;
  await editItem(page, "Control logic");
  const title = editor(page).getByLabel("Title", { exact: true });
  await title.fill("Guarded from the switcher");
  await switcherChoose(page, { project: otherProject });
  const guard = guardDialog(page, "Discard unsaved changes?");
  await expect(guard).toBeVisible();
  await expect(projectSwitcherPopup(page)).toHaveCount(0);
  await expect(guard.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(guard).toHaveCount(0);
  await expect(title).toHaveValue("Guarded from the switcher");
  await expect(title).toBeFocused();
  await expectSelectedProject(page, id);
  // Discard and continue switches project and ends Edit (a project change returns to View).
  await switcherChoose(page, { project: otherProject });
  await guard.getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expectSelectedProject(page, otherProject);
  await expectMode(page, "Viewing");
});

test("a running save blocks with its reason; an unknown outcome retries the same request without a plain discard", { tag: "@core" }, async ({ page }) => {
  const id = await open(page); await editItem(page, "Control logic");
  const saves = await recordSaves(page, id);
  await editor(page).getByLabel("Title", { exact: true }).fill("Recovered by the guard");
  saves.lose(); const release = saves.hold();
  await editor(page).getByRole("button", { name: "Save item", exact: true }).click();
  await expect.poll(() => saves.sent.length).toBe(1);
  await planButton(page).click();
  const blocked = guardDialog(page, "Wait for the current operation");
  await expect(blocked).toContainText("Saving… Wait for it to finish, then try again.");
  await blocked.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(blocked).toHaveCount(0);
  // Focus stays inside the editor even though every control is disabled while saving.
  await expect.poll(() => editor(page).evaluate(dialog => dialog.contains(document.activeElement))).toBe(true);
  release();
  await expect(editor(page).getByRole("alert").first()).toBeVisible();

  await planButton(page).click();
  const unknown = guardDialog(page, "Save result unknown");
  await expect(unknown).toContainText("Leaving will not undo a save if it already went through.");
  await expect(unknown.getByRole("button")).toHaveText(["Reload and check", "Leave without checking", "Keep editing", "Retry save"]);
  await unknown.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await saved(page);
  expect(saves.sent).toHaveLength(2); expect(saves.sent[1]).toEqual(saves.sent[0]);
  // Retry keeps the user where they were; the requested transition stays undone.
  await expect(planButton(page)).toHaveAttribute("aria-pressed", "false");
});

test("Retry after a successful or a failed reload sends the same command, Change Set, request ID and actor", async ({ page }) => {
  const id = await open(page);
  const saves = await recordSaves(page, id);
  let failScope = false;
  await page.route(`**/api/projects/${id}/scope`, route => failScope
    ? route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "Scope temporarily unavailable", retryable: true } } }) : route.continue());

  await editItem(page, "Recovered by the guard");
  await editor(page).getByLabel("Title", { exact: true }).fill("Checked after reload");
  saves.lose();
  await editor(page).getByRole("button", { name: "Save item", exact: true }).click();
  await expect(editor(page).getByRole("alert").first()).toBeVisible();
  await planButton(page).click();
  await guardDialog(page, "Save result unknown").getByRole("button", { name: "Reload and check", exact: true }).click();
  const checked = guardDialog(page, "Project reloaded");
  await expect(checked).toContainText("Check if your change is now in the project.");
  await expect(page.getByRole("treegrid").getByRole("button", { name: "Checked after reload", exact: true })).toBeAttached();
  await expect(checked.getByRole("button")).toHaveText(["Reload and check", "Discard and continue", "Keep editing", "Retry save"]);
  await checked.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await saved(page);
  expect(saves.sent).toHaveLength(2); expect(saves.sent[1]).toEqual(saves.sent[0]);
  expect(saves.sent[0]!.actor).toBeTruthy();
  expect(saves.sent[1]!.body.changeSetId).toBe(saves.sent[0]!.body.changeSetId);

  saves.sent.length = 0;
  await editItem(page, "Checked after reload");
  await editor(page).getByLabel("Title", { exact: true }).fill("Retried after failed reload");
  saves.lose();
  await editor(page).getByRole("button", { name: "Save item", exact: true }).click();
  await expect(editor(page).getByRole("alert").first()).toBeVisible();
  await planButton(page).click();
  const unknown = guardDialog(page, "Save result unknown");
  failScope = true;
  await unknown.getByRole("button", { name: "Reload and check", exact: true }).click();
  await expect(unknown.getByRole("alert")).toBeVisible();
  await expect(unknown.getByRole("button", { name: "Leave without checking", exact: true })).toBeVisible();
  failScope = false;
  await unknown.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await saved(page);
  expect(saves.sent).toHaveLength(2); expect(saves.sent[1]).toEqual(saves.sent[0]);
});

test("inside the editor an unknown outcome refuses a changed proposal and offers Retry, Reload and check or Leave", async ({ page }) => {
  const id = await open(page);
  const saves = await recordSaves(page, id);
  await editItem(page, "Retried after failed reload");
  const title = editor(page).getByLabel("Title", { exact: true });
  await title.fill("Inline retry");
  saves.lose();
  await editor(page).getByRole("button", { name: "Save item", exact: true }).click();
  await expect(editor(page).getByRole("alert").first()).toBeVisible();
  // A changed proposal would get a new request ID and could duplicate the unknown save.
  await title.fill("Inline retry changed");
  await editor(page).getByRole("button", { name: "Save item", exact: true }).click();
  await expect(editor(page).getByRole("alert").filter({ hasText: "changed edits cannot be saved yet" })).toBeVisible();
  expect(saves.sent).toHaveLength(1);
  await title.fill("Inline retry");
  await editor(page).getByRole("button", { name: "Cancel", exact: true }).click();
  const unknown = editorAlert(page, "Save result unknown");
  await expect(unknown).toContainText("Leaving will not undo a save if it already went through.");
  await expect(unknown.getByRole("button")).toHaveText(["Reload and check", "Leave without checking", "Keep editing", "Retry save"]);
  await expect(editorAlert(page, "Discard unsaved changes?")).toHaveCount(0);
  await unknown.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await saved(page);
  expect(saves.sent).toHaveLength(2); expect(saves.sent[1]).toEqual(saves.sent[0]);

  // Leave without checking drops the local draft and continues.
  await editItem(page, "Inline retry");
  await editor(page).getByLabel("Title", { exact: true }).fill("Left without checking");
  saves.lose();
  await editor(page).getByRole("button", { name: "Save item", exact: true }).click();
  await expect(editor(page).getByRole("alert").first()).toBeVisible();
  await planButton(page).click();
  await guardDialog(page, "Save result unknown").getByRole("button", { name: "Leave without checking", exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(planButton(page)).toHaveAttribute("aria-pressed", "true");
});

test("a retirement preview counts as a running operation; the prompt follows it to Continue", async ({ page }) => {
  const id = await open(page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/projects/${id}/editing`, async route => {
    if (route.request().method() === "POST" && route.request().postDataJSON().action === "retirement.preview") await held;
    await route.continue();
  });
  await page.getByRole("treegrid").getByRole("button", { name: "Practice work package", exact: true }).click();
  await detailsPane(page).getByRole("button", { name: "Retire item", exact: true }).click();
  const retire = retirementReview(page);
  await expect(retire).toBeVisible();
  // While the preview runs, the review's Cancel is disabled and the footer names the running check.
  await expect(retire.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
  await expect(retire.locator(".pane-editor__footer")).toContainText("Checking all affected items and estimates…");
  await planButton(page).click();
  const blocked = guardDialog(page, "Wait for the current operation");
  await expect(blocked).toContainText("Checking all affected items and estimates… Wait for it to finish, then try again.");
  release();
  const finished = guardDialog(page, "Operation finished");
  await expect(finished.getByRole("button")).toHaveText(["Keep editing", "Continue"]);
  await finished.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(retire).toHaveCount(0);
  await expect(planButton(page)).toHaveAttribute("aria-pressed", "true");
});

test("a profile change during a held save ends Edit, keeps the draft read-only and never replays it", { tag: "@core" }, async ({ page, context }) => {
  const id = await open(page);
  const saves = await recordSaves(page, id);
  await editItem(page, "Interface integration");
  await editor(page).getByLabel("Title", { exact: true }).fill("Saved under the first name");
  const release = saves.hold();
  await editor(page).getByRole("button", { name: "Save item", exact: true }).click();
  await expect.poll(() => saves.sent.length).toBe(1);
  const other = await changeActorFromSecondPage(context, "Second tab author");
  await expectMode(page, "Viewing");
  await expect(editor(page)).toBeVisible();
  const check = editorAlert(page, "Save result unknown");
  await expect(check).toContainText("Editing ended");
  await expect(check.getByRole("button")).toHaveText(["Reload and check", "Leave without checking"]);
  await expect(editor(page).getByRole("button", { name: "Retry save" })).toHaveCount(0);
  await expect(editor(page).getByRole("button", { name: "Save item" })).toHaveCount(0);
  await expect(editor(page).getByLabel("Title", { exact: true })).toBeDisabled();
  await expect(editor(page).getByLabel("Title", { exact: true })).toHaveValue("Saved under the first name");
  // Navigating asks only for the check; no retry under another actor.
  await planButton(page).click();
  const prompt = guardDialog(page, "Save result unknown");
  await expect(prompt.getByRole("button")).toHaveText(["Reload and check", "Leave without checking"]);
  release();
  // The late completion is reported, closes the editor and never re-activates Edit.
  const resolved = guardDialog(page, "Save finished");
  await expect(resolved.getByRole("button")).toHaveText(["Close"]);
  await expect(editor(page)).toHaveCount(0);
  await saved(page);
  await resolved.getByRole("button", { name: "Close", exact: true }).click();
  await expectMode(page, "Viewing");
  await expect(planButton(page)).toHaveAttribute("aria-pressed", "false");
  expect(saves.sent).toHaveLength(1);
  await other.close();
});

test("a late completion never disturbs a newer session, and a superseded reload changes nothing", async ({ page, context }) => {
  const id = await open(page);
  const saves = await recordSaves(page, id);
  await editItem(page, "Saved under the first name");
  await editor(page).getByLabel("Title", { exact: true }).fill("Late completion");
  const release = saves.hold();
  await editor(page).getByRole("button", { name: "Save item", exact: true }).click();
  await expect.poll(() => saves.sent.length).toBe(1);
  const other = await changeActorFromSecondPage(context, "Newer session author");
  await editorAlert(page, "Save result unknown").getByRole("button", { name: "Leave without checking", exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  // A new session under the new name, on another item.
  await enterEditMode(page);
  await expectMode(page, "Editing");
  await editItem(page, "Left without checking");
  await editor(page).getByLabel("Title", { exact: true }).fill("Newer draft");
  release();
  await saved(page);
  await expect(editor(page)).toBeVisible();
  await expect(editor(page).getByLabel("Title", { exact: true })).toHaveValue("Newer draft");
  expect(saves.sent).toHaveLength(1);

  // Superseded reload: hold the reload, change the profile, then release it.
  saves.sent.length = 0;
  saves.lose();
  await editor(page).getByRole("button", { name: "Save item", exact: true }).click();
  await expect(editor(page).getByRole("alert").first()).toBeVisible();
  let releaseReload!: () => void;
  const heldReload = new Promise<void>(resolve => { releaseReload = resolve; });
  await page.route(`**/api/projects/${id}/scope`, async route => { await heldReload; await route.continue(); });
  await planButton(page).click();
  await guardDialog(page, "Save result unknown").getByRole("button", { name: "Reload and check", exact: true }).click();
  await expect(guardDialog(page, "Save result unknown").getByRole("button", { name: "Reloading…", exact: true })).toBeDisabled();
  await other.evaluate(() => localStorage.setItem("scopesigma:local-actor", JSON.stringify({ actorKey: crypto.randomUUID(), displayName: "Third author", email: "", initials: "" })));
  await expect(page.getByRole("dialog", { name: "Save result unknown", exact: true }).and(page.locator(".editor-guard-dialog"))).toHaveCount(0);
  await expect(editorAlert(page, "Save result unknown")).toContainText("Editing ended");
  releaseReload();
  await expect(editorAlert(page, "Save result unknown")).toBeVisible();
  await expect(page.locator(".editor-guard-dialog")).toHaveCount(0);
  await expect(guardDialog(page, "Project reloaded")).toHaveCount(0);
  // The earlier actor's navigation never resumes.
  await expect(planButton(page)).toHaveAttribute("aria-pressed", "false");
  await expectMode(page, "Viewing");
  await other.close();
});

/** An unestimated work package makes totals partial, so the message stack offers Show missing. */
async function addUnestimatedPackage(page: Page) {
  const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
  const id = projects.find(project => project.code === code)!.id;
  const snapshot: EditingSnapshot = await editingSnapshot(page, id);
  const engineering = snapshot.items.find(item => item.values.title === "Engineering")!;
  const sortOrder = Math.max(-1, ...snapshot.items.filter(item => item.values.parentScopeItemId === engineering.id).map(item => item.values.sortOrder)) + 1;
  const response = await page.request.post(`/api/projects/${id}/editing`, {
    headers: { "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": encodeURIComponent("Browser workflow author") },
    data: { action: "scope.create", requestId: crypto.randomUUID(), changeSetId: snapshot.changeSets[0]!.id, values: {
      nodeType: "WORK_PACKAGE", contractType: "EFFORT_BASED", parentScopeItemId: engineering.id, title: "Unestimated guard package", outlineCode: null, description: null,
      departmentId: snapshot.departments[0]!.id, statusCode: null, sortOrder, tagIds: [], dimensionValueIds: [], resourceAssignments: [] } },
  });
  expect(response.ok()).toBe(true);
}

test("every guarded control asks before leaving a dirty editor; filters and Daily ↔ Review keep it", async ({ page }) => {
  await addUnestimatedPackage(page);
  const id = await open(page);
  const projects: Array<{ id: string; code: string; hidden: boolean }> = await (await page.request.get("/api/projects")).json();
  const otherProject = projects.find(project => project.id !== id && !project.hidden)!.id;
  await editItem(page, "Practice work package");
  const title = editor(page).getByLabel("Title", { exact: true });
  await title.fill("Guarded by every control");
  const guard = guardDialog(page, "Discard unsaved changes?");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const controls: Array<[string, () => Promise<void>]> = [
    ["project switch", () => switcherChoose(page, { project: otherProject })],
    ["Change Set chooser", () => changeSetButton(page).click()],
    ["New project", () => switcherChoose(page, { action: "New project…" })],
    ["Import project", () => switcherChoose(page, { action: "Import project…" })],
    ["Refresh", () => button("Refresh").click()],
    ["Refresh from file", () => switcherChoose(page, { action: "Refresh from file…" })],
    ["mode switch", () => chooseViewing(page)],
    ["tour start", async () => { await appMenuButton(page, "Help").click(); await page.getByRole("group", { name: "Help", exact: true }).getByRole("button", { name: "Guided tour", exact: true }).click(); }],
    ["Baselines", () => primaryTab(page, /^Baselines/).click()],
    ["Plan", () => planButton(page).click()],
    ["row open", () => page.getByRole("treegrid").getByRole("button", { name: "Engineering", exact: true }).click()],
    // Add ▾ opens its menu without a transition; choosing an item replaces the editor, so that is guarded.
    ["Add ▾ Group", async () => { await button("Add").click(); await addMenuItem(page, "Group", "at top level").click(); }],
    ["Phases", () => button("Phases").click()],
    ["Project setup", () => button("Project setup").click()],
    ["Show missing", () => button("Show missing").click()],
  ];
  for (const [name, act] of controls) {
    await act();
    await expect(guard, name).toBeVisible();
    await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(guard, name).toHaveCount(0);
    await expect(title, name).toHaveValue("Guarded by every control");
    await expect(editor(page), name).toBeVisible();
  }
  await expectSelectedProject(page, id);
  // Not guarded: filters and Scope ↔ Estimates keep the editor (ADR-075 4.3). The item editor is a non-modal
  // pane activity, so the checklist is operated with real pointer input; filter and search behaviour with a dirty
  // editor is asserted in detail in workspace-filters.spec.ts.
  await setFilter(page, "Machine", ["Unassigned"]);
  await expect(page.locator(".editor-guard-dialog")).toHaveCount(0);
  await expect(filterChip(page, "Machine")).toHaveAccessibleName("Edit filter Machine: Unassigned");
  await primaryTab(page, "Estimates").click();
  await expect(primaryTab(page, "Estimates")).toHaveAttribute("aria-pressed", "true");
  await primaryTab(page, "Scope").click();
  await expect(page.locator(".editor-guard-dialog")).toHaveCount(0);
  await expect(title).toHaveValue("Guarded by every control");
  // An accepted prompt runs the requested action: Show missing applies its filter.
  await page.getByRole("button", { name: "Remove filter Machine: Unassigned", exact: true }).click();
  await expect(page.locator(".editor-guard-dialog")).toHaveCount(0);
  await expect(title).toHaveValue("Guarded by every control");
  await button("Show missing").click();
  await expect(guard).toBeVisible();
  await guard.getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit filter Validation: No estimate", exact: true })).toBeVisible();
});

test("a changed Change Set reason category alone counts as unsaved", async ({ page }) => {
  await open(page);
  await changeSetButton(page).click();
  await changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }).click();
  const dialog = paneEditor(page, "New Change Set");
  const reason = dialog.getByLabel("Change reason", { exact: true });
  const values = await reason.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
  await reason.selectOption(values[1]!);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog.getByRole("alert").filter({ hasText: "Discard unsaved changes?" })).toBeVisible();
  await dialog.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(changeSetChooser(page)).toBeVisible();
});
