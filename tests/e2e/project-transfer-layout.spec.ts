import { enterEditMode } from "./app-bar";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, test } from "./attributed-test";
import { closeProjectSwitcher, projectAction, selectProject } from "./project-switcher";
import { detailsToggle } from "./browser-helpers";
import { detailsPane } from "./details-pane";

for (const viewport of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
  test(`project transfer actions leave header, toolbar and grid usable at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const projects = await (await page.request.get("/api/projects")).json();
    const lineId = projects.find((project: { code: string }) => project.code === "DEMO-LINE").id;
    // D-137: concurrent messages (partial totals, historical note, export warning) must not take the
    // grid's minimum height. Read-only fixture: the notices come from intercepted responses.
    await page.route(`**/api/projects/${lineId}/scope`, async route => {
      const response = await route.fetch(); const json = await response.json();
      await route.fulfill({ response, json: { ...json, historicalPhaseNotice: "Historical working demand is re-resolved (synthetic layout notice)." } });
    });
    await page.route(`**/api/projects/${lineId}/export`, route => route.fulfill({ headers: {
      "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="SYNTHETIC-seq1.scopesigma.json"', "X-ScopeSigma-Export-Warnings": '["SIZE_LIMIT_EXCEEDED"]',
    }, body: "{}" }));
    await page.goto("/");
    await selectProject(page, lineId);
    await expect(page.getByRole("button", { name: "Export", exact: true })).toBeVisible();
    // The one-row toolbar checks use the full-width grid: close the docked details pane (open by default, slice 7).
    const details = detailsPane(page);
    await detailsToggle(page).click();
    await expect(details).toHaveCount(0);
    for (const mode of ["view", "edit"]) {
      if (mode === "edit") {
        await enterEditMode(page);
        // New project and Import project live in the project switcher (D-137).
        await expect(await projectAction(page, "Import project…")).toBeEnabled();
        await expect(await projectAction(page, "New project…")).toBeEnabled();
        await closeProjectSwitcher(page);
        // Add ▾, Phases and Project setup sit in the grid toolbar (D-137 slice 5).
        await expect(page.getByRole("group", { name: "Editing tools" })).toBeVisible();
      } else await expect(page.getByRole("group", { name: "Editing tools" })).toHaveCount(0);
      await expect(page.getByTestId("scope-row").first()).toBeVisible();
      if (mode === "edit") {
        const download = page.waitForEvent("download");
        await page.getByRole("button", { name: "Export", exact: true }).click();
        await page.getByRole("button", { name: "Project file (.json)", exact: true }).click(); await download;
        await expect(page.locator('.project-export-notice[role="status"]')).toContainText("is larger than the import limits");
      }
      await expect(page.locator(".partial-totals-message")).toBeInViewport();
      await expect(page.getByRole("region", { name: "Messages", exact: true }).getByRole("note")).toBeAttached();
      const layout = await page.evaluate(() => {
        const rect = (element: Element) => {
          const box = element.getBoundingClientRect();
          return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
        };
        const boxes = (selector: string) => [...document.querySelectorAll(selector)].map(rect);
        const grid = document.querySelector(".scope-grid")!.getBoundingClientRect();
        const heading = document.querySelector(".grid-heading")!.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth > innerWidth,
          header: boxes(".app-header > *"),
          // One grid toolbar row (D-137 slice 5): search, expand/collapse, then Edit commands, Refresh and Export ▾.
          toolbar: boxes(".grid-toolbar > *"), toolbarEnd: boxes(".grid-toolbar__end > *"),
          toolbarControls: boxes(".grid-toolbar__edit-commands > *"),
          visibleGridBodyHeight: Math.min(grid.bottom, innerHeight) - heading.bottom,
          visibleRows: boxes(".grid-body > [role=row]").filter(row => row.bottom <= grid.bottom && row.top >= heading.bottom).length,
        };
      });
      if (process.env.BROWSER_EVIDENCE_DIR) {
        const directory = process.env.BROWSER_EVIDENCE_DIR;
        await mkdir(directory, { recursive: true });
        await page.screenshot({ path: `${directory}/project-transfer-${viewport.width}-${mode}.png` });
        await writeFile(`${directory}/project-transfer-${viewport.width}-${mode}.json`, JSON.stringify(layout, null, 2) + "\n");
      }
      expect(layout.overflow).toBe(false);
      for (const [name, boxes] of Object.entries({ header: layout.header, toolbar: layout.toolbar, toolbarEnd: layout.toolbarEnd, toolbarControls: layout.toolbarControls })) {
        for (const box of boxes) { expect(box.left, `${mode} ${name} left`).toBeGreaterThanOrEqual(0); expect(box.right, `${mode} ${name} right`).toBeLessThanOrEqual(viewport.width); }
        for (let index = 1; index < boxes.length; index++) {
          expect(boxes[index]!.left, `${mode} ${name} overlaps or wraps`).toBeGreaterThanOrEqual(boxes[index - 1]!.right - 1);
        }
      }
      expect(layout.header[1]!.width, `${mode} project selector`).toBeGreaterThanOrEqual(150);
      expect(layout.visibleGridBodyHeight, `${mode} grid body height`).toBeGreaterThanOrEqual(120);
      expect(layout.visibleRows, `${mode} visible grid rows`).toBeGreaterThanOrEqual(3);
    }
    // With the docked pane open beside the grid (D-137 slice 7) the narrower column may wrap the toolbar, but
    // nothing overlaps, nothing leaves the column and the grid stays usable.
    await detailsToggle(page).click();
    await expect(details).toBeVisible();
    const docked = await page.evaluate(() => {
      const rect = (element: Element) => { const box = element.getBoundingClientRect(); return { left: box.left, right: box.right, top: box.top, bottom: box.bottom }; };
      const boxes = (selector: string) => [...document.querySelectorAll(selector)].map(rect);
      const grid = document.querySelector(".scope-grid")!.getBoundingClientRect();
      const heading = document.querySelector(".grid-heading")!.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > innerWidth,
        paneLeft: document.querySelector("#details-pane")!.getBoundingClientRect().left,
        groups: [boxes(".grid-toolbar > *"), boxes(".grid-toolbar__end > *"), boxes(".grid-toolbar__edit-commands > *"), boxes(".filter-chips > *")],
        visibleGridBodyHeight: Math.min(grid.bottom, innerHeight) - heading.bottom,
        visibleRows: boxes(".grid-body > [role=row]").filter(row => row.bottom <= grid.bottom && row.top >= heading.bottom).length,
      };
    });
    if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/project-transfer-${viewport.width}-edit-pane.png` });
    expect(docked.overflow).toBe(false);
    for (const group of docked.groups) {
      for (const box of group) expect(box.right, "docked toolbar stays in the grid column").toBeLessThanOrEqual(docked.paneLeft);
      for (let a = 0; a < group.length; a++) for (let b = a + 1; b < group.length; b++) {
        const [one, two] = [group[a]!, group[b]!];
        const overlap = Math.min(one.right, two.right) - Math.max(one.left, two.left) > 1 && Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 1;
        expect(overlap, "docked toolbar items do not overlap").toBe(false);
      }
    }
    expect(docked.visibleGridBodyHeight, "docked grid body height").toBeGreaterThanOrEqual(120);
    expect(docked.visibleRows, "docked visible grid rows").toBeGreaterThanOrEqual(3);
  });
}
