import { changeSetButton, changeSetChooser, chooseChangeSet, createChangeSet, paneEditor } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { enterEditMode } from "./app-bar";
import type { Locator, Page, Route } from "./base-test";
import { expect, test } from "./attributed-test";
import type { EditingSnapshot } from "../../src/contracts/editing";
import { selectProject } from "./project-switcher";
import { editingSnapshot } from "./browser-helpers";

// D-137 / ADR-075 slice 2: message stack and status bar behaviour that the shared fixtures cannot
// exercise without side effects. Writes go only to the dedicated DEMO-EDIT-MESSAGES project.
// Both editing tests write DEMO-EDIT-MESSAGES and read its sequence; run this file in order.
test.describe.configure({ mode: "serial" });

const projectId = async (page: Page, code: string) =>
  ((await (await page.request.get("/api/projects")).json()) as Array<{ id: string; code: string }>).find(row => row.code === code)!.id;
const stack = (page: Page) => page.getByRole("region", { name: "Messages", exact: true });
const status = (page: Page) => page.getByRole("contentinfo", { name: "Status bar" });
const barOf = (text: Locator) => text.locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' message-bar ')][1]");

/** Real Tab presses from the current focus until `target` is focused; focus never falls to the page body. */
async function tabTo(page: Page, target: Locator) {
  for (let index = 0; index < 40; index++) {
    if (await target.evaluate(element => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  }
  throw new Error("Message control not reachable with Tab");
}
async function expectVisibleFocus(target: Locator) {
  await expect(target).toBeFocused();
  expect(await target.evaluate(element => element.matches(":focus-visible") && getComputedStyle(element).outlineStyle !== "none")).toBe(true);
}

test("concurrent messages keep the grid minimum, announce text only and move focus on with the keyboard at 1280×720", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const id = await projectId(page, "DEMO-EDIT-MESSAGES");
  const initial: EditingSnapshot = await editingSnapshot(page, id);
  await page.route(`**/api/projects/${id}/scope`, async (route: Route) => {
    const response = await route.fetch(); const json = await response.json();
    await route.fulfill({ response, json: { ...json, historicalPhaseNotice: "Historical working demand is re-resolved (synthetic notice for the compact layout check)." } });
  });
  await page.route(`**/api/projects/${id}/export`, route => route.fulfill({ headers: {
    "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="SYNTHETIC-seq1.scopesigma.json"', "X-ScopeSigma-Export-Warnings": '["SIZE_LIMIT_EXCEEDED"]',
  }, body: "{}" }));
  await page.goto("/");
  await selectProject(page, id);
  await enterEditMode(page);
  await chooseChangeSet(page, initial.changeSets[0]!.id);
  // An unestimated work package makes the totals partial; its save shows "Saved.".
  await addScopeItem(page, "Work package", "at top level");
  await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
  await page.getByLabel("Title", { exact: true }).fill("Message stack practice task");
  await page.getByLabel("Parent group", { exact: true }).selectOption({ label: "1 Engineering" });
  await page.getByRole("button", { name: "Create item", exact: true }).click();
  const saved = stack(page).getByRole("status").filter({ hasText: /^Saved\.$/ });
  await expect(saved).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Project file (.json)", exact: true }).click(); await download;

  // Semantics: persistent polite live regions hold the message text only; controls sit outside them.
  const partialText = stack(page).getByRole("status").filter({ hasText: "Totals are incomplete." });
  await expect(partialText).toHaveText("Totals are incomplete. 1 of 4 work packages has no estimate.");
  await expect(partialText).toHaveAttribute("aria-live", "polite");
  await expect(partialText).toHaveAttribute("aria-atomic", "true");
  await expect(partialText.getByRole("button")).toHaveCount(0);
  const showMissing = barOf(partialText).getByRole("button", { name: "Show missing", exact: true });
  await expect(showMissing).toBeVisible();
  const exportText = page.locator('.project-export-notice[role="status"]');
  await expect(exportText).toHaveAttribute("aria-live", "polite");
  await expect(exportText).toHaveText(/is larger than the import limits/);
  await expect(exportText.getByRole("button")).toHaveCount(0);
  const exportDismiss = barOf(exportText).getByRole("button", { name: "Dismiss message", exact: true });
  await expect(saved.getByRole("button")).toHaveCount(0);
  const savedDismiss = barOf(saved).getByRole("button", { name: "Dismiss message", exact: true });
  await expect(stack(page).getByRole("note")).toContainText("Historical working demand");

  // Layout: the pinned warning stays visible, extra messages scroll in the capped area, the grid
  // keeps at least 120 px of body and nothing overflows horizontally.
  await expect(barOf(partialText)).toBeInViewport();
  const layout = await page.evaluate(() => {
    const grid = document.querySelector(".scope-grid")!.getBoundingClientRect(), heading = document.querySelector(".grid-heading")!.getBoundingClientRect();
    const scroll = document.querySelector<HTMLElement>(".message-stack__scroll")!;
    return { body: Math.min(grid.bottom, innerHeight) - heading.bottom, overflows: scroll.scrollHeight > scroll.clientHeight, tabIndex: scroll.tabIndex,
      name: scroll.getAttribute("aria-label"), page: document.documentElement.scrollWidth > innerWidth };
  });
  expect(layout.body).toBeGreaterThanOrEqual(120);
  expect(layout).toMatchObject({ overflows: true, tabIndex: 0, name: "More messages, scroll to read", page: false });
  await expect(status(page)).toContainText("Editing");

  // Keyboard: Tab from the active tab into the stack, then Space/Enter on each control.
  await page.getByRole("button", { name: "Scope", exact: true }).focus();
  await tabTo(page, savedDismiss);
  await expectVisibleFocus(savedDismiss);
  await page.keyboard.press("Space");
  await expect(saved).toHaveCount(0);
  await expect(stack(page).locator('[data-tour="save-notice"]')).toHaveCount(0);
  await expectVisibleFocus(exportDismiss); // the next bar's first control
  await page.keyboard.press("Enter");
  await expect(exportText).toBeEmpty();
  await expectVisibleFocus(showMissing); // no later bar with a control: the previous one
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Edit filter Validation: No estimate", exact: true })).toBeVisible();
  await expect(showMissing).toHaveCount(0);
  await expectVisibleFocus(page.getByRole("button", { name: "Scope", exact: true })); // fallback: the active tab
  await expect(partialText).toHaveText("Totals are incomplete. 1 of 1 matching work package has no estimate.");
});

test("delayed editor autofocus never redirects an already focused field's input", async ({ page }) => {
  const id = await projectId(page, "DEMO-EDIT-MESSAGES");
  await page.goto("/");
  await selectProject(page, id);
  await enterEditMode(page);
  await changeSetButton(page).click();
  const create = changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true });
  await expect(create).toBeEnabled();
  const now = new Date("2026-11-12T10:00:00Z");
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  // Open while frames are paused so field focus can precede the editor's initial focus frame.
  await create.evaluate((button: HTMLButtonElement) => button.click());
  const editor = paneEditor(page, "New Change Set");
  const reason = editor.getByLabel("Internal reason", { exact: true });
  await reason.focus();
  await page.clock.runFor(20);
  await expect(reason).toBeFocused();
  await page.clock.resume();
  await reason.fill("Keep this reason in the field the user chose.");
  await expect(editor.getByLabel("Change Set code", { exact: true })).toHaveValue("");
  await expect(editor.getByRole("button", { name: "Create Change Set", exact: true })).toBeEnabled();
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await editor.getByRole("button", { name: "Discard changes", exact: true }).click();
});

