import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Shared helpers for the D-137 project switcher (ADR-075 slice 4), replacing the native
 * `getByLabel("Select project")` select and the separate "Show hidden projects" checkbox. The trigger is a
 * button named "Project: <name> <code> [Hidden] [Archived]" (or "Project: No project selected" /
 * "Project: Loading projects…") carrying the selected project id in `data-project-id`. Its popup group
 * "Project switcher" holds the "Projects" listbox, the Show hidden projects toggle, Visibility history and,
 * in Edit only, New project…, Import project…, Refresh from file…, Hide from project list…/Unhide.
 */

/** The project switcher trigger. */
export function projectSwitcher(page: Page): Locator {
  return page.locator("button[data-project-switcher-trigger]");
}

/** The open switcher popup. */
export function projectSwitcherPopup(page: Page): Locator {
  return page.getByRole("group", { name: "Project switcher", exact: true });
}

/** Opens the project switcher (if closed) and returns its popup. */
export async function openProjectSwitcher(page: Page): Promise<Locator> {
  const trigger = projectSwitcher(page);
  await expect(trigger).toBeEnabled();
  if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
  const popup = projectSwitcherPopup(page);
  await expect(popup).toBeVisible();
  return popup;
}

/** Closes the switcher with Escape if it is open (focus returns to the trigger). */
export async function closeProjectSwitcher(page: Page) {
  if (await projectSwitcher(page).getAttribute("aria-expanded") === "true") await page.keyboard.press("Escape");
  await expect(projectSwitcherPopup(page)).toHaveCount(0);
}

/** The listed project options (opens the switcher). */
export async function projectOptions(page: Page): Promise<Locator> {
  return (await openProjectSwitcher(page)).getByRole("listbox", { name: "Projects" }).getByRole("option");
}

/** One project's option by id (opens the switcher). Count 0 when the project is not listed. */
export async function projectOption(page: Page, projectId: string): Promise<Locator> {
  return (await openProjectSwitcher(page)).locator(`[role=option][data-project-id="${projectId}"]`);
}

/** The listed project ids in order (opens and then closes the switcher). */
export async function listedProjectIds(page: Page): Promise<string[]> {
  const ids = await (await projectOptions(page)).evaluateAll(options => options.map(option => option.getAttribute("data-project-id") ?? ""));
  await closeProjectSwitcher(page);
  return ids;
}

/** Selects a project by id through the switcher (replaces `getByLabel("Select project").selectOption(id)`). */
export async function selectProject(page: Page, projectId: string) {
  await (await projectOption(page, projectId)).click();
  await expectSelectedProject(page, projectId);
}

/** Asserts the selected project id ("" when none is selected), replacing `toHaveValue(id)` on the select. */
export async function expectSelectedProject(page: Page, projectId: string) {
  await expect(projectSwitcher(page)).toHaveAttribute("data-project-id", projectId);
}

/** The selected project id ("" when none). */
export async function selectedProjectId(page: Page): Promise<string> {
  return await projectSwitcher(page).getAttribute("data-project-id") ?? "";
}

/** The Show hidden projects toggle (opens the switcher). */
export async function showHiddenToggle(page: Page): Promise<Locator> {
  return (await openProjectSwitcher(page)).getByRole("button", { name: "Show hidden projects", exact: true });
}

/** Sets Show hidden projects on or off and closes the switcher again. */
export async function setShowHiddenProjects(page: Page, enabled: boolean) {
  const toggle = await showHiddenToggle(page);
  if (await toggle.getAttribute("aria-pressed") !== String(enabled)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", String(enabled));
  await closeProjectSwitcher(page);
}

/** Asserts the stored Show hidden projects state (opens and closes the switcher). */
export async function expectShowHiddenProjects(page: Page, enabled: boolean) {
  await expect(await showHiddenToggle(page)).toHaveAttribute("aria-pressed", String(enabled));
  await closeProjectSwitcher(page);
}

/** Turns on Show hidden projects and selects a (hidden) project. */
export async function selectHiddenProject(page: Page, projectId: string) {
  await setShowHiddenProjects(page, true);
  await selectProject(page, projectId);
}

export type ProjectActionName = "New project…" | "Import project…" | "Refresh from file…" | "Hide from project list…" | "Unhide";

/** A project action item in the open switcher (opens it). Edit only; count 0 in View. */
export async function projectAction(page: Page, name: ProjectActionName): Promise<Locator> {
  return (await openProjectSwitcher(page)).getByRole("button", { name, exact: true });
}

/** Opens the switcher and runs a project action, for example "Import project…". */
export async function chooseProjectAction(page: Page, name: ProjectActionName) {
  const item = await projectAction(page, name);
  await expect(item).toBeEnabled();
  await item.click();
}

/** Opens the Visibility history of the selected project in the switcher and returns its region. */
export async function openVisibilityHistory(page: Page): Promise<Locator> {
  const popup = await openProjectSwitcher(page);
  const button = popup.getByRole("button", { name: "Visibility history", exact: true });
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  const region = popup.getByRole("region", { name: /^Visibility history of / });
  await expect(region).toBeVisible();
  return region;
}
