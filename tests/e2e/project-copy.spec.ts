import { copyFixture, copyTargetFixture } from "../../src/domain/project-copy/fixtures";
import type { EditingMutationResult, EditingSnapshot } from "../../src/contracts/editing";
import type { ProjectTransferDocument } from "../../src/contracts/project-transfer";
import type { ScopeWorkspace } from "../../src/contracts/scope-workspace";
import { enterEditMode } from "./app-bar";
import { expect, test } from "./attributed-test";
import { detailsPane } from "./details-pane";
import { expectFixedDialogFooter } from "./dialog-footer-check";
import { selectProject } from "./project-switcher";

const headers = { "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Browser%20workflow%20author" };

const viewports = [{ width: 1440, height: 900 }, { width: 1280, height: 720 }];
for (const { width, height } of viewports) for (const colorScheme of ["light", "dark"] as const) {
  test(`copies a group with an explicit mapping and an acknowledged drop at ${width} in ${colorScheme}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    async function importProject(document: ProjectTransferDocument) {
      const content = JSON.stringify(document);
      const preview = await (await page.request.post("/api/projects/import/preview", { headers, data: { content } })).json();
      expect(preview.errors).toEqual([]);
      const response = await page.request.post("/api/projects/import/commit", { headers, data: {
        content, requestId: crypto.randomUUID(), ...document.project, sha256: preview.sha256, fingerprint: preview.fingerprint,
        acknowledgedWarningIds: preview.warnings.map((warning: { id: string }) => warning.id),
        changeSet: { reasonCode: "OTHER", internalReason: "Browser copy fixture" },
      } });
      expect(response.status()).toBe(200);
      return (await response.json()).projectId as string;
    }

    const source = await importProject(copyFixture(`DEMO-EDIT-COPY-SOURCE-${width}-${crypto.randomUUID()}`));
    const target = await importProject(copyTargetFixture(`DEMO-EDIT-COPY-TARGET-${width}-${crypto.randomUUID()}`));
    await page.goto("/");
    await selectProject(page, source);
    await enterEditMode(page);
    await page.getByRole("button", { name: "Source scope", exact: true }).click();
    const launcher = detailsPane(page).getByRole("button", { name: "Copy…", exact: true });
    await expect(launcher).toBeEnabled();
    await launcher.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Copy to another project" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(launcher).toBeFocused();
    await launcher.click();

    await dialog.getByLabel("Target project", { exact: true }).selectOption(target);
    await dialog.getByLabel("Target parent", { exact: true }).selectOption({ label: "Target root" });
    const previewAction = dialog.locator("footer").getByText("Preview copy", { exact: true });
    await expect(previewAction).toBeEnabled();
    const primaryFill = await previewAction.evaluate(button => getComputedStyle(button).backgroundColor);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    const discardConfirmation = dialog.getByRole("alert").filter({ hasText: "Discard unsaved changes?" });
    const keep = discardConfirmation.getByRole("button", { name: "Keep editing", exact: true });
    await expect(keep).toHaveCSS("background-color", primaryFill);
    await expect(previewAction).not.toHaveCSS("background-color", primaryFill);
    await keep.click();
    await expect(previewAction).toHaveCSS("background-color", primaryFill);
    await dialog.getByRole("button", { name: "Preview copy", exact: true }).click();
    await expect(dialog).toContainText("2 items and 1 estimate will be copied.");
    const copy = dialog.getByRole("button", { name: "Copy items", exact: true });
    await expect(copy).toBeDisabled();
    const editingUrl = `/api/projects/${source}/editing`;
    const snapshot: EditingSnapshot = await (await page.request.get(editingUrl)).json();
    const original = snapshot.items.find(item => item.values.title === "Work package 1")!;
    const change = await page.request.post(editingUrl, { headers, data: {
      action: "changeSet.create", requestId: crypto.randomUUID(), code: null, reasonCode: "OTHER",
      internalReason: "Update the source while the copy dialog is open", customerExplanation: null,
    } });
    expect(change.status()).toBe(200);
    const { entityId: changeSetId }: EditingMutationResult = await change.json();
    const updatedTitle = "Work package updated during preview";
    const updated = await page.request.post(editingUrl, { headers, data: {
      action: "scope.revise", requestId: crypto.randomUUID(), changeSetId,
      scopeItemId: original.id, baseRevisionId: original.revisionId, patch: { title: updatedTitle, contractType: "FIXED_PRICE" },
    } });
    expect(updated.status()).toBe(200);

    await dialog.getByLabel("Phase Fabrication", { exact: true }).selectOption({ label: "Construction" });
    await dialog.getByLabel("Resource type Field technicians", { exact: true }).selectOption({ label: "Drop resource type" });
    await dialog.getByRole("button", { name: "Update preview", exact: true }).click();
    const warning = dialog.getByRole("checkbox", { name: "Dropping resource types removes 1 resource assignment." });
    await expect(warning).toBeVisible();
    await expect(copy).toBeDisabled();
    // D-208: the source Department/Expertise has no match in the target, so it is added too.
    await dialog.getByText("4 choices will be added").click();
    await expect(dialog).toContainText("Department/Expertise · Engineering");
    await expect(dialog).toContainText("Tag · Feature: Safety");
    await expect(dialog).toContainText("Dimension value · Machine: Cell");
    await expectFixedDialogFooter(dialog);
    await warning.check();
    await expect(copy).toBeEnabled();
    await copy.click();
    await expect(dialog).toHaveCount(0);
    await expect(launcher).toBeFocused();
    await expect(page.getByText(/Copied 2 items to DEMO-EDIT-COPY-TARGET-/)).toBeVisible();

    await selectProject(page, target);
    await expect(page.getByRole("button", { name: updatedTitle, exact: true })).toBeVisible();
    const workspace: ScopeWorkspace = await (await page.request.get(`/api/projects/${target}/scope`)).json();
    const leaf = workspace.items.find(item => item.title === updatedTitle)!;
    expect(leaf.estimate?.allocations.map(item => item.phase.name).sort()).toEqual(["Construction", "ENGINEERING"]);
    expect(leaf.resources.map(item => item.name)).toEqual(["Software"]);
  });
}
