import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EditingQueries } from "./editing-queries";
import { EditingService } from "./editing-service";
import { editingResponse } from "./editing-http";
import { createApprovedLegacyDefinitions } from "./legacy-definitions";
import { PlanningService } from "./planning-service";
import { reviseEstimateSchema } from "./planning-command-schemas";
import { ProjectService } from "./project-service";
import { ProjectExportService } from "./project-export-service";
import { ProjectImportService } from "./project-import-service";
import { ProjectRefreshService } from "./project-refresh-service";
import { BaselineService } from "./baseline-service";
import * as schema from "@/db/schema";
import { calculateVersionedModel } from "@/domain/calculators/registry";
import { newUuidV7 } from "@/shared/uuid";
import { seedLegacyBypass } from "../../tests/helpers/legacy-bypass";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL"]);

describe.sequential("D-119 write boundaries and historical receipt replay", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); });
  afterAll(async () => pool.end());
  async function fixture() {
    const database = drizzle({ client: pool, schema }), projects = new ProjectService(database), planning = new PlanningService(database), editing = new EditingService(database);
    const actor = { ...await projects.ensureLocalUser({ externalKey: newUuidV7(), name: "D-119 tester" }), assurance: "LOCAL_UNVERIFIED" as const };
    const project = await projects.createProject({ actor, requestId: newUuidV7(), code: `GUARD-${newUuidV7()}`, name: "Guard historical fixture" });
    const change = await projects.createChangeSet({ projectId: project.projectId, actor, requestId: newUuidV7(), code: "GUARD", reasonCode: "OTHER", internalReason: "Historical fixture", sourceType: "SYSTEM" });
    const command = () => ({ projectId: project.projectId, actor, requestId: newUuidV7(), changeSetId: change.entityId });
    const root = await reviseSyntheticRoot(projects, { ...command(), patch: { title: "Root" } });
    const item = await projects.createWorkPackage({ ...command(), parentScopeItemId: root.entityId, title: "Historical bypass", sortOrder: 0 });
    const definitions = await createApprovedLegacyDefinitions(database, actor);
    const input = { ...command(), scopeItemId: item.entityId, modelVersionId: definitions.modelVersionIds.legacyPsp, lookupSetVersionIds: Object.values(definitions.lookupVersionIds) };
    const snapshot = () => new EditingQueries(database).snapshot(project.projectId);
    return { database, projects, planning, editing, actor, projectId: project.projectId, command, input, snapshot, itemId: item.entityId };
  }
  async function counts(projectId: string) {
    return (await pool.query(`select (select change_sequence from projects where id=$1) as sequence,
      (select count(*) from estimates where project_id=$1) as estimates,
      (select count(*) from estimate_revisions where project_id=$1) as revisions,
      (select count(*) from audit_events where project_id=$1) as audit,
      (select count(*) from project_mutation_requests where project_id=$1) as receipts`, [projectId])).rows;
  }
  it("rejects preview, create, revise and allocation-only recalculation with 422 field details and no writes", async () => {
    const f = await fixture(), inputsJson = { workPackageType: "", sizeOrDirectHours: "Q", commercialMode: "EFFORT_DRIVEN" };
    const before = await counts(f.projectId);
    for (const action of [
      () => f.planning.createCalculatedEstimate({ ...f.input, inputsJson, allocations: [] }),
      () => f.editing.execute(f.projectId, { action: "estimate.preview", scopeItemId: f.itemId, values: { modelVersionId: f.input.modelVersionId, lookupSetVersionIds: f.input.lookupSetVersionIds, inputsJson } }, f.actor),
    ]) {
      const response = await editingResponse(action);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ error: { details: { calculationCode: "BLANK_TYPE_UNKNOWN_SIZE", issues: [{ path: ["inputsJson", "sizeOrDirectHours"], code: "BLANK_TYPE_UNKNOWN_SIZE" }] } } });
      expect(await counts(f.projectId)).toEqual(before);
    }
    const historical = await seedLegacyBypass(f.database, f.input), saved = (await f.snapshot()).items.find(row => row.id === f.itemId)!.estimate!;
    const seededCounts = await counts(f.projectId);
    for (const patch of [{ inputsJson }, { allocations: [] }]) {
      await expect(f.planning.reviseEstimate({ ...f.command(), estimateId: historical.receipt.entityId, baseRevisionId: saved.revisionId, patch })).rejects.toMatchObject({ httpStatus: 422, details: { calculationCode: "BLANK_TYPE_UNKNOWN_SIZE" } });
      expect(await counts(f.projectId)).toEqual(seededCounts);
    }
    expect(saved.values.inputsJson).toEqual(historical.calculation.inputs);
    expect(calculateVersionedModel("legacy_psp", "260722-v2", saved.values.inputsJson)).toEqual(historical.calculation);
    await new BaselineService(f.database).createBaseline({ projectId: f.projectId, actor: f.actor, name: "Historical bypass baseline" });
    await f.planning.retireEstimate({ ...f.command(), estimateId: saved.id, baseRevisionId: saved.revisionId, retiredReason: "CREATED_IN_ERROR" });
    expect((await f.snapshot()).items.find(row => row.id === f.itemId)!.estimate).toBeNull();
  });
  it.each(["", "M", "40"])("saves a reset to blank type with size %j without clearing other inputs", async size => {
    const f = await fixture();
    await f.planning.createPhase({ ...f.command(), name: "Allocation phase", phaseCode: null, parentPhaseId: null, sortOrder: 0,
      startDate: null, finishDate: null, workingDurationMinutes: null, calendarName: null });
    const phase = (await f.snapshot()).phases.find(row => row.isCurrent)!;
    const inputsJson = { workPackageType: "Robot task", sizeOrDirectHours: size, commercialMode: "EFFORT_DRIVEN", overheadHours: "2" };
    const allocations = (hours: string) => [{ allocationTargetKey: "legacy_psp/selected_expected_effort", phaseId: phase.id, phaseRevisionId: phase.revisionId, basisType: "HOURS" as const, basisValue: hours, resolvedHours: hours, sortOrder: 0 }];
    const original = calculateVersionedModel("legacy_psp", "260722-v2", inputsJson);
    const created = await f.planning.createCalculatedEstimate({ ...f.input, inputsJson, allocations: allocations(original.expectedEffortHours!) });
    const saved = (await f.snapshot()).items.find(row => row.id === f.itemId)!.estimate!;
    const blankInputs = { ...inputsJson, workPackageType: "" }, calculation = calculateVersionedModel("legacy_psp", "260722-v2", blankInputs);
    await f.planning.reviseEstimate({ ...f.command(), estimateId: created.entityId, baseRevisionId: saved.revisionId,
      patch: { inputsJson: blankInputs, allocations: allocations(calculation.expectedEffortHours!) } });
    const reset = (await f.snapshot()).items.find(row => row.id === f.itemId)!.estimate!;
    expect(reset.values.inputsJson).toEqual({ ...saved.values.inputsJson, workPackageType: "" });
    expect(reset.expectedEffortHours).toBe(calculation.expectedEffortHours);
  });
  it("returns a historical stored create receipt before the guard, including the input-only editing path", async () => {
    const f = await fixture(), historical = await seedLegacyBypass(f.database, f.input), before = await counts(f.projectId);
    expect(await f.planning.createEstimate(historical.command)).toEqual({ ...historical.receipt, replayed: true });
    expect(await f.planning.createCalculatedEstimate({ ...f.input, inputsJson: historical.calculation.inputs, allocations: [] })).toEqual({ ...historical.receipt, replayed: true });
    expect(await counts(f.projectId)).toEqual(before);
  });
  it("returns a historical stored revise receipt before the guard", async () => {
    const f = await fixture(), historical = await seedLegacyBypass(f.database, f.input);
    const saved = (await f.snapshot()).items.find(row => row.id === f.itemId)!.estimate!;
    const command = { ...f.command(), estimateId: historical.receipt.entityId, baseRevisionId: saved.revisionId, patch: { inputsJson: { workPackageType: "", sizeOrDirectHours: "Q", commercialMode: "EFFORT_DRIVEN", overheadHours: "1" } } };
    // Receipt seeded directly, as if committed before D-119; the public API now rejects this input.
    const receipt = await f.projects.runProjectMutation(reviseEstimateSchema.parse(command), "REVISE_ESTIMATE", async () => ({ entityType: "ESTIMATE", entityId: historical.receipt.entityId }));
    const before = await counts(f.projectId);
    expect(await f.planning.reviseEstimate(command)).toEqual({ ...receipt, replayed: true });
    expect(await counts(f.projectId)).toEqual(before);
    await expect(f.planning.reviseEstimate({ ...command, requestId: newUuidV7() })).rejects.toMatchObject({ httpStatus: 422, details: { calculationCode: "BLANK_TYPE_UNKNOWN_SIZE" } });
  });
  it("rejects reimport as new and new refresh calculations but carries unchanged historical estimates over", async () => {
    const f = await fixture(); await seedLegacyBypass(f.database, f.input);
    const exporter = new ProjectExportService(f.database), importer = new ProjectImportService(f.database), refresh = new ProjectRefreshService(f.database);
    const document = (await exporter.export(f.projectId)).document, content = JSON.stringify(document), before = await counts(f.projectId);
    const preview = await importer.preview({ content, code: `NEW-${newUuidV7()}` });
    const projectCount = (await pool.query("select count(*) from projects")).rows;
    expect(preview.errors).toContainEqual(expect.objectContaining({ rule: "E10", path: expect.stringContaining("sizeOrDirectHours"), message: expect.stringContaining("“Q” is not a size") }));
    await expect(importer.commit({ content, code: preview.project!.code, name: preview.project!.name, requestId: newUuidV7(), actor: f.actor,
      sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Rejected import" } })).rejects.toMatchObject({ httpStatus: 422 });
    expect((await pool.query("select count(*) from projects")).rows).toEqual(projectCount);
    expect(await counts(f.projectId)).toEqual(before);
    const unchanged = await refresh.preview(f.projectId, { content }); expect(unchanged.errors).toEqual([]); expect(unchanged.noChanges).toBe(true);
    document.scope!.children![0]!.title = "Title change only";
    const renamedContent = JSON.stringify(document), renamed = await refresh.preview(f.projectId, { content: renamedContent }); expect(renamed.errors).toEqual([]);
    await refresh.commit({ projectId: f.projectId, actor: f.actor, requestId: newUuidV7(), content: renamedContent, sha256: renamed.sha256, fingerprint: renamed.fingerprint, observedSequence: renamed.observedSequence,
      resolutions: renamed.resolutions, acknowledgedWarningIds: renamed.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Scope-only refresh" } });
    const after = await counts(f.projectId); expect(after[0].revisions).toBe(before[0].revisions);
    const changed = (await exporter.export(f.projectId)).document;
    const work = changed.scope!.children![0]!;
    if (work.type !== "WORK_PACKAGE" || !work.estimate) throw new Error("Missing estimate");
    Object.assign(work.estimate.inputs, { overheadHours: "1" });
    const rejected = await refresh.preview(f.projectId, { content: JSON.stringify(changed) });
    expect(rejected.errors).toContainEqual(expect.objectContaining({ rule: "E10", message: expect.stringContaining("“Q” is not a size") }));
    await expect(refresh.commit({ projectId: f.projectId, actor: f.actor, requestId: newUuidV7(), content: JSON.stringify(changed), sha256: rejected.sha256, fingerprint: rejected.fingerprint, observedSequence: rejected.observedSequence,
      resolutions: rejected.resolutions, acknowledgedWarningIds: rejected.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Rejected refresh" } })).rejects.toMatchObject({ httpStatus: 422 });
    const added = (await exporter.export(f.projectId)).document;
    added.scope!.children!.push({ ...structuredClone(added.scope!.children![0]!), ref: "new-bypass", title: "New affected estimate" });
    const addedContent = JSON.stringify(added), addedPreview = await refresh.preview(f.projectId, { content: addedContent });
    expect(addedPreview.errors).toContainEqual(expect.objectContaining({ rule: "E10", id: "E10:scope:new-bypass" }));
    await expect(refresh.commit({ projectId: f.projectId, actor: f.actor, requestId: newUuidV7(), content: addedContent, sha256: addedPreview.sha256, fingerprint: addedPreview.fingerprint, observedSequence: addedPreview.observedSequence,
      resolutions: addedPreview.resolutions, acknowledgedWarningIds: addedPreview.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Rejected new entry" } })).rejects.toMatchObject({ httpStatus: 422 });
    expect(await counts(f.projectId)).toEqual(after);
  });
});
