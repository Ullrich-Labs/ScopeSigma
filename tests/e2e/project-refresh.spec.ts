import { createChangeSet, changeSetButton, changeSetChooser, paneEditor } from "./change-set";
import { enterEditMode } from "./app-bar";
import { expectFixedDialogFooter } from "./dialog-footer-check";
import { expect, test } from "./attributed-test";
import { mkdir, readFile } from "node:fs/promises";
import { refreshFixture } from "../../src/domain/project-refresh/fixtures";
import type { ProjectTransferDocument, TransferGroup, TransferWorkPackage } from "../../src/contracts/project-transfer";
import { closeProjectSwitcher, projectAction, selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
const headers = { "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Browser%20workflow%20author" };
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`export, edit, resolve and refresh an existing project at ${viewport.width}`, { tag: "@smoke" }, async ({ page }) => {
    await page.setViewportSize(viewport);
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const fixture = refreshFixture(); fixture.project.code = `REFRESH-UI-${viewport.width}-${crypto.randomUUID()}`;
    const content = JSON.stringify(fixture), p = await (await page.request.post("/api/projects/import/preview", { headers, data: { content } })).json(); expect(p.errors).toEqual([]);
    const importedResponse = await page.request.post("/api/projects/import/commit", { headers, data: { content, requestId: crypto.randomUUID(), code: fixture.project.code, name: fixture.project.name,
      sha256: p.sha256, fingerprint: p.fingerprint, acknowledgedWarningIds: p.warnings.map((w: { id: string }) => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Refresh UI fixture" } } }); expect(importedResponse.ok()).toBe(true);
    const imported = await importedResponse.json();
    await page.goto("/"); await selectProject(page, imported.projectId);
    await expect(page.getByRole("button", { name: "X", exact: true })).toBeVisible();
    await expect(await projectAction(page, "Refresh from file…")).toHaveCount(0);
    await closeProjectSwitcher(page);
    const downloaded = page.waitForEvent("download"); await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("button", { name: "Project file (.json)", exact: true }).click();
    const download = await downloaded, file: ProjectTransferDocument = JSON.parse(await readFile((await download.path())!, "utf8"));
    const h = file.scope!.children!.find(n => n.title === "H") as TransferGroup, g = file.scope!.children!.find(n => n.title === "G") as TransferGroup;
    const x = h.children![0] as TransferWorkPackage, y = g.children![0] as TransferWorkPackage;
    h.children = []; g.children = [x, { ...structuredClone(y), ref: "new-work", title: "Added work", outlineCode: y.outlineCode }]; x.title = "File X";
    x.estimate = { model: "direct_hours", inputs: { directEffortHours: "20", commercialMode: "FIXED", commercialBufferRate: "0" }, phaseAllocation: { mode: "PERCENT", rows: [{ phase: file.phases![0]!.ref, value: "100" }] } };
    await enterEditMode(page);
    await changeSetButton(page).click();
    await expect(changeSetChooser(page).locator(`input[type="radio"][value="${imported.changeSetId}"]`)).toHaveCount(0);
    await createChangeSet(page, { code: "MANUAL-UI", internal: "Manual edits after import" });
    await expect(paneEditor(page, "New Change Set")).toHaveCount(0);
    await page.getByRole("button", { name: "X", exact: true }).click(); await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
    await page.getByLabel("Title", { exact: true }).fill("Local X"); await page.getByLabel("Description", { exact: true }).fill("Keep my local note"); await page.getByRole("button", { name: "Save item", exact: true }).click();
    await expect(paneEditor(page, "Edit item")).toHaveCount(0); await expect(page.getByRole("button", { name: "Local X", exact: true })).toBeVisible();
    // Refresh from file moved into the project switcher (D-137): keyboard-open it there.
    const refreshButton = await projectAction(page, "Refresh from file…"); await refreshButton.focus(); await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Refresh from file", exact: true });
    const assertPlain = async () => {
      const visible = await dialog.innerText();
      expect(visible).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(visible).not.toMatch(/[A-Z]{2,}_[A-Z_]+/);
      expect(visible).not.toMatch(/C:(?:scope|phase|children):/);
      const names = await dialog.locator("[aria-label], [title]").evaluateAll(elements => elements
        .filter(element => element.getClientRects().length && !element.closest("details:not([open])"))
        .map(element => `${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""}`).join("\n"));
      expect(names).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(names).not.toMatch(/[A-Z]{2,}_[A-Z_]+/); expect(names).not.toMatch(/C:(?:scope|phase|children):/);
      expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    };
    const pickerField = dialog.locator(".file-picker-field");
    await expect(pickerField).toHaveText("Click here to select a file");
    await expect(pickerField.getByRole("button", { name: "Choose file", exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Choose file", exact: true })).toBeVisible();
    const invalid = structuredClone(file), invalidGroup = invalid.scope!.children!.find(row => row.title === "G") as TransferGroup;
    (invalidGroup.children![0] as TransferWorkPackage).estimate!.phaseAllocation.rows[0]!.phase = "missing-phase";
    await dialog.getByLabel("Project refresh JSON file", { exact: true }).setInputFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(invalid)) });
    await expect(pickerField).toHaveText("invalid.json");
    await expect(dialog.locator(".file-picker-next")).toHaveText("File selected. Click Preview refresh to check it.");
    await expect(dialog.getByRole("button", { name: "Preview refresh", exact: true })).toHaveClass(/primary-action/);
    await expect(dialog.getByRole("region", { name: "Refresh preview", exact: true })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Preview refresh", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("Work package Root › H › Local X:");
    await expect(dialog.getByRole("alert")).toContainText("A phase allocation points to a phase that is not in this project.");
    await expect(dialog.getByRole("alert")).not.toContainText("missing-phase");
    await assertPlain();
    await dialog.getByLabel("Project refresh JSON file", { exact: true }).setInputFiles({ name: "refresh.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
    await dialog.getByRole("button", { name: "Preview refresh", exact: true }).click();
    await expect(dialog).toContainText("Base sequence 1"); await expect(dialog).toContainText("Current sequence 3"); await expect(dialog).toContainText("2 changes made in ScopeΣ since the export are kept.");
    await expect(dialog.getByRole("region", { name: "Refresh changes" })).toContainText("Moved");
    await expect(dialog).toContainText("Retirement is terminal."); await expect(dialog).toContainText("The base comes from the file and is only checked for plausibility.");
    const conflict = dialog.locator("fieldset.refresh-conflict").filter({ hasText: "Title" }); await expect(conflict).toContainText("Local X"); await expect(conflict).toContainText("File X");
    for (const summary of await dialog.getByRole("region", { name: "Refresh changes" }).locator("details > summary").all()) await summary.click();
    await dialog.getByText(/^Kept ScopeΣ changes \(2\)/).click();
    await expect(dialog).toContainText("Local X · Description");
    await expect(dialog).toContainText("Local X · Contract type");
    await assertPlain();
    await expect(dialog.getByRole("button", { name: "Refresh project", exact: true })).toBeDisabled();
    await dialog.getByRole("button", { name: "Keep ScopeΣ for all", exact: true }).focus();
    await page.keyboard.press("Tab"); await expect(conflict.getByLabel("Use file", { exact: true })).toBeFocused();
    await page.keyboard.press("ArrowRight"); await expect(conflict.getByLabel("Keep ScopeΣ", { exact: true })).toBeFocused(); await expect(conflict.getByLabel("Keep ScopeΣ", { exact: true })).toBeChecked();
    await page.keyboard.press("ArrowLeft"); await expect(conflict.getByLabel("Use file", { exact: true })).toBeFocused(); await expect(conflict.getByLabel("Use file", { exact: true })).toBeChecked();
    await expect(dialog).toContainText("Choices changed. Click Update preview before refreshing the project.");
    await expect(dialog.getByRole("checkbox", { name: "Select all other warnings", exact: true })).toBeDisabled();
    for (const checkbox of await dialog.locator(".import-warning input").all()) await expect(checkbox).toBeDisabled();
    const footerUpdate = dialog.locator("footer").getByRole("button", { name: "Update preview", exact: true });
    await expect(footerUpdate).toBeVisible(); await expect(footerUpdate).toHaveClass(/primary-action/);
    await expect(dialog.getByRole("button", { name: "Refresh project", exact: true })).not.toHaveClass(/primary-action/);
    await expect(dialog.getByRole("button", { name: "Update preview", exact: true })).toBeVisible();
    // Analyze failures belong only by the bottom actions when a preview exists.
    await page.route("**/refresh/preview", route => route.fulfill({ status: 503, contentType: "application/json",
      body: JSON.stringify({ error: { code: "PREVIEW_FAILED", message: "Refresh validation unavailable.", retryable: true } }) }), { times: 1 });
    await footerUpdate.click();
    await expect(dialog.locator("form").getByRole("alert")).toContainText("Refresh validation unavailable.");
    await expect(dialog.getByRole("alert").filter({ hasText: "Refresh validation unavailable." })).toHaveCount(1);
    await dialog.locator(".editing-dialog-body").evaluate(node => { node.scrollTop = 0; });
    await footerUpdate.click(); await expect(dialog).toContainText("No blocking errors.");
    await expect(footerUpdate).toBeEnabled();
    await expect(footerUpdate).not.toHaveClass(/primary-action/);
    await expect(dialog.getByRole("checkbox", { name: "Select all other warnings", exact: true })).toBeFocused();
    await expect(dialog.getByRole("checkbox", { name: "Select all other warnings", exact: true })).toBeInViewport();
    expect(await dialog.locator(".editing-dialog-body").evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    await expect(dialog).not.toContainText("Refresh validation unavailable.");
    await expect(dialog.getByRole("button", { name: "Refresh project", exact: true })).toHaveClass(/primary-action/);
    await expect(dialog).not.toContainText("Choices changed.");
    for (const summary of await dialog.getByRole("region", { name: "Refresh changes" }).locator("details:not([open]) > summary").all()) await summary.click();
    await assertPlain();
    const warningChecks = dialog.locator(".import-warning").getByRole("checkbox"), firstWarning = warningChecks.first();
    const retirement = dialog.locator(".import-warning").filter({ hasText: "Retirement is terminal" }).getByRole("checkbox");
    const otherWarnings = dialog.locator(".import-warning").filter({ hasNotText: "Retirement is terminal" }).getByRole("checkbox");
    const allWarnings = dialog.getByRole("checkbox", { name: "Select all other warnings", exact: true });
    await expect(allWarnings).not.toBeChecked();
    await expect(dialog.getByRole("button", { name: "Update preview", exact: true })).not.toHaveClass(/primary-action/);
    await otherWarnings.first().check();
    await expect(allWarnings).toBeChecked({ indeterminate: true });
    await allWarnings.check();
    for (const checkbox of await otherWarnings.all()) await expect(checkbox).toBeChecked();
    await expect(dialog.locator(".import-warning").filter({ hasText: "resembles" }).getByRole("checkbox")).toBeChecked();
    for (const checkbox of await retirement.all()) await expect(checkbox).not.toBeChecked();
    await dialog.getByLabel("Internal reason", { exact: true }).fill("Reviewed refresh from the edited export");
    await expect(dialog.getByRole("button", { name: "Refresh project", exact: true })).toBeDisabled();
    for (const checkbox of await retirement.all()) await checkbox.check();
    await expect(dialog.getByRole("button", { name: "Refresh project", exact: true })).toBeEnabled();
    await allWarnings.uncheck();
    for (const checkbox of await otherWarnings.all()) await expect(checkbox).not.toBeChecked();
    for (const checkbox of await retirement.all()) await expect(checkbox).toBeChecked();
    for (const checkbox of await retirement.all()) await checkbox.uncheck();
    await expectFixedDialogFooter(dialog);
    await expect(dialog.locator("footer").getByRole("button")).toHaveText(["Update preview", "Cancel", "Refresh project"]);
    const warningNames = await warningChecks.evaluateAll(elements => elements.map(element => (element as HTMLInputElement).labels?.[0]?.innerText));
    expect(new Set(warningNames).size).toBe(warningNames.length);
    await dialog.getByRole("button", { name: "Update preview", exact: true }).focus();
    for (let step = 0; step < 80 && !await firstWarning.evaluate(element => element === document.activeElement); step++) await page.keyboard.press("Tab");
    const checkboxes = await warningChecks.all();
    for (const [index, checkbox] of checkboxes.entries()) {
      await expect(checkbox).toBeFocused(); await page.keyboard.press("Space"); await expect(checkbox).toBeChecked();
      if (index + 1 < checkboxes.length) await page.keyboard.press("Tab");
    }
    await dialog.getByLabel("Internal reason", { exact: true }).fill("Reviewed refresh from the edited export");
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.BROWSER_EVIDENCE_DIR) { await firstWarning.scrollIntoViewIfNeeded(); await expect(firstWarning).toBeInViewport(); await expect(warningChecks.last()).toBeInViewport(); await mkdir(process.env.BROWSER_EVIDENCE_DIR, { recursive: true }); await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/refresh-${viewport.width}-preview.png` }); }
    await dialog.getByRole("button", { name: "Refresh project", exact: true }).click();
    await expect(dialog).toHaveCount(0); await expect(page.getByRole("status").filter({ hasText: "Project refreshed (" })).toBeVisible();
    // D-137 message stack: the refresh notice's live text excludes its Dismiss; Enter dismisses it and
    // focus moves to another bar's control or the active tab, never the page body.
    const refreshed = page.getByRole("region", { name: "Messages", exact: true }).getByRole("status").filter({ hasText: "Project refreshed (" });
    await expect(refreshed.getByRole("button")).toHaveCount(0);
    await page.locator(".message-stack .message-bar").filter({ has: page.getByRole("status").filter({ hasText: "Project refreshed (" }) })
      .getByRole("button", { name: "Dismiss message", exact: true }).press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Project refreshed (" })).toHaveCount(0);
    // Focus moves on the next animation frame after the bar closes.
    await expect.poll(() => page.evaluate(() => { const active = document.activeElement;
      return !!active && (!!active.closest(".message-stack .message-bar") || active.matches('.primary-nav button[aria-pressed="true"]')); })).toBe(true);
    await expect(page.getByRole("button", { name: "File X", exact: true })).toBeVisible(); await expect(page.getByRole("button", { name: "Added work", exact: true })).toBeVisible(); await expect(page.getByRole("button", { name: "Y", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "File X", exact: true }).click(); const drawer = detailsPane(page); await expect(drawer).toContainText("Keep my local note");
    await expect(drawer.getByText("Effort based", { exact: true })).toBeVisible();
    await drawer.getByRole("tab", { name: "History", exact: true }).click(); await expect(drawer).toContainText("REFRESH"); await expect(drawer).toContainText("Reviewed refresh from the edited export"); expect(errors).toEqual([]);
  });
}
