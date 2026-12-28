import { expect, test, type Locator, type Page } from "./attributed-test";
import type { EditingSnapshot } from "../../src/contracts/editing";
import { ensureEditMode, enterEditMode } from "./app-bar";
import { changeSetButton, chooseChangeSet, paneEditor } from "./change-set";
import { detailsPane } from "./details-pane";
import { addScopeItem } from "./grid-toolbar";
import { chooseProjectAction, selectHiddenProject } from "./project-switcher";
import { createPracticeProject, editingSnapshot as readSnapshot, primaryTab } from "./browser-helpers";

async function practice(page: Page) {
  await page.goto("/");
  const projectId = await createPracticeProject(page);
  const snapshot = await readSnapshot(page, projectId);
  await enterEditMode(page);
  await chooseChangeSet(page, snapshot.changeSets.find(row => row.code === "EDITING-SETUP")!.id);
  return { projectId, snapshot };
}
async function marked(control: Locator, required: boolean) {
  const field = control.locator("xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' editing-field ')][1]");
  await expect(control).toHaveJSProperty("required", required);
  await expect(field.locator("label .required-marker")).toHaveCount(required ? 1 : 0);
  if (required) {
    const star = field.locator("label .required-marker");
    await expect(star).toHaveAttribute("aria-hidden", "true");
    await expect(star).toBeVisible();
    expect(await star.evaluate(node => getComputedStyle(node).color)).toBe(await star.evaluate(node => {
      const probe = document.createElement("span"); probe.style.color = "var(--error)"; node.append(probe);
      const color = getComputedStyle(probe).color; probe.remove(); return color;
    }));
  }
}
async function newWorkPackage(page: Page, title: string) {
  await addScopeItem(page, "Work package", "at top level");
  const item = paneEditor(page, "Add work package");
  await marked(item.getByLabel("Title", { exact: true }), true);
  await marked(item.getByLabel("Position", { exact: true }), true);
  const field = item.getByLabel("Title", { exact: true });
  await field.fill(title);
  await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
  await item.getByLabel("Department/Expertise", { exact: true }).selectOption({ label: "Software" });
  // An editor with no preview consumes Shift+Enter without creating anything.
  await field.press("Shift+Enter");
  await expect(item).toBeVisible();
  await field.press("Enter");
  await expect(item).toHaveCount(0);
  await expect(detailsPane(page).getByRole("button", { name: "Create estimate", exact: true })).toBeEnabled();
  await detailsPane(page).getByRole("button", { name: "Create estimate", exact: true }).click();
  return paneEditor(page, "Create estimate");
}

