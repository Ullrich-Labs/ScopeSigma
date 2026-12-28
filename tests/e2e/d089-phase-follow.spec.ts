import { chooseChangeSet, expectPhaseListAfterSave, paneEditor } from "./change-set";
import { ensureEditMode } from "./app-bar";
import { expect, test } from "./attributed-test";
import type { BaselineSnapshot } from "../../src/contracts/baseline-delta";
import { selectHiddenProject, selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { actorHeaders, createPracticeProject, editingSnapshot as state } from "./browser-helpers";

// APIRequestContext does not run the browser fetch wrapper; carry the chosen
// fixture profile explicitly for setup writes and concurrent-edit simulations.
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`D089 follows phase without owner save and preserves baseline evidence at ${viewport.width}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport); await page.goto("/");
    const id = await createPracticeProject(page);
    let snapshot = await state(page,id);
    const design = snapshot.phases.find(p => p.isCurrent && p.values.name === "Design")!;
    const changeSetId = snapshot.changeSets[0]!.id;
    const revised = await page.request.post(`/api/projects/${id}/editing`, { headers: await actorHeaders(page), data: { action: "phase.revise", requestId: crypto.randomUUID(), changeSetId,
      phaseId: design.id, baseRevisionId: design.revisionId, patch: { workingDurationMinutes: "9600" } } }); expect(revised.ok()).toBe(true);
    await page.reload(); await selectHiddenProject(page, id);
    const edit = async () => { await ensureEditMode(page); await chooseChangeSet(page, changeSetId); };
    await edit(); await page.getByRole("button", { name: "Control logic", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await page.getByLabel("Phase for resource 1", { exact: true }).selectOption({ label: "Design" });
    await page.getByRole("button", { name: "Save item", exact: true }).click(); await expect(paneEditor(page, "Edit item")).toHaveCount(0);
    snapshot = await state(page,id); const owner = snapshot.items.find(i => i.values.title === "Control logic")!;
    const base = `/api/projects/${id}/baselines`;
    const aResponse = await page.request.post(base, { headers: await actorHeaders(page), data: { name: "D089 A", observedSequence: snapshot.sequence } }); expect(aResponse.ok()).toBe(true);
    const a = await aResponse.json(); const frozenA: BaselineSnapshot = await (await page.request.get(`${base}/${a.baselineId}`)).json();
    await edit(); await page.getByRole("button", { name: "Phases", exact: true }).click();
    await page.getByRole("button", { name: "Edit Design", exact: true }).click();
    await page.getByLabel("Phase name", { exact: true }).fill("Design extended");
    await page.getByLabel("Start date", { exact: true }).fill("2026-11-01");
    await page.getByLabel("End date", { exact: true }).fill("2026-12-31");
    await page.getByRole("button", { name: "Save phase", exact: true }).click(); await expectPhaseListAfterSave(page);
    const after = await state(page,id), changed = after.items.find(i => i.id===owner.id)!;
    expect(changed.revisionId).toBe(owner.revisionId); expect(changed.estimate!.revisionId).toBe(owner.estimate!.revisionId);
    await page.locator(".demand-summary > summary").click();
    const popover = page.locator(".demand-popover");
    await expect(popover).toContainText("Design extended"); await expect(popover).toContainText("62.48");
    await expect(popover).toContainText("2026-11-01"); await expect(popover).toContainText("Phase Change Set");
    const demandRow = popover.getByRole("row").filter({ hasText: "Design extended" });
    const phaseSequence = demandRow.getByText(`Phase change sequence ${after.sequence}`, { exact: true });
    await expect(phaseSequence).toBeHidden();
    await demandRow.locator("summary").click();
    await expect(phaseSequence).toBeVisible();
    await page.locator(".demand-summary > summary").click();
    const bResponse = await page.request.post(base, { headers: await actorHeaders(page), data: { name: "D089 B", observedSequence: after.sequence } }); expect(bResponse.ok()).toBe(true);
    const b = await bResponse.json();
    await page.getByRole("button", { name: "Baselines", exact: true }).click();
    await page.getByLabel("Baseline A", { exact: true }).selectOption(a.baselineId); await page.getByLabel("Baseline B", { exact: true }).selectOption(b.baselineId);
    await page.getByRole("tab", { name: "Resources", exact: true }).click();
    const table = page.getByRole("table", { name: "Resource demand changes", exact: true });
    await expect(table.getByRole("row")).toHaveCount(2); await expect(table).toContainText("32"); await expect(table).toContainText("62.48");
    await expect(table).toContainText("Design extended"); await expect(table).toContainText("Legacy pinning effect bridge");
    const label = await table.getByRole("button").first().innerText(); expect(label).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(await (await page.request.get(`${base}/${a.baselineId}`)).json()).toEqual(frozenA);
    // No screen requests historical sequences today. Rewrite the request to exercise
    // a genuine historical response and its notice in the rendered workspace.
    await page.route(`**/api/projects/${id}/scope`, async route => {
      const response = await route.fetch({ url: `${route.request().url()}?sequence=${snapshot.sequence}` }); await route.fulfill({ response });
    });
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(page.locator(".message-stack").getByRole("note").filter({ hasText: "Historical working demand is re-resolved" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  });
  test(`D089 reapplies changed resource and estimate phase contexts at ${viewport.width}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport); await page.goto("/");
    const id = await createPracticeProject(page);
    let snapshot = await state(page, id);
    const changeSetId = snapshot.changeSets[0]!.id;
    const edit = async () => {
      await ensureEditMode(page);
      await chooseChangeSet(page, changeSetId);
      await page.getByRole("button", { name: "Control logic", exact: true }).click();
    };
    const revisePhase = async (phaseId: string) => {
      const fresh = await state(page, id), phase = fresh.phases.find(p => p.id === phaseId && p.isCurrent)!;
      const response = await page.request.post(`/api/projects/${id}/editing`, { headers: await actorHeaders(page), data: { action: "phase.revise", requestId: crypto.randomUUID(), changeSetId,
        phaseId, baseRevisionId: phase.revisionId, patch: { name: `${phase.values.name} revised`, workingDurationMinutes: "14400" } } });
      expect(response.ok()).toBe(true);
      return (await state(page, id)).phases.find(p => p.id === phaseId && p.isCurrent)!;
    };
    await edit();
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await page.getByLabel("Assignment 1 · %", { exact: true }).fill("40");
    const owner = snapshot.items.find(i => i.values.title === "Control logic")!;
    const phase = await revisePhase(owner.values.resourceAssignments[0]!.phaseId!);
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    await expect(page.getByRole("heading", { name: "A phase changed while you were editing" })).toBeVisible();
    await page.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
    await expect(page.getByLabel("Phase for resource 1", { exact: true })).toHaveValue(phase.revisionId);
    await expect(page.getByLabel("Assignment 1 · %", { exact: true })).toHaveValue("40");
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    await expect(paneEditor(page, "Edit item")).toHaveCount(0);
    snapshot = await state(page, id);
    expect(snapshot.items.find(i => i.id === owner.id)!.values.resourceAssignments[0]!.assignmentUnits).toBe("0.4000");
    await edit();
    await detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true }).click();
    await page.getByLabel("Direct expected effort · h", { exact: true }).fill("48");
    await page.getByLabel("Allocation 1 hours", { exact: true }).fill("48");
    const estimatePhase = await revisePhase(owner.estimate!.values.allocations[0]!.phaseId);
    await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
    await expect(page.getByRole("heading", { name: "A phase changed while you were editing" })).toBeVisible();
    await page.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
    await expect(page.getByLabel("Allocation 1 phase", { exact: true })).toHaveValue(estimatePhase.revisionId);
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("48");
    await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Save estimate", exact: true }).click();
    await expect(paneEditor(page, "Edit estimate")).toHaveCount(0);
    expect((await state(page, id)).items.find(i => i.id === owner.id)!.estimate!.values.allocations[0]!.hours).toBe("48.000000");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  });
  if (viewport.width === 1280) test(`D089 legacy pinning bridge uses real upgraded baselines at ${viewport.width}`, { tag: "@core" }, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport); await page.goto("/");
    const projects = await (await page.request.get("/api/projects")).json();
    const project = projects.find((p: { name: string }) => p.name === "Phase context acceptance");
    await selectProject(page, project.id);
    await page.getByRole("button", { name: "Baselines", exact: true }).click();
    await page.getByRole("tab", { name: "Resources", exact: true }).click();
    await expect(page.getByRole("tabpanel")).toContainText("Older baseline: saved phase versions"); await expect(page.getByRole("tabpanel")).toContainText("Phases saved with the baseline");
    await expect(page.getByRole("table", { name: "Resource demand changes" })).toContainText("32.000000 + -0.760000 + 0.000000 − 0.000000 = 31.240000");
    const download = page.waitForEvent("download"); await page.getByRole("button", { name: "Export", exact: true }).click(); await page.getByRole("button", { name: "Download resource CSV" }).click(); expect((await download).suggestedFilename()).toBe("ScopeSigma-resource-demand.csv");
  });
}
