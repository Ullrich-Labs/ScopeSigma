import { enterEditMode } from "./app-bar";
import { expect, test, type Page, type Route } from "./attributed-test";
import { changeSetButton, createChangeSet } from "./change-set";
import { detailsPane } from "./details-pane";
import { animationFrames, createPracticeProject } from "./browser-helpers";

/**
 * Focus return after an editor session (ADR-075 §5.3; `src/features/scope/focus-return.ts`) with a delayed editing
 * refresh: the launcher (the amber bar's Change, disabled during the refresh) gets focus once it is usable again, and a
 * focus move made meanwhile — without any key or pointer event — is never taken back.
 */
async function practiceInEdit(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const projectId = await createPracticeProject(page);
  await enterEditMode(page);
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();
  return projectId;
}
/** Holds editing reads (the post-save refresh) from `start()` until `release()`; `held()` resolves once one is held. */
async function holdRefresh(page: Page, projectId: string) {
  let holding = false, release!: () => void, arrived!: () => void;
  let gate = new Promise<void>(resolve => { release = resolve; });
  let held = new Promise<void>(resolve => { arrived = resolve; });
  await page.route(`**/api/projects/${projectId}/editing`, async (route: Route) => {
    if (route.request().method() === "GET" && holding) { arrived(); await gate; }
    await route.continue();
  });
  return {
    start: () => {
      holding = true;
      gate = new Promise<void>(resolve => { release = resolve; });
      held = new Promise<void>(resolve => { arrived = resolve; });
    },
    held: () => held,
    release: () => { holding = false; release(); },
  };
}

test("after creating a Change Set from the bar, focus reaches Change once the delayed refresh has finished", { tag: "@core" }, async ({ page }) => {
  // A controlled page clock: the refresh stays held for the full 1.5 s of page time without a real-time wait.
  await page.clock.install();
  const projectId = await practiceInEdit(page);
  const refresh = await holdRefresh(page, projectId);
  await changeSetButton(page).click();
  refresh.start();
  await createChangeSet(page, { code: `FOCUS-${Date.now().toString(36).toUpperCase()}`, internal: "Focus return with a slow refresh" });
  await expect(changeSetButton(page)).toBeDisabled();
  // The refresh is in flight and held for 1.5 s of page time; the frame-driven focus return keeps waiting for the
  // disabled launcher through every frame of it.
  await refresh.held();
  await page.clock.runFor(1_500);
  refresh.release();
  await expect(changeSetButton(page)).toBeEnabled();
  await expect(changeSetButton(page)).toBeFocused();
});

test("a focus move during the delayed refresh (no key or pointer event) is never taken back", { tag: "@core" }, async ({ page }) => {
  const projectId = await practiceInEdit(page);
  const refresh = await holdRefresh(page, projectId);
  await changeSetButton(page).click();
  refresh.start();
  await createChangeSet(page, { code: `MOVE-${Date.now().toString(36).toUpperCase()}`, internal: "Focus moved during a slow refresh" });
  await expect(changeSetButton(page)).toBeDisabled();
  // Programmatic focus, as assistive technology may do: no keydown or pointerdown reaches the page.
  const search = page.getByRole("textbox", { name: "Search scope" });
  await search.focus();
  refresh.release();
  await expect(changeSetButton(page)).toBeEnabled();
  // The focus return runs once per animation frame and would act within a frame of the launcher becoming usable.
  await animationFrames(page, 10);
  await expect(search).toBeFocused();
});
