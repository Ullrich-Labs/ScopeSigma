import { pickChangeSet, expectWorkingChangeSet, changeSetButton, changeSetChooser } from "./change-set";
import { test as plainTest } from "./base-test";
import { expect, test } from "./attributed-test";
import { appMenuButton, editingBar, enterEditMode, enterViewMode, expectMode, modeButton, modeDisabledReason, modeMenu, openAppMenu, setTheme } from "./app-bar";
import { openDemoLine } from "./browser-helpers";

// D-137 / ADR-075 slice 3: app-bar menus, mode menu and amber editing bar.

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`app-bar menus are keyboard operable and close back to their trigger at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openDemoLine(page);
    const menus = [
      { trigger: modeButton(page, "Viewing"), group: "Mode", items: ["Viewing", "Editing"] },
      { trigger: appMenuButton(page, "Help"), group: "Help", items: ["Guided tour", "User manual (new tab)", "Keyboard shortcuts", "Field help", "About ScopeΣ", "Diagnosis (new tab)"] },
      { trigger: appMenuButton(page, "Settings"), group: "Settings", items: ["System default", "Download backup"] },
      { trigger: appMenuButton(page, "Profile"), group: "Profile", items: ["Your name"] },
    ];
    for (const menu of menus) {
      await expect(menu.trigger).toHaveAttribute("aria-expanded", "false");
      await menu.trigger.focus();
      await page.keyboard.press("Enter");
      const group = page.getByRole("group", { name: menu.group, exact: true });
      await expect(group).toBeVisible();
      await expect(menu.trigger).toHaveAttribute("aria-expanded", "true");
      await expect(menu.trigger).toHaveAttribute("aria-controls", (await group.getAttribute("id"))!);
      // Opening moves focus to the first item; arrows, Home and End move between items.
      const first = group.getByRole(menu.items[0] === "System default" ? "radio" : "button", { name: menu.items[0], exact: true });
      await expect(first).toBeFocused();
      if (menu.items.length > 1) {
        await page.keyboard.press("End");
        await expect(group.getByRole(menu.group === "Help" ? "link" : "button", { name: menu.items.at(-1), exact: true })).toBeFocused();
        await page.keyboard.press("Home");
        await expect(first).toBeFocused();
      }
      await page.keyboard.press("Escape");
      await expect(group).toHaveCount(0);
      await expect(menu.trigger).toBeFocused();
      await expect(menu.trigger).toHaveAttribute("aria-expanded", "false");
      // ArrowDown on the trigger opens it too; a pointer press outside closes it.
      await page.keyboard.press("ArrowDown");
      await expect(group).toBeVisible();
      await page.getByRole("treegrid", { name: "Scope", exact: true }).click({ position: { x: 20, y: 10 } });
      await expect(group).toHaveCount(0);
    }
    // ↓/↑ wrap around the items.
    await appMenuButton(page, "Help").click();
    const help = page.getByRole("group", { name: "Help", exact: true });
    const helpItems = ["Guided tour", "User manual (new tab)", "Keyboard shortcuts", "Field help", "About ScopeΣ", "Diagnosis (new tab)"].map(name => help.getByRole(name.endsWith("(new tab)") ? "link" : "button", { name, exact: true }));
    await expect(helpItems[0]!).toBeFocused();
    for (const index of [1, 2, 3, 4, 5, 0]) { await page.keyboard.press("ArrowDown"); await expect(helpItems[index]!).toBeFocused(); }
    for (const index of [5, 4, 3, 2, 1, 0]) { await page.keyboard.press("ArrowUp"); await expect(helpItems[index]!).toBeFocused(); }
    // User manual opens the served PM manual at its one fixed address in a new tab (#767).
    await expect(helpItems[1]!).toHaveAttribute("href", "/manual/pm-manual.html");
    await expect(helpItems[1]!).toHaveAttribute("target", "_blank");
    const manual = await page.request.get("/manual/pm-manual.html");
    expect(manual.ok()).toBe(true);
    expect(manual.headers()["content-type"]).toContain("text/html");
    expect(await manual.text()).toContain("<title>");
    // Tab past the last item leaves the menu and closes it.
    for (let i=0; i<helpItems.length; i++) await page.keyboard.press("Tab");
    await expect(help).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
  });

  if (viewport.width === 1280) test(`retained modals open from menu items and return focus to the menu trigger at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openDemoLine(page);
    const cases = [
      { menu: "Help" as const, item: "About ScopeΣ", dialog: "About ScopeΣ", close: "Close" },
      { menu: "Settings" as const, item: "Download backup", dialog: "Download backup", close: "Close backup dialog" },
      { menu: "Profile" as const, item: "Your name", dialog: "Your name", close: "Cancel" },
      { menu: "Help" as const, item: "Guided tour", dialog: "Start guided tour", close: "Cancel" },
    ];
    for (const entry of cases) {
      const group = await openAppMenu(page, entry.menu);
      await group.getByRole("button", { name: entry.item, exact: true }).click();
      const dialog = page.getByRole("dialog", { name: entry.dialog, exact: true });
      await expect(dialog).toBeVisible();
      await expect(page.getByRole("group", { name: entry.menu, exact: true })).toHaveCount(0);
      await dialog.getByRole("button", { name: entry.close, exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(appMenuButton(page, entry.menu)).toBeFocused();
    }
    // Escape closes a retained modal with the same focus return.
    await (await openAppMenu(page, "Help")).getByRole("button", { name: "About ScopeΣ", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "About ScopeΣ", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "About ScopeΣ", exact: true })).toHaveCount(0);
    await expect(appMenuButton(page, "Help")).toBeFocused();
  });

  test(`mode menu, amber editing bar and disabled reasons at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const project = await openDemoLine(page);
    // Label in name (D-123, kept by D-137): the accessible name starts with the visible label.
    const viewing = modeButton(page, "Viewing");
    await expect(page.getByRole("button", { name: "Viewing: switch to Editing", exact: true })).toContainText("Viewing");
    await expect(viewing).toBeEnabled();
    await expect(modeDisabledReason(page)).toHaveCount(0);
    await expect(appMenuButton(page, "Profile")).toHaveAccessibleName("BW: profile");
    const profile = await openAppMenu(page, "Profile");
    await expect(profile.locator(".actor-status")).toHaveText("Local name: Browser workflow author");
    await page.keyboard.press("Escape");
    await modeMenu(page).click();
    const mode = page.getByRole("group", { name: "Mode", exact: true });
    await expect(mode.getByRole("button", { name: "Viewing", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(mode.getByRole("button", { name: "Editing", exact: true })).toHaveAttribute("aria-pressed", "false");
    await expect(mode.getByRole("button", { name: "Editing", exact: true })).toHaveAccessibleDescription("Saves are recorded in a Change Set under your name.");
    await mode.getByRole("button", { name: "Editing", exact: true }).click();
    await expectMode(page, "Editing");
    await expect(page.getByTestId("mode-announcement")).toHaveText("Edit mode on");
    await expect(modeButton(page, "Editing")).toBeFocused();
    const bar = editingBar(page);
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAccessibleName("Edit mode");
    await expect(bar).toContainText("Editing as Browser workflow author");
    await expect(bar).toContainText("Reason for change: none chosen yet");
    await expect(changeSetButton(page)).toHaveText("Choose reason");
    await changeSetButton(page).click();
    const chooser = changeSetChooser(page);
    await expect(chooser).toBeVisible();
    const first = chooser.getByRole("radio").first();
    const changeId = (await first.getAttribute("value"))!;
    const changeName = (await first.getAttribute("aria-labelledby"))!;
    const name = (await page.locator(`[id="${changeName}"]`).textContent())!;
    await expect(chooser.getByRole("button", { name: "New Change Set", exact: true })).toBeEnabled();
    await pickChangeSet(page, changeId);
    await expectWorkingChangeSet(page, name);
    await expect(changeSetButton(page)).toHaveText("Change");
    await expect(page.getByRole("group", { name: "Editing tools" }).getByRole("button", { name: "Add", exact: true })).toBeEnabled();
    const editingProfile = await openAppMenu(page, "Profile");
    await expect(editingProfile.locator(".actor-status")).toHaveText("Editing as Browser workflow author");
    await page.keyboard.press("Escape");
    // Read-only views disable the menu with a visible reason; the Edit session is kept.
    for (const [tab, reason] of [["Plan", "Plan is read-only"], ["History", "History is read-only"]] as const) {
      await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: tab, exact: true }).click();
      await expect(modeButton(page, "Editing paused")).toBeDisabled();
      await expect(modeDisabledReason(page)).toHaveText(reason);
      await expect(modeButton(page, "Editing paused")).toHaveAccessibleDescription(reason);
      await expect(bar).toHaveCount(0);
    }
    await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Scope", exact: true }).click();
    await expectMode(page, "Editing");
    await expectWorkingChangeSet(page, name);
    await enterViewMode(page);
    await expectMode(page, "Viewing");
    await expect(page.getByTestId("mode-announcement")).toHaveText("Viewing");
    await expect(editingBar(page)).toHaveCount(0);
    // Archived projects: Viewing is disabled with its reason.
    const original = await (await page.request.get(`/api/projects/${project.id}/scope`)).json();
    await page.route("**/api/projects", route => route.fulfill({ json: [{ ...project, status: "ARCHIVED" }] }));
    await page.route(`**/api/projects/${project.id}/scope`, route => route.fulfill({ json: { ...original, project: { ...original.project, status: "ARCHIVED" } } }));
    await page.reload();
    await expect(modeButton(page, "Viewing")).toBeDisabled();
    await expect(modeDisabledReason(page)).toHaveText("Archived projects are read-only");
    // The reason wraps instead of being cut off, and the app bar does not overflow.
    expect(await modeDisabledReason(page).evaluate(element => element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    expect(await page.locator(".app-header").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    const reasonBox = (await modeDisabledReason(page).boundingBox())!, helpBox = (await appMenuButton(page, "Help").boundingBox())!;
    expect(reasonBox.x + reasonBox.width).toBeLessThanOrEqual(helpBox.x);
  });

  for (const theme of ["light", "dark"] as const) test(`amber bar focus ring keeps 3:1 contrast in ${theme} at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openDemoLine(page);
    await setTheme(page, theme);
    await enterEditMode(page);
    for (const control of [changeSetButton(page)]) {
      await control.focus(); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab");
      await expect(control).toBeFocused();
      const ratio = await control.evaluate(element => {
        const rgb = (value: string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
        const luminance = (value: string) => {
          const [r, g, b] = rgb(value).map(channel => { const c = channel / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const style = getComputedStyle(element);
        if (!element.matches(":focus-visible") || style.outlineStyle === "none" || parseFloat(style.outlineWidth) < 2) return 0;
        const bar = getComputedStyle(element.closest(".editing-bar")!).backgroundColor;
        const [a, b] = [luminance(style.outlineColor), luminance(bar)];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      expect(ratio, "focus ring against the amber bar").toBeGreaterThanOrEqual(3);
    }
  });
}

plainTest("entering Edit without a local name asks for it first and keeps Viewing on Cancel", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(appMenuButton(page, "Profile")).toHaveAccessibleName("Profile");
  await modeMenu(page).click();
  const editing = page.getByRole("group", { name: "Mode", exact: true }).getByRole("button", { name: "Editing", exact: true });
  await expect(editing).toHaveAccessibleDescription("You will be asked to enter your name before editing.");
  await editing.click();
  const dialog = page.getByRole("dialog", { name: "Your name", exact: true });
  await expect(dialog).toBeVisible();
  const primary = dialog.locator("button.primary-action");
  await expect(primary).toHaveCount(1);
  await expect(primary).toHaveText("Save name");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expectMode(page, "Viewing");
  await expect(modeButton(page, "Viewing")).toBeFocused();
  await enterEditMode(page);
  await dialog.getByLabel("Your name", { exact: true }).fill("Menu profile author");
  await dialog.getByRole("button", { name: "Save name", exact: true }).click();
  await expectMode(page, "Editing");
  await expect(editingBar(page)).toContainText("Editing as Menu profile author");
  await expect(appMenuButton(page, "Profile")).toHaveAccessibleName("MP: profile");
});

test("theme radios and the Field help toggle keep the menu open and persist", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const settings = await openAppMenu(page, "Settings");
  await expect(settings.getByRole("group", { name: "Theme", exact: true })).toBeVisible();
  await expect(settings.getByRole("radio", { name: "System default", exact: true })).toBeChecked();
  await settings.getByRole("radio", { name: "Dark", exact: true }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(settings).toBeVisible();
  // Radios keep their native arrow keys inside the menu.
  await page.keyboard.press("ArrowDown");
  await expect(settings.getByRole("radio", { name: "System default", exact: true })).toBeChecked();
  await settings.getByRole("radio", { name: "Light", exact: true }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect((await openAppMenu(page, "Settings")).getByRole("radio", { name: "Light", exact: true })).toBeChecked();
  await page.keyboard.press("Escape");
  const help = await openAppMenu(page, "Help");
  const toggle = help.getByRole("button", { name: "Field help", exact: true });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(help).toBeVisible();
  await expect(page.getByRole("button", { name: "Help: Expected (h)", exact: true })).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
});

test("while projects load the mode menu is disabled without claiming a reason", async ({ page }) => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/projects", async route => { await blocked; await route.continue(); });
  await page.goto("/");
  await expect(modeButton(page, "Viewing")).toBeDisabled();
  await expect(modeDisabledReason(page)).toHaveCount(0);
  release();
  await expect(modeButton(page, "Viewing")).toBeEnabled();
  await expect(modeDisabledReason(page)).toHaveCount(0);
});
