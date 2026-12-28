import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { seedExampleWorkspace } from "@/application/synthetic-workspace";
import { ProjectService } from "@/application/project-service";
import { PlanningService } from "@/application/planning-service";
import { newUuidV7 } from "@/shared/uuid";
import { and, eq } from "drizzle-orm";
import { postgresErrorCode } from "@/application/errors";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL"]);

describe.sequential("M4A coherent workspace reads with the non-owner application role", () => {
  let pool: Pool; let database: ScopeSigmaDatabase; let projectId: string; let firstItem: string;
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
    const seeded = await seedExampleWorkspace(database); projectId = seeded.projectId; firstItem = seeded.firstItem!;
  });
  afterAll(async () => { await pool.end(); });
  it("reads stored calculations, exact baseline membership, resources, and revision history", async () => {
    const queries = new ScopeWorkspaceQueries(database); const snapshot = await queries.snapshot(projectId);
    expect(snapshot.items.filter(item => item.nodeType === "WORK_PACKAGE")).toHaveLength(25);
    const detail = await queries.detail(projectId, firstItem, snapshot.sequence);
    expect(detail.item.title).toBe("PLC hardware & network configuration");
    expect(detail.calculation?.inputs.directEffortHours).toBe("8.000000");
    const review = snapshot.items.find(item => item.id === firstItem)!.estimate!;
    expect(review.modelFamilyKey).toBe("direct_hours");
    expect(review.review.inputs).toEqual(detail.calculation?.inputs);
    expect(review.review.components).toEqual(detail.calculation?.components.map(({ key, label, hours }) => ({ key, label, hours })));
    expect(review.review.lookups).toEqual(detail.calculation?.lookups);
    expect(detail.history.filter(row => row.kind === "Scope")).toHaveLength(2);
    expect(detail.baselines).toHaveLength(1);
    expect(detail.baselines[0]!.scopeRevisionId).not.toBe(detail.item.revisionId);
    expect(detail.item.resources[0]).toMatchObject({ assignmentUnits: "2.0000", resourceDemandHours: "142.000000" });
  });
  it("pins scope, estimate, phase labels, associations, and history across concurrent commits", async () => {
    const original = await new ScopeWorkspaceQueries(database).snapshot(projectId);
    const workPackage = original.items.find(item => item.resources.some(resource => resource.assignmentUnits === "0.2000"))!;
    const pinnedPhase = workPackage.resources[0]!.phase!;
    const service = new ProjectService(database);
    const actor = { ...(await service.ensureLocalUser({ externalKey: "m4a-concurrent-reviewer", name: "Concurrent reviewer" })), assurance: "LOCAL_UNVERIFIED" as const };
    const query = new ScopeWorkspaceQueries(database, async () => {
      const change = await service.createChangeSet({ projectId, requestId: newUuidV7(), actor, code: "M4A-CONCURRENT", reasonCode: "CLARIFIED_SCOPE", internalReason: "Race-test clarification", sourceType: "SYSTEM" });
      await service.reviseScopeItem({ projectId, requestId: newUuidV7(), actor, changeSetId: change.entityId,
        scopeItemId: workPackage.id, baseRevisionId: workPackage.revisionId, patch: { title: "Concurrent replacement title", tagIds: [] } });
      await new PlanningService(database).reviseEstimate({ projectId, requestId: newUuidV7(), actor, changeSetId: change.entityId,
        estimateId: workPackage.estimate!.id, baseRevisionId: workPackage.estimate!.revisionId,
        patch: { inputsJson: { ...workPackage.estimate!.review.inputs, commercialBufferRate: "0.2" } } });
      await new PlanningService(database).revisePhase({ projectId, requestId: newUuidV7(), actor, changeSetId: change.entityId,
        phaseId: pinnedPhase.id, baseRevisionId: pinnedPhase.revisionId, patch: { name: "New phase label", finishDate: "2026-11-04", workingDurationMinutes: "12000" } });
    });
    const pinned = await query.snapshot(projectId);
    expect(pinned.sequence).toBe(original.sequence);
    expect(pinned.items).toEqual(original.items);
    const latest = await new ScopeWorkspaceQueries(database).snapshot(projectId);
    const changed = latest.items.find(item => item.id === workPackage.id)!;
    expect(changed.title).toBe("Concurrent replacement title");
    expect(changed.lastChange.actorName).toBe("Concurrent reviewer");
    expect(changed.estimate!.review.inputs.commercialBufferRate).toBe("0.200000");
    expect(changed.estimate!.review.components).not.toEqual(workPackage.estimate!.review.components);
    expect(changed.resources[0]!.phase).toMatchObject({ id: pinnedPhase.id, name: "New phase label", revisionNumber: 2 });
    expect(changed.resources.find(resource => resource.assignmentUnits === "0.2000")!.resourceDemandHours).toBe("35.500000");
    const oldDetail = await new ScopeWorkspaceQueries(database).detail(projectId, workPackage.id, original.sequence);
    expect(oldDetail.history.some(row => row.change.sequence > original.sequence)).toBe(false);
  });
  it("rejects cross-project drawer access and out-of-range snapshots", async () => {
    const query = new ScopeWorkspaceQueries(database);
    const other = (await query.projects()).find(project => project.code === "DEMO-NEW")!;
    await expect(query.detail(other.id, firstItem, other.changeSequence)).rejects.toMatchObject({ httpStatus: 404 });
    await expect(query.snapshot(projectId, Number.MAX_SAFE_INTEGER)).rejects.toMatchObject({ httpStatus: 422 });
    const before = (await query.snapshot(projectId)).sequence;
    await query.detail(projectId, firstItem, before);
    expect((await query.snapshot(projectId)).sequence).toBe(before);
  });
  it("still rejects cycles, parent retirement, non-leaf work packages and group estimate ownership in SQL", async () => {
    const service = new ProjectService(database);
    const actor = { ...(await service.ensureLocalUser({ externalKey: "m4a-sql-proof", name: "SQL integrity proof" })), assurance: "LOCAL_UNVERIFIED" as const };
    const snapshot = await new ScopeWorkspaceQueries(database).snapshot(projectId);
    const root = snapshot.items.find(item => item.parentId === null)!;
    const group = snapshot.items.find(item => item.nodeType === "GROUP" && item.parentId === root.id)!;
    const leaf = snapshot.items.find(item => item.nodeType === "WORK_PACKAGE" && item.estimate)!;
    async function invalidScope(itemId: string, patch: Partial<typeof schema.scopeItemRevisions.$inferInsert>) {
      const change = await service.createChangeSet({ projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Negative SQL integrity proof", sourceType: "SYSTEM" });
      let failure: unknown;
      try {
        await service.runProjectMutation({ projectId, requestId: newUuidV7(), actor }, "NEGATIVE_SCOPE_PROOF", async (tx, sequence) => {
          const [current] = await tx.select({ revision: schema.scopeItemRevisions }).from(schema.scopeItems)
            .innerJoin(schema.scopeItemRevisions, and(eq(schema.scopeItemRevisions.projectId, schema.scopeItems.projectId), eq(schema.scopeItemRevisions.id, schema.scopeItems.currentRevisionId)))
            .where(and(eq(schema.scopeItems.projectId, projectId), eq(schema.scopeItems.id, itemId)));
          const prior = current!.revision; const revisionId = newUuidV7();
          await tx.insert(schema.scopeItemRevisions).values({ ...prior, ...patch, id: revisionId, revisionNumber: prior.revisionNumber + 1, projectSequence: sequence, changeSetId: change.entityId, createdBy: actor.userId, createdAt: new Date() });
          await tx.update(schema.scopeItems).set({ currentRevisionId: revisionId, lifecycleState: patch.lifecycleState ?? prior.lifecycleState })
            .where(and(eq(schema.scopeItems.projectId, projectId), eq(schema.scopeItems.id, itemId)));
          return { entityType: "SCOPE_ITEM", entityId: itemId };
        });
      } catch (error) { failure = error; }
      expect(postgresErrorCode(failure)).toBe("23514");
    }
    await invalidScope(root.id, { parentScopeItemId: group.id });
    await invalidScope(group.id, { lifecycleState: "RETIRED", retiredReason: "SCOPE_REMOVED" });
    await invalidScope(group.id, { nodeType: "WORK_PACKAGE" });
    await invalidScope(leaf.id, { nodeType: "GROUP" });
    const change = await service.createChangeSet({ projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Negative phase cycle proof", sourceType: "SYSTEM" });
    let failure: unknown;
    try {
      await service.runProjectMutation({ projectId, requestId: newUuidV7(), actor }, "NEGATIVE_PHASE_PROOF", async (tx, sequence) => {
        const phases = await tx.select({ revision: schema.phaseRevisions }).from(schema.phases)
          .innerJoin(schema.phaseRevisions, and(eq(schema.phaseRevisions.projectId, schema.phases.projectId), eq(schema.phaseRevisions.id, schema.phases.currentRevisionId)))
          .where(eq(schema.phases.projectId, projectId));
        for (const [index, phase] of phases.entries()) {
          const revisionId = newUuidV7();
          await tx.insert(schema.phaseRevisions).values({ ...phase.revision, id: revisionId, parentPhaseId: phases[1 - index]!.revision.phaseId,
            revisionNumber: phase.revision.revisionNumber + 1, projectSequence: sequence, changeSetId: change.entityId, createdAt: new Date() });
          await tx.update(schema.phases).set({ currentRevisionId: revisionId }).where(and(eq(schema.phases.projectId, projectId), eq(schema.phases.id, phase.revision.phaseId)));
        }
        return { entityType: "PHASE", entityId: phases[0]!.revision.phaseId };
      });
    } catch (error) { failure = error; }
    expect(postgresErrorCode(failure)).toBe("23514");
    expect((await new ScopeWorkspaceQueries(database).detail(projectId, firstItem, snapshot.sequence)).baselines).toHaveLength(1);
  });
});
