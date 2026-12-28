import { enterEditMode, expectMode } from "./app-bar";
import { expect, test } from "./attributed-test";
import { mkdir, readFile } from "node:fs/promises";
import { projectTransferDocumentSchema } from "../../src/contracts/project-transfer";
import { closeProjectSwitcher, openProjectSwitcher, openVisibilityHistory, projectSwitcher, selectProject } from "./project-switcher";
import { detailsToggle } from "./browser-helpers";

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`exports a valid project download in View and Edit at ${viewport.width}`, viewport.width === 1440 ? { tag: "@smoke" } : {}, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const projects = await (await page.request.get("/api/projects")).json();
    await selectProject(page, projects.find((project: { code: string }) => project.code === "DEMO-LINE").id);
    const button = page.getByRole("button", { name: "Export", exact: true });
    await expect(button).toBeVisible();
    // The one-row toolbar check uses the full-width grid: close the docked details pane (open by default,
    // slice 7). project-transfer-layout checks the wrapped toolbar beside the open pane.
    await detailsToggle(page).click();
    for (const mode of ["view", "edit"]) {
      if (mode === "edit") {
        await enterEditMode(page);
        await expectMode(page, "Editing");
      }
      // Export ▾ sits at the right end of the one-row grid toolbar (D-137 slice 5).
      const layout = await page.locator(".grid-toolbar").evaluate(element => {
        const boxes = [...element.querySelectorAll(":scope > *, .grid-toolbar__end > *")].map(child => child.getBoundingClientRect()).filter(box => box.width && box.height);
        const search = element.querySelector(".search-box")!.getBoundingClientRect(), end = element.querySelector(".grid-toolbar__end")!.getBoundingClientRect();
        return { overlap: search.right > end.left, oneRow: boxes.every(box => Math.abs(box.top + box.height / 2 - (search.top + search.height / 2)) < 4),
          right: end.right, width: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
      });
      expect(layout.overlap).toBe(false); expect(layout.oneRow).toBe(true); expect(layout.right).toBeLessThanOrEqual(layout.width); expect(layout.overflow).toBe(false);
      if (process.env.BROWSER_EVIDENCE_DIR) {
        await mkdir(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/project-export-${viewport.width}-${mode}.png` });
      }
      // Keyboard: Enter opens Export ▾ and focuses its first item, Project file (.json).
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("button", { name: "Project file (.json)", exact: true })).toBeFocused();
      const downloadEvent = page.waitForEvent("download");
      await page.keyboard.press("Enter");
      const download = await downloadEvent;
      expect(download.suggestedFilename()).toMatch(/^DEMO-LINE-seq\d+\.scopesigma\.json$/);
      const transferDocument = projectTransferDocumentSchema.parse(JSON.parse(await readFile((await download.path())!, "utf8")));
      expect(transferDocument.project.code).toBe("DEMO-LINE"); expect(transferDocument.source!.kind).toBe("EXPORT");
      await expect(button).toBeEnabled();
    }
  });
}

test("shows export failures, busy state and a non-blocking size warning", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Export", exact: true })).toBeVisible();
  const liveNotice = page.locator('.project-export-notice[role="status"]');
  await expect(liveNotice).toHaveAttribute("aria-live", "polite"); await expect(liveNotice).toBeEmpty();
  expect(await liveNotice.evaluate(element => element.getBoundingClientRect().height)).toBe(0);
  let release: (() => void) | undefined;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/projects/*/export", async route => {
    await pending;
    await route.fulfill({ status: 422, json: { error: { message: "Cannot export Item 7: title: Too long." } } });
  });
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Project file (.json)", exact: true }).click();
  await expect(page.getByRole("button", { name: "Exporting…" })).toBeDisabled();
  const search = page.getByLabel("Search scope", { exact: true });
  await search.focus(); release!();
  await expect(page.getByRole("alert").filter({ hasText: "Cannot export Item 7" })).toBeVisible();
  await expect(search).toBeFocused(); // Completion must not steal focus moved during the request.
  await page.unroute("**/api/projects/*/export");
  await page.route("**/api/projects/*/export", route => route.fulfill({ status: 200, contentType: "application/json", headers: {
    "Content-Disposition": 'attachment; filename="SYNTHETIC-seq1.scopesigma.json"', "X-ScopeSigma-Export-Warnings": '["SIZE_LIMIT_EXCEEDED"]',
  }, body: '{"synthetic":true}\n' }));
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Project file (.json)", exact: true }).click(); await download;
  await expect(page.getByRole("status").filter({ hasText: "is larger than the import limits" })).toBeVisible();
  await expect(liveNotice).toHaveText("Export download started. This project is larger than the import limits, so you will need to trim the file before importing it back.");
  await expect(page.locator(".project-export-action").getByRole("status")).toBeEmpty();
  // D-137: the live region holds the warning text only; its bar's Dismiss sits outside it and,
  // once used, focus moves to another bar's control or the active tab, never the page body.
  await expect(liveNotice.getByRole("button")).toHaveCount(0);
  await page.locator(".message-bar").filter({ has: liveNotice }).getByRole("button", { name: "Dismiss message", exact: true }).press("Enter");
  await expect(liveNotice).toBeEmpty();
  // Focus moves on the next animation frame after the bar closes.
  await expect.poll(() => page.evaluate(() => { const active = document.activeElement;
    return !!active && (!!active.closest(".message-stack .message-bar") || active.matches('.primary-nav button[aria-pressed="true"]')); })).toBe(true);
  await expect(page.getByRole("button", { name: "Export", exact: true })).toBeEnabled();
});

// V0 has no archive mutation service/route. Exercise the widest read state without
// introducing a database write path or changing the shared browser fixtures.
test("fits a hidden archived project's switcher and grid toolbar in Edit at 1280 using a read-response fixture", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const projects = await (await page.request.get("/api/projects")).json();
  const project = projects.find((row: { code: string }) => row.code === "DEMO-LINE");
  const original = await (await page.request.get(`/api/projects/${project.id}/scope`)).json();
  const name = "Synthetic long project name for title truncation ".repeat(5).trim();
  let archived = false;
  await page.route("**/api/projects", route => route.fulfill({ json: [{ ...project, name, hidden: archived, status: archived ? "ARCHIVED" : "ACTIVE" }] }));
  await page.route(`**/api/projects/${project.id}/scope`, route => route.fulfill({ json: { ...original, project: { ...original.project, name, hidden: archived, status: archived ? "ARCHIVED" : "ACTIVE" } } }));
  await page.route(`**/api/projects/${project.id}/visibility`, route => route.fulfill({ json: [{ id: "019d835e-1000-7000-8000-000000000099", sequence: 2, hidden: true, name: "Synthetic reviewer", at: "2026-10-31T12:00:00Z" }] }));
  await page.goto("/");
  // Full-width grid for the toolbar fit check (the docked pane is open by default since slice 7).
  await detailsToggle(page).click();
  await enterEditMode(page);
  await expectMode(page, "Editing");
  archived = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  // D-137: Hidden and Archived are switcher tags and status-bar tags; Unhide and Visibility history live in
  // the project switcher, and a long name truncates inside the switcher without crowding the app bar.
  const switcher = projectSwitcher(page);
  await expect(switcher.locator(".project-tag")).toHaveText(["Hidden", "Archived"]);
  await expect(switcher.locator(".project-switcher__name")).toHaveAttribute("title", name);
  const header = await page.evaluate(() => {
    const trigger = document.querySelector("[data-project-switcher-trigger]")!.getBoundingClientRect(), status = document.querySelector(".header-status")!.getBoundingClientRect();
    return { right: trigger.right, statusLeft: status.left };
  });
  expect(header.right).toBeLessThanOrEqual(header.statusLeft);
  const popup = await openProjectSwitcher(page);
  await expect(popup.getByRole("button", { name: "Unhide", exact: true })).toBeVisible();
  await expect(await openVisibilityHistory(page)).toContainText("Hidden from project list · Synthetic reviewer");
  expect(await popup.evaluate(element => { const box = element.getBoundingClientRect(); return box.left >= 0 && box.right <= document.documentElement.clientWidth; })).toBe(true);
  await closeProjectSwitcher(page);
  const toolbar = page.locator(".grid-toolbar");
  const status = page.getByRole("contentinfo", { name: "Status bar" });
  await expect(status.getByText("Hidden", { exact: true })).toBeVisible();
  await expect(status.getByText("Archived", { exact: true })).toBeVisible();
  expect(await status.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
  // The visible title row is gone (D-137 slice 5); the long name lives in the switcher (checked above).
  const boxes = await toolbar.evaluate(element => {
    const search = element.querySelector(".search-box")!.getBoundingClientRect(), end = element.querySelector(".grid-toolbar__end")!.getBoundingClientRect();
    const controls = [...element.querySelectorAll(":scope > button, .grid-toolbar__end button")].filter(control => control.getClientRects().length).map(control => {
      const rect = control.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    });
    return { overlap: search.right > end.left, right: end.right, width: document.documentElement.clientWidth, controls,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
  });
  expect(boxes.overlap).toBe(false); expect(boxes.right).toBeLessThanOrEqual(boxes.width); expect(boxes.overflow).toBe(false);
  for (const control of boxes.controls) { expect(control.left).toBeGreaterThanOrEqual(0); expect(control.right).toBeLessThanOrEqual(boxes.width); }
  for (let index = 1; index < boxes.controls.length; index++) expect(boxes.controls[index]!.left).toBeGreaterThanOrEqual(boxes.controls[index - 1]!.right);
  if (process.env.BROWSER_EVIDENCE_DIR) {
    await mkdir(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
    await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/project-export-1280-hidden-archived-edit.png` });
  }
});