test("behind-the-save Retry, Refreshing… and the snapshot while a refetch is held", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = await projectId(page, "DEMO-EDIT-MESSAGES");
  const editingUrl = `/api/projects/${id}/editing`;
  const before: EditingSnapshot = await (await page.request.get(editingUrl)).json();
  await page.goto("/");
  await selectProject(page, id);
  await enterEditMode(page);
  await chooseChangeSet(page, before.changeSets[0]!.id);
  await expect(status(page).getByTestId("status-snapshot")).toHaveText(`Saved state ${before.sequence}`);

  // After the save, hold the scope read and answer the first editing read with the older snapshot.
  let releaseScope!: () => void, releaseEditing!: () => void;
  const scopeGate = new Promise<void>(resolve => { releaseScope = resolve; });
  const editingGate = new Promise<void>(resolve => { releaseEditing = resolve; });
  let stale = true;
  await page.route(`**/api/projects/${id}/scope`, async route => { await scopeGate; await route.continue(); });
  await page.route(`**${editingUrl}`, async route => {
    if (route.request().method() !== "GET" || !stale) return route.continue();
    stale = false; await editingGate; await route.fulfill({ json: before });
  });
  try {
    await createChangeSet(page, { internal: "Synthetic message stack Retry check." });
    const freshness = stack(page).locator(".editing-freshness-message [role=status]");
    await expect(freshness).toHaveText("Refreshing editing data…");
    await expect(freshness).toHaveAttribute("aria-live", "polite");
    await expect(status(page).getByTestId("status-snapshot")).toHaveText("Refreshing…");
    await expect(status(page)).not.toContainText("up to date");

    releaseEditing();
    await expect(freshness).toHaveText("Editing data is out of date after a recent save. Choose Retry before you edit again.");
    await expect(freshness.getByRole("button")).toHaveCount(0);
    const retry = barOf(freshness).getByRole("button", { name: "Retry", exact: true });
    const savedDismiss = barOf(stack(page).getByRole("status").filter({ hasText: /^Saved\.$/ })).getByRole("button", { name: "Dismiss message", exact: true });
    await page.getByRole("button", { name: "Scope", exact: true }).focus();
    await tabTo(page, retry);
    await expectVisibleFocus(retry);
    await page.keyboard.press("Enter"); // re-reads the editing snapshot (no longer intercepted)
    await expect(freshness).toBeEmpty();
    await expect(page.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
    await expectVisibleFocus(savedDismiss); // the Retry's bar closed: the next bar's first control
  } finally {
    releaseEditing(); releaseScope();
  }
  await expect(status(page).getByTestId("status-snapshot")).toHaveText(`Saved state ${before.sequence + 1}`);
});

