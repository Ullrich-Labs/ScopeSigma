import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Shared helpers for the D-137 app bar (ADR-075 slice 3). The former header controls moved into menus:
 * the View/Edit switch ("View / Edit: Switch to Edit mode", D-123) became the mode menu
 * "Viewing / Editing" split control; these helpers retain menu-opening semantics; Guided tour, Field
 * help and About moved into Help; Theme and Download backup into Settings; Your name into the avatar
 * menu. The yellow Editing chip became the amber editing bar (`editing-bar`).
 */
export type ModeLabel = "Viewing" | "Editing" | "Editing paused";

/** The chevron menu trigger in any state (the toggle is a separate control under D-143). */
export function modeMenu(page: Page): Locator {
  return page.getByRole("button", { name: "Mode options", exact: true });
}

/** The mode menu trigger while it shows `label`. */
export function modeButton(page: Page, label: ModeLabel): Locator {
  return page.getByRole("group", { name: "Mode control", exact: true }).filter({ has: page.getByRole("button", { name: `${label}: switch to ${label === "Editing" ? "Viewing" : "Editing"}`, exact: true }) }).getByRole("button", { name: "Mode options", exact: true });
}

/** The visible reason shown next to a disabled mode menu. */
export function modeDisabledReason(page: Page): Locator {
  return page.getByTestId("mode-disabled-reason");
}

async function chooseMode(page: Page, mode: "Viewing" | "Editing") {
  await modeMenu(page).click();
  await page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: mode, exact: true }).click();
}

/** Opens the mode menu and chooses Editing (opens Your name first when no local profile exists). */
export async function enterEditMode(page: Page) { await chooseMode(page, "Editing"); }

/** Opens the mode menu and chooses Viewing. */
export async function enterViewMode(page: Page) { await chooseMode(page, "Viewing"); }

/** Enters Edit only when the mode menu currently shows Viewing (idempotent setup for retried steps). */
export async function ensureEditMode(page: Page) {
  if (await modeButton(page, "Viewing").isVisible()) await enterEditMode(page);
  await expect(modeButton(page, "Editing")).toBeVisible();
}

/** Asserts the mode menu shows `label`. */
export async function expectMode(page: Page, label: ModeLabel) {
  await expect(modeButton(page, label)).toBeVisible();
}

/** The amber editing bar under the tabs ("Editing as <name> · Change Set …"), replacing the Editing chip. */
export function editingBar(page: Page): Locator {
  return page.getByTestId("editing-bar");
}

export type AppMenuName = "Help" | "Settings" | "Profile";

/** The trigger of an app-bar menu. The avatar trigger is named "<initials>: profile" or "Profile". */
export function appMenuButton(page: Page, menu: AppMenuName): Locator {
  return menu === "Profile" ? page.getByRole("button", { name: /^(.+: profile|Profile)$/ }) : page.getByRole("button", { name: menu, exact: true });
}

/** Opens an app-bar menu (if closed) and returns its labelled group. */
export async function openAppMenu(page: Page, menu: AppMenuName): Promise<Locator> {
  const trigger = appMenuButton(page, menu);
  if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
  const group = page.getByRole("group", { name: menu, exact: true });
  await expect(group).toBeVisible();
  return group;
}

/** Opens a menu and activates one of its items, for example Help → "About ScopeΣ". */
export async function chooseMenuItem(page: Page, menu: AppMenuName, item: string) {
  const group = await openAppMenu(page, menu);
  await group.getByRole("button", { name: item, exact: true }).click();
}

/** Opens the Your name dialog from the avatar menu. */
export async function openYourName(page: Page) { await chooseMenuItem(page, "Profile", "Your name"); }

/** Opens Download backup from the Settings menu. */
export async function openDownloadBackup(page: Page) { await chooseMenuItem(page, "Settings", "Download backup"); }

/** Opens About ScopeΣ from the Help menu. */
export async function openAbout(page: Page) { await chooseMenuItem(page, "Help", "About ScopeΣ"); }

/** Opens the guided tour start (or Your name first) from the Help menu. */
export async function openGuidedTour(page: Page) { await chooseMenuItem(page, "Help", "Guided tour"); }

/** The Field help on/off toggle inside the Help menu (opens the menu). */
export async function fieldHelpToggle(page: Page): Promise<Locator> {
  return (await openAppMenu(page, "Help")).getByRole("button", { name: "Field help", exact: true });
}

/** Sets Field help on or off through the Help menu and closes the menu again. */
export async function setFieldHelp(page: Page, enabled: boolean) {
  const toggle = await fieldHelpToggle(page);
  if (await toggle.getAttribute("aria-pressed") !== String(enabled)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", String(enabled));
  await page.keyboard.press("Escape");
}

export type ThemeChoice = "system" | "light" | "dark";
const themeLabels: Record<ThemeChoice, string> = { system: "System default", light: "Light", dark: "Dark" };

/** Chooses a theme in the Settings menu (formerly the Appearance select) and closes the menu. */
export async function setTheme(page: Page, theme: ThemeChoice) {
  const group = await openAppMenu(page, "Settings");
  await group.getByRole("radio", { name: themeLabels[theme], exact: true }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "Settings", exact: true })).toHaveCount(0);
}

/** The local-name line in the avatar menu ("Editing as …", "Local name: …", "Name required to edit"); opens the menu. */
export async function actorStatus(page: Page): Promise<Locator> {
  return (await openAppMenu(page, "Profile")).locator(".actor-status");
}
