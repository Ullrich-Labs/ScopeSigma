import { chooseChangeSet, paneEditor } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { ensureEditMode } from "./app-bar";
import { expect, test } from "./attributed-test";
import { selectHiddenProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { actorHeaders, createPracticeProject, editingSnapshot as state } from "./browser-helpers";

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`D089 creation drafts recover from concurrent phase edits at ${viewport.width}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await page.goto("/");
    const id = await createPracticeProject(page);
    const initial = await state(page, id), changeSetId = initial.changeSets[0]!.id;
    const design = initial.phases.find(phase => phase.isCurrent && phase.values.name === "Design")!;
    const enterEdit = async () => {
      await ensureEditMode(page);
      await chooseChangeSet(page, changeSetId);
    };
    // This independent request simulates another browser's phase commit while
    // the editor keeps the original phase choices and unsaved associations.
    const revisePhase = async () => {
      const fresh = await state(page, id), phase = fresh.phases.find(row => row.id === design.id && row.isCurrent)!;
      const response = await page.request.post(`/api/projects/${id}/editing`, { headers: await actorHeaders(page), data: {
        action: "phase.revise", requestId: crypto.randomUUID(), changeSetId, phaseId: phase.id, baseRevisionId: phase.revisionId,
        patch: { name: `Design revision ${phase.revisionNumber + 1}`, workingDurationMinutes: String(9600 + phase.revisionNumber * 4800) },
      } });
      expect(response.ok()).toBe(true);
      return (await state(page, id)).phases.find(row => row.id === design.id && row.isCurrent)!;
    };
    const reject = async (button: string) => {
      const response = page.waitForResponse(row => row.request().method() === "POST" && row.url().endsWith(`/api/projects/${id}/editing`));
      await page.getByRole("button", { name: button, exact: true }).click();
      expect((await response).status()).toBe(409);
      await expect(page.getByRole("heading", { name: "A phase changed while you were editing", exact: true })).toBeVisible();
      await expect(page.getByRole("alert", { name: "Edit conflict" })).toContainText("This draft has not been saved yet");
      await expect(button === "Create item" ? paneEditor(page, "Add work package") : paneEditor(page, "Create estimate")).not.toContainText("has been retired");
      await expect(page.getByRole("button", { name: button, exact: true })).toBeDisabled();
    };
    const reapply = async () => {
      await page.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
      await expect(page.getByRole("alert", { name: "Edit conflict" })).toHaveCount(0);
    };

    await enterEdit();
    await addScopeItem(page, "Work package", "at top level");
    await page.getByLabel("Title", { exact: true }).fill("Retained creation draft");
    await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
    await paneEditor(page, "Add work package").getByLabel("Department/Expertise", { exact: true }).selectOption({ label: "Software" });
    await page.getByLabel("Description", { exact: true }).fill("Keep all proposed fields");
    await page.getByRole("button", { name: "Add resource requirement", exact: true }).click();
    await page.getByLabel("Phase for resource 1", { exact: true }).selectOption(design.revisionId);
    await page.getByLabel("Qualitative only", { exact: true }).uncheck();
    await page.getByLabel("Assignment 1 · %", { exact: true }).fill("40");
    await revisePhase();
    const beforeCreate = await state(page, id);
    await reject("Create item");
    expect(await state(page, id)).toEqual(beforeCreate);
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Retained creation draft");
    // Reapply must fetch again, rather than relying on the 409's older snapshot.
    const phase = await revisePhase();
    await reapply();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Retained creation draft");
    await expect(page.getByLabel("Description", { exact: true })).toHaveValue("Keep all proposed fields");
    await expect(page.getByLabel("Phase for resource 1", { exact: true })).toHaveValue(phase.revisionId);
    await expect(page.getByLabel("Phase for resource 1", { exact: true }).getByRole("option", { selected: true })).toHaveText(phase.values.name);
    await expect(page.getByLabel("Assignment 1 · %", { exact: true })).toHaveValue("40");
    await expect(page.getByRole("button", { name: "Create item", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Create item", exact: true }).click();
    await expect(paneEditor(page, "Add work package")).toHaveCount(0);
    const afterCreate = await state(page, id), item = afterCreate.items.find(row => row.values.title === "Retained creation draft")!;
    expect(item.values.resourceAssignments[0]).toMatchObject({ phaseId: design.id, phaseRevisionId: phase.revisionId, savedPhaseRevisionId: phase.revisionId, assignmentUnits: "0.4000" });
    expect(item.estimate).toBeNull();

    await enterEdit();
    await page.getByRole("button", { name: "Retained creation draft", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Create estimate", exact: true }).click();
    await page.getByLabel("Calculator version", { exact: true }).selectOption(initial.models.find(model => model.familyKey === "direct_hours" && model.editable)!.id);
    await page.getByLabel("Direct expected effort · h", { exact: true }).fill("48");
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("48");
    await page.getByLabel("Allocation 1 phase", { exact: true }).selectOption(phase.revisionId);
    await page.getByLabel("Allocation 1 hours", { exact: true }).fill("48");
    const previewPhase = await revisePhase(), beforePreview = await state(page, id);
    await reject("Validate calculation");
    expect(await state(page, id)).toEqual(beforePreview);
    await reapply();
    await expect(page.getByLabel("Allocation 1 phase", { exact: true })).toHaveValue(previewPhase.revisionId);
    await expect(page.getByLabel("Direct expected effort · h", { exact: true })).toHaveValue("48");
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("48");
    await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
    const savePhase = await revisePhase(), beforeSave = await state(page, id);
    await reject("Save estimate");
    expect(await state(page, id)).toEqual(beforeSave);
    await reapply();
    await expect(page.getByLabel("Allocation 1 phase", { exact: true })).toHaveValue(savePhase.revisionId);
    await expect(page.getByLabel("Direct expected effort · h", { exact: true })).toHaveValue("48");
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("48");
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Validate calculation", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/d089-create-reapplied-${viewport.width}.png` });
    await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Save estimate", exact: true }).click();
    await expect(paneEditor(page, "Create estimate")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const saved = (await state(page, id)).items.find(row => row.id === item.id)!;
    expect(saved.revisionId).toBe(item.revisionId);
    expect(saved.estimate!.values.allocations[0]).toMatchObject({ phaseId: design.id, phaseRevisionId: savePhase.revisionId, savedPhaseRevisionId: savePhase.revisionId, hours: "48.000000" });
    expect(saved.estimate!.values.inputsJson.directEffortHours).toBe("48.000000");

    // A second browser can create an estimate after the phase 409, before Reapply.
    const raceItem = await page.request.post(`/api/projects/${id}/editing`, { headers: await actorHeaders(page), data: {
      action: "scope.create", requestId: crypto.randomUUID(), changeSetId,
      values: { ...item.values, title: "Concurrent estimate target", resourceAssignments: [] },
    } });
    expect(raceItem.ok()).toBe(true);
    await page.reload();
    await selectHiddenProject(page, id);
    await enterEdit();
    await page.getByRole("button", { name: "Concurrent estimate target", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Create estimate", exact: true }).click();
    await page.getByLabel("Calculator version", { exact: true }).selectOption(saved.estimate!.values.modelVersionId);
    await page.getByLabel("Direct expected effort · h", { exact: true }).fill("48");
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("48");
    await page.getByLabel("Allocation 1 phase", { exact: true }).selectOption(savePhase.revisionId);
    await page.getByLabel("Allocation 1 hours", { exact: true }).fill("48");
    const racePhase = await revisePhase();
    await reject("Validate calculation");
    const raceTarget = (await state(page, id)).items.find(row => row.values.title === "Concurrent estimate target")!;
    const otherEstimate = await page.request.post(`/api/projects/${id}/editing`, { headers: await actorHeaders(page), data: {
      action: "estimate.create", requestId: crypto.randomUUID(), changeSetId, scopeItemId: raceTarget.id,
      values: { ...saved.estimate!.values, inputsJson: { ...saved.estimate!.values.inputsJson, directEffortHours: "12" },
        allocations: [{ allocationTargetKey: saved.estimate!.values.allocations[0]!.allocationTargetKey, phaseId: design.id, phaseRevisionId: racePhase.revisionId, hours: "12", sortOrder: 0 }] },
    } });
    expect(otherEstimate.ok(), await otherEstimate.text()).toBe(true);
    const beforeReapply = await state(page, id), writes: string[] = [];
    page.on("request", request => { if (request.method() === "POST") writes.push(request.url()); });
    await page.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
    await expect(paneEditor(page, "Create estimate")).toContainText(
      "An estimate for this work package was created in the meantime. Close and reopen the editor to see it before making changes.");
    await expect(page.getByLabel("Direct expected effort · h", { exact: true })).toHaveValue("48");
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("48");
    await expect(page.getByLabel("Allocation 1 phase", { exact: true })).toHaveValue(savePhase.revisionId);
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Validate calculation", exact: true })).toBeDisabled();
    expect(writes).toEqual([]);
    expect(await state(page, id)).toEqual(beforeReapply);
  });
}
