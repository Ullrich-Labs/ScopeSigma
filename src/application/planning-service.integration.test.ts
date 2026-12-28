import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { TEST_FIXTURE_POOL_MAX } from "@/db/pool-limits";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { BaselineService } from "@/application/baseline-service";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { estimateValuesFromCalculation } from "@/application/managed-calculation";
import { calculateDirectHours } from "@/domain/calculators";
import { PlanningService } from "@/application/planning-service";
import { PlanningQueries } from "@/application/planning-queries";
import { ProjectService } from "@/application/project-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import {
  calculationModelVersions,
  estimateRevisions,
  estimates,
  lookupEntries,
  lookupSetVersions,
  phaseRevisions,
  phases,
  projects,
  scopeItemRevisionResourceAssignments,
  scopeItemRevisions,
  scopeItems,
} from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { describeWithDatabase } from "../../tests/helpers/database-test";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const databaseDescribe = describeWithDatabase();

databaseDescribe("M2B planning, resource, and baseline integrity", () => {
  let pool: Pool;
  let database: ScopeSigmaDatabase;

  beforeAll(() => {
    pool = new Pool({
      connectionString: testDatabaseUrl,
      application_name: "scopesigma-m2b-integration-tests",
      max: TEST_FIXTURE_POOL_MAX,
    });
    database = drizzle({ client: pool, schema });
  });

  beforeEach(async () => {
    await pool.query(`truncate table
      baseline_phase_revisions,
      baseline_estimate_revisions,
      baseline_scope_item_revisions,
      baselines,
      scope_item_revision_resource_assignments,
      resource_types,
      phase_allocations,
      phase_revisions,
      phases,
      estimate_components,
      estimate_revision_lookup_versions,
      estimate_revisions,
      estimates,
      lookup_entries,
      lookup_set_versions,
      lookup_sets,
      calculation_model_versions,
      calculation_model_families,
      audit_events,
      project_mutation_requests,
      scope_item_revision_dimension_values,
      scope_item_revision_tags,
      scope_item_revisions,
      scope_items,
      project_dimension_values,
      project_dimensions,
      tags,
      change_sets,
      projects,
      users
    restart identity cascade`);
  });

  afterAll(async () => {
    await pool.end();
  });

  async function projectContext(prefix: string, workPackageCount = 1) {
    const projectService = new ProjectService(database);
    const planningService = new PlanningService(database);
    const { userId } = await projectService.ensureLocalUser({
      externalKey: `${prefix.toLowerCase()}-${newUuidV7()}`,
      name: `${prefix} actor`,
    });
    const actor = { userId, assurance: "LOCAL_UNVERIFIED" as const };
    const project = await projectService.createProject({
      requestId: newUuidV7(),
      code: `${prefix}-${newUuidV7().slice(0, 8)}`,
      name: `${prefix} project`,
      actor,
    });
    const changeSet = await projectService.createChangeSet({
      projectId: project.projectId,
      requestId: newUuidV7(),
      actor,
      code: "M2B-TEST",
      reasonCode: "OTHER",
      internalReason: "M2B integration acceptance",
      sourceType: "SYSTEM",
    });
    const root = await reviseSyntheticRoot(projectService, {
      projectId: project.projectId,
      requestId: newUuidV7(),
      changeSetId: changeSet.entityId,
      actor,
      patch: { title: "Project root" },
    });
    const group = await projectService.createGroup({
      projectId: project.projectId,
      requestId: newUuidV7(),
      changeSetId: changeSet.entityId,
      actor,
      parentScopeItemId: root.entityId,
      sortOrder: 0,
      title: "Scope group",
      tagIds: [],
      dimensionValueIds: [],
    });
    const workPackages = [];
    for (let index = 0; index < workPackageCount; index += 1) {
      workPackages.push(
        await projectService.createWorkPackage({
          projectId: project.projectId,
          requestId: newUuidV7(),
          changeSetId: changeSet.entityId,
          actor,
          parentScopeItemId: group.entityId,
          sortOrder: index,
          title: `Work package ${index + 1}`,
          tagIds: [],
          dimensionValueIds: [],
        }),
      );
    }
    return {
      projectService,
      planningService,
      actor,
      projectId: project.projectId,
      changeSetId: changeSet.entityId,
      rootId: root.entityId,
      groupId: group.entityId,
      workPackageIds: workPackages.map((workPackage) => workPackage.entityId),
    };
  }

  async function currentScopeRevision(projectId: string, scopeItemId: string) {
    const [row] = await database
      .select({
        revisionId: scopeItemRevisions.id,
        title: scopeItemRevisions.title,
      })
      .from(scopeItems)
      .innerJoin(
        scopeItemRevisions,
        and(
          eq(scopeItemRevisions.projectId, scopeItems.projectId),
          eq(scopeItemRevisions.id, scopeItems.currentRevisionId),
        ),
      )
      .where(and(eq(scopeItems.projectId, projectId), eq(scopeItems.id, scopeItemId)));
    if (!row) throw new Error("Current scope revision was not found.");
    return row;
  }

  async function currentPhaseRevision(projectId: string, phaseId: string) {
    const [row] = await database
      .select({ revisionId: phaseRevisions.id, name: phaseRevisions.name })
      .from(phases)
      .innerJoin(
        phaseRevisions,
        and(
          eq(phaseRevisions.projectId, phases.projectId),
          eq(phaseRevisions.id, phases.currentRevisionId),
        ),
      )
      .where(and(eq(phases.projectId, projectId), eq(phases.id, phaseId)));
    if (!row) throw new Error("Current phase revision was not found.");
    return row;
  }

  async function currentEstimateRevision(projectId: string, estimateId: string) {
    const [row] = await database
      .select({ revisionId: estimateRevisions.id, inputsJson: estimateRevisions.inputsJson, quotedEffortHours: estimateRevisions.quotedEffortHours })
      .from(estimates)
      .innerJoin(
        estimateRevisions,
        and(
          eq(estimateRevisions.projectId, estimates.projectId),
          eq(estimateRevisions.id, estimates.currentRevisionId),
        ),
      )
      .where(and(eq(estimates.projectId, projectId), eq(estimates.id, estimateId)));
    if (!row) throw new Error("Current estimate revision was not found.");
    return row;
  }

  async function publishedDefinitions(actor: { userId: string; assurance: "LOCAL_UNVERIFIED" }) {
    const managed = await createApprovedLegacyDefinitions(database, actor);
    return { modelVersionId: managed.modelVersionIds.directHours, lookupSetVersionId: managed.lookupVersionIds.baseHours };
  }

  function estimateCommand(input: {
    context: Awaited<ReturnType<typeof projectContext>>;
    scopeItemId: string; modelVersionId: string; lookupSetVersionId: string;
    phaseId: string; phaseRevisionId: string; expectedHours?: string;
  }) {
    const expected = input.expectedHours ?? "10";
    const calculated = calculateDirectHours({
      directEffortHours: expected, commercialMode: "FIXED", commercialBufferRate: "0.1",
      sourceFormula: null, sourceKind: "DIRECT",
    });
    return {
      projectId: input.context.projectId, requestId: newUuidV7(), changeSetId: input.context.changeSetId,
      actor: input.context.actor, scopeItemId: input.scopeItemId, modelVersionId: input.modelVersionId,
      ...estimateValuesFromCalculation(calculated),
      lookupSetVersionIds: [],
      allocations: [{
        allocationTargetKey: "direct_hours/direct_effort", phaseId: input.phaseId, phaseRevisionId: input.phaseRevisionId,
        basisType: "HOURS" as const, basisValue: expected, resolvedHours: expected, sortOrder: 0,
      }],
    };
  }

  async function createPhase(
    context: Awaited<ReturnType<typeof projectContext>>,
    name = "Engineering",
  ) {
    const result = await context.planningService.createPhase({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      parentPhaseId: null,
      externalSource: null,
      externalId: null,
      phaseCode: "P1",
      name,
      sortOrder: 0,
      startDate: null,
      finishDate: null,
      workingDurationMinutes: "9600",
      calendarName: null,
      notes: null,
    });
    return {
      phaseId: result.entityId,
      phaseRevisionId: (await currentPhaseRevision(context.projectId, result.entityId)).revisionId,
    };
  }

  it("retires a subtree and its estimates atomically while preserving pinned evidence and baselines", async () => {
    const context = await projectContext("M6-RETIRE", 2);
    const definitions = await publishedDefinitions(context.actor);
    const phase = await createPhase(context);
    const createdEstimates = [];
    for (const scopeItemId of context.workPackageIds) {
      createdEstimates.push(await context.planningService.createEstimate(estimateCommand({ context, scopeItemId, ...definitions, ...phase })));
    }
    const resource = await context.planningService.createResourceType({ projectId: context.projectId,
      requestId: newUuidV7(), changeSetId: context.changeSetId, actor: context.actor,
      key: "PLC", name: "PLC", sortOrder: 0 });
    const first = await currentScopeRevision(context.projectId, context.workPackageIds[0]!);
    await context.projectService.reviseScopeItem({ projectId: context.projectId, requestId: newUuidV7(),
      changeSetId: context.changeSetId, actor: context.actor, scopeItemId: context.workPackageIds[0]!,
      baseRevisionId: first.revisionId, patch: { resourceAssignments: [{ resourceTypeId: resource.entityId,
        ...phase, assignmentUnits: "0.2", sortOrder: 0 }] } });
    const baselineService = new BaselineService(database);
    const baseline = await baselineService.createBaseline({ projectId: context.projectId, actor: context.actor, name: "Before retirement" });
    const oldEstimates = await database.select().from(schema.estimateRevisions).where(eq(schema.estimateRevisions.projectId, context.projectId));
    const oldComponents = await database.select().from(schema.estimateComponents).where(eq(schema.estimateComponents.projectId, context.projectId));
    const oldAllocations = await database.select().from(schema.phaseAllocations).where(eq(schema.phaseAllocations.projectId, context.projectId));
    const targetIds = [context.groupId, ...context.workPackageIds];
    const baseRevisionIds = Object.fromEntries(await Promise.all(targetIds.map(async id => [id, (await currentScopeRevision(context.projectId, id)).revisionId])));
    const baseEstimateRevisionIds = Object.fromEntries(await Promise.all(createdEstimates.map(async result => [result.entityId, (await currentEstimateRevision(context.projectId, result.entityId)).revisionId])));
    const command = { projectId: context.projectId, requestId: newUuidV7(), changeSetId: context.changeSetId,
      actor: context.actor, rootScopeItemId: context.groupId, baseRevisionIds, baseEstimateRevisionIds,
      retiredReason: "SCOPE_REMOVED" as const };
    const result = await context.projectService.retireScopeSubtree(command);
    expect(await context.projectService.retireScopeSubtree(command)).toEqual({ ...result, replayed: true });
    const current = await database.select().from(schema.estimates).where(eq(schema.estimates.projectId, context.projectId));
    expect(current.every(row => row.lifecycleState === "RETIRED")).toBe(true);
    for (const prior of oldEstimates) {
      const stable = current.find(row => row.id === prior.estimateId)!;
      const [retired] = await database.select().from(schema.estimateRevisions).where(eq(schema.estimateRevisions.id, stable.currentRevisionId));
      expect(retired).toMatchObject({ ...prior, id: stable.currentRevisionId,
        revisionNumber: prior.revisionNumber + 1, projectSequence: result.committedSequence,
        lifecycleState: "RETIRED", retiredReason: "SCOPE_REMOVED", createdAt: expect.any(Date) });
      const components = await database.select().from(schema.estimateComponents).where(eq(schema.estimateComponents.estimateRevisionId, retired!.id));
      expect(components.sort((a, b) => a.sortOrder - b.sortOrder)).toEqual(oldComponents.filter(row => row.estimateRevisionId === prior.id).sort((a, b) => a.sortOrder - b.sortOrder).map(row => ({ ...row, id: expect.any(String), estimateRevisionId: retired!.id })));
      const allocations = await database.select().from(schema.phaseAllocations).where(eq(schema.phaseAllocations.estimateRevisionId, retired!.id));
      expect(allocations).toEqual(oldAllocations.filter(row => row.estimateRevisionId === prior.id).map(row => ({ ...row, id: expect.any(String), estimateRevisionId: retired!.id })));
      expect((await database.select().from(schema.estimateRevisions).where(eq(schema.estimateRevisions.id, prior.id)))[0]).toEqual(prior);
    }
    const retiredScopes = await database.select().from(schema.scopeItemRevisions).where(and(eq(schema.scopeItemRevisions.projectId, context.projectId), eq(schema.scopeItemRevisions.projectSequence, result.committedSequence)));
    expect(retiredScopes).toHaveLength(3);
    expect(retiredScopes.every(row => row.lifecycleState === "RETIRED")).toBe(true);
    const firstRetired = retiredScopes.find(row => row.scopeItemId === context.workPackageIds[0])!;
    expect(await database.select().from(schema.scopeItemRevisionResourceAssignments).where(eq(schema.scopeItemRevisionResourceAssignments.scopeItemRevisionId, firstRetired.id)))
      .toEqual([expect.objectContaining({ resourceTypeId: resource.entityId, phaseRevisionId: phase.phaseRevisionId, assignmentUnits: "0.2000" })]);
    expect((await database.select().from(schema.baselineEstimateRevisions).where(eq(schema.baselineEstimateRevisions.baselineId, baseline.baselineId)))
      .map(row => row.estimateRevisionId).sort()).toEqual(oldEstimates.map(row => row.id).sort());
    expect((await new PlanningQueries(database).rollups(context.projectId)).values.find(row => row.scopeItemId === context.rootId)?.expectedEffortHours).toBe("0.000000");
  });

  it("rejects missing or stale subtree estimate bases without advancing sequence or partially retiring", async () => {
    const context = await projectContext("M6-STALE-RETIRE");
    const definitions = await publishedDefinitions(context.actor);
    const phase = await createPhase(context);
    const estimate = await context.planningService.createEstimate(estimateCommand({ context, scopeItemId: context.workPackageIds[0]!, ...definitions, ...phase }));
    const initialEstimate = await currentEstimateRevision(context.projectId, estimate.entityId);
    const command = { projectId: context.projectId, requestId: newUuidV7(), changeSetId: context.changeSetId,
      actor: context.actor, rootScopeItemId: context.workPackageIds[0]!,
      baseRevisionIds: { [context.workPackageIds[0]!]: (await currentScopeRevision(context.projectId, context.workPackageIds[0]!)).revisionId },
      retiredReason: "SCOPE_REMOVED" as const };
    await expect(context.projectService.retireScopeSubtree(command)).rejects.toThrow(/base revisions for every active estimate/);
    const revised = await context.planningService.reviseEstimate({ projectId: context.projectId, requestId: newUuidV7(),
      changeSetId: context.changeSetId, actor: context.actor, estimateId: estimate.entityId,
      baseRevisionId: initialEstimate.revisionId, patch: { inputsJson: { ...initialEstimate.inputsJson, commercialBufferRate: "0.2" } } });
    await expect(context.projectService.retireScopeSubtree({ ...command, baseEstimateRevisionIds: { [estimate.entityId]: initialEstimate.revisionId } }))
      .rejects.toThrow(/estimate has changed/);
    const [project] = await database.select().from(schema.projects).where(eq(schema.projects.id, context.projectId));
    expect(project!.changeSequence).toBe(revised.committedSequence);
    expect((await database.select().from(schema.scopeItems).where(eq(schema.scopeItems.projectId, context.projectId))).every(row => row.lifecycleState === "ACTIVE")).toBe(true);
    expect((await database.select().from(schema.estimates).where(eq(schema.estimates.projectId, context.projectId))).every(row => row.lifecycleState === "ACTIVE")).toBe(true);
    expect(await database.select().from(schema.projectMutationRequests).where(eq(schema.projectMutationRequests.requestId, command.requestId))).toEqual([]);
  });

  it("pins totals to one sequence even when an estimate commit occurs between reads", async () => {
    const context = await projectContext("PINNED");
    const definitions = await publishedDefinitions(context.actor);
    const phase = await createPhase(context);
    const estimate = await context.planningService.createEstimate(estimateCommand({ context, scopeItemId: context.workPackageIds[0]!, ...definitions, ...phase }));
    const current = await currentEstimateRevision(context.projectId, estimate.entityId);
    const pinned = await new PlanningQueries(database, async () => {
      await context.planningService.reviseEstimate({ projectId: context.projectId, requestId: newUuidV7(), changeSetId: context.changeSetId, actor: context.actor, estimateId: estimate.entityId, baseRevisionId: current.revisionId, patch: { inputsJson: { ...current.inputsJson, commercialBufferRate: "2" } } });
    }).rollups(context.projectId);
    expect(pinned.sequence).toBe(estimate.committedSequence);
    expect(pinned.values.find(row => row.scopeItemId === context.rootId)!.quotedEffortHours).toBe("11.000000");
    const latest = await new PlanningQueries(database).rollups(context.projectId);
    expect(latest.sequence).toBe(pinned.sequence + 1);
    expect(latest.values.find(row => row.scopeItemId === context.rootId)!.quotedEffortHours).toBe("30.000000");
    expect(await new PlanningQueries(database).rollups(context.projectId, pinned.sequence)).toEqual(pinned);
  });

  it("reuses managed artifacts and rejects internally consistent fabricated outputs", async () => {
    const context = await projectContext("MANAGED");
    const definitions = await publishedDefinitions(context.actor);
    expect(await publishedDefinitions(context.actor)).toEqual(definitions);
    const phase = await createPhase(context);
    const command = estimateCommand({ context, scopeItemId: context.workPackageIds[0]!, ...definitions, ...phase });
    command.inputsJson = { ...command.inputsJson, directEffortHours: "1" };
    await expect(context.planningService.createEstimate(command)).rejects.toThrow(/differ from server calculation/);
    expect(await database.select().from(estimates).where(eq(estimates.projectId, context.projectId))).toEqual([]);
    const created = await context.planningService.createCalculatedEstimate({
      projectId: context.projectId, requestId: newUuidV7(), changeSetId: context.changeSetId, actor: context.actor,
      scopeItemId: context.workPackageIds[0]!, modelVersionId: definitions.modelVersionId,
      inputsJson: { directEffortHours: "10", commercialMode: "FIXED", commercialBufferRate: "0.1", sourceFormula: null, sourceKind: "DIRECT" },
      lookupSetVersionIds: [], allocations: estimateCommand({ context, scopeItemId: context.workPackageIds[0]!, ...definitions, ...phase }).allocations,
    });
    expect((await currentEstimateRevision(context.projectId, created.entityId)).quotedEffortHours).toBe("11.000000");
  });

  it("pins FTE assignments and duration while both change between queries", async () => {
    const context = await projectContext("FTE-PIN");
    const phase = await createPhase(context);
    const resource = await context.planningService.createResourceType({ projectId: context.projectId, requestId: newUuidV7(), changeSetId: context.changeSetId, actor: context.actor, key: "PLC", name: "PLC", sortOrder: 0 });
    const scopeItemId = context.workPackageIds[0]!;
    const before = await currentScopeRevision(context.projectId, scopeItemId);
    await context.projectService.reviseScopeItem({ projectId: context.projectId, requestId: newUuidV7(), changeSetId: context.changeSetId, actor: context.actor, scopeItemId, baseRevisionId: before.revisionId, patch: { resourceAssignments: [{ resourceTypeId: resource.entityId, ...phase, assignmentUnits: "0.2", sortOrder: 0 }] } });
    const assigned = await currentScopeRevision(context.projectId, scopeItemId);
    const prior = await new PlanningQueries(database).fteDemand(context.projectId);
    const pinned = await new PlanningQueries(database, async () => {
      await context.planningService.revisePhase({ projectId: context.projectId, requestId: newUuidV7(), changeSetId: context.changeSetId, actor: context.actor, phaseId: phase.phaseId, baseRevisionId: phase.phaseRevisionId, patch: { workingDurationMinutes: "19200" } });
      const changedPhase = await currentPhaseRevision(context.projectId, phase.phaseId);
      await context.projectService.reviseScopeItem({ projectId: context.projectId, requestId: newUuidV7(), changeSetId: context.changeSetId, actor: context.actor, scopeItemId, baseRevisionId: assigned.revisionId, patch: { resourceAssignments: [{ resourceTypeId: resource.entityId, phaseId: phase.phaseId, phaseRevisionId: changedPhase.revisionId, assignmentUnits: "2", sortOrder: 0 }] } });
    }).fteDemand(context.projectId);
    expect(pinned).toEqual(prior);
    expect(pinned.values[0]).toMatchObject({ assignmentUnits: "0.2000", resourceDemandHours: "32.000000" });
    const latest = await new PlanningQueries(database).fteDemand(context.projectId);
    expect(latest.values[0]).toMatchObject({ assignmentUnits: "2.0000", resourceDemandHours: "640.000000" });
    expect(await new PlanningQueries(database).fteDemand(context.projectId, pinned.sequence)).toEqual(prior);
  });

  it("retains untouched resource phase pins while editing another assignment", async () => {
    const context = await projectContext("M6-PRESERVE-RESOURCE");
    const phase = await createPhase(context);
    const command = () => ({ projectId: context.projectId, requestId: newUuidV7(), changeSetId: context.changeSetId, actor: context.actor });
    const plc = await context.planningService.createResourceType({ ...command(), key: "PLC", name: "PLC", sortOrder: 0 });
    const admin = await context.planningService.createResourceType({ ...command(), key: "ADMIN", name: "Admin", sortOrder: 1 });
    const scopeItemId = context.workPackageIds[0]!;
    const original = await currentScopeRevision(context.projectId, scopeItemId);
    const assignment = { resourceTypeId: plc.entityId, ...phase, assignmentUnits: "0.2", sortOrder: 0 };
    await context.projectService.reviseScopeItem({ ...command(), scopeItemId, baseRevisionId: original.revisionId,
      patch: { resourceAssignments: [assignment] } });
    await context.planningService.revisePhase({ ...command(), phaseId: phase.phaseId, baseRevisionId: phase.phaseRevisionId,
      patch: { workingDurationMinutes: "12000" } });
    const assigned = await currentScopeRevision(context.projectId, scopeItemId);
    await context.projectService.reviseScopeItem({ ...command(), scopeItemId, baseRevisionId: assigned.revisionId,
      patch: { resourceAssignments: [{ ...assignment, assignmentUnits: "0.2000" },
        { resourceTypeId: admin.entityId, phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: 1 }] } });
    const current = await currentScopeRevision(context.projectId, scopeItemId);
    const saved = await database.select().from(schema.scopeItemRevisionResourceAssignments)
      .where(eq(schema.scopeItemRevisionResourceAssignments.scopeItemRevisionId, current.revisionId));
    expect(saved).toHaveLength(2);
    expect(saved.find(row => row.resourceTypeId === plc.entityId)).toMatchObject({ phaseRevisionId: phase.phaseRevisionId, assignmentUnits: "0.2000" });
    await expect(context.projectService.reviseScopeItem({ ...command(), scopeItemId, baseRevisionId: current.revisionId,
      patch: { resourceAssignments: [{ ...assignment, assignmentUnits: "0.3" }] } })).rejects.toMatchObject({ httpStatus: 409 });
  });

  it("makes published model and lookup content immutable", async () => {
    const context = await projectContext("DEFINITIONS");
    const definitions = await publishedDefinitions(context.actor);

    await expect(
      database
        .update(calculationModelVersions)
        .set({ implementationReference: "changed-after-publication" })
        .where(eq(calculationModelVersions.id, definitions.modelVersionId)),
    ).rejects.toThrow();
    await expect(
      database
        .delete(calculationModelVersions)
        .where(eq(calculationModelVersions.id, definitions.modelVersionId)),
    ).rejects.toThrow();
    await expect(
      database
        .update(lookupSetVersions)
        .set({ version: "changed" })
        .where(eq(lookupSetVersions.id, definitions.lookupSetVersionId)),
    ).rejects.toThrow();
    await expect(
      database
        .update(lookupEntries)
        .set({ outputJson: { factor: 99 } })
        .where(eq(lookupEntries.lookupSetVersionId, definitions.lookupSetVersionId)),
    ).rejects.toThrow();
    await expect(
      database
        .delete(lookupEntries)
        .where(eq(lookupEntries.lookupSetVersionId, definitions.lookupSetVersionId)),
    ).rejects.toThrow();
  });

  it("enforces estimate ownership, uniqueness, component, allocation, and phase-revision rules", async () => {
    const context = await projectContext("ESTIMATE", 2);
    const other = await projectContext("ESTIMATE-OTHER");
    const definitions = await publishedDefinitions(context.actor);
    const phase = await createPhase(context);
    const otherPhase = await createPhase(other, "Other project phase");
    const base = estimateCommand({
      context,
      scopeItemId: context.workPackageIds[0]!,
      ...definitions,
      ...phase,
    });

    await expect(
      context.planningService.createEstimate({ ...base, scopeItemId: context.groupId }),
    ).rejects.toMatchObject({ httpStatus: 422 });
    const estimate = await context.planningService.createEstimate(base);
    await expect(
      context.planningService.createEstimate({ ...base, requestId: newUuidV7() }),
    ).rejects.toMatchObject({ httpStatus: 422 });

    const duplicateComponents = estimateCommand({
      context,
      scopeItemId: context.workPackageIds[1]!,
      ...definitions,
      ...phase,
    });
    duplicateComponents.components.push({ ...duplicateComponents.components[0]!, sortOrder: 3 });
    await expect(context.planningService.createEstimate(duplicateComponents)).rejects.toMatchObject({
      httpStatus: 422,
      details: expect.objectContaining({ validationCode: "DUPLICATE_COMPONENT_KEY" }),
    });

    const crossProjectAllocation = estimateCommand({
      context,
      scopeItemId: context.workPackageIds[1]!,
      ...definitions,
      phaseId: otherPhase.phaseId,
      phaseRevisionId: otherPhase.phaseRevisionId,
    });
    await expect(context.planningService.createEstimate(crossProjectAllocation)).rejects.toMatchObject({
      httpStatus: 422,
    });

    const mismatchedPair = estimateCommand({
      context,
      scopeItemId: context.workPackageIds[1]!,
      ...definitions,
      phaseId: phase.phaseId,
      phaseRevisionId: otherPhase.phaseRevisionId,
    });
    await expect(context.planningService.createEstimate(mismatchedPair)).rejects.toMatchObject({
      httpStatus: 422,
    });

    const incomplete = estimateCommand({
      context,
      scopeItemId: context.workPackageIds[1]!,
      ...definitions,
      ...phase,
    });
    incomplete.allocations[0]!.basisValue = "9";
    incomplete.allocations[0]!.resolvedHours = "9";
    await expect(context.planningService.createEstimate(incomplete)).rejects.toMatchObject({
      details: expect.objectContaining({ validationCode: "REQUIRED_ALLOCATION_INCOMPLETE" }),
    });

    const over = estimateCommand({
      context,
      scopeItemId: context.workPackageIds[1]!,
      ...definitions,
      ...phase,
    });
    over.allocations[0]!.basisValue = "11";
    over.allocations[0]!.resolvedHours = "11";
    await expect(context.planningService.createEstimate(over)).rejects.toMatchObject({
      details: expect.objectContaining({ validationCode: "OVER_ALLOCATION" }),
    });

    const current = await currentEstimateRevision(context.projectId, estimate.entityId);
    const revision = await context.planningService.reviseEstimate({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      estimateId: estimate.entityId,
      baseRevisionId: current.revisionId,
      patch: { inputsJson: { ...base.inputsJson, commercialBufferRate: "0.2" } },
    });
    expect(revision.committedSequence).toBeGreaterThan(estimate.committedSequence);
    const revisedCurrent = await currentEstimateRevision(context.projectId, estimate.entityId);
    await expect(
      database
        .update(estimateRevisions)
        .set({ expectedEffortHours: "99" })
        .where(eq(estimateRevisions.id, revisedCurrent.revisionId)),
    ).rejects.toThrow();

    const phaseBeforeRevision = await currentPhaseRevision(context.projectId, phase.phaseId);
    await context.planningService.revisePhase({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      phaseId: phase.phaseId,
      baseRevisionId: phaseBeforeRevision.revisionId,
      patch: { name: "Engineering revised" },
    });
    const phaseAfterRevision = await currentPhaseRevision(context.projectId, phase.phaseId);
    const stalePhaseAllocation = estimateCommand({
      context,
      scopeItemId: context.workPackageIds[1]!,
      ...definitions,
      ...phase,
    });
    await expect(
      context.planningService.createEstimate(stalePhaseAllocation),
    ).rejects.toMatchObject({ httpStatus: 409 });

    const secondEstimate = await context.planningService.createEstimate(
      estimateCommand({
        context,
        scopeItemId: context.workPackageIds[1]!,
        ...definitions,
        phaseId: phase.phaseId,
        phaseRevisionId: phaseAfterRevision.revisionId,
      }),
    );
    expect(
      (await context.planningService.currentRollups(context.projectId)).values.find(
        (value) => value.scopeItemId === context.groupId,
      ),
    ).toMatchObject({ expectedEffortHours: "20.000000", quotedEffortHours: "23.000000" });
    const secondEstimateRevision = await currentEstimateRevision(
      context.projectId,
      secondEstimate.entityId,
    );
    await context.planningService.retireEstimate({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      estimateId: secondEstimate.entityId,
      baseRevisionId: secondEstimateRevision.revisionId,
      retiredReason: "REPLACED",
    });
    const [retiredEstimate] = await database
      .select({ lifecycleState: estimates.lifecycleState })
      .from(estimates)
      .where(eq(estimates.id, secondEstimate.entityId));
    expect(retiredEstimate?.lifecycleState).toBe("RETIRED");
  });

  it("persists independent phase-scoped FTE units, carries them forward, and isolates projects", async () => {
    const context = await projectContext("RESOURCE", 2);
    const other = await projectContext("RESOURCE-OTHER");
    const phase = await createPhase(context);
    const otherPhase = await createPhase(other, "Other project phase");
    const plc = await context.planningService.createResourceType({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      key: "PLC",
      name: "PLC",
      sortOrder: 0,
    });
    const sw = await context.planningService.createResourceType({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      key: "SW",
      name: "Software",
      sortOrder: 1,
    });
    const otherResource = await other.planningService.createResourceType({
      projectId: other.projectId,
      requestId: newUuidV7(),
      changeSetId: other.changeSetId,
      actor: other.actor,
      key: "OTHER",
      name: "Other",
      sortOrder: 0,
    });

    const firstCurrent = await currentScopeRevision(context.projectId, context.workPackageIds[0]!);
    await context.projectService.reviseScopeItem({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      scopeItemId: context.workPackageIds[0]!,
      baseRevisionId: firstCurrent.revisionId,
      patch: {
        resourceAssignments: [
          {
            resourceTypeId: plc.entityId,
            phaseId: phase.phaseId,
            phaseRevisionId: phase.phaseRevisionId,
            assignmentUnits: "0.2",
            sortOrder: 0,
          },
          {
            resourceTypeId: sw.entityId,
            phaseId: null,
            phaseRevisionId: null,
            assignmentUnits: null,
            sortOrder: 1,
          },
        ],
      },
    });
    const secondCurrent = await currentScopeRevision(context.projectId, context.workPackageIds[1]!);
    await context.projectService.reviseScopeItem({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      scopeItemId: context.workPackageIds[1]!,
      baseRevisionId: secondCurrent.revisionId,
      patch: {
        resourceAssignments: [
          {
            resourceTypeId: plc.entityId,
            phaseId: phase.phaseId,
            phaseRevisionId: phase.phaseRevisionId,
            assignmentUnits: "0.3",
            sortOrder: 0,
          },
        ],
      },
    });
    expect((await context.planningService.currentFteDemand(context.projectId)).values).toEqual([
      expect.objectContaining({
        resourceTypeId: plc.entityId,
        assignmentUnits: "0.5000",
        resourceDemandHours: "80.000000",
      }),
    ]);

    const afterFirstAssignment = await currentScopeRevision(
      context.projectId,
      context.workPackageIds[0]!,
    );
    await context.projectService.reviseScopeItem({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      scopeItemId: context.workPackageIds[0]!,
      baseRevisionId: afterFirstAssignment.revisionId,
      patch: { title: "Title-only revision retains resources" },
    });
    const afterSecondAssignment = await currentScopeRevision(
      context.projectId,
      context.workPackageIds[1]!,
    );
    await context.projectService.reviseScopeItem({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      scopeItemId: context.workPackageIds[1]!,
      baseRevisionId: afterSecondAssignment.revisionId,
      patch: {
        resourceAssignments: [
          {
            resourceTypeId: plc.entityId,
            phaseId: phase.phaseId,
            phaseRevisionId: phase.phaseRevisionId,
            assignmentUnits: "1.3",
            sortOrder: 0,
          },
        ],
      },
    });
    expect((await context.planningService.currentFteDemand(context.projectId)).values).toEqual([
      expect.objectContaining({
        resourceTypeId: plc.entityId,
        assignmentUnits: "1.5000",
        resourceDemandHours: "240.000000",
      }),
    ]);
    const currentAfterCarry = await currentScopeRevision(
      context.projectId,
      context.workPackageIds[0]!,
    );
    const carriedRows = await database
      .select()
      .from(scopeItemRevisionResourceAssignments)
      .where(
        eq(
          scopeItemRevisionResourceAssignments.scopeItemRevisionId,
          currentAfterCarry.revisionId,
        ),
      );
    expect(carriedRows).toHaveLength(2);

    const illegalCurrent = await currentScopeRevision(context.projectId, context.workPackageIds[0]!);
    await expect(
      context.projectService.reviseScopeItem({
        projectId: context.projectId,
        requestId: newUuidV7(),
        changeSetId: context.changeSetId,
        actor: context.actor,
        scopeItemId: context.workPackageIds[0]!,
        baseRevisionId: illegalCurrent.revisionId,
        patch: {
          resourceAssignments: [
            {
              resourceTypeId: otherResource.entityId,
              phaseId: otherPhase.phaseId,
              phaseRevisionId: otherPhase.phaseRevisionId,
              assignmentUnits: "0.5",
              sortOrder: 0,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ httpStatus: 422 });
  });

  async function baselineReadyContext(prefix: string) {
    const context = await projectContext(prefix, 2);
    const definitions = await publishedDefinitions(context.actor);
    const phase = await createPhase(context);
    for (const [index, scopeItemId] of context.workPackageIds.entries()) {
      await context.planningService.createEstimate(
        estimateCommand({
          context,
          scopeItemId,
          ...definitions,
          ...phase,
          expectedHours: index === 0 ? "10" : "20",
        }),
      );
    }
    return { context, definitions, phase };
  }

  it("creates exact whole-project baselines and preserves historical state", async () => {
    const { context } = await baselineReadyContext("BASELINE");
    const service = new BaselineService(database);
    const preflight = await service.preflight(context.projectId);
    expect(preflight).toMatchObject({ valid: true, issues: [] });
    expect(preflight.scopeRevisionIds).toHaveLength(4);
    expect(preflight.estimateRevisionIds).toHaveLength(2);
    expect(preflight.phaseRevisionIds).toHaveLength(1);

    const created = await service.createBaseline({
      projectId: context.projectId,
      name: "Approved baseline",
      versionLabel: "B1",
      actor: context.actor,
    });
    expect(created).toMatchObject({ scopeCount: 4, estimateCount: 2, phaseCount: 1 });
    const snapshot = await service.reconstruct(created.baselineId);
    expect(snapshot.scopes).toHaveLength(created.scopeCount);
    expect(snapshot.estimates).toHaveLength(created.estimateCount);
    expect(snapshot.phases).toHaveLength(created.phaseCount);
    expect(snapshot.estimates.every((estimate) => estimate.components.length === 2)).toBe(true);
    expect(snapshot.estimates.every((estimate) => estimate.allocations.length === 1)).toBe(true);

    await expect(
      service.createBaseline({
        projectId: context.projectId,
        name: "Same sequence is forbidden",
        versionLabel: "B1-duplicate",
        actor: context.actor,
      }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    await expect(
      database
        .update(schema.baselines)
        .set({ name: "Changed baseline" })
        .where(eq(schema.baselines.id, created.baselineId)),
    ).rejects.toThrow();
    await expect(
      database.delete(schema.baselines).where(eq(schema.baselines.id, created.baselineId)),
    ).rejects.toThrow();

    const workPackageId = context.workPackageIds[0]!;
    const before = await currentScopeRevision(context.projectId, workPackageId);
    await context.projectService.reviseScopeItem({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      scopeItemId: workPackageId,
      baseRevisionId: before.revisionId,
      patch: { title: "Later working-state title" },
    });
    expect((await currentScopeRevision(context.projectId, workPackageId)).title).toBe(
      "Later working-state title",
    );
    expect(
      (await service.reconstruct(created.baselineId)).scopes.find(
        (scope) => scope.scopeItemId === workPackageId,
      )?.title,
    ).toBe("Work package 1");
  });

  it("takes a coherent baseline before a concurrent project mutation", async () => {
    const { context } = await baselineReadyContext("BASELINE-CONCURRENT");
    let signalLocked!: () => void;
    let releaseLock!: () => void;
    const locked = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });
    const released = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const baselineService = new BaselineService(database, {
      afterProjectLock: async () => {
        signalLocked();
        await released;
      },
    });
    const workPackageId = context.workPackageIds[0]!;
    const before = await currentScopeRevision(context.projectId, workPackageId);
    const baselinePromise = baselineService.createBaseline({
      projectId: context.projectId,
      name: "Concurrent snapshot",
      versionLabel: null,
      actor: context.actor,
    });
    await locked;
    const mutationPromise = context.projectService.reviseScopeItem({
      projectId: context.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSetId,
      actor: context.actor,
      scopeItemId: workPackageId,
      baseRevisionId: before.revisionId,
      patch: { title: "Committed after baseline" },
    });
    releaseLock();
    const [baseline, mutation] = await Promise.all([baselinePromise, mutationPromise]);
    expect(mutation.committedSequence).toBe(baseline.snapshotSequence + 1);
    const reconstructed = await baselineService.reconstruct(baseline.baselineId);
    expect(
      reconstructed.scopes.find((scope) => scope.scopeItemId === workPackageId)?.title,
    ).toBe("Work package 1");
    expect((await currentScopeRevision(context.projectId, workPackageId)).title).toBe(
      "Committed after baseline",
    );
    const [project] = await database
      .select({ sequence: projects.changeSequence })
      .from(projects)
      .where(eq(projects.id, context.projectId));
    expect(project?.sequence).toBe(mutation.committedSequence);
  });
});
