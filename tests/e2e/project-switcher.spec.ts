import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./attributed-test";
import { enterEditMode, enterViewMode, setTheme } from "./app-bar";
import type { WorkspaceProject } from "../../src/contracts/scope-workspace";
import { expectSelectedProject, projectSwitcher, projectSwitcherPopup, selectProject } from "./project-switcher";
import { openDemoLine } from "./browser-helpers";

// D-137 / ADR-075 slice 4: the project switcher listbox, its keyboard model and its menu items.
/** The active option's project id, from the listbox's aria-activedescendant. */
async function activeProjectId(page: Page) {
  return page.getByRole("listbox", { name: "Projects", exact: true }).evaluate(listbox => {
    const id = listbox.getAttribute("aria-activedescendant");
    return id ? document.getElementById(id)?.getAttribute("data-project-id") ?? null : null;
  });
}
/** Serves the real directory with test-only changes (extra synthetic rows, tags); nothing is written. */
async function routeDirectory(page: Page, change: (projects: WorkspaceProject[]) => WorkspaceProject[]) {
  await page.route("**/api/projects", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: change(await response.json()) });
  });
}
function syntheticHidden(template: WorkspaceProject, index: number): WorkspaceProject {
  return { ...template, id: crypto.randomUUID(), code: `ZZ-HIDDEN-${String(index).padStart(2, "0")}`, name: `Zz synthetic hidden row ${index}`, hidden: true };
}
async function activeOutline(page: Page) {
  return page.getByRole("listbox", { name: "Projects", exact: true }).locator(".is-active").evaluate(option => getComputedStyle(option).outlineStyle);
}
async function optionIds(page: Page) {
  return page.getByRole("listbox", { name: "Projects", exact: true }).getByRole("option").evaluateAll(options => options.map(option => option.getAttribute("data-project-id")!));
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`project switcher listbox is keyboard operable with type-ahead at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const demo = await openDemoLine(page);
    const trigger = projectSwitcher(page);
    // Name first, code second; the accessible name contains the visible text (WCAG 2.5.3).
    await expect(trigger).toHaveAccessibleName(`Project: ${demo.name} ${demo.code}`);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    const popup = projectSwitcherPopup(page), listbox = popup.getByRole("listbox", { name: "Projects", exact: true });
    await expect(trigger).toHaveAttribute("aria-controls", (await popup.getAttribute("id"))!);
    await expect(listbox).toBeFocused();
    // The current project is active and selected.
    expect(await activeProjectId(page)).toBe(demo.id);
    await expect(listbox.locator(`[data-project-id="${demo.id}"]`)).toHaveAttribute("aria-selected", "true");
    const ids = await optionIds(page);
    expect(ids.length).toBeGreaterThan(2);
    await page.keyboard.press("Home"); expect(await activeProjectId(page)).toBe(ids[0]);
    await page.keyboard.press("ArrowUp"); expect(await activeProjectId(page)).toBe(ids[0]); // no wrap
    await page.keyboard.press("ArrowDown"); expect(await activeProjectId(page)).toBe(ids[1]);
    await page.keyboard.press("End"); expect(await activeProjectId(page)).toBe(ids.at(-1));
    await page.keyboard.press("ArrowDown"); expect(await activeProjectId(page)).toBe(ids.at(-1));
    // The active option stays in view while the list scrolls.
    expect(await listbox.locator(".is-active").evaluate(option => {
      const box = option.getBoundingClientRect(), list = option.closest("[role=listbox]")!.getBoundingClientRect();
      return box.top >= list.top - 1 && box.bottom <= list.bottom + 1;
    })).toBe(true);
    // Type-ahead on the code: "demo-pl" finds the plan fixture; the match starts with the typed text.
    await page.keyboard.type("demo-pl");
    const typed = await activeProjectId(page);
    const typedOption = listbox.locator(`[data-project-id="${typed}"]`);
    expect(((await typedOption.locator(".project-switcher__name").textContent()) + "|" + (await typedOption.locator(".project-switcher__code").textContent())).toLowerCase()).toMatch(/(^|\|)demo-pl/);
    // Escape closes without selecting and returns focus to the trigger.
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expectSelectedProject(page, demo.id);
    // Enter opens, type-ahead + Enter selects; focus returns to the trigger.
    await page.keyboard.press("Enter");
    await expect(listbox).toBeFocused();
    await page.keyboard.type("demo-pl");
    expect(await activeProjectId(page)).toBe(typed);
    await page.keyboard.press("Enter");
    await expect(popup).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expectSelectedProject(page, typed!);
    // Back to DEMO-LINE with a click.
    await selectProject(page, demo.id);
    await expect(page.getByTestId("scope-row").first()).toBeVisible();
    // Space is part of a type-ahead in progress ("packaging l…"); with an empty buffer it selects (APG).
    await trigger.click();
    await expect(listbox).toBeFocused();
    await page.keyboard.press("Home");
    const first = await activeProjectId(page);
    await page.keyboard.type("packaging l");
    const typedAt = await page.evaluate(() => performance.now());
    await expect(popup).toBeVisible();
    const spaced = await activeProjectId(page);
    expect((await listbox.locator(`[data-project-id="${spaced}"] .project-switcher__name`).textContent())!.toLowerCase()).toMatch(/^packaging l/);
    // The type-ahead buffer ends 700 ms (typeAheadMs) after the last key on the key-event clock; no state shows it.
    await page.waitForFunction(since => performance.now() - since > 700, typedAt);
    await page.keyboard.press("Home");
    await page.keyboard.press("Space");
    await expect(popup).toHaveCount(0);
    await expectSelectedProject(page, first!);
    await selectProject(page, demo.id);
  });

  if (viewport.width === 1280) test(`pointer open shows the active ring; trigger arrows and item arrows wrap into the listbox at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openDemoLine(page);
    const trigger = projectSwitcher(page), popup = projectSwitcherPopup(page), listbox = popup.getByRole("listbox", { name: "Projects", exact: true });
    await trigger.click();
    await expect(listbox).toBeFocused();
    await page.keyboard.press("ArrowDown");
    expect(await activeOutline(page)).not.toBe("none");
    // Shift+Tab reaches the trigger with the popup still open; ↓ there moves back into the listbox.
    await page.keyboard.press("Shift+Tab");
    await expect(trigger).toBeFocused();
    await expect(popup).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(listbox).toBeFocused();
    // ↑/↓ wrap between the listbox and the items after it, as in the app-bar menus.
    await page.keyboard.press("Tab");
    await expect(popup.getByRole("button", { name: "Show hidden projects", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(listbox).toBeFocused();
    await page.keyboard.press("Tab"); await page.keyboard.press("End");
    await expect(popup.getByRole("button", { name: "Template library…", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(listbox).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  });

  if (viewport.width === 1280) test(`Enter never activates an option that vanished from the list at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    let hiddenId = "";
    await routeDirectory(page, projects => { const extra = syntheticHidden(projects[0]!, 1); hiddenId = extra.id; return [...projects, extra]; });
    const demo = await openDemoLine(page);
    const popup = projectSwitcherPopup(page), listbox = popup.getByRole("listbox", { name: "Projects", exact: true });
    const requested: string[] = [];
    page.on("request", request => { if (hiddenId && request.url().includes(hiddenId)) requested.push(request.url()); });
    await projectSwitcher(page).click();
    await page.keyboard.press("Tab");
    const toggle = popup.getByRole("button", { name: "Show hidden projects", exact: true });
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    // Highlight the hidden project, then turn Show hidden off and come back with the keyboard.
    await page.keyboard.press("Shift+Tab"); await expect(listbox).toBeFocused();
    await page.keyboard.press("End");
    expect(await activeProjectId(page)).toBe(hiddenId);
    await page.keyboard.press("Tab"); await expect(toggle).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(listbox.locator(`[data-project-id="${hiddenId}"]`)).toHaveCount(0);
    await page.keyboard.press("Shift+Tab"); await expect(listbox).toBeFocused();
    // The active option was reconciled to a listed one (the selection).
    expect(await activeProjectId(page)).toBe(demo.id);
    await page.keyboard.press("Enter");
    await expect(popup).toHaveCount(0);
    await expectSelectedProject(page, demo.id);
    await expect(projectSwitcher(page)).toBeFocused();
    expect(requested).toEqual([]);
  });

  test(`project switcher items: toggle, history, and Edit-only project actions at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const demo = await openDemoLine(page);
    // A project without events (projects can also be created hidden, so no "always shown" claim).
    await page.route(`**/api/projects/${demo.id}/visibility`, route => route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.continue());
    const trigger = projectSwitcher(page), popup = projectSwitcherPopup(page);
    await trigger.click();
    await expect(popup.getByRole("listbox", { name: "Projects", exact: true })).toBeFocused();
    // Tab leaves the listbox for the toggle; ↑/↓ move between the following items.
    await page.keyboard.press("Tab");
    const toggle = popup.getByRole("button", { name: "Show hidden projects", exact: true });
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("ArrowDown");
    const history = popup.getByRole("button", { name: "Visibility history", exact: true });
    await expect(history).toBeFocused();
    await expect(history).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Enter");
    await expect(history).toHaveAttribute("aria-expanded", "true");
    await expect(popup.getByRole("region", { name: /^Visibility history of / })).toHaveText("No visibility changes recorded.");
    // View: no project actions.
    for (const name of ["New project…", "Import project…", "Refresh from file…", "Hide from project list…", "Unhide"]) {
      await expect(popup.getByRole("button", { name, exact: true })).toHaveCount(0);
    }
    // A press outside closes the popup.
    await page.locator(".brand").click();
    await expect(popup).toHaveCount(0);
    // Edit: project actions in order; the popup stays inside the viewport.
    await enterEditMode(page);
    await trigger.click();
    await expect(popup.locator(".app-menu__item").filter({ hasNotText: /Show hidden projects|Visibility history/ })).toHaveText(["Template library…", "New project…", "Import project…", "New project from template…", "Mark as template…", "Refresh from file…", "Hide from project list…"]);
    expect(await popup.evaluate(element => { const box = element.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight; })).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
    // The toggle keeps the popup open and lists hidden projects; it is remembered per browser.
    const before = (await optionIds(page)).length;
    await popup.getByRole("button", { name: "Show hidden projects", exact: true }).click();
    await expect(popup.getByRole("button", { name: "Show hidden projects", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect((await optionIds(page)).length).toBeGreaterThanOrEqual(before);
    expect(await page.evaluate(() => localStorage.getItem("scopesigma:show-hidden-projects"))).toBe("true");
    await popup.getByRole("button", { name: "Show hidden projects", exact: true }).click();
    // An action closes the popup first, so its modal returns focus to the trigger.
    await popup.getByRole("button", { name: "Import project…", exact: true }).click();
    const importer = page.getByRole("dialog", { name: "Import project", exact: true });
    await expect(importer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(importer).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await enterViewMode(page);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`many projects and expanded history stay inside the viewport in Edit at 1280 ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await routeDirectory(page, projects => [...projects, ...Array.from({ length: 40 }, (_, index) => syntheticHidden(projects[0]!, index))]);
    const demo = await openDemoLine(page);
    await page.route(`**/api/projects/${demo.id}/visibility`, route => route.request().method() === "GET"
      ? route.fulfill({ json: Array.from({ length: 12 }, (_, index) => ({ id: crypto.randomUUID(), sequence: index + 2, hidden: index % 2 === 0, name: "Synthetic reviewer", at: "2026-11-05T12:00:00Z" })) })
      : route.continue());
    await setTheme(page, theme);
    await enterEditMode(page);
    const popup = projectSwitcherPopup(page);
    await projectSwitcher(page).click();
    await popup.getByRole("button", { name: "Show hidden projects", exact: true }).click();
    await popup.getByRole("button", { name: "Visibility history", exact: true }).click();
    const history = popup.getByRole("region", { name: /^Visibility history of / });
    await expect(history).toContainText("Synthetic reviewer");
    await expect(popup.getByRole("button", { name: "Hide from project list…", exact: true })).toBeEnabled();
    const fits = () => popup.evaluate(element => { const box = element.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight && box.right <= innerWidth; });
    expect(await fits()).toBe(true);
    // Keyboard reaches every item: End focuses the last action and scrolls it into the popup's view.
    await popup.getByRole("button", { name: "Show hidden projects", exact: true }).focus();
    await page.keyboard.press("End");
    const last = popup.getByRole("button", { name: "Hide from project list…", exact: true });
    await expect(last).toBeFocused();
    expect(await last.evaluate(element => { const box = element.getBoundingClientRect(), frame = element.closest("[role=group]")!.getBoundingClientRect(); return box.top >= frame.top && box.bottom <= frame.bottom + 1 && box.bottom <= innerHeight; })).toBe(true);
    // The history list is a focusable scroll region for keyboard scrolling.
    await history.focus();
    await expect(history).toBeFocused();
    expect(await history.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    await page.keyboard.press("End");
    // Keyboard scrolling is animated in Chromium; wait for it.
    await expect.poll(() => history.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    // The listbox scrolls to the last (synthetic hidden) option.
    await popup.getByRole("listbox", { name: "Projects", exact: true }).focus();
    await page.keyboard.press("End");
    expect(await popup.getByRole("listbox", { name: "Projects", exact: true }).locator(".is-active").evaluate(option => {
      const box = option.getBoundingClientRect(), list = option.closest("[role=listbox]")!.getBoundingClientRect();
      return box.top >= list.top - 1 && box.bottom <= list.bottom + 1 && box.bottom <= innerHeight;
    })).toBe(true);
    expect(await fits()).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`switcher-many-edit-1280-${theme}.png`) });
  });
}

// Axe on the OPEN switcher (View and Edit), with Hidden and Archived tags and expanded history.
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) for (const theme of ["light", "dark"] as const) {
  test(`axe open project switcher in View and Edit at ${viewport.width} ${theme}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await routeDirectory(page, projects => projects.map(project => project.code === "DEMO-M5" ? { ...project, hidden: true }
      : project.code === "DEMO-REVIEW" ? { ...project, hidden: true, status: "ARCHIVED" } : project));
    const demo = await openDemoLine(page);
    await page.route(`**/api/projects/${demo.id}/visibility`, route => route.request().method() === "GET"
      ? route.fulfill({ json: [{ id: crypto.randomUUID(), sequence: 4, hidden: false, name: "Synthetic reviewer", at: "2026-11-05T12:00:00Z" }] }) : route.continue());
    await setTheme(page, theme);
    const popup = projectSwitcherPopup(page);
    const scan = async (screen: string) => {
      const result = await new AxeBuilder({ page }).include(".project-switcher").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      expect(result.violations.filter(rule => rule.impact === "serious" || rule.impact === "critical").map(rule => `${screen}: ${rule.id}`)).toEqual([]);
    };
    for (const mode of ["view", "edit"] as const) {
      if (mode === "edit") await enterEditMode(page);
      await projectSwitcher(page).click();
      const toggle = popup.getByRole("button", { name: "Show hidden projects", exact: true });
      if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
      await expect(popup.locator(".project-tag", { hasText: "Archived" })).not.toHaveCount(0);
      expect(await popup.locator(".project-tag", { hasText: "Hidden" }).count()).toBeGreaterThanOrEqual(2);
      await popup.getByRole("button", { name: "Visibility history", exact: true }).click();
      const entry = popup.getByRole("region", { name: /^Visibility history of / }).getByRole("listitem");
      await expect(entry).toContainText("Shown in project list");
      await expect(entry).not.toContainText("#4");
      const sequence = entry.getByText("Sequence 4", { exact: true });
      await expect(sequence).toBeHidden();
      await entry.getByText("Technical details", { exact: true }).press("Enter");
      await expect(sequence).toBeVisible();
      if (mode === "edit") await expect(popup.getByRole("button", { name: "New project…", exact: true })).toBeEnabled();
      await popup.getByRole("listbox", { name: "Projects", exact: true }).focus();
      await page.keyboard.press("ArrowDown");
      await scan(`${mode}-open`);
      await page.keyboard.press("Escape");
    }
    await enterViewMode(page);
  });
}

// #924: with room in the trigger, a 10-character code is never cut, also when the name is shorter than the code.
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`project switcher shows the full code and name when they fit at ${viewport.width} (#924)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const cases = [{ code: "40-1234-AB", name: "Synthetic packaging line twelve" }, { code: "40-1234-CD", name: "UNIMA" }];
    await routeDirectory(page, projects => projects.map(project => project.code === "DEMO-LINE" ? { ...project, ...cases[0]! }
      : project.code === "DEMO-M5" ? { ...project, ...cases[1]!, hidden: false } : project));
    await openDemoLine(page);
    const trigger = projectSwitcher(page);
    for (const [index, { code, name }] of cases.entries()) {
      if (index > 0) {
        await trigger.click();
        await projectSwitcherPopup(page).getByRole("option", { name: `${name} ${code}`, exact: true }).click();
      }
      await expect(trigger).toHaveAccessibleName(`Project: ${name} ${code}`);
      for (const text of [name, code]) {
        const part = trigger.getByText(text, { exact: true });
        await expect(part).toHaveAttribute("title", text);
        expect(await part.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      }
    }
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) for (const theme of ["light", "dark"] as const) {
  test(`project names, codes and status tags stay distinct at ${viewport.width} ${theme}`, async ({ page }, info) => {
    const longName = "Synthetic packaging line for commissioning and acceptance across multiple manufacturing and test facilities";
    await page.setViewportSize(viewport);
    await routeDirectory(page, projects => projects.map(project => {
      if (project.code === "DEMO-LINE") return { ...project, name: longName };
      if (project.code === "DEMO-M5") return { ...project, code: "QA", name: "QA", hidden: true };
      if (project.code === "DEMO-REVIEW") return { ...project, hidden: true, status: "ARCHIVED" };
      return project;
    }));
    await openDemoLine(page);
    await setTheme(page, theme);

    const trigger = projectSwitcher(page);
    await expect(trigger).toHaveAccessibleName(`Project: ${longName} DEMO-LINE`);
    const name = trigger.getByText(longName, { exact: true });
    const code = trigger.getByText("DEMO-LINE", { exact: true });
    await expect(name).toHaveAttribute("title", longName);
    await expect(name).toHaveCSS("text-overflow", "ellipsis");
    expect(await name.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    expect(await code.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(code).toHaveCSS("border-left-style", "solid");
    await page.screenshot({ path: info.outputPath("project-selector-closed.png") });

    await trigger.click();
    const popup = projectSwitcherPopup(page);
    await popup.getByRole("button", { name: "Show hidden projects", exact: true }).click();
    const options = popup.getByRole("option");
    const longOption = options.filter({ hasText: longName });
    await expect(longOption).toHaveAccessibleName(`${longName} DEMO-LINE`);
    await expect(longOption.getByText(longName, { exact: true })).toHaveAttribute("title", longName);
    expect(await longOption.getByText("DEMO-LINE", { exact: true }).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    const equalOption = popup.getByRole("option", { name: "QA QA Hidden", exact: true });
    await expect(equalOption.getByText("QA", { exact: true })).toHaveCount(2);
    await expect(popup.getByText("Archived", { exact: true })).toBeVisible();

    const leftEdges = (selector: string) => options.locator(selector).evaluateAll(
      nodes => Array.from(new Set(nodes.map(node => node.getBoundingClientRect().left))),
    );
    expect(await leftEdges(".project-switcher__name")).toHaveLength(1);
    expect(await leftEdges(".project-switcher__code")).toHaveLength(1);
    expect(await leftEdges(".project-tag:first-child")).toHaveLength(1);
    await page.screenshot({ path: info.outputPath("project-selector-open.png") });

    await equalOption.click();
    await expect(trigger).toHaveAccessibleName("Project: QA QA Hidden");
    const [equalName, equalCode] = await trigger.getByText("QA", { exact: true }).all();
    const nameRight = await equalName!.evaluate(node => node.getBoundingClientRect().right);
    const codeLeft = await equalCode!.evaluate(node => node.getBoundingClientRect().left);
    expect(codeLeft).toBeGreaterThan(nameRight);
  });
}