// Width-independent keyboard/state workflows retain the compact laptop variant.
for (const viewport of [{ width: 1280, height: 720 }]) {
  for (const family of ["direct_hours", "legacy_psp"] as const) {
    test(`T3 keyboard estimate ${family} at ${viewport.width}: default, follow, preview focus and save`, family === "legacy_psp" ? { tag: "@core" } : {}, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(viewport);
      const { projectId, snapshot } = await practice(page);
      const editor = await newWorkPackage(page, `Keyboard ${family}`);
      const models = snapshot.models.filter(row => row.editable);
      const model = models.find(row => row.familyKey === family)!;
      const calculator = editor.getByLabel("Calculator version", { exact: true });
      await marked(calculator, true);
      // The server snapshot, rather than revision/UUID order, determines the initial choice.
      const latest = Math.max(...snapshot.items.flatMap(row => row.estimate ? [row.estimate.projectSequence] : []));
      const latestIds = new Set(snapshot.items.flatMap(row => row.estimate?.projectSequence === latest ? [row.estimate.values.modelVersionId] : []));
      const expectedDefault = latestIds.size === 1 && models.some(row => latestIds.has(row.id)) ? [...latestIds][0]! : "";
      await expect(calculator).toHaveValue(expectedDefault);
      await calculator.selectOption(model.id);
      const hours = editor.getByLabel("Allocation 1 hours", { exact: true });
      await expect(hours).toHaveValue("0");
      const origin = editor.getByLabel(family === "direct_hours" ? "Direct expected effort · h" : "Size or direct hours", { exact: true });
      if (family === "direct_hours") {
        await marked(origin, true);
        await origin.fill("12");
        await expect(hours).toHaveValue("12");
      } else {
        // Use the approved input's accessible name as rendered by this calculator.
        await origin.fill("M");
      }
      let previewCount = 0, saveCount = 0;
      page.on("request", request => {
        if (request.method() !== "POST" || !request.url().endsWith("/editing")) return;
        const action = request.postDataJSON()?.action;
        if (action === "estimate.preview") previewCount++;
        if (action === "estimate.create") saveCount++;
      });
      const save = editor.getByRole("button", { name: "Save estimate", exact: true });
      await expect(save).toHaveAttribute("aria-keyshortcuts", "Enter");
      await expect(editor.locator("[data-editor-preview]")).toHaveAttribute("aria-keyshortcuts", "Shift+Enter");
      await expect(save).toBeDisabled();
      await page.evaluate(() => {
        document.addEventListener("keydown", event => {
          if (event.key === "Enter") document.documentElement.dataset.editorEnterPrevented = String(event.defaultPrevented);
        });
      });
      await origin.press("Enter");
      await expect(page.locator("html")).toHaveAttribute("data-editor-enter-prevented", "true");
      expect(saveCount).toBe(0);
      await origin.press("Shift+Enter");
      await expect(page.locator("html")).toHaveAttribute("data-editor-enter-prevented", "true");
      await expect(save).toBeEnabled();
      await expect(origin).toBeFocused();
      expect(previewCount).toBe(family === "legacy_psp" ? 2 : 1);
      expect(saveCount).toBe(0);
      await expect(editor.getByRole("region", { name: "Calculation preview" })).toContainText("Allocation validation passed.");
      // Shift+Enter with a valid preview still previews only.
      await origin.press("Shift+Enter");
      await expect(page.locator("html")).toHaveAttribute("data-editor-enter-prevented", "true");
      await expect(save).toBeEnabled();
      await expect(origin).toBeFocused();
      expect(saveCount).toBe(0);
      expect(previewCount).toBe(family === "legacy_psp" ? 3 : 2);
      // Invalidate through a calculation input and verify native implicit submit cannot bypass Save.
      await origin.fill(family === "direct_hours" ? "13" : "L");
      await origin.press("Enter");
      await expect(save).toBeDisabled();
      expect(saveCount).toBe(0);
      await origin.press("Shift+Enter");
      await expect(page.locator("html")).toHaveAttribute("data-editor-enter-prevented", "true");
      await expect(save).toBeEnabled();
      await expect(origin).toBeFocused();
      await origin.press("Enter");
      await expect(editor).toHaveCount(0);
      expect(saveCount).toBe(1);
      const persisted = await readSnapshot(page, projectId);
      const created = persisted.items.find(row => row.values.title === `Keyboard ${family}`)!;
      expect(created.estimate?.values.modelVersionId).toBe(model.id);
      expect(created.estimate?.values.allocations[0]?.hours).toBe(created.estimate?.expectedEffortHours);
      if (family === "direct_hours") {
        // Revising an existing estimate never starts follow: no auto row and no mirroring.
        const editButton = page.getByRole("button", { name: "Edit estimate", exact: true });
        await expect(editButton).toBeEnabled();
        await editButton.click();
        const revise = paneEditor(page, "Edit estimate");
        const reviseHours = revise.getByLabel("Allocation 1 hours", { exact: true });
        const before = await reviseHours.inputValue();
        await revise.getByLabel("Direct expected effort · h", { exact: true }).fill("21");
        await expect(reviseHours).toHaveValue(before);
        await expect(revise.getByLabel("Allocation 2 hours", { exact: true })).toHaveCount(0);
        await revise.getByRole("button", { name: "Cancel", exact: true }).click();
        await revise.getByRole("button", { name: "Discard changes", exact: true }).click();
        await expect(revise).toHaveCount(0);
      }
      const next = await newWorkPackage(page, `Untouched ${family}`);
      await expect(next.getByLabel("Calculator version", { exact: true })).toHaveValue(model.id);
      // With a default calculator, focus starts in its first single-line input so Shift+Enter works at once.
      await expect(next.getByLabel(family === "direct_hours" ? "Direct expected effort · h" : "Size or direct hours", { exact: true })).toBeFocused();
      await expect(next.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("0");
      await next.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(next).toHaveCount(0);
      await expect(page.getByText("Discard unsaved changes?", { exact: true })).toHaveCount(0);
    });
  }

  test(`T3 allocation follow stops and calculator changes at ${viewport.width}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const { snapshot } = await practice(page);
    const editor = await newWorkPackage(page, "Allocation follow");
    const direct = snapshot.models.find(model => model.editable && model.familyKey === "direct_hours")!;
    const legacy = snapshot.models.find(model => model.editable && model.familyKey === "legacy_psp")!;
    const calculator = editor.getByLabel("Calculator version", { exact: true });
    await calculator.selectOption(direct.id);
    const input = editor.getByLabel("Direct expected effort · h", { exact: true });
    const hours = editor.getByLabel("Allocation 1 hours", { exact: true });
    await input.fill("12");
    await expect(hours).toHaveValue("12");
    const phase = editor.getByLabel("Allocation 1 phase", { exact: true });
    const alternate = snapshot.phases.filter(row => row.isCurrent)[1];
    if (alternate) await phase.selectOption(alternate.revisionId);
    await input.fill("14");
    await expect(hours).toHaveValue("14");
    await calculator.selectOption(legacy.id);
    await expect(hours).toHaveValue("0");
    if (alternate) await expect(phase).toHaveValue(alternate.revisionId);
    await expect(editor.getByLabel("Allocation 1 target", { exact: true })).toHaveValue(legacy.allocationTargets.find(target => target.policy === "REQUIRED")!.key);
    await calculator.selectOption(direct.id);
    await expect(hours).toHaveValue("0");
    await input.fill("20");
    await expect(hours).toHaveValue("20");
    await input.fill("");
    await expect(hours).toHaveValue("20");
    await input.fill("21");
    await expect(hours).toHaveValue("21");
    await hours.fill("7");
    await input.fill("22");
    await expect(hours).toHaveValue("7");
    await editor.getByRole("button", { name: "Remove allocation 1", exact: true }).click();
    await editor.getByRole("button", { name: "Add allocation", exact: true }).click();
    await expect(hours).toHaveValue("22");
    await input.fill("23");
    await expect(hours).toHaveValue("23");
    await editor.getByRole("button", { name: "Add allocation", exact: true }).click();
    await expect(editor.getByLabel("Allocation 2 hours", { exact: true })).toHaveValue("0");
    await input.fill("24");
    await expect(hours).toHaveValue("23");
    await editor.getByRole("button", { name: "Remove allocation 2", exact: true }).click();
    await input.fill("25");
    await expect(hours).toHaveValue("23");
    await editor.getByRole("button", { name: "Remove allocation 1", exact: true }).click();
    await input.fill("26");
    await expect(hours).toHaveCount(0);
  });

  test(`T3 required dialog markers, textarea newline and empty calculator at ${viewport.width}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    const { projectId } = await practice(page);
    await changeSetButton(page).click();
    await paneEditor(page, "Choose a Change Set").getByRole("button", { name: "New Change Set", exact: true }).click();
    const change = paneEditor(page, "New Change Set");
    await marked(change.getByLabel("Change reason", { exact: true }), true);
    await marked(change.getByLabel("Internal reason", { exact: true }), true);
    await marked(change.getByLabel("Change Set code", { exact: true }), false);
    const internal = change.getByLabel("Internal reason", { exact: true });
    await internal.fill("First");
    await internal.press("Enter");
    await internal.pressSequentially("Second");
    await expect(internal).toHaveValue("First\nSecond");
    await expect(change).toBeVisible();
    const code = change.getByLabel("Change Set code", { exact: true });
    await code.fill("KEYS");
    await code.press("Shift+Enter");
    await expect(change).toBeVisible();
    await code.press("Enter");
    await expect(change).toHaveCount(0);

    await page.getByRole("button", { name: "Phases", exact: true }).click();
    await paneEditor(page, "Project phases").getByRole("button", { name: "Add phase", exact: true }).click();
    const phase = paneEditor(page, "Add phase");
    await marked(phase.getByLabel("Phase name", { exact: true }), true);
    await marked(phase.getByLabel("Phase position", { exact: true }), true);
    await phase.getByRole("button", { name: "Cancel", exact: true }).click();
    await paneEditor(page, "Project phases").getByRole("button", { name: "Close", exact: true }).click();

    await chooseProjectAction(page, "New project…");
    const create = page.getByRole("dialog", { name: "Create project", exact: true });
    await marked(create.getByLabel("Project code", { exact: true }), true);
    await marked(create.getByLabel("Project name", { exact: true }), true);
    await create.getByRole("button", { name: "Cancel", exact: true }).click();

    // Model the empty-project editing response without creating a directory-count fixture.
    await page.route(`**/api/projects/${projectId}/editing`, async route => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const snapshot: EditingSnapshot = await response.json();
      snapshot.items = snapshot.items.map(item => ({ ...item, estimate: null }));
      await route.fulfill({ response, json: snapshot });
    });
    await page.reload();
    await selectHiddenProject(page, projectId);
    await ensureEditMode(page);
    await chooseChangeSet(page, (await readSnapshot(page, projectId)).changeSets.find(row => row.code === "EDITING-SETUP")!.id);
    const editor = await newWorkPackage(page, "No estimates default");
    await expect(editor.getByLabel("Calculator version", { exact: true })).toHaveValue("");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.unroute(`**/api/projects/${projectId}/editing`);
    await primaryTab(page, "Baselines").click();
    await page.getByRole("button", { name: "Create baseline", exact: true }).click();
    const name = page.getByLabel("Baseline name", { exact: true });
    await expect(name).toHaveJSProperty("required", true);
    await expect(name.locator("..").locator(".required-marker")).toBeVisible();
  });
}
