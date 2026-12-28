import { retireSyntheticRoot } from "@/application/synthetic-root";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CopyDestination, CopyPreview, CopyResult } from "@/contracts/project-copy";
import type { TransferWorkPackage } from "@/contracts/project-transfer";
import { TEST_FIXTURE_POOL_MAX } from "@/db/pool-limits";
import * as t from "@/db/schema";
import { PERT_VERSION } from "@/domain/calculators/versions/261124-v1/pert";
import { copyFixture, copyTargetFixture } from "@/domain/project-copy/fixtures";
import { isUuidV7, newUuidV7 } from "@/shared/uuid";
import { purgeRoleConnection } from "../../scripts/ops/application-role";
import { callDatabasePurge, readAdminDirectory } from "./admin-purge-service";
import { BaselineService } from "./baseline-service";
import { ApplicationError } from "./errors";
import { localAccess } from "./project-access";
import { assertCopyAccess } from "./project-copy-access";
import { handleProjectCopy } from "./project-copy-http";
import { PlanningService } from "./planning-service";
import { ProjectCopyService } from "./project-copy-service";
import { copyTestImport, copyTestPreview, copyTestCommit } from "./project-copy-test-fixture";
import { ProjectService } from "./project-service";
import { setProjectHidden } from "./project-visibility-service";
import { VocabularyService } from "./vocabulary-service";
import { EditingService } from "./editing-service";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

vi.mock("./project-copy-access", { spy: true });

function estimateEvidence({ id, projectId, estimateId, scopeItemId, projectSequence, changeSetId, createdAt, ...evidence }: typeof t.estimateRevisions.$inferSelect) {
  void [id, projectId, estimateId, scopeItemId, projectSequence, changeSetId, createdAt];
  return evidence;
}

function componentEvidence({ id, projectId, estimateRevisionId, ...evidence }: typeof t.estimateComponents.$inferSelect) {
  void [id, projectId, estimateRevisionId];
  return evidence;
}

