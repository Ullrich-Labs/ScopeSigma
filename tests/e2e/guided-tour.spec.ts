import { changeSetChooser, paneEditor } from "./change-set";
import { errors, expect, test, type Locator, type Page } from "./base-test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { tourSteps, type TourStep, type TourTarget } from "../../src/features/tour/tour-steps";
import { tourStorageKey } from "../../src/features/tour/tour-state";
import { appMenuButton, editingBar, openGuidedTour, setTheme } from "./app-bar";
import { expectSelectedProject, expectShowHiddenProjects, listedProjectIds, projectSwitcher, selectedProjectId, selectProject } from "./project-switcher";
import { editingSnapshot } from "./browser-helpers";
import { detailsPane } from "./details-pane";

// Isolate the two project-creating runs from one another as well.
test.describe.configure({ mode: "serial" });

function targetLocator(page: Page, target: TourTarget): Locator {
  return target.by === "label" ? page.getByLabel(target.name, { exact: true })
    : target.by === "tour" ? page.locator(`[data-tour="${target.name}"]`)
      : page.getByRole(target.role, { name: target.name, exact: true });
}
async function perform(page: Page, step: TourStep) {
  const card = page.getByRole("region", { name: "Guided tour step", exact: true });
  if (step.advance === "next") { await card.getByRole("button", { name: "Next", exact: true }).click(); return; }
  const target = targetLocator(page, step.target);
  if (step.advance.action === "fill") await target.fill(step.advance.value);
  else if (step.advance.action === "select") {
    const includes = step.advance.labelIncludes;
    const option = (await target.locator("option").allTextContents()).find(text => text.includes(includes));
    expect(option).toBeDefined(); await target.selectOption({ label: option! });
  } else {
    if (step.advance.acceptCompleted) {
      const activeStep = page.locator(`[data-step-id="${step.id}"]`);
      const advanced = card.and(page.locator(`[data-step-id]:not([data-step-id="${step.id}"])`));
      // Scope retries to the current card so a later step cannot receive the click.
      const activeTarget = page.locator("body").filter({ has: card.and(activeStep) }).locator(target);
      for (;;) {
        await activeTarget.or(advanced).filter({ visible: true }).first().waitFor({ state: "visible" });
        if (await advanced.isVisible()) return;
        try {
          await activeTarget.click({ timeout: 500 });
          break;
        } catch (error) {
          // A bounded attempt lets us check for advancement again without leaving a click pending.
          if (!(error instanceof errors.TimeoutError)) throw error;
        }
      }
    } else await target.click();
    if (step.id === "staffing-editor") {
      await expect(paneEditor(page, "Edit item").or(changeSetChooser(page))).toBeVisible();
    }
    if (step.id === "staffing-editor" && await changeSetChooser(page).isVisible()) {
      await changeSetChooser(page).getByRole("radio", { name: "EDITING-SETUP", exact: true }).check();
      await changeSetChooser(page).getByRole("button", { name: "Use and continue", exact: true }).click();
      await expect(changeSetChooser(page)).toBeHidden();
      await expect(paneEditor(page, "Edit item")).toBeVisible();
    }
  }
}
async function capture(page: Page, name: string) {
  const directory = process.env.BROWSER_EVIDENCE_DIR;
  if (directory) { await mkdir(directory, { recursive: true }); await page.screenshot({ path: path.join(directory, `tour-${name}.png`) }); }
}
async function assertPlacement(page: Page, step: TourStep, viewport: { width: number; height: number }) {
  const card = page.getByRole("region", { name: "Guided tour step", exact: true });
  await expect(card).toHaveAttribute("data-step-id", step.id); await expect(card).toBeVisible();
  const target = targetLocator(page, step.target); await expect(target).toBeVisible();
  await expect(target).toHaveClass(/tour-highlight/);
  await expect.poll(async () => {
    const box = await card.boundingBox(), control = await target.boundingBox();
    if (!box || !control) return false;
    const inside = box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height;
    const separate = box.x >= control.x + control.width || box.x + box.width <= control.x || box.y >= control.y + control.height || box.y + box.height <= control.y;
    return inside && separate;
  }, { message: `${step.id}: popover must stay in the viewport and never overlap its target` }).toBe(true);
  await expect(card.getByRole("button", { name: "Next", exact: true })).toHaveCount(step.advance === "next" ? 1 : 0);
}

