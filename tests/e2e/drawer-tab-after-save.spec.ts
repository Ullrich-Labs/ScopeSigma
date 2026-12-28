import { chooseChangeSet, changeSetButton, paneEditor } from "./change-set";
import { enterEditMode, editingBar } from "./app-bar";
import { expect, test } from "./attributed-test";
import type { EditingCommand, EditingMutationResult, EditingRetirementPreview, EditingSnapshot } from "../../src/contracts/editing";
import { selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { detailsToggle, editingSnapshot, savedNotice } from "./browser-helpers";

for (const scenario of [
  { name: "desktop", width: 1440, height: 900, view: "Scope", tab: "Resources", defaultTab: "Overview", heading: "Resource requirements & FTE assignments" },
  { name: "laptop", width: 1280, height: 720, view: "Estimates", tab: "History", defaultTab: "Calculation", heading: "Revision history & change context" },
]) {
  test(`details pane tab and focus survive the post-save snapshot in ${scenario.view} at ${scenario.name}`, scenario.view === "Estimates" ? { tag: "@core" } : {}, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
    await page.setViewportSize({ width: scenario.width, height: scenario.height });
    await page.goto("/");
    const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
    const project = projects.find(row => row.code === `DEMO-EDIT-DRAWER-${scenario.name.toUpperCase()}`)!;
    await selectProject(page, project.id);
    const initial: EditingSnapshot = await editingSnapshot(page, project.id);
    // Resolve the seeded fixture once, then use its stable ID and current title.
    const item = initial.items.find(row => row.values.outlineCode === "1.1")!;
    const otherItem = initial.items.find(row => row.values.outlineCode === "2.1")!;
    const opener = page.locator(`[data-item-id="${item.id}"]`).getByRole("button", { name: item.values.title, exact: true });
    await expect(opener).toBeVisible();
    const nextSequence = initial.sequence + 1;
    const description = `Saved description for the ${scenario.name} drawer regression, attempt ${testInfo.repeatEachIndex}-${testInfo.retry}.`;
    await enterEditMode(page);
    await chooseChangeSet(page, initial.changeSets[0]!.id);
    await page.getByRole("button", { name: scenario.view, exact: true }).click();
    await opener.click();
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await page.getByLabel("Description", { exact: true }).fill(description);

    let releaseScope!: () => void;
    let releaseDetail!: () => void;
    const scopeMethods: string[] = [];
    const scopeGate = new Promise<void>(resolve => { releaseScope = resolve; });
    const detailGate = new Promise<void>(resolve => { releaseDetail = resolve; });
    await page.route(`**/api/projects/${project.id}/scope`, async route => {
      scopeMethods.push(route.request().method());
      await scopeGate;
      await route.continue();
    });
    await page.route(`**/api/projects/${project.id}/scope/${item.id}?sequence=${nextSequence}`, async route => {
      await detailGate;
      await route.continue();
    });

    try {
      const saved = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith(`/api/projects/${project.id}/editing`));
      await page.getByRole("button", { name: "Save item", exact: true }).click();
      const response = await saved;
      expect(response.ok()).toBe(true);
      const result: EditingMutationResult = await response.json();
      expect(result.committedSequence).toBe(nextSequence);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(savedNotice(page)).toBeVisible();
      await expect.poll(() => scopeMethods).toEqual(["GET"]);

      // The docked pane stayed open on the saved item (ADR-075 §4.10), still against the old workspace
      // while the post-save refetch is held. Re-opening it from the grid keeps the same pane.
      const drawer = detailsPane(page);
      await expect(drawer.getByRole("tab", { name: scenario.defaultTab, exact: true })).toBeFocused();
      await expect(drawer.getByRole("heading", { name: item.values.title, exact: true })).toBeVisible();
      await opener.click();
      await expect(page.getByTestId("status-snapshot")).toHaveText("Refreshing…");
      const tab = drawer.getByRole("tab", { name: scenario.tab, exact: true });
      await tab.click();
      const panel = drawer.getByRole("tabpanel", { name: scenario.tab, exact: true });
      await expect(panel.getByRole("heading", { name: scenario.heading, exact: true })).toBeVisible();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(tab).toBeFocused();
      if (scenario.tab === "History") {
        const expand = panel.getByRole("button", { name: "Expand all", exact: true });
        await expand.focus();
        await expect(expand).toBeFocused();
      }
      const originalDialog = await drawer.elementHandle();

      releaseScope();
      await expect(page.getByTestId("status-snapshot")).toHaveText(`Saved state ${nextSequence}`);
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(panel).toBeVisible();
      await expect(scenario.tab === "History" ? panel : tab).toBeFocused();
      expect(await originalDialog!.evaluate(element => element.isConnected)).toBe(true);
      // A new sequence must load its own details, never label old detail as new.
      await expect(panel.getByRole("status")).toHaveText("Loading item details…");
      await expect(panel.getByRole("heading", { name: scenario.heading, exact: true })).toHaveCount(0);

      releaseDetail();
      await expect(panel.getByRole("heading", { name: scenario.heading, exact: true })).toBeVisible();
      if (scenario.tab === "History") await expect(panel).toContainText(description);
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(scenario.tab === "History" ? panel : tab).toBeFocused();
      expect(await originalDialog!.evaluate(element => element.isConnected)).toBe(true);
      await testInfo.attach("drawer-after-refresh", { body: await page.screenshot(), contentType: "image/png" });

      // Escape inside the pane closes it; focus returns to the item's row (ADR-075 §5.3).
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      await expect(page.locator(`[data-item-id="${item.id}"]`)).toBeFocused();
      await page.locator(`[data-item-id="${otherItem.id}"]`).getByRole("button", { name: otherItem.values.title, exact: true }).click();
      const other = detailsPane(page);
      await expect(other.getByRole("heading", { name: otherItem.values.title, exact: true })).toBeVisible();
      await expect(other.getByRole("tab", { name: scenario.defaultTab, exact: true })).toHaveAttribute("aria-selected", "true");
      await expect(other.getByRole("tabpanel", { name: scenario.defaultTab, exact: true })).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      releaseScope();
      releaseDetail();
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}

test("concurrent details refresh uses fresh edit bases and preserves an already-dirty editor's original base", async ({ page, context }, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
  const project = projects.find(row => row.code === "DEMO-EDIT-DRAWER-CONCURRENT")!;
  const editingUrl = `/api/projects/${project.id}/editing`;
  const snapshot = async (): Promise<EditingSnapshot> => (await page.request.get(editingUrl)).json();
  const initial = await snapshot();
  const original = initial.items.find(row => row.values.outlineCode === "1.1")!;
  const opener = page.locator(`[data-item-id="${original.id}"]`).getByRole("button", { name: original.values.title, exact: true });
  const attempt = `${testInfo.repeatEachIndex}-${testInfo.retry}`;
  const changeSetId = initial.changeSets[0]!.id;
  const actor = { "X-ScopeSigma-Actor-Key": crypto.randomUUID(), "X-ScopeSigma-Actor-Name": encodeURIComponent("Concurrent drawer author") };
  const otherWrite = async (baseRevisionId: string, title: string) => {
    const response = await page.request.post(editingUrl, { headers: actor, data: {
      action: "scope.revise", requestId: crypto.randomUUID(), changeSetId, scopeItemId: original.id, baseRevisionId,
      patch: { title, description: `Description from ${title}` },
    } satisfies EditingCommand });
    expect(response.ok()).toBe(true);
    return snapshot();
  };
  const saveResponse = () => page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(editingUrl) && response.request().postDataJSON().action === "scope.revise");
  await selectProject(page, project.id);
  await enterEditMode(page);
  await chooseChangeSet(page, changeSetId);
  await opener.click();
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  await page.getByLabel("Description", { exact: true }).fill(`First save starts the real post-save refetch, attempt ${attempt}.`);

  let releaseScope!: () => void;
  let releaseEditing!: () => void;
  const scopeGate = new Promise<void>(resolve => { releaseScope = resolve; });
  const editingGate = new Promise<void>(resolve => { releaseEditing = resolve; });
  await page.route(`**/api/projects/${project.id}/scope`, async route => { await scopeGate; await route.continue(); });
  try {
    // Let the editing cache finish at N+1, but keep the workspace response held.
    const firstEditing = page.waitForResponse(response => response.request().method() === "GET" && response.url().endsWith(editingUrl));
    const firstSave = saveResponse();
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    expect((await firstSave).ok()).toBe(true);
    const afterFirst: EditingSnapshot = await (await firstEditing).json();
    expect(afterFirst.sequence).toBe(initial.sequence + 1);
    await expect(changeSetButton(page)).toBeEnabled();
    await opener.click();
    const drawer = detailsPane(page);
    const originalDialog = await drawer.elementHandle();
    const history = drawer.getByRole("tab", { name: "History", exact: true });
    await history.click();
    await expect(drawer.getByRole("tabpanel", { name: "History" }).getByRole("heading", { name: "Revision history & change context" })).toBeVisible();

    // A distinct actor changes this same item while its drawer is still open.
    const concurrent = await otherWrite(afterFirst.items.find(row => row.id === original.id)!.revisionId, `Saved by another actor ${attempt}`);
    const current = concurrent.items.find(row => row.id === original.id)!;
    expect(concurrent.sequence).toBe(initial.sequence + 2);
    // Hold the catch-up editing read too: stale actions must be disabled until it finishes.
    await page.route(`**${editingUrl}`, async route => {
      if (route.request().method() === "GET") await editingGate;
      await route.continue();
    });
    releaseScope();
    await expect(page.getByTestId("status-snapshot")).toHaveText(`Saved state ${concurrent.sequence}`);
    await expect(drawer.getByRole("heading", { name: current.values.title, exact: true })).toBeVisible();
    await expect(history).toHaveAttribute("aria-selected", "true");
    await expect(history).toBeFocused();
    expect(await originalDialog!.evaluate(element => element.isConnected)).toBe(true);
    await expect(drawer.getByRole("tabpanel", { name: "History" })).toContainText(current.values.description!);
    await expect(drawer.getByRole("button", { name: "Edit item", exact: true })).toBeDisabled();
    await expect(drawer.getByRole("button", { name: "Edit estimate", exact: true })).toBeDisabled();
    await expect(drawer.getByRole("button", { name: "Retire item", exact: true })).toBeDisabled();
    // Editing freshness is reported in the shell message stack (D-137 / ADR-075).
    await expect(page.locator(".message-stack")).toContainText("Refreshing editing data…");
    await expect(page.locator(".message-stack")).not.toContainText("out of date after a recent save");
    releaseEditing();
    await expect(drawer.getByRole("button", { name: "Edit item", exact: true })).toBeEnabled();
    await drawer.getByRole("button", { name: "Edit item", exact: true }).click();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(current.values.title);
    await expect(page.getByLabel("Description", { exact: true })).toHaveValue(current.values.description!);
    await page.getByLabel("Description", { exact: true }).fill(`Clean save from the refreshed base, attempt ${attempt}.`);
    const freshSave = saveResponse();
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    const freshResponse = await freshSave;
    expect(freshResponse.request().postDataJSON().baseRevisionId).toBe(current.revisionId);
    expect(freshResponse.status()).toBe(200);
    const afterFresh = await snapshot(), dirtyBase = afterFresh.items.find(row => row.id === original.id)!;
    expect(afterFresh.sequence).toBe(concurrent.sequence + 1);
    await expect(page.getByTestId("status-snapshot")).toHaveText(`Saved state ${afterFresh.sequence}`);

    // An editor opened BEFORE the next write must retain its draft and original base,
    // even when the existing reconnect policy refreshes its parent's editing query.
    await page.getByRole("button", { name: dirtyBase.values.title, exact: true }).click();
    await drawer.getByRole("button", { name: "Edit item", exact: true }).click();
    const unsavedTitle = `Keep this unsaved proposal ${attempt}`;
    await page.getByLabel("Title", { exact: true }).fill(unsavedTitle);
    const editor = paneEditor(page, "Edit item");
    const originalEditor = await editor.elementHandle();
    const latest = await otherWrite(dirtyBase.revisionId, `Newer title while the editor is dirty ${attempt}`);
    const latestItem = latest.items.find(row => row.id === original.id)!;
    let failEditing = true;
    let failedReads = 0;
    const refreshError = "Editing refresh unavailable for this test.";
    await page.route(`**${editingUrl}`, async route => {
      if (route.request().method() === "GET" && failEditing) {
        failedReads++;
        await route.fulfill({ status: 503, json: { error: { code: "EDITING_UNAVAILABLE", message: refreshError, retryable: true } } });
      } else await route.continue();
    });
    const reconnect = async () => {
      await context.setOffline(true);
      await page.waitForFunction(() => !navigator.onLine);
      await context.setOffline(false);
    };
    const toolbar = page.getByRole("group", { name: "Editing tools", includeHidden: true });
    // A background read failure and its Retry are reported in the shell message stack (D-137).
    const messages = page.locator(".message-stack");
    const retry = messages.getByRole("button", { name: "Retry editing", exact: true, includeHidden: true });
    const expectFailedRefresh = async () => {
      // WorkspaceProvider has retry: 1: reject both the initial GET and its retry.
      await expect.poll(() => failedReads).toBe(2);
      await expect(messages.locator('[role="alert"]')).toHaveText(refreshError);
      await expect(retry).toBeVisible();
      await expect(editor).toBeVisible();
      expect(await originalEditor!.evaluate(element => element.isConnected && element.closest("#details-pane") !== null)).toBe(true);
      await expect(page.getByLabel("Title", { exact: true })).toHaveValue(unsavedTitle);
      await expect(page.getByLabel("Description", { exact: true })).toHaveValue(dirtyBase.values.description!);
      for (const button of await toolbar.locator("button").all()) await expect(button).toBeDisabled();
      // The working Change Set moved into the amber editing bar (D-137 slice 3); it is gated the same way.
      for (const button of await editingBar(page).locator("button").all()) await expect(button).toBeDisabled();
      await expect(changeSetButton(page)).toBeDisabled();
    };
    const recover = async () => {
      failEditing = false;
      const recovered = page.waitForResponse(response => response.request().method() === "GET" && response.url().endsWith(editingUrl));
      // The message stack is inert behind the native modal. Exercise its actual Retry
      // handler without closing (and deliberately discarding) the open editor.
      await retry.evaluate(button => (button as HTMLButtonElement).click());
      expect((await (await recovered).json()).sequence).toBe(latest.sequence);
      await expect(messages.locator('[role="alert"]')).toHaveCount(0);
      expect(await originalEditor!.evaluate(element => element.isConnected && element.closest("#details-pane") !== null)).toBe(true);
      await expect(page.getByLabel("Title", { exact: true })).toHaveValue(unsavedTitle);
    };
    await reconnect();
    await expectFailedRefresh();
    await recover();
    // The selection still follows the item (the removed toolbar help said "Selected: <title>").
    await expect(page.locator(`[data-testid="scope-row"][data-item-id="${latestItem.id}"]`)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(unsavedTitle);
    await expect(page.getByLabel("Description", { exact: true })).toHaveValue(dirtyBase.values.description!);
    const staleSave = saveResponse();
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    const staleResponse = await staleSave;
    expect(staleResponse.request().postDataJSON().baseRevisionId).toBe(dirtyBase.revisionId);
    expect(staleResponse.status()).toBe(409);
    const conflict = page.getByRole("alert", { name: "Edit conflict" });
    for (const text of ["Originally loaded", "Your proposal", "Current saved value", dirtyBase.values.title, unsavedTitle, latestItem.values.title]) await expect(conflict).toContainText(text);
    await expect(page.getByRole("button", { name: "Save item", exact: true })).toBeDisabled();
    // A further failed refresh and Retry must also preserve the mutation's 409 state.
    failEditing = true; failedReads = 0;
    await reconnect();
    await expectFailedRefresh();
    await expect(conflict).toContainText(unsavedTitle);
    await recover();
    await expect(conflict).toContainText(latestItem.values.title);
    await expect(page.getByRole("button", { name: "Save item", exact: true })).toBeDisabled();
    const afterConflict = await snapshot();
    expect(afterConflict.sequence).toBe(latest.sequence);
    expect(afterConflict.items.find(row => row.id === original.id)).toEqual(latestItem);
    await page.screenshot({ path: testInfo.outputPath("dirty-editor-after-refetch-conflict.png") });
  } finally {
    releaseScope(); releaseEditing();
    await context.setOffline(false);
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("concurrent retirement shows the item as unavailable in the pane and keeps focus there", { tag: "@core" }, async ({ page }, testInfo) => {
  await page.goto("/");
  const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
  const project = projects.find(row => row.code === "DEMO-EDIT-DRAWER-RETIRE")!;
  const editingUrl = `/api/projects/${project.id}/editing`;
  const initial: EditingSnapshot = await (await page.request.get(editingUrl)).json();
  const template = initial.items.find(row => row.values.outlineCode === "1.1")!;
  const changeSetId = initial.changeSets[0]!.id;
  const actor = { "X-ScopeSigma-Actor-Key": crypto.randomUUID(), "X-ScopeSigma-Actor-Name": encodeURIComponent("Concurrent retirement author") };
  const title = `Drawer retirement target ${testInfo.repeatEachIndex}-${testInfo.retry}`;
  // A fresh target per attempt also works after a previous attempt retired its item.
  const created = await page.request.post(editingUrl, { headers: actor, data: {
    action: "scope.create", requestId: crypto.randomUUID(), changeSetId,
    values: { ...template.values, title, outlineCode: null, resourceAssignments: [] },
  } satisfies EditingCommand });
  expect(created.status()).toBe(200);
  const item: EditingMutationResult = await created.json();
  await selectProject(page, project.id);
  await enterEditMode(page);
  await chooseChangeSet(page, changeSetId);
  const row = page.locator(`[data-item-id="${item.entityId}"]`);
  const opener = row.getByRole("button", { name: title, exact: true });
  await opener.click();
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  await page.getByLabel("Description", { exact: true }).fill(`Save before concurrent retirement of ${title}.`);
  let releaseScope!: () => void;
  const scopeGate = new Promise<void>(resolve => { releaseScope = resolve; });
  await page.route(`**/api/projects/${project.id}/scope`, async route => { await scopeGate; await route.continue(); });
  try {
    const saved = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith(editingUrl));
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    expect((await saved).status()).toBe(200);
    await expect(paneEditor(page, "Edit item")).toHaveCount(0);
    await opener.click();
    const drawer = detailsPane(page);
    await expect(drawer.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await drawer.getByRole("tab", { name: "History", exact: true }).click();
    await expect(page.getByTestId("status-snapshot")).toHaveText("Refreshing…");
    const previewResponse = await page.request.post(editingUrl, { headers: actor, data: {
      action: "retirement.preview", rootScopeItemId: item.entityId,
    } satisfies EditingCommand });
    expect(previewResponse.status()).toBe(200);
    const preview: EditingRetirementPreview = await previewResponse.json();
    const retired = await page.request.post(editingUrl, { headers: actor, data: {
      action: "scope.retire", requestId: crypto.randomUUID(), changeSetId, rootScopeItemId: item.entityId,
      baseRevisionIds: preview.baseRevisionIds, baseEstimateRevisionIds: preview.baseEstimateRevisionIds, retiredReason: "SCOPE_REMOVED",
    } satisfies EditingCommand });
    expect(retired.status()).toBe(200);
    const result: EditingMutationResult = await retired.json();
    releaseScope();
    await expect(page.getByTestId("status-snapshot")).toHaveText(`Saved state ${result.committedSequence}`);
    // The pane stays and says the item was removed by another save (ADR-075 §3.4); focus stays in the pane.
    await expect(row).toHaveCount(0);
    await expect(drawer.getByRole("heading", { name: "Item no longer available", exact: true })).toBeVisible();
    const close = drawer.locator(".details-pane__footer").getByRole("button", { name: "Close", exact: true });
    await expect(close).toBeFocused();
    // Close clears the stale selection; with the row gone, focus falls back to the Details toggle.
    await close.click();
    await expect(drawer).toHaveCount(0);
    await expect(detailsToggle(page)).toBeFocused();
  } finally {
    releaseScope();
    await page.unrouteAll({ behavior: "wait" });
  }
});
