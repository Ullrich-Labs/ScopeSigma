import { RELEASE_LABEL } from "../../src/shared/about-format";
import { editingBar, enterEditMode, enterViewMode, openAppMenu, setTheme } from "./app-bar";
import { expect, test } from "./attributed-test";
import { selectProject as switchProject } from "./project-switcher";

const escapedReleaseLabel = RELEASE_LABEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`Daily and review widths, overflow and Editing indicator at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const projects = await (await page.request.get("/api/projects")).json();
    const project = projects.find((item: { code: string }) => item.code === "DEMO-LINE");
    const selectProject = () => switchProject(page, project.id);
    await selectProject();
    const grid = page.getByRole("treegrid", { name: "Scope", exact: true });
    const outline = grid.getByRole("columnheader", { name: "Outline", exact: true });
    const handle = grid.getByRole("separator", { name: "Resize Outline column", exact: true });
    await expect(handle).toHaveAttribute("aria-valuenow", "112");
    await handle.focus(); await page.keyboard.press("ArrowRight");
    await expect(handle).toHaveAttribute("aria-valuenow", "128");
    await expect(outline).toHaveCSS("width", "128px");
    await expect(grid.locator(".data-row .cell-code").first()).toHaveCSS("width", "128px");
    await expect(grid.locator(".data-row .cell-title").first()).toHaveCSS("left", "128px");
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("scopesigma.dailyGrid.columnSizing.v1") ?? "{}").code)).toBe(128);
    await page.reload(); await selectProject();
    await expect(handle).toHaveAttribute("aria-valuenow", "128");
    await expect(outline).toHaveCSS("width", "128px");

    // Fit is content-based, not a reset to the default width.
    const resources = grid.getByRole("separator", { name: "Resize Resources / FTE column", exact: true });
    await resources.focus(); await page.keyboard.press("Home");
    await expect(resources).toHaveAttribute("aria-valuenow", "56");
    const plcRow = grid.getByRole("row", { name: /PLC hardware & network configuration/ });
    const resourceCell = plcRow.locator(".cell-resource");
    const reveal = resourceCell.getByRole("button", { name: /Show full Resources/ });
    await expect(reveal).toHaveCount(1);
    await resources.dblclick();
    await expect.poll(async () => Number(await resources.getAttribute("aria-valuenow"))).toBeGreaterThan(56);
    const doubleClickFit = Number(await resources.getAttribute("aria-valuenow"));
    await expect(reveal).toHaveCount(0);
    await expect(resourceCell.locator(".cell-value-text-inline")).toHaveText(/FTE/);
    await expect(grid.locator(".cell-reveal-mark")).toHaveCount(0);
    await expect(grid).not.toContainText("⋯");
    // Fitting and keyboard resizing never change virtual row heights.
    await expect(plcRow).toHaveCSS("height", "38px");
    await resources.focus(); await page.keyboard.press("Home"); await page.keyboard.press("Enter");
    await expect(resources).toHaveAttribute("aria-valuenow", String(doubleClickFit));
    // One Tab stop for all separators; Ctrl+Arrow moves between them.
    await expect(grid.locator('.column-resizer[tabindex="0"]')).toHaveCount(1);
    await page.keyboard.press("Control+ArrowRight");
    await expect(grid.getByRole("separator", { name: "Resize Phases column", exact: true })).toBeFocused();

    const titleHandle = grid.getByRole("separator", { name: "Resize Scope item column", exact: true });
    await titleHandle.scrollIntoViewIfNeeded();
    const beforeDrag = Number(await titleHandle.getAttribute("aria-valuenow"));
    const bounds = await titleHandle.boundingBox();
    await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
    await page.mouse.down(); await page.mouse.move(bounds!.x + bounds!.width / 2 + 40, bounds!.y + bounds!.height / 2); await page.mouse.up();
    await expect.poll(async () => Number(await titleHandle.getAttribute("aria-valuenow"))).toBeGreaterThan(beforeDrag);

    await page.getByRole("button", { name: "Estimates", exact: true }).click();
    const reviewGrid = page.getByRole("treegrid", { name: "Estimates", exact: true });
    const reviewHandle = reviewGrid.getByRole("separator", { name: "Resize Outline column", exact: true });
    await expect(reviewHandle).toHaveAttribute("aria-valuenow", "112");
    await reviewHandle.focus(); await page.keyboard.press("Shift+ArrowRight");
    await expect(reviewHandle).toHaveAttribute("aria-valuenow", "176");
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("scopesigma.calculationReview.columnSizing.v1") ?? "{}").code)).toBe(176);
    await page.reload(); await selectProject();
    await page.getByRole("button", { name: "Estimates", exact: true }).click();
    await expect(reviewHandle).toHaveAttribute("aria-valuenow", "176");
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await expect(handle).toHaveAttribute("aria-valuenow", "128");

    const indicator = editingBar(page);
    await expect(indicator).toHaveCount(0);
    for (const theme of ["light", "dark"] as const) {
      await setTheme(page, theme);
      await enterEditMode(page);
      await expect(indicator).toBeVisible(); await expect(indicator).toContainText("Editing as Browser workflow author");
      await expect(indicator.locator(":scope > svg")).toBeVisible();
      const header = page.locator(".app-header");
      expect(await header.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await page.screenshot({ path: test.info().outputPath(`editing-${theme}.png`) });
      await enterViewMode(page);
      await expect(indicator).toHaveCount(0);
    }
    await expect((await openAppMenu(page, "Help")).getByRole("button", { name: "About ScopeΣ", exact: true })).toHaveText("About ScopeΣ");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("contentinfo", { name: "Status bar" }).getByTestId("build-version")).toHaveText(new RegExp(`^${escapedReleaseLabel} · rev `));
    const icon = page.locator('link[rel="icon"][type="image/svg+xml"]');
    await expect(icon).toHaveAttribute("href", /icon\.svg/);
    const response = await page.request.get((await icon.getAttribute("href"))!);
    expect(await response.text()).toContain("#c3adff");
  });
}

test("status bar build version waits for the server before claiming a revision", async ({ page }) => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/about", async route => { await blocked; await route.continue(); });
  await page.goto("/");
  await expect((await openAppMenu(page, "Help")).getByRole("button", { name: "About ScopeΣ", exact: true })).toHaveText("About ScopeΣ");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("contentinfo", { name: "Status bar" }).getByTestId("build-version")).toHaveCount(0);
  await expect(page.locator(".app-header")).not.toContainText("UNRECORDED");
  release();
  await expect(page.getByRole("contentinfo", { name: "Status bar" }).getByTestId("build-version")).toHaveText(new RegExp(`^${escapedReleaseLabel} · rev `));
});