describe("copy between projects through the restricted application role", () => {
  const owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: TEST_FIXTURE_POOL_MAX });
  const app = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL, max: TEST_FIXTURE_POOL_MAX });
  const purge = new Pool({ connectionString: purgeRoleConnection(process.env.TEST_DATABASE_URL!) });
  const db = drizzle({ client: app, schema: t }), admin = drizzle({ client: owner, schema: t });
  const projects = new ProjectService(db), copy = new ProjectCopyService(db);
  const actorKey = newUuidV7();
  let actor: { userId: string; assurance: "LOCAL_UNVERIFIED" };
  beforeEach(async () => {
    await owner.query("truncate users, calculation_model_families, lookup_sets restart identity cascade");
    actor = { ...await projects.ensureLocalUser({ externalKey: `browser:${actorKey}`, name: "Copy tester" }), assurance: "LOCAL_UNVERIFIED" };
  });
  afterAll(async () => {
    try { await owner.query("truncate users, calculation_model_families, lookup_sets restart identity cascade"); }
    finally { await Promise.all([app.end(), owner.end(), purge.end()]); }
  });

  async function fixture(model: "direct_hours" | "legacy_psp" | "pert" = "direct_hours", leafCount = 1) {
    const source = copyFixture(`COPY-SOURCE-${newUuidV7()}`, leafCount);
    if (model === "legacy_psp") {
      const leaf = source.scope!.children![0] as TransferWorkPackage;
      leaf.completionPercent = "37.5";
      leaf.contractType = "FIXED_PRICE";
      leaf.estimate = { model: "legacy_psp", inputs: { workPackageType: "Robot task", sizeOrDirectHours: "M", commercialMode: "EFFORT_DRIVEN" },
        phaseAllocation: { mode: "PERCENT", rows: [{ phase: "engineering", value: "70" }, { phase: "fabrication", value: "30" }] } };
    } else if (model === "pert") {
      const leaf = source.scope!.children![0] as TransferWorkPackage;
      leaf.estimate = { model, calculatorVersion: PERT_VERSION,
        inputs: { confidenceLevel: "P80", lines: [{ label: "001", optimisticHours: "8", mostLikelyHours: "10", pessimisticHours: "18" }] },
        phaseAllocation: { mode: "PERCENT", rows: [{ phase: "engineering", value: "70" }, { phase: "fabrication", value: "30" }] } };
    }
    const sourceProjectId = (await copyTestImport(db, actor, source)).projectId;
    const target = (await copyTestImport(db, actor, copyTargetFixture(`COPY-TARGET-${newUuidV7()}`))).projectId;
    const sourceRows = await db.select().from(t.scopeItemRevisions).where(eq(t.scopeItemRevisions.projectId, sourceProjectId));
    const targetRows = await db.select().from(t.scopeItemRevisions).where(eq(t.scopeItemRevisions.projectId, target));
    const sourceItemId = sourceRows.find(item => item.parentScopeItemId === null)!.scopeItemId;
    const targetParentId = targetRows.find(item => item.parentScopeItemId === null)!.scopeItemId;
    const initial: CopyDestination = { sourceProjectId, sourceItemId, targetParentId, phaseChoices: {}, resourceChoices: {} };
    const options = await copyTestPreview(db, target, initial);
    const fabrication = options.phaseMappings.find(mapping => mapping.source.name === "Fabrication")!.source.id;
    const engineering = options.phaseMappings.find(mapping => mapping.source.name === "Engineering")!;
    const construction = options.targetPhases.find(row => row.name === "Construction")!.id;
    const field = options.resourceMappings.find(mapping => mapping.source.name === "Field technicians")!.source.id;
    const resolved: CopyDestination = { ...initial, phaseChoices: { [fabrication]: construction }, resourceChoices: { [field]: null } };
    return { source, target, sourceRows, targetRows, initial, options, resolved, engineering, construction, fabrication, field };
  }

  function request(body: unknown) {
    return new Request("http://localhost/api/projects/copy", { method: "POST",
      headers: { "Content-Type": "application/json", "X-ScopeSigma-Actor-Key": actorKey, "X-ScopeSigma-Actor-Name": "Copy%20tester" }, body: JSON.stringify(body) });
  }

  it("copies the previewed immutable calculation and target references in one change, surviving source purge", async () => {
    const { source, target, sourceRows, initial, options, resolved, engineering } = await fixture("legacy_psp");
    const sourceId = initial.sourceProjectId;
    const [originalEstimate] = await db.select().from(t.estimateRevisions).where(eq(t.estimateRevisions.projectId, sourceId));
    const components = await db.select().from(t.estimateComponents).where(eq(t.estimateComponents.projectId, sourceId)).orderBy(t.estimateComponents.sortOrder);
    const lookups = await db.select().from(t.estimateRevisionLookupVersions).where(eq(t.estimateRevisionLookupVersions.projectId, sourceId)).orderBy(t.estimateRevisionLookupVersions.lookupSetVersionId);
    expect(lookups.length).toBeGreaterThan(0);
    await admin.update(t.calculationModelVersions).set({ status: "RETIRED" }).where(eq(t.calculationModelVersions.id, originalEstimate!.modelVersionId));
    await admin.update(t.lookupSetVersions).set({ status: "RETIRED" }).where(eq(t.lookupSetVersions.id, lookups[0]!.lookupSetVersionId));

    const firstResponse = await handleProjectCopy(() => db, request(resolved), target, "preview", localAccess);
    expect(firstResponse.status).toBe(200);
    const preview: CopyPreview = await firstResponse.json();
    expect(preview).toMatchObject({ canCommit: true, itemCount: 2, estimateCount: 1,
      additions: ["Tag · Feature: Safety", "Dimension · Machine", "Dimension value · Machine: Cell", "Department/Expertise · Engineering"] });
    expect(options.canCommit).toBe(false);
    const change = await projects.createChangeSet({ projectId: sourceId, requestId: newUuidV7(), actor,
      reasonCode: "OTHER", internalReason: "Edit source after preview", sourceType: "MANUAL" });
    const leaf = sourceRows.find(row => row.nodeType === "WORK_PACKAGE")!;
    expect(leaf.completionPercent).toBe("37.50");
    await projects.reviseScopeItem({ projectId: sourceId, requestId: newUuidV7(), actor, changeSetId: change.entityId,
      scopeItemId: leaf.scopeItemId, baseRevisionId: leaf.id, patch: { title: "Source changed after preview" } });
    const [tag] = await db.select().from(t.tags).where(eq(t.tags.projectId, sourceId));
    await new VocabularyService(db).execute({ projectId: sourceId, requestId: newUuidV7(), actor, changeSetId: change.entityId,
      action: "vocabulary.rename", kind: "TAG", id: tag!.id, baseRevisionId: tag!.currentRevisionId, name: "Renamed after preview" });

    const command = copyTestCommit(resolved, preview);
    await expect(copy.commit(target, { ...command, acknowledgedWarningIds: [] }, actor)).rejects.toMatchObject({ code: "COPY_WARNINGS_CHANGED" });
    vi.mocked(assertCopyAccess).mockClear();
    await handleProjectCopy(() => db, request({ ...resolved, sourceSequence: preview.sourceSequence }), target, "preview", localAccess);
    const commitResponse = await handleProjectCopy(() => db, request(command), target, "commit", localAccess);
    expect(commitResponse.status).toBe(200);
    const result: CopyResult = await commitResponse.json();
    expect(vi.mocked(assertCopyAccess).mock.calls.map(([, access, id]) => [access, id])).toEqual([
      [localAccess, sourceId], [localAccess, sourceId],
    ]);
    expect(result).toMatchObject({ projectId: target, committedSequence: preview.targetSequence + 1, itemCount: 2, replayed: false });
    vi.mocked(assertCopyAccess).mockClear();
    expect(await copy.commit(target, command, actor)).toEqual({ ...result, replayed: true });
    expect(assertCopyAccess).toHaveBeenCalledExactlyOnceWith(expect.anything(), localAccess, sourceId, undefined);
    vi.mocked(assertCopyAccess).mockRejectedValueOnce(new ApplicationError({
      code: "COPY_FORBIDDEN", message: "Copy access denied.", httpStatus: 403,
    }));
    expect((await handleProjectCopy(() => db, request(command), target, "commit", localAccess)).status).toBe(403);
    await expect(copy.commit(target, { ...command, targetParentId: null }, actor)).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    const changeSets = await db.select().from(t.changeSets).where(and(eq(t.changeSets.projectId, target), eq(t.changeSets.createdSequence, result.committedSequence)));
    expect(changeSets).toHaveLength(1);
    expect(changeSets[0]).toMatchObject({ id: result.changeSetId, code: "COPY", closedAt: expect.any(Date) });
    const audit = await db.select().from(t.auditEvents).where(and(eq(t.auditEvents.projectId, target), eq(t.auditEvents.projectSequence, result.committedSequence)));
    expect(audit.map(event => event.eventType).sort()).toEqual(["DEPARTMENT_CREATED", "SCOPE_COPIED"]);
    // D-208: the unmatched source department is added to the target and linked on the copied work package.
    const [engineeringDepartment] = await db.select().from(t.departments).where(and(eq(t.departments.projectId, target), eq(t.departments.name, "Engineering")));
    expect(engineeringDepartment).toBeDefined();

    const scope = await db.select().from(t.scopeItemRevisions).where(and(eq(t.scopeItemRevisions.projectId, target), eq(t.scopeItemRevisions.projectSequence, result.committedSequence)));
    const root = scope.find(row => row.scopeItemId === result.scopeItemId)!;
    const item = scope.find(row => row.nodeType === "WORK_PACKAGE")!;
    expect(scope).toHaveLength(2);
    expect(root).toMatchObject({ revisionNumber: 1, parentScopeItemId: initial.targetParentId, sortOrder: 1 });
    expect(item).toMatchObject({ revisionNumber: 1, parentScopeItemId: root.scopeItemId, title: leaf.title,
      description: leaf.description, discipline: leaf.discipline, contractType: "FIXED_PRICE", actualEffortHours: null, completionPercent: null, statusCode: null, outlineCode: null });
    expect(scope.flatMap(row => [row.id, row.scopeItemId]).every(isUuidV7)).toBe(true);
    const [estimate] = await db.select().from(t.estimateRevisions).where(eq(t.estimateRevisions.projectId, target));
    expect(estimateEvidence(estimate!)).toEqual(estimateEvidence(originalEstimate!));
    expect(estimate).toMatchObject({ scopeItemId: item.scopeItemId, revisionNumber: 1, changeSetId: result.changeSetId });
    expect([estimate!.id, estimate!.estimateId].every(isUuidV7)).toBe(true);
    const copiedComponents = await db.select().from(t.estimateComponents).where(eq(t.estimateComponents.projectId, target)).orderBy(t.estimateComponents.sortOrder);
    expect(copiedComponents.map(componentEvidence)).toEqual(components.map(componentEvidence));
    expect(copiedComponents.every(row => isUuidV7(row.id) && row.estimateRevisionId === estimate!.id && !components.some(source => source.id === row.id))).toBe(true);
    const copiedLookups = await db.select().from(t.estimateRevisionLookupVersions).where(eq(t.estimateRevisionLookupVersions.projectId, target)).orderBy(t.estimateRevisionLookupVersions.lookupSetVersionId);
    expect(copiedLookups).toEqual(lookups.map(row => ({ ...row, projectId: target, estimateRevisionId: estimate!.id })));
    const targetPhaseRows = await db.select().from(t.phases).where(eq(t.phases.projectId, target));
    const allocations = await db.select().from(t.phaseAllocations).where(eq(t.phaseAllocations.projectId, target));
    expect(allocations).toHaveLength(2);
    expect(allocations.every(a => a.estimateRevisionId === estimate!.id && targetPhaseRows.some(p => p.id === a.phaseId && p.currentRevisionId === a.phaseRevisionId))).toBe(true);
    const [resource] = await db.select().from(t.scopeItemRevisionResourceAssignments).where(eq(t.scopeItemRevisionResourceAssignments.projectId, target));
    const [resourceType] = await db.select().from(t.resourceTypes).where(eq(t.resourceTypes.projectId, target));
    expect(resource).toMatchObject({ scopeItemRevisionId: item.id, resourceTypeId: resourceType!.id, assignmentUnits: "0.2225",
      phaseId: "targetId" in engineering ? engineering.targetId : "missing target" });
    expect(targetPhaseRows.find(phase => phase.id === resource!.phaseId)!.currentRevisionId).toBe(resource!.phaseRevisionId);
    const [tagLink] = await db.select().from(t.scopeItemRevisionTags).innerJoin(t.tags, eq(t.scopeItemRevisionTags.tagId, t.tags.id))
      .where(eq(t.scopeItemRevisionTags.projectId, target));
    expect(tagLink?.tags).toMatchObject({ name: "Safety", projectId: target });
    const [valueLink] = await db.select().from(t.scopeItemRevisionDimensionValues).innerJoin(t.projectDimensionValues, eq(t.scopeItemRevisionDimensionValues.valueId, t.projectDimensionValues.id))
      .where(eq(t.scopeItemRevisionDimensionValues.projectId, target));
    expect(valueLink?.project_dimension_values).toMatchObject({ label: "Cell", projectId: target });
    expect((await new BaselineService(db).preflight(target)).issues).toEqual([]);
    const provenance = await db.select().from(t.scopeItemCopyProvenance).where(eq(t.scopeItemCopyProvenance.projectId, target));
    expect(provenance).toHaveLength(2);
    expect(provenance.find(row => row.scopeItemId === item.scopeItemId)).toMatchObject({
      changeSetId: result.changeSetId, sourceProjectId: sourceId, sourceProjectCode: source.project.code, sourceProjectName: source.project.name,
      sourceScopeItemId: leaf.scopeItemId, sourceRevisionId: leaf.id, sourceSequence: preview.sourceSequence,
    });

    await setProjectHidden(db, { projectId: sourceId, requestId: newUuidV7(), actor, hidden: true, expectedHidden: false });
    await expect(copyTestPreview(db, target, resolved)).rejects.toMatchObject({ httpStatus: 404 });
    const purgeProject = async (id: string) => {
      const row = (await readAdminDirectory(app)).projects.find(project => project.id === id)!;
      return callDatabasePurge(purge, [newUuidV7(), row.id, row.code, row.changeSequence, row.rowCounts,
        `scopesigma-2026-11-24T12-00-00-000Z-${newUuidV7()}.dump`, 100, "a".repeat(64), actor.userId, "SYNTHETIC"]);
    };
    await purgeProject(sourceId);
    expect(await db.select().from(t.scopeItemCopyProvenance).where(eq(t.scopeItemCopyProvenance.projectId, target))).toEqual(provenance);
    expect(await copy.commit(target, command, actor)).toEqual({ ...result, replayed: true });
    await setProjectHidden(db, { projectId: target, requestId: newUuidV7(), actor, hidden: true, expectedHidden: false });
    await expect(purgeProject(target)).resolves.toMatchObject({ scope_item_copy_provenance: 2 });
  });

  it.each(["PUBLISHED", "RETIRED"] as const)("copies stored PERT evidence with a %s model version", async status => {
    const { target, resolved, engineering, construction } = await fixture("pert");
    const [original] = await db.select().from(t.estimateRevisions).where(eq(t.estimateRevisions.projectId, resolved.sourceProjectId));
    expect(original).toMatchObject({ expectedEffortHours: "11.000000", contingencyHours: "1.402667", quotedEffortHours: "12.402667" });
    const [model] = await db.select({ key: t.calculationModelFamilies.key, version: t.calculationModelVersions.version, status: t.calculationModelVersions.status })
      .from(t.calculationModelVersions).innerJoin(t.calculationModelFamilies, eq(t.calculationModelVersions.familyId, t.calculationModelFamilies.id))
      .where(eq(t.calculationModelVersions.id, original!.modelVersionId));
    expect(model).toEqual({ key: "pert", version: PERT_VERSION, status: "PUBLISHED" });
    if (status === "RETIRED") {
      await admin.update(t.calculationModelVersions).set({ status }).where(eq(t.calculationModelVersions.id, original!.modelVersionId));
    }

    const preview = await copyTestPreview(db, target, resolved);
    expect(preview).toMatchObject({ canCommit: true, estimateCount: 1 });
    await copy.commit(target, copyTestCommit(resolved, preview), actor);
    const [copied] = await db.select().from(t.estimateRevisions).where(eq(t.estimateRevisions.projectId, target));
    expect(estimateEvidence(copied!)).toEqual(estimateEvidence(original!));

    const components = (estimateRevisionId: string) => db.select().from(t.estimateComponents)
      .where(eq(t.estimateComponents.estimateRevisionId, estimateRevisionId)).orderBy(t.estimateComponents.sortOrder);
    const originalComponents = await components(original!.id);
    expect(originalComponents.map(row => row.componentKey)).toEqual(["pert/expected", "pert/contingency"]);
    expect((await components(copied!.id)).map(componentEvidence)).toEqual(originalComponents.map(componentEvidence));
    const allocations = await db.select().from(t.phaseAllocations).where(eq(t.phaseAllocations.estimateRevisionId, copied!.id));
    expect(engineering.outcome).toBe("matched");
    expect(allocations).toEqual(expect.arrayContaining([
      expect.objectContaining({ projectId: target, allocationTargetKey: "pert/expected", phaseId: "targetId" in engineering ? engineering.targetId : null, resolvedHours: "7.700000" }),
      expect.objectContaining({ projectId: target, allocationTargetKey: "pert/expected", phaseId: construction, resolvedHours: "3.300000" }),
    ]));
    expect(allocations).toHaveLength(2);
    expect((await new BaselineService(db).preflight(target)).issues).toEqual([]);
  });

  it.each(["model", "trace"] as const)("rejects a retired lookup on a first copied revision with different %s evidence", async difference => {
    const { target, resolved, options, sourceRows, source } = await fixture("legacy_psp");
    const sourceProjectId = resolved.sourceProjectId;
    const leaf = sourceRows.find(row => row.nodeType === "WORK_PACKAGE")!;
    const [original] = await db.select().from(t.estimateRevisions).where(eq(t.estimateRevisions.projectId, sourceProjectId));
    const [lookup] = await db.select().from(t.estimateRevisionLookupVersions)
      .where(eq(t.estimateRevisionLookupVersions.estimateRevisionId, original!.id));
    const [published] = await db.select({ id: t.calculationModelVersions.id }).from(t.calculationModelVersions)
      .innerJoin(t.calculationModelFamilies, eq(t.calculationModelFamilies.id, t.calculationModelVersions.familyId))
      .where(and(eq(t.calculationModelFamilies.key, "direct_hours"), eq(t.calculationModelVersions.status, "PUBLISHED")));
    expect(published!.id).not.toBe(original!.modelVersionId);
    await admin.update(t.lookupSetVersions).set({ status: "RETIRED" })
      .where(eq(t.lookupSetVersions.id, lookup!.lookupSetVersionId));

    const attempt = projects.runProjectMutation({ projectId: target, requestId: newUuidV7(), actor }, "COPY_SCOPE", async (tx, sequence) => {
      const changeSetId = newUuidV7(), scopeItemId = newUuidV7(), scopeRevisionId = newUuidV7();
      const estimateId = newUuidV7(), estimateRevisionId = newUuidV7(), timestamp = new Date();
      const stamp = { projectId: target, projectSequence: sequence, changeSetId, createdBy: actor.userId, actorAssurance: actor.assurance };
      await tx.insert(t.changeSets).values({ id: changeSetId, projectId: target, code: "COPY", createdSequence: sequence,
        reasonCode: "STRUCTURAL_REORGANISATION", internalReason: "Synthetic copy", sourceType: "MANUAL",
        createdAt: timestamp, closedAt: timestamp, createdBy: actor.userId, actorAssurance: actor.assurance });
      await tx.insert(t.scopeItems).values({ id: scopeItemId, projectId: target, currentRevisionId: scopeRevisionId });
      await tx.insert(t.scopeItemRevisions).values({ ...stamp, id: scopeRevisionId, scopeItemId, revisionNumber: 1, lifecycleState: "ACTIVE",
        nodeType: "WORK_PACKAGE", title: leaf.title, parentScopeItemId: resolved.targetParentId, sortOrder: 1 });
      await tx.insert(t.scopeItemCopyProvenance).values({ projectId: target, scopeItemId, changeSetId, sourceProjectId,
        sourceScopeItemId: leaf.scopeItemId, sourceRevisionId: leaf.id, sourceSequence: options.sourceSequence,
        sourceProjectCode: source.project.code, sourceProjectName: source.project.name });
      await tx.insert(t.estimates).values({ id: estimateId, projectId: target, scopeItemId, currentRevisionId: estimateRevisionId });
      await tx.insert(t.estimateRevisions).values({ ...original!, ...stamp, id: estimateRevisionId, estimateId, scopeItemId,
        modelVersionId: difference === "model" ? published!.id : original!.modelVersionId,
        calculationTraceJson: difference === "trace" ? {} : original!.calculationTraceJson });
      await tx.insert(t.estimateRevisionLookupVersions).values({ ...lookup!, projectId: target, estimateRevisionId });
      return { entityType: "CHANGE_SET", entityId: changeSetId };
    });
    await expect(attempt).rejects.toMatchObject({
      cause: { code: "23514", message: "new estimate lookup references require a published lookup version" },
    });
  });

  it("blocks preview when independently configured dimension values share a key and differ in label", async () => {
    const source = copyFixture(`COPY-VOCAB-SOURCE-${newUuidV7()}`);
    source.dimensions![0]!.values = [{ key: "01", label: "Lathe" }];
    const leaf = source.scope!.children![0] as TransferWorkPackage;
    leaf.dimensionValues = [{ dimension: "machine", value: "01" }];
    delete leaf.estimate;
    delete leaf.resources;
    const target = copyTargetFixture(`COPY-VOCAB-TARGET-${newUuidV7()}`);
    target.dimensions = [{ key: "machine", name: "Machine", isMultiValue: false, values: [{ key: "01", label: "Press" }] }];
    const sourceProjectId = (await copyTestImport(db, actor, source)).projectId;
    const targetProjectId = (await copyTestImport(db, actor, target)).projectId;
    const [sourceItem] = await db.select().from(t.scopeItemRevisions)
      .where(and(eq(t.scopeItemRevisions.projectId, sourceProjectId), eq(t.scopeItemRevisions.nodeType, "WORK_PACKAGE")));
    const [targetParent] = await db.select().from(t.scopeItemRevisions)
      .where(and(eq(t.scopeItemRevisions.projectId, targetProjectId), eq(t.scopeItemRevisions.title, target.scope!.title)));

    const payload = { sourceProjectId, sourceItemId: sourceItem!.scopeItemId, targetParentId: targetParent!.scopeItemId,
      phaseChoices: {}, resourceChoices: {} };
    const response = await handleProjectCopy(() => db, request(payload), targetProjectId, "preview", localAccess);
    expect(response.status).toBe(200);
    const preview: CopyPreview = await response.json();
    expect(preview.canCommit).toBe(false);
    expect(preview.errors).toEqual([expect.objectContaining({ rule: "E_COPY_DIMENSION_VALUE", message: expect.stringMatching(/Lathe.*Press/) })]);
  });

  it("rejects a copy when a concurrent target mutation commits first", async () => {
    const { target, resolved } = await fixture();
    const command = copyTestCommit(resolved, await copyTestPreview(db, target, resolved));
    let onLocked!: () => void, onRelease!: () => void;
    const locked = new Promise<void>(resolve => { onLocked = resolve; });
    const release = new Promise<void>(resolve => { onRelease = resolve; });
    const changing = projects.runProjectMutation({ projectId: target, requestId: newUuidV7(), actor }, "TEST_TARGET_EDIT", async (tx, sequence) => {
      const id = newUuidV7();
      await tx.insert(t.changeSets).values({ id, projectId: target, createdSequence: sequence, reasonCode: "OTHER",
        internalReason: "Concurrent target mutation", sourceType: "MANUAL", createdBy: actor.userId, actorAssurance: actor.assurance });
      onLocked();
      await release;
      return { entityType: "CHANGE_SET", entityId: id };
    });
    await locked;
    vi.mocked(assertCopyAccess).mockClear();
    const attempted = copy.commit(target, command, actor);
    void attempted.catch(() => undefined);
    try {
      await vi.waitFor(async () => {
        const waiting = await owner.query("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and lower(query) like '%for update'");
        expect(waiting.rowCount).toBeGreaterThan(0);
      }, { interval: 10, timeout: 900 });
      expect(assertCopyAccess).not.toHaveBeenCalled();
    } finally { onRelease(); }
    await changing;
    await expect(attempted).rejects.toMatchObject({ code: "COPY_PREVIEW_STALE", httpStatus: 409, message: "The source or target changed. Preview again." });
    expect(assertCopyAccess).toHaveBeenCalledTimes(1);
    expect(await db.select().from(t.scopeItemCopyProvenance).where(eq(t.scopeItemCopyProvenance.projectId, target))).toEqual([]);
    expect(await db.select().from(t.projectMutationRequests).where(eq(t.projectMutationRequests.requestId, command.requestId))).toEqual([]);
  });

  it("allows a group at an empty project root and refuses a second root in preview", async () => {
    const source = await copyTestImport(db, actor, copyFixture(`COPY-ROOT-SOURCE-${newUuidV7()}`, 0));
    const target = await projects.createProject({ requestId: newUuidV7(), actor, code: `COPY-ROOT-TARGET-${newUuidV7()}`, name: "Empty copy target" });
    await retireSyntheticRoot(projects, { projectId: target.projectId, actor, requestId: newUuidV7(), changeSetId: target.bootstrapChangeSetId });
    const [root] = await db.select().from(t.scopeItemRevisions).where(eq(t.scopeItemRevisions.projectId, source.projectId));
    const input = { sourceProjectId: source.projectId, sourceItemId: root!.scopeItemId, targetParentId: null, phaseChoices: {}, resourceChoices: {} };
    const preview = await copyTestPreview(db, target.projectId, input);
    expect(preview).toMatchObject({ canCommit: true, itemCount: 1 });
    await copy.commit(target.projectId, copyTestCommit(input, preview), actor);
    await expect(copyTestPreview(db, target.projectId, input)).rejects.toMatchObject({ httpStatus: 422, message: "This project already has a scope root. Choose a target group." });
  });

  it("skips retired work packages and estimates at the selected source sequence", async () => {
    const { target, resolved, sourceRows } = await fixture("direct_hours", 2);
    const projectId = resolved.sourceProjectId;
    const change = await projects.createChangeSet({ projectId, requestId: newUuidV7(), actor,
      reasonCode: "OTHER", internalReason: "Retire fixture elements", sourceType: "MANUAL" });
    const item = sourceRows.find(row => row.title === "Work package 1")!;
    const [retiredWithItem] = await db.select().from(t.estimateRevisions).where(eq(t.estimateRevisions.scopeItemId, item.scopeItemId));
    await projects.retireScopeSubtree({ projectId, requestId: newUuidV7(), actor, changeSetId: change.entityId,
      rootScopeItemId: item.scopeItemId, baseRevisionIds: { [item.scopeItemId]: item.id },
      baseEstimateRevisionIds: { [retiredWithItem!.estimateId]: retiredWithItem!.id }, retiredReason: "SCOPE_REMOVED" });
    const [otherEstimate] = await db.select().from(t.estimateRevisions)
      .where(eq(t.estimateRevisions.scopeItemId, sourceRows.find(row => row.title === "Work package 2")!.scopeItemId));
    await new PlanningService(db).retireEstimate({ projectId, requestId: newUuidV7(), actor, changeSetId: change.entityId,
      estimateId: otherEstimate!.estimateId, baseRevisionId: otherEstimate!.id, retiredReason: "REPLACED" });

    const preview = await copyTestPreview(db, target, resolved);
    expect(preview).toMatchObject({ itemCount: 2, estimateCount: 0, canCommit: true });
    const result = await copy.commit(target, copyTestCommit(resolved, preview), actor);
    const copied = await db.select({ title: t.scopeItemRevisions.title }).from(t.scopeItemRevisions)
      .where(and(eq(t.scopeItemRevisions.projectId, target), eq(t.scopeItemRevisions.projectSequence, result.committedSequence)));
    expect(copied.map(row => row.title).sort()).toEqual(["Source scope", "Work package 2"]);
    expect(await db.select().from(t.estimateRevisions).where(eq(t.estimateRevisions.projectId, target))).toEqual([]);
  });

  it("warns about allocation hours and blocks baselines after dropping a required allocation", async () => {
    const { target, resolved, fabrication } = await fixture();
    const input = { ...resolved, phaseChoices: { [fabrication]: null } };
    const preview = await copyTestPreview(db, target, input);
    expect(preview.warnings.map(row => row.rule)).toContain("W_COPY_BASELINE");
    const result = await copy.commit(target, copyTestCommit(input, preview), actor);
    expect(result.itemCount).toBe(2);
    expect((await new BaselineService(db).preflight(target)).issues.map(issue => issue.code)).toContain("REQUIRED_ALLOCATION_INCOMPLETE");
  });
  it("never adds a department next to a retired or case-variant entry of the same name (D-208, ADR-109 §1)", async () => {
    const { target, resolved } = await fixture();
    const editing = new EditingService(db);
    const changeSetId = (await projects.createChangeSet({ projectId: target, requestId: newUuidV7(), actor,
      reasonCode: "OTHER", internalReason: "Retire a department", sourceType: "MANUAL" })).entityId;
    await editing.execute(target, { requestId: newUuidV7(), changeSetId, action: "projectSetup.add",
      values: { tags: [], dimensions: [], dimensionValues: [], resourceTypes: [], departments: [{ name: "ENGINEERING" }, { name: "Commissioning" }] } }, actor);
    const [retired] = await db.select().from(t.departments).where(and(eq(t.departments.projectId, target), eq(t.departments.name, "ENGINEERING")));
    await editing.execute(target, { requestId: newUuidV7(), changeSetId, action: "vocabulary.retire", kind: "DEPARTMENT", id: retired!.id, baseRevisionId: retired!.currentRevisionId }, actor);

    const blocked = await copyTestPreview(db, target, resolved);
    const mapping = blocked.departmentMappings.find(row => row.source.name === "Engineering")!;
    expect(mapping.outcome).toBe("unmatched");
    expect(blocked.canCommit).toBe(false);
    expect(blocked.additions).not.toContain("Department/Expertise · Engineering");
    expect(blocked.targetDepartments.map(row => row.name)).toEqual(["Commissioning"]);

    const chosen: CopyDestination = { ...resolved, departmentChoices: { [mapping.source.id]: blocked.targetDepartments[0]!.id } };
    const preview = await copyTestPreview(db, target, chosen);
    expect(preview.canCommit).toBe(true);
    await copy.commit(target, copyTestCommit(chosen, preview), actor);
    const rows = await db.select({ name: t.departments.name, lifecycleState: t.departments.lifecycleState }).from(t.departments).where(eq(t.departments.projectId, target));
    expect(rows.map(row => [row.name, row.lifecycleState]).sort()).toEqual([["Commissioning", "ACTIVE"], ["ENGINEERING", "RETIRED"]]);
    const leaf = (await db.select().from(t.scopeItemRevisions).where(and(eq(t.scopeItemRevisions.projectId, target), eq(t.scopeItemRevisions.nodeType, "WORK_PACKAGE"))))[0]!;
    expect(leaf.departmentId).toBe(blocked.targetDepartments[0]!.id);
  });
});