test("Baselines status bar names the pair and metric only for a loaded comparison", async ({ page }) => {
  const id = await projectId(page, "DEMO-M5");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let fail = false;
  await page.route(`**/api/projects/${id}/baselines/compare**`, async route => {
    await gate;
    if (fail) return route.fulfill({ status: 503, json: { error: { message: "Synthetic comparison unavailable" } } });
    await route.continue();
  });
  await page.goto("/");
  await selectProject(page, id);
  await page.getByRole("button", { name: "Baselines", exact: true }).click();
  await expect(page.getByText("Comparing baselines…")).toBeVisible();
  await expect(status(page)).toContainText(/^2 baselines(?! ·)/);
  await expect(status(page).getByTestId("status-snapshot")).toHaveCount(0);
  release();
  await expect(page.getByTestId("delta-net")).toBeVisible();
  await expect(status(page)).toContainText(/^2 baselines · Comparing A to B · Expected effort/);
  fail = true;
  await page.getByLabel("Comparison metric").selectOption("QUOTED_EFFORT");
  await expect(page.getByRole("button", { name: "Retry comparison", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(status(page)).toContainText(/^2 baselines(?! ·)/);
});

test("view errors lead shell errors and a new error resets the compact message scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const id = await projectId(page, "DEMO-EDIT-MESSAGES");
  let failEditing = false;
  await page.route(`**/api/projects/${id}/scope`, async route => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, historicalPhaseNotice: "Historical working demand is re-resolved (synthetic message ordering check)." } });
  });
  await page.route(`**/api/projects/${id}/editing`, route => failEditing
    ? route.fulfill({ status: 503, json: { error: { message: "Synthetic editing unavailable" } } }) : route.continue());
  await page.route(`**/api/projects/${id}/export`, route => route.fulfill({ status: 503, json: { error: { message: "Synthetic export unavailable" } } }));
  await page.goto("/");
  await selectProject(page, id);
  await enterEditMode(page);
  await expect(page.getByRole("button", { name: "Phases", exact: true })).toBeEnabled();
  failEditing = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(stack(page).getByRole("alert").filter({ hasText: "Synthetic editing unavailable" })).toBeVisible();
  const scroll = stack(page).locator(".message-stack__scroll");
  await expect.poll(() => scroll.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
  expect(await scroll.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Project file (.json)", exact: true }).click();
  await expect(scroll.getByRole("alert")).toHaveText([/Synthetic export unavailable/, /Synthetic editing unavailable/]);
  await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(0);
  const bars = scroll.locator(".message-bar:not(.message-bar--empty)");
  await expect(bars.nth(0)).toHaveClass(/message-bar--error/);
  await expect(bars.nth(1)).toHaveClass(/message-bar--error/);
  await expect(stack(page).getByRole("note")).toContainText("Historical working demand");
});

test("a saved item's late details focus never closes the Export menu the user opened meanwhile", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const id = await projectId(page, "DEMO-EDIT-MESSAGES");
  const before: EditingSnapshot = await editingSnapshot(page, id);
  // After Create item, hold the scope read (a busy server) until the Export menu is open.
  let hold = false, release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  await page.route(`**/api/projects/${id}/scope`, async route => { if (hold) await held; await route.continue(); });
  await page.goto("/");
  await selectProject(page, id);
  await enterEditMode(page);
  await chooseChangeSet(page, before.changeSets[0]!.id);
  await addScopeItem(page, "Work package", "at top level");
  await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
  await page.getByLabel("Title", { exact: true }).fill("Late focus practice task");
  await page.getByLabel("Parent group", { exact: true }).selectOption({ label: "1 Engineering" });
  hold = true;
  await page.getByRole("button", { name: "Create item", exact: true }).click();
  await expect(stack(page).getByRole("status").filter({ hasText: /^Saved\.$/ })).toBeVisible();
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const item = page.getByRole("button", { name: "Project file (.json)", exact: true });
  await expect(item).toBeFocused();
  // The refetch lands and the details pane opens on the new item; it does not take focus from the open menu.
  release();
  await expect(page.locator("#details-pane").getByRole("tab", { name: "Overview", exact: true })).toBeVisible();
  await expect(page.locator("#details-pane")).toContainText("Late focus practice task");
  await expect(item).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(item).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Export", exact: true })).toBeFocused();
});