// "compact" is below the ~968 px breakpoint where even the viewing pane is a full-width view that hides the grid
// (ADR-075 §3.9): the staffing steps then accept the already-open Control logic details (R2 review 5).
for (const viewport of [{ name: "desktop", width: 1920, height: 1080 }, { name: "laptop", width: 1280, height: 720 }, { name: "compact", width: 900, height: 700 }]) {
  test(`real guided tour, resume and user record at ${viewport.name} width`, async ({ page }) => {
    test.setTimeout(180000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.setViewportSize(viewport); await page.goto("/");
    await setTheme(page, viewport.name === "laptop" ? "dark" : "light");
    // D-137: the tour starts from the Help menu.
    await openGuidedTour(page);
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await profile.getByLabel("Your name", { exact: true }).fill(`Tour author ${viewport.name}`);
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    const start = page.getByRole("dialog", { name: "Start guided tour", exact: true });
    await expect(start).toContainText("Practice projects start hidden from the project list");
    await expect(start).toContainText("Turn on Show hidden projects in the project switcher to find them again");
    await expect(start).toContainText("An admin can permanently delete hidden projects on the Super admin page with the admin password");
    await start.getByRole("button", { name: "Create practice project and start", exact: true }).click();
    const card = page.getByRole("region", { name: "Guided tour step", exact: true });
    await expect(card).toHaveAttribute("data-step-id", "welcome", { timeout: 60000 });
    const projectId = await selectedProjectId(page);
    // The switcher shows the name first, the code as a secondary label and Hidden as a text tag (D-137).
    await expect(projectSwitcher(page).locator(".project-switcher__name")).toHaveText("Guided tour practice · synthetic");
    await expect(projectSwitcher(page).locator(".project-tag")).toHaveText("Hidden");
    const code = (await projectSwitcher(page).locator(".project-switcher__code").textContent())!;
    expect(code).toMatch(/^TOUR-\d{8}-\d{6}(?:-[a-f0-9]{8})?$/);
    // Open help after the tour has installed its document capture listener.
    // Help gets the first Escape; the next one reaches the tour confirmation.
    const fieldHelp = page.getByRole("button", { name: "Help: Expected (h)", exact: true });
    await fieldHelp.focus();
    await expect(page.getByRole("tooltip")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(card).toHaveAttribute("data-step-id", "welcome");
    await expect(card.getByRole("heading", { name: "Exit guided tour?", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(card.getByRole("heading", { name: "Exit guided tour?", exact: true })).toBeVisible();
    await card.getByRole("button", { name: "Keep touring", exact: true }).click();
    // Keep touring restores focus to the help trigger, which can reopen it.
    if (await page.getByRole("tooltip").count()) await page.keyboard.press("Escape");
    // Exercise Back before the common walk; no write has occurred.
    await card.getByRole("button", { name: "Next", exact: true }).click();
    await expect(card).toHaveAttribute("data-step-id", "search");
    await card.getByRole("button", { name: "Back", exact: true }).click();
    await expect(card).toHaveAttribute("data-step-id", "welcome");
    const other = (await listedProjectIds(page)).find(value => value !== projectId);
    await expectShowHiddenProjects(page, false);
    const practice = (await (await page.request.get("/api/projects")).json()).find((project: { id: string }) => project.id === projectId);
    expect(practice.hidden).toBe(true);
    expect(other).toBeTruthy();
    await selectProject(page, other!);
    await expect(card.getByRole("heading")).toHaveText("Guided tour paused");
    await card.getByRole("button", { name: "Return to practice project", exact: true }).click();
    await expectSelectedProject(page, projectId);
    await expect(card).toHaveAttribute("data-step-id", "welcome");
    const reloaded = new Set<string>();
    // Steps the real tour completes without a click because their result is already on screen: the persistent Edit
    // session (staffing-edit), the Control logic details still open after the estimate save (staffing-details) and
    // after the staffing save (staffing-inspect). After the staffing reload, Edit and the pane must be reopened.
    const autoAccepted = (id: string | undefined) => id === "staffing-inspect"
      || (!reloaded.has("staffing-units") && (id === "staffing-edit" || id === "staffing-details"));
    for (let index = 0; index < tourSteps.length; index++) {
      const step = tourSteps[index]!;
      if (["hours", "staffing-units"].includes(step.id) && !reloaded.has(step.id)) {
        // Reload an actual editor: unsaved input is not replayed. Recover through
        // a safe checkpoint and the same shared steps, never automatically save.
        await expect(page).toHaveURL(/[?&]item=/);
        await page.reload(); reloaded.add(step.id);
        const checkpoint = step.id === "hours" ? "edit-mode" : "staffing-edit";
        await expect(card).toHaveAttribute("data-step-id", checkpoint);
        await expectSelectedProject(page, projectId);
        await expect(page.getByRole("treegrid", { name: "Scope", exact: true })).toBeVisible();
        index = tourSteps.findIndex(step => step.id === checkpoint) - 1; continue;
      }
      if (autoAccepted(step.id)) {
        // The previous step already waited for the step after this one. After reload the same steps require a click.
        if (step.id === "staffing-edit") await expect(editingBar(page)).toBeVisible();
        if (step.id === "staffing-details") await expect(page.getByRole("button", { name: "Edit item", exact: true })).toBeVisible();
        if (step.id === "staffing-inspect") await expect(page.getByRole("tab", { name: "Resources", exact: true })).toBeVisible();
        continue;
      }
      await assertPlacement(page, step, viewport);
      // Pane steps: the docked details pane is non-modal, so the overlay is hosted by the body, not the pane or a
      // dialog (D-137 slices 7–9; the estimate editor steps since slice 9).
      if (["history", "history-read", "close-history", "change-set-pick", "change-set-use", "hours", "allocation", "preview", "preview-read", "save-estimate", "staffing-units", "save-staffing", "resources", "resources-read", "close-resources"].includes(step.id)) {
        expect(await card.evaluate(node => node.parentElement === document.body && !node.closest("#details-pane, dialog"))).toBe(true);
      }
      if (["history-read", "preview-read", "resources-read", "contributions-read", "backup-read"].includes(step.id)) await capture(page, `${viewport.name}-${step.id}`);
      if (step.id === "backup-open") {
        // The open menu takes Escape before the tour (ADR-075 §5.4): it closes, focus returns to its
        // trigger and the step stays. A press in the tour card leaves the menu open (D-137).
        const menu = "Settings";
        const group = page.getByRole("group", { name: menu, exact: true });
        const trigger = appMenuButton(page, "Settings");
        await card.getByRole("heading", { name: step.title, exact: true }).click();
        await expect(group).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(group).toHaveCount(0);
        await expect(trigger).toBeFocused();
        await expect(card).toHaveAttribute("data-step-id", step.id);
        await expect(card.getByRole("heading", { name: "Exit guided tour?", exact: true })).toHaveCount(0);
        await trigger.click();
        await expect(group).toBeVisible();
        await assertPlacement(page, step, viewport);
      }
      if (step.id === "hours") {
        await targetLocator(page, step.target).focus(); await page.keyboard.press("Escape");
        await expect(card.getByRole("heading")).toHaveText("Exit guided tour?");
        await expect(card.getByRole("button", { name: "Keep touring", exact: true })).toBeFocused();
        await card.getByRole("button", { name: "Keep touring", exact: true }).click();
        await expect(card).toHaveAttribute("data-step-id", "hours");
      }
      if (step.id === "save-estimate") {
        // Hold a successful real save response while Escape confirmation is
        // shown. Its observed click must survive Keep touring.
        let release!: () => void, held!: () => void;
        const hold = new Promise<void>(resolve => { release = resolve; });
        const responseHeld = new Promise<void>(resolve => { held = resolve; });
        const endpoint = `**/api/projects/${projectId}/editing`;
        await page.route(endpoint, async route => {
          if (route.request().method() !== "POST" || route.request().postDataJSON().action !== "estimate.revise") { await route.continue(); return; }
          const response = await route.fetch(); held(); await hold; await route.fulfill({ response });
        });
        await perform(page, step); await responseHeld;
        await page.keyboard.press("Escape");
        await expect(card.getByRole("button", { name: "Keep touring", exact: true })).toBeFocused();
        release();
        await expect(page.locator('[data-tour="save-notice"]')).toBeVisible();
        await expect(card).toHaveAttribute("data-step-id", step.id);
        await card.getByRole("button", { name: "Keep touring", exact: true }).click();
        await page.unroute(endpoint);
      } else if (step.id === "backup-capture") await card.getByRole("button", { name: "Skip step", exact: true }).click();
      else await perform(page, step);
      if (index < tourSteps.length - 1) {
        let next = index + 1;
        while (autoAccepted(tourSteps[next]?.id)) next++;
        await expect(card).toHaveAttribute("data-step-id", tourSteps[next]!.id, { timeout: 20000 });
      }
      if (tourSteps[index + 1]?.useCase !== step.useCase) await capture(page, `${viewport.name}-use-case-${step.useCase}`);
    }
    const summary = page.getByRole("region", { name: "Guided tour record", exact: true });
    await expect(summary.getByRole("heading")).toHaveText("Guided tour complete");
    await expect(summary).toContainText(`${tourSteps.length - 1} completed · 1 skipped · 0 unfinished`);
    // The record points at the served project manager manual (#767).
    await expect(summary.getByRole("link", { name: "User manual (new tab)", exact: true })).toHaveAttribute("href", "/manual/pm-manual.html");
    const pendingDownload = page.waitForEvent("download");
    await summary.getByRole("button", { name: "Download tour record", exact: true }).click();
    const download = await pendingDownload;
    const record = JSON.parse(await readFile((await download.path())!, "utf8"));
    expect(download.suggestedFilename()).toBe(`${code}-tour-record.json`);
    expect(record).toMatchObject({ kind: "GUIDED_TOUR_USER_RUN", tourVersion: 4, practiceProject: { id: projectId, code }, outcome: "finished", viewport: { width: viewport.width, height: viewport.height } });
    expect(record.steps.map((step: { id: string }) => step.id)).toEqual(tourSteps.map(step => step.id));
    expect(record.steps.every((step: { id: string; status: string; ms: number }) => step.status === (step.id === "backup-capture" ? "skipped" : "completed") && Number.isFinite(step.ms) && step.ms >= 0)).toBe(true);
    expect(Date.parse(record.endedAt)).toBeGreaterThanOrEqual(Date.parse(record.startedAt)); expect(record.durationMs).toBeGreaterThan(0);
    expect(await page.evaluate(key => !!sessionStorage.getItem(key), tourStorageKey)).toBe(true);
    await capture(page, `${viewport.name}-record`);
    if (process.env.BROWSER_EVIDENCE_DIR) await writeFile(path.join(process.env.BROWSER_EVIDENCE_DIR, `tour-record-${viewport.name}.json`), JSON.stringify(record, null, 2));
    await summary.getByRole("button", { name: "Close tour", exact: true }).click();
    // Focus returns to the Help menu trigger that launched the tour (D-137).
    await expect(appMenuButton(page, "Help")).toBeFocused();
    expect(await page.evaluate(key => sessionStorage.getItem(key), tourStorageKey)).toBeNull();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}


test("a save during preview review cannot strand the tour on an absent Save estimate control", async ({ page }) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/"); await openGuidedTour(page);
  const profile = page.getByRole("dialog", { name: "Your name", exact: true });
  await profile.getByLabel("Your name", { exact: true }).fill("Tour regression author");
  await profile.getByRole("button", { name: "Save name", exact: true }).click();
  await page.getByRole("button", { name: "Create practice project and start", exact: true }).click();
  const card = page.getByRole("region", { name: "Guided tour step", exact: true });
  for (const step of tourSteps) {
    await expect(card).toHaveAttribute("data-step-id", step.id, { timeout: 60000 });
    if (step.id === "preview-read") break;
    await perform(page, step);
  }
  await expect(page.locator('[data-tour="estimate-preview"]')).toHaveClass(/tour-highlight/);
  await expect(page.getByRole("button", { name: "Save estimate", exact: true })).not.toHaveClass(/tour-highlight/);
  await page.getByRole("button", { name: "Save estimate", exact: true }).click();
  await expect(page.locator('[data-tour="save-notice"]')).toBeVisible();
  await card.getByRole("button", { name: "Next", exact: true }).click();
  await expect(card).toHaveAttribute("data-step-id", "staffing-change-set");
  await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toHaveCount(0);
});

// #778: at the compact height the card is capped above its target and scrolls. Its periodic re-layout used to lift the
// cap to measure the card, which reset the card's scroll to the top: Next, scrolled into view, jumped away again, and
// a click whose press and release straddled a re-layout under load was lost (the tour stayed on welcome).
test("re-laying out a scrolled compact tour card keeps its scroll position and Next in view (#778)", async ({ page }) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto("/"); await openGuidedTour(page);
  const profile = page.getByRole("dialog", { name: "Your name", exact: true });
  await profile.getByLabel("Your name", { exact: true }).fill("Tour scroll author");
  await profile.getByRole("button", { name: "Save name", exact: true }).click();
  await page.getByRole("button", { name: "Create practice project and start", exact: true }).click();
  const card = page.getByRole("region", { name: "Guided tour step", exact: true });
  await expect(card).toHaveAttribute("data-step-id", "welcome", { timeout: 60000 });
  const projectId = await selectedProjectId(page);
  // Pause and return: the resume notice makes the welcome card taller than the room above the grid.
  await selectProject(page, (await listedProjectIds(page)).find(value => value !== projectId)!);
  await card.getByRole("button", { name: "Return to practice project", exact: true }).click();
  await expect(card.getByText("Resumed from the last safe step.", { exact: false })).toBeVisible();
  const next = card.getByRole("button", { name: "Next", exact: true });
  await expect.poll(() => card.evaluate(node => node.scrollHeight > node.clientHeight), { message: "precondition: the card scrolls" }).toBe(true);
  await next.scrollIntoViewIfNeeded();
  // The resize listener runs the same re-layout as the periodic tick, synchronously, so no timed wait is needed.
  const after = await card.evaluate(node => {
    const before = node.scrollTop;
    window.dispatchEvent(new Event("resize"));
    return { before, after: node.scrollTop };
  });
  expect(after.before).toBeGreaterThan(0);
  expect(after.after).toBe(after.before);
  await expect(next).toBeInViewport({ ratio: 1 });
  await next.click();
  await expect(card).toHaveAttribute("data-step-id", "search");
});

// #778 review: when the room beside a target is smaller than the card's padding and borders, the capped card is still
// taller than the cap. Placement must use the rendered height, so the card hides rather than covering its target.
test("a capped tour card never covers a target that leaves less room than its padding (#778)", async ({ page }) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto("/"); await openGuidedTour(page);
  const profile = page.getByRole("dialog", { name: "Your name", exact: true });
  await profile.getByLabel("Your name", { exact: true }).fill("Tour cap author");
  await profile.getByRole("button", { name: "Save name", exact: true }).click();
  await page.getByRole("button", { name: "Create practice project and start", exact: true }).click();
  const card = page.getByRole("region", { name: "Guided tour step", exact: true });
  await expect(card).toHaveAttribute("data-step-id", "welcome", { timeout: 60000 });
  await expect(page.locator('[data-tour="practice-scope"]').filter({ visible: true })).toHaveClass(/tour-highlight/);
  // A full-width target from y = 28 to the bottom leaves 28 px above it: an 8 px cap, while the card renders 32 px.
  await page.addStyleTag({ content: '[data-tour="practice-scope"] { position: fixed !important; inset: 28px 0 0 0 !important; }' });
  // The resize listener runs the tour's re-layout synchronously; React then applies the computed position. A hidden card
  // leaves the accessibility tree, so read it by its overlay attribute rather than by role.
  await page.evaluate(() => { window.dispatchEvent(new Event("resize")); });
  await expect.poll(() => page.evaluate(() => {
    const node = document.querySelector<HTMLElement>('[data-tour-overlay][data-step-id="welcome"]');
    const control = document.querySelector('[data-tour="practice-scope"]');
    if (!node?.matches(":popover-open") || !control) return false;
    const target = control.getBoundingClientRect();
    if (target.top !== 28 || target.left !== 0 || target.right !== innerWidth || target.bottom < innerHeight) return false;
    const box = node.getBoundingClientRect();
    const overlaps = box.x < target.right && box.right > target.x && box.y < target.bottom && box.bottom > target.y;
    return getComputedStyle(node).visibility === "hidden" || !overlaps;
  }), { message: "the card is hidden or clear of its target" }).toBe(true);
});

/** Performs the current step until the card shows `stop`; steps that accept an already shown result are passed over. */
async function walkTo(page: Page, card: Locator, stop: string) {
  for (;;) {
    const id = await card.getAttribute("data-step-id");
    if (id === stop) return;
    await perform(page, tourSteps.find(step => step.id === id)!);
    await expect(card).not.toHaveAttribute("data-step-id", id!, { timeout: 20000 });
  }
}

test("perform continues when staffing-edit completes after the card was read", async ({ page }) => {
  test.setTimeout(5000);
  const card = page.getByRole("region", { name: "Guided tour step", exact: true });
  const step = tourSteps.find(step => step.id === "staffing-edit")!;
  const target = targetLocator(page, step.target);
  const advance = () => card.evaluate(node => { node.setAttribute("data-step-id", "staffing-change-set"); });

  await test.step("the target is already gone", async () => {
    await page.setContent('<section aria-label="Guided tour step" data-step-id="staffing-edit">Continue editing</section>');
    await expect(card).toHaveAttribute("data-step-id", step.id);
    await advance();
    await perform(page, step);
    await expect(card).toHaveAttribute("data-step-id", "staffing-change-set");
  });

  await test.step("the target disappears during click actionability checks", async () => {
    await page.setContent(`
      <section aria-label="Guided tour step" data-step-id="staffing-edit">Continue editing</section>
      <button disabled>Viewing: switch to Editing</button>
    `);
    await expect(target).toBeVisible();
    await expect(target).toBeDisabled();
    // Leave the button in place for the visibility wait and the first click check.
    let checks = 0;
    await page.addLocatorHandler(target, async () => {
      if (++checks < 3) return;
      await target.evaluate(node => node.remove());
      await advance();
    }, { times: 3, noWaitAfter: true });
    await perform(page, step);
    await expect(card).toHaveAttribute("data-step-id", "staffing-change-set");
    await expect(target).toHaveCount(0);
  });
});

// R3 follow-ups b and c (2026-11-06 slice 10b review): at the compact width the viewing pane is a full-width view that
// hides the grid. Auto-accepted staffing steps check which item the pane shows, and a step reached with Back whose result
// is already shown offers Next instead of waiting for a hidden grid control.
test("staffing steps accept only Control logic's details, and Back to an already done step offers Next (compact)", async ({ page }) => {
  test.setTimeout(180000);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto("/"); await openGuidedTour(page);
  const profile = page.getByRole("dialog", { name: "Your name", exact: true });
  await profile.getByLabel("Your name", { exact: true }).fill("Tour back-navigation author");
  await profile.getByRole("button", { name: "Save name", exact: true }).click();
  await page.getByRole("button", { name: "Create practice project and start", exact: true }).click();
  const card = page.getByRole("region", { name: "Guided tour step", exact: true });
  await expect(card).toHaveAttribute("data-step-id", "welcome", { timeout: 60000 });
  const projectId = await selectedProjectId(page);
  const snapshot = await editingSnapshot(page, projectId) as { items: Array<{ id: string; values: { title: string; parentScopeItemId: string | null } }> };
  const control = snapshot.items.find(item => item.values.title === "Control logic")!;
  const parent = snapshot.items.find(item => item.id === control.values.parentScopeItemId)!.values.title;
  await walkTo(page, card, "staffing-change-set");
  const pane = detailsPane(page);
  const nextButton = card.getByRole("button", { name: "Next", exact: true });
  // (b) Another item's details (its group, which also has Edit item) must not satisfy "Choose the work package".
  await pane.getByRole("button", { name: "Back to grid", exact: true }).click();
  await page.getByRole("treegrid").getByRole("button", { name: parent, exact: true }).click();
  await expect(pane.getByRole("heading", { name: parent, exact: true })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Edit item", exact: true })).toBeVisible();
  await nextButton.click();
  await expect(card).toHaveAttribute("data-step-id", "staffing-details");
  // Kept fixed wait (#727): proves the step does not complete across several 100 ms tour polls; no event marks a poll that did nothing.
  await page.waitForTimeout(600);
  await expect(card).toHaveAttribute("data-step-id", "staffing-details");
  await expect(nextButton).toHaveCount(0);
  // Choosing Control logic completes it.
  await pane.getByRole("button", { name: "Back to grid", exact: true }).click();
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await expect(card).toHaveAttribute("data-step-id", "staffing-editor");
  await walkTo(page, card, "resources");
  // (c) Back from "Open Resources": the grid's Control logic is hidden by the full-width pane, which already shows its
  // details. The step does not complete by itself (Back stays usable) but offers Next.
  await expect(page.getByRole("treegrid")).toBeHidden();
  await card.getByRole("button", { name: "Back", exact: true }).click();
  await expect(card).toHaveAttribute("data-step-id", "staffing-inspect");
  await expect(card).toContainText("This step is already done. Choose Next to continue.");
  await expect(card).not.toContainText("Looking for this button or field.");
  // The revisit state is announced: the polite live region names the waiting step and the Next action.
  await expect(card.locator(".sr-only[aria-live=polite]")).toHaveText(/^Step \d+\. Inspect the saved assignment\. .* This step is already done\. Choose Next to continue\.$/);
  // Kept fixed wait (#727): proves the step does not complete across several 100 ms tour polls; no event marks a poll that did nothing.
  await page.waitForTimeout(600);
  await expect(card).toHaveAttribute("data-step-id", "staffing-inspect");
  await nextButton.click();
  await expect(card).toHaveAttribute("data-step-id", "resources");
  await expect(nextButton).toHaveCount(0);
  await expect(card.locator(".sr-only[aria-live=polite]")).not.toContainText("already done");
  await perform(page, tourSteps.find(step => step.id === "resources")!);
  await expect(card).toHaveAttribute("data-step-id", "resources-read");
});
