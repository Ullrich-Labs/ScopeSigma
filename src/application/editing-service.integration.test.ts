import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { TEST_FIXTURE_POOL_MAX } from "@/db/pool-limits";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { EditingQueries } from "@/application/editing-queries";
import { EditingService } from "@/application/editing-service";
import { editingResponse } from "@/application/editing-http";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import type { EditingCommand, EditingMutationResult, EditingPhaseValues, EditingPreview, EditingScopeValues } from "@/contracts/editing";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { ProjectImportService } from "./project-import-service";
import { transferFixture } from "@/domain/project-transfer/fixtures";
import { describeWithDatabase } from "../../tests/helpers/database-test";

const databaseDescribe = describeWithDatabase();
const phaseValues = (name: string): EditingPhaseValues => ({ parentPhaseId: null, phaseCode: null, name, sortOrder: 0,
  startDate: "2026-10-01", finishDate: "2026-10-31", workingDurationMinutes: "4800", calendarName: "Manual working duration", notes: null, endsWithMilestone: false, milestoneLabel: null });
const directInputs = (hours: string) => ({ directEffortHours: hours, commercialMode: "FIXED", commercialBufferRate: "0", sourceFormula: null, sourceKind: "DIRECT" });

databaseDescribe("M6 public editing service", () => {
  let pool: Pool; let database: ScopeSigmaDatabase;
  beforeAll(() => { pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: TEST_FIXTURE_POOL_MAX }); database = drizzle({ client: pool, schema }); });
  afterAll(async () => pool.end());

  async function fixture() {
    const projects = new ProjectService(database); const planning = new PlanningService(database); const editing = new EditingService(database);
    const actor = { ...(await projects.ensureLocalUser({ externalKey: `m6-${newUuidV7()}`, name: "M6 synthetic test actor" })), assurance: "LOCAL_UNVERIFIED" as const };
    const project = await projects.createProject({ requestId: newUuidV7(), actor, code: `M6-${newUuidV7()}`, name: "Synthetic editing test" });
    const projectId = project.projectId;
    const change = await editing.execute(projectId, { action: "changeSet.create", requestId: newUuidV7(), code: "M6", reasonCode: "ESTIMATION_CORRECTION",
      internalReason: "Synthetic editing acceptance", customerExplanation: null }, actor) as EditingMutationResult;
    const changeSetId = change.entityId;
    const mutate = (input: Omit<EditingCommand, "requestId" | "changeSetId"> | Record<string, unknown>) => editing.execute(projectId, { requestId: newUuidV7(), changeSetId, ...input }, actor) as Promise<EditingMutationResult>;
    const base = { projectId, changeSetId, actor, requestId: newUuidV7() };
    const root = await reviseSyntheticRoot(projects, { ...base, patch: { title: "Root" } });
    const phase = await mutate({ action: "phase.create", values: phaseValues("Implementation") });
    const resource = await planning.createResourceType({ ...base, requestId: newUuidV7(), key: "PLC", name: "PLC", sortOrder: 0 });
    const tag = await projects.createTag({ ...base, requestId: newUuidV7(), category: "Feature", name: "M6" });
    const dimension = await projects.createDimension({ ...base, requestId: newUuidV7(), key: "machine", name: "Machine", isMultiValue: false });
    const dimensionValue = await projects.createDimensionValue({ ...base, requestId: newUuidV7(), dimensionId: dimension.entityId, key: "line", label: "Line", sortOrder: 0 });
    const firstSnapshot = await new EditingQueries(database).snapshot(projectId);
    const firstPhase = firstSnapshot.phases.find(row => row.id === phase.entityId)!;
    const department = firstSnapshot.departments.find(row => row.name === "Software")!;
    const values: EditingScopeValues = { nodeType: "WORK_PACKAGE", parentScopeItemId: root.entityId, title: "Work package", outlineCode: "1.1", description: null, actualEffortHours: null, completionPercent: null, contractType: "FIXED_PRICE",
      departmentId: department.id, statusCode: "PLANNED", sortOrder: 0, tagIds: [tag.entityId], dimensionValueIds: [dimensionValue.entityId],
      resourceAssignments: [{ resourceTypeId: resource.entityId, phaseId: firstPhase.id, phaseRevisionId: firstPhase.revisionId, assignmentUnits: "2", sortOrder: 0 }] };
    await expect(mutate({ action: "scope.create", values: { ...values, contractType: null } })).rejects.toMatchObject({
      httpStatus: 422, details: { issues: [{ path: ["contractType"], message: "Choose a contract type." }] },
    });
    const item = await mutate({ action: "scope.create", values });
    const definitions = await createApprovedLegacyDefinitions(database, actor);
    const estimate = await mutate({ action: "estimate.create", scopeItemId: item.entityId,
      values: { modelVersionId: definitions.modelVersionIds.directHours, lookupSetVersionIds: [], inputsJson: directInputs("10"),
        allocations: [{ allocationTargetKey: "direct_hours/direct_effort", phaseId: firstPhase.id, phaseRevisionId: firstPhase.revisionId, hours: "10", sortOrder: 0 }] } });
    const snapshot = () => new EditingQueries(database).snapshot(projectId);
    const currentItem = async () => (await snapshot()).items.find(row => row.id === item.entityId)!;
    return { projects, planning, editing, actor, projectId, changeSetId, rootId: root.entityId, firstPhase, itemId: item.entityId, estimateId: estimate.entityId,
      definitions, mutate, snapshot, currentItem, base };
  }

  it("uses a two-second project lock timeout by default and accepts a millisecond override", async () => {
    const { actor, projectId } = await fixture();
    const timeouts: unknown[] = [];
    const logged = drizzle({ client: pool, schema, logger: { logQuery(query, params) {
      if (query.includes("lock_timeout")) timeouts.push(params[0]);
    } } });
    const createChangeSet = (editing: EditingService, code: string) => editing.execute(projectId, {
      action: "changeSet.create", requestId: newUuidV7(), code, reasonCode: "OTHER",
      internalReason: "Test editor lock configuration", customerExplanation: null,
    }, actor);

    await createChangeSet(new EditingService(logged), "DEFAULT");
    await createChangeSet(new EditingService(logged, { lockTimeoutMs: 100 }), "SHORT");

    expect(timeouts).toEqual(["2000ms", "100ms"]);
  });

  it("exposes each current estimate's stored project sequence in the editing snapshot", async () => {
    const f = await fixture();
    const current = (await f.currentItem()).estimate!;
    const stored = await database.select().from(schema.estimateRevisions).where(eq(schema.estimateRevisions.id, current.revisionId));
    expect(current.projectSequence).toBe(stored.find(row => row.id === current.revisionId)!.projectSequence);
    expect(current.projectSequence).toBe((await f.snapshot()).sequence);
    // projectSequence is the only addition to the estimate contract (D-143 / ADR-078 decision 5).
    expect(Object.keys(current).sort()).toEqual(["commercialBufferHours", "contingencyHours", "expectedEffortHours", "id", "projectSequence",
      "quotedEffortHours", "revisionId", "revisionNumber", "values"]);
    expect(Object.keys(current.values).sort()).toEqual(["allocations", "inputsJson", "lookupSetVersionIds", "modelVersionId"]);
  });

  it("preserves all associations and estimate history on a title-only edit, including request replay", async () => {
    const f = await fixture(); const before = await f.currentItem();
    const command: EditingCommand = { action: "scope.revise", requestId: newUuidV7(), changeSetId: f.changeSetId,
      scopeItemId: f.itemId, baseRevisionId: before.revisionId, patch: { title: "Clearer name" } };
    const saved = await f.editing.execute(f.projectId, command, f.actor);
    expect(await f.editing.execute(f.projectId, command, f.actor)).toEqual({ ...saved, replayed: true });
    const after = await f.currentItem();
    expect(after.values).toEqual({ ...before.values, title: "Clearer name" });
    expect(after.estimate).toEqual(before.estimate);
    expect(after.revisionNumber).toBe(before.revisionNumber + 1);
  });

  it("keeps an imported long title during other edits and only accepts a shortened replacement", async () => {
    const projects = new ProjectService(database), importer = new ProjectImportService(database), editing = new EditingService(database);
    const actor = { ...await projects.ensureLocalUser({ externalKey: newUuidV7(), name: "Long title editor" }), assurance: "LOCAL_UNVERIFIED" as const };
    const document = transferFixture(), title = "Imported title\r\n".repeat(80).trim();
    document.project.code = `LONG-${newUuidV7()}`; document.scope!.children![0]!.title = title;
    const content = JSON.stringify(document), preview = await importer.preview({ content });
    expect(preview.errors).toEqual([]);
    const imported = await importer.commit({ requestId: newUuidV7(), actor, content, code: document.project.code, name: document.project.name,
      sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Long title regression" } });
    const snapshot = () => new EditingQueries(database).snapshot(imported.projectId);
    let current = (await snapshot()).items.find(i => i.values.title === title)!;
    const changeSetId = (await projects.createChangeSet({ projectId: imported.projectId, actor, requestId: newUuidV7(),
      sourceType: "MANUAL", reasonCode: "OTHER", internalReason: "Manual long-title corrections after import" })).entityId;
    const revise = (patch: Partial<EditingScopeValues>) => editing.execute(imported.projectId, { action: "scope.revise", requestId: newUuidV7(), changeSetId,
      scopeItemId: current.id, baseRevisionId: current.revisionId, patch }, actor);
    expect(current.values.contractType).toBeNull();
    const before = await snapshot();
    await expect(revise({ statusCode: "Reviewed" })).rejects.toMatchObject({
      httpStatus: 422, details: { issues: [{ path: ["contractType"], message: "Choose a contract type." }] },
    });
    expect((await snapshot()).sequence).toBe(before.sequence);
    await revise({ statusCode: "Reviewed", contractType: "EFFORT_BASED" });
    current = (await snapshot()).items.find(i => i.id === current.id)!;
    expect(current.values).toMatchObject({ title, statusCode: "Reviewed", contractType: "EFFORT_BASED" });
    expect(current.estimate).toEqual(before.items.find(item => item.id === current.id)!.estimate);
    const sequence = (await snapshot()).sequence;
    const rejected = await editingResponse(() => revise({ title: title.slice(0, 501) }));
    expect(rejected.status).toBe(400); expect((await snapshot()).sequence).toBe(sequence);
    await revise({ title: title.slice(0, 500).trim() });
    expect((await snapshot()).items.find(i => i.id === current.id)!.values.title).toBe(title.slice(0, 500).trim());
    const history = await pool.query("select title from scope_item_revisions where scope_item_id=$1 order by revision_number", [current.id]);
    expect(history.rows.map(r => r.title)).toEqual([title, title, title.slice(0, 500).trim()]);
  });

  it("calculates server outputs, reports incomplete proposals, and rolls back invalid saves", async () => {
    const f = await fixture(); const item = await f.currentItem(); const before = await f.snapshot();
    const preview = await f.editing.execute(f.projectId, { action: "estimate.preview", scopeItemId: f.itemId, estimateId: f.estimateId, baseRevisionId: item.estimate!.revisionId,
      values: { modelVersionId: f.definitions.modelVersionIds.directHours, inputsJson: directInputs("5"), lookupSetVersionIds: [] } }, f.actor) as EditingPreview;
    expect(preview).toMatchObject({ valid: false, calculation: { expectedEffortHours: "5.000000" }, issues: [{ code: "OVER_ALLOCATION" }],
      allocationSummary: [{ totalHours: "5.000000", allocatedHours: "10.000000", unallocatedHours: "-5.000000" }] });
    await expect(f.mutate({ action: "estimate.revise", estimateId: f.estimateId, baseRevisionId: item.estimate!.revisionId, patch: { inputsJson: directInputs("5") } })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect((await f.snapshot()).sequence).toBe(before.sequence);
    const response = await editingResponse(() => f.editing.execute(f.projectId, { action: "estimate.revise", requestId: newUuidV7(), changeSetId: f.changeSetId,
      estimateId: f.estimateId, baseRevisionId: item.estimate!.revisionId, patch: { inputsJson: directInputs("20"), expectedEffortHours: "999" } }, f.actor));
    expect(response.status).toBe(400);
    await f.mutate({ action: "estimate.revise", estimateId: f.estimateId, baseRevisionId: item.estimate!.revisionId,
      patch: { inputsJson: directInputs("20"), allocations: item.estimate!.values.allocations.map(row => ({ ...row, hours: "20" })) } });
    const after = await f.currentItem(); expect(after.estimate!.expectedEffortHours).toBe("20.000000"); expect(after.estimate!.values.allocations[0]!.hours).toBe("20.000000");
    const history = await database.select().from(schema.estimateRevisions).where(and(eq(schema.estimateRevisions.projectId, f.projectId), eq(schema.estimateRevisions.estimateId, f.estimateId)));
    expect(history).toHaveLength(2); expect(history.find(row => row.id === item.estimate!.revisionId)?.expectedEffortHours).toBe("10.000000");
  });

  it("keeps historical allocation pins during input edits and unchanged rows during partial allocation edits", async () => {
    const f = await fixture(); const item = await f.currentItem();
    await f.mutate({ action: "phase.revise", phaseId: f.firstPhase.id, baseRevisionId: f.firstPhase.revisionId, patch: { name: "Implementation revised" } });
    await f.mutate({ action: "estimate.revise", estimateId: f.estimateId, baseRevisionId: item.estimate!.revisionId,
      patch: { inputsJson: { ...directInputs("10"), commercialBufferRate: "0.2" } } });
    const current = await f.currentItem(); expect(current.estimate!.values.allocations[0]!.savedPhaseRevisionId).toBe(f.firstPhase.revisionId);
    const phase2 = await f.mutate({ action: "phase.create", values: { ...phaseValues("Testing"), sortOrder: 1 } });
    const snapshot = await f.snapshot(); const second = snapshot.phases.find(row => row.id === phase2.entityId)!;
    expect(snapshot.phases.filter(row => row.id === f.firstPhase.id)).toHaveLength(2);
    const allocations = [...current.estimate!.values.allocations, { allocationTargetKey: "direct_hours/direct_effort", phaseId: second.id, phaseRevisionId: second.revisionId, hours: "4", sortOrder: 1 }];
    await f.mutate({ action: "estimate.revise", estimateId: f.estimateId, baseRevisionId: current.estimate!.revisionId, patch: { inputsJson: directInputs("14"), allocations } });
    const changed = await f.currentItem();
    await expect(f.mutate({ action: "estimate.revise", estimateId: f.estimateId, baseRevisionId: changed.estimate!.revisionId,
      patch: { allocations: allocations.map((row, index) => ({ ...row, phaseRevisionId: index === 0 ? f.firstPhase.revisionId : row.phaseRevisionId, hours: index === 0 ? "9" : "5" })) } })).rejects.toMatchObject({ code: "STALE_REVISION" });
    const latestPhase = snapshot.phases.find(row => row.id === f.firstPhase.id && row.isCurrent)!;
    await f.mutate({ action: "estimate.revise", estimateId: f.estimateId, baseRevisionId: changed.estimate!.revisionId,
      patch: { allocations: allocations.map((row, index) => index === 0 ? { ...row, hours: "9", phaseRevisionId: latestPhase.revisionId } : { ...row, hours: "5" }) } });
    expect((await f.currentItem()).estimate!.values.allocations[0]!.phaseRevisionId).toBe(latestPhase.revisionId);
  });

  it("returns current values on stale edits and permits only deliberate reapplication", async () => {
    const f = await fixture(); const original = await f.currentItem();
    await f.mutate({ action: "scope.revise", scopeItemId: f.itemId, baseRevisionId: original.revisionId, patch: { title: "Other editor" } });
    const before = await f.snapshot();
    const response = await editingResponse(() => f.mutate({ action: "scope.revise", scopeItemId: f.itemId, baseRevisionId: original.revisionId, patch: { title: "My proposal" } }));
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error.details.proposed.patch.title).toBe("My proposal");
    const current = body.error.details.currentSnapshot.items.find((item: { id: string }) => item.id === f.itemId);
    expect(current.values.title).toBe("Other editor"); expect(current.revisionId).not.toBe(original.revisionId);
    expect((await f.snapshot()).sequence).toBe(before.sequence);
    await f.mutate({ action: "scope.revise", scopeItemId: f.itemId, baseRevisionId: current.revisionId, patch: { title: "My proposal" } });
    expect((await f.currentItem()).values.title).toBe("My proposal");
  });

  it("records explicit model changes and approved overrides, rejects missing reasons, and protects stale estimate inputs", async () => {
    const f = await fixture(); const item = await f.currentItem();
    const inputsJson = { workPackageType: "Robot task", sizeOrDirectHours: "XS", commercialMode: "EFFORT_DRIVEN",
      selectedEffortOverride: { hours: "7", reason: "Approved synthetic planning assumption", sourceFormula: null } };
    const allocations = [{ ...item.estimate!.values.allocations[0]!, allocationTargetKey: "legacy_psp/selected_expected_effort", hours: "7" }];
    const command: EditingCommand = { action: "estimate.revise", requestId: newUuidV7(), changeSetId: f.changeSetId, estimateId: f.estimateId,
      baseRevisionId: item.estimate!.revisionId, patch: { modelVersionId: f.definitions.modelVersionIds.legacyPsp,
        lookupSetVersionIds: Object.values(f.definitions.lookupVersionIds), inputsJson, allocations } };
    const result = await f.editing.execute(f.projectId, command, f.actor);
    expect(await f.editing.execute(f.projectId, command, f.actor)).toEqual({ ...result, replayed: true });
    const changed = await f.currentItem(); expect(changed.estimate!.expectedEffortHours).toBe("7.000000");
    const rows = await database.select().from(schema.estimateRevisions).where(and(eq(schema.estimateRevisions.projectId, f.projectId), eq(schema.estimateRevisions.id, changed.estimate!.revisionId)));
    expect(rows[0]!.overrideSummary).toContain("Approved synthetic planning assumption");
    const stale = await editingResponse(() => f.mutate({ action: "estimate.revise", estimateId: f.estimateId, baseRevisionId: item.estimate!.revisionId,
      patch: { inputsJson: directInputs("12") } }));
    expect(stale.status).toBe(409);
    const staleBody = await stale.json();
    expect(staleBody.error.details.currentSnapshot.items.find((row: { id: string }) => row.id === f.itemId).estimate.values.inputsJson.selectedEffortOverride.hours).toBe("7.000000");
    const before = await f.snapshot();
    await expect(f.mutate({ action: "estimate.revise", estimateId: f.estimateId, baseRevisionId: changed.estimate!.revisionId,
      patch: { inputsJson: { ...inputsJson, selectedEffortOverride: { ...inputsJson.selectedEffortOverride, reason: "" } } } })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect((await f.snapshot()).sequence).toBe(before.sequence);
    await f.mutate({ action: "estimate.revise", estimateId: f.estimateId, baseRevisionId: changed.estimate!.revisionId,
      patch: { inputsJson: { ...inputsJson, selectedEffortOverride: null }, allocations: allocations.map(row => ({ ...row, hours: "5" })) } });
    expect((await f.currentItem()).estimate!.expectedEffortHours).toBe("5.000000");
    expect(rows[0]!.expectedEffortHours).toBe("7.000000");
  });

  it("pins all editable values to one sequence even when concurrent revisions commit", async () => {
    const f = await fixture(); const original = await f.currentItem();
    const snapshot = await new EditingQueries(database, async () => {
      await f.mutate({ action: "scope.revise", scopeItemId: f.itemId, baseRevisionId: original.revisionId, patch: { title: "Newer title" } });
      await f.mutate({ action: "phase.revise", phaseId: f.firstPhase.id, baseRevisionId: f.firstPhase.revisionId, patch: { name: "Newer phase" } });
    }).snapshot(f.projectId);
    expect(snapshot.items.find(row => row.id === f.itemId)).toEqual(original);
    expect(snapshot.phases.find(row => row.id === f.firstPhase.id && row.isCurrent)?.revisionId).toBe(f.firstPhase.revisionId);
    expect((await f.snapshot()).sequence).toBe(snapshot.sequence + 2);
  });

  it("rejects cross-project phase associations without any partial revisions", async () => {
    const a = await fixture(); const b = await fixture(); const item = await a.currentItem(); const before = await a.snapshot();
    const allocation = { allocationTargetKey: "direct_hours/direct_effort", phaseId: b.firstPhase.id, phaseRevisionId: b.firstPhase.revisionId, hours: "2", sortOrder: 0 };
    await expect(a.mutate({ action: "estimate.revise", estimateId: a.estimateId, baseRevisionId: item.estimate!.revisionId, patch: { allocations: [allocation] } })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect((await a.snapshot()).sequence).toBe(before.sequence); expect(await a.currentItem()).toEqual(item);
    await Promise.all([a.mutate({ action: "scope.revise", scopeItemId: a.itemId, baseRevisionId: item.revisionId, patch: { title: "A edit" } }),
      b.currentItem().then(row => b.mutate({ action: "scope.revise", scopeItemId: b.itemId, baseRevisionId: row.revisionId, patch: { title: "B edit" } }))]);
    expect((await a.currentItem()).values.title).toBe("A edit"); expect((await b.currentItem()).values.title).toBe("B edit");
  });
});
