import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { TEST_FIXTURE_POOL_MAX } from "@/db/pool-limits";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BaselineQueries } from "@/application/baseline-queries";
import { BaselineService } from "@/application/baseline-service";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { PlanningService } from "@/application/planning-service";
import { readProjectProgress } from "@/application/progress-service";
import { ProjectService } from "@/application/project-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { comparisonMetrics } from "@/contracts/baseline-delta";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { buildGroupTrend, groupOptions } from "@/domain/delta/group-trend";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL", "TEST_DATABASE_URL"]);

describe.sequential("M5 baselines through the non-owner application role", () => {
  let pool: Pool; let database: ScopeSigmaDatabase;
  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  afterAll(async () => { await pool.end(); });

  async function fixture() {
    const service = new ProjectService(database);
    const actor = { ...(await service.ensureLocalUser({ externalKey: "m5-baseline-integration", name: "M5 synthetic baseline tester" })), assurance: "LOCAL_UNVERIFIED" as const };
    const project = await service.createProject({ requestId: newUuidV7(), actor, code: `M5-${newUuidV7()}`, name: "M5 synthetic integration" });
    await seedSyntheticProject(database, { projectId: project.projectId, requestId: newUuidV7(), actor,
      dataset: createSyntheticDataset() });
    return { service, actor, projectId: project.projectId, baselines: new BaselineService(database), queries: new BaselineQueries(database), planning: new PlanningService(database) };
  }
  async function sequence(projectId: string) {
    const [row] = await database.select({ sequence: schema.projects.changeSequence }).from(schema.projects).where(eq(schema.projects.id, projectId));
    return row!.sequence;
  }
  async function change(f: Awaited<ReturnType<typeof fixture>>) {
    return f.service.createChangeSet({ projectId: f.projectId, requestId: newUuidV7(), actor: f.actor, reasonCode: "CLARIFIED_SCOPE",
      internalReason: "Documented synthetic M5 revision", customerExplanation: "Clarified the synthetic package", sourceType: "SYSTEM", sourceReference: "Synthetic M5 integration" });
  }

  it("rejects a stale preflight, rejects a duplicate sequence and never advances working state on creation", async () => {
    const f = await fixture(); const observed = await f.baselines.preflight(f.projectId);
    expect(observed.valid).toBe(true);
    await change(f);
    const current = await sequence(f.projectId);
    await expect(f.baselines.createBaseline({ projectId: f.projectId, name: "Stale", actor: f.actor, observedSequence: observed.snapshotSequence }))
      .rejects.toMatchObject({ httpStatus: 409, details: { observedSequence: observed.snapshotSequence, currentSequence: current } });
    expect((await f.queries.list(f.projectId)).baselines).toHaveLength(0);
    const ready = await f.baselines.preflight(f.projectId);
    const baseline = await f.baselines.createBaseline({ projectId: f.projectId, name: "A", actor: f.actor, observedSequence: ready.snapshotSequence });
    expect(await sequence(f.projectId)).toBe(current);
    expect(await f.baselines.preflight(f.projectId)).toMatchObject({ valid: false, issues: [{ code: "BASELINE_ALREADY_EXISTS", subjectId: baseline.baselineId }] });
    await expect(f.baselines.createBaseline({ projectId: f.projectId, name: "Duplicate", actor: f.actor, observedSequence: current })).rejects.toMatchObject({ httpStatus: 409 });
    expect((await f.queries.list(f.projectId)).baselines).toHaveLength(1);
    expect(await sequence(f.projectId)).toBe(current);
  });

  it("reports missing estimates in preflight and cannot create an incomplete snapshot", async () => {
    const f = await fixture(); const cs = await change(f);
    const roots = await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.projectId, f.projectId));
    const missing = await f.service.createWorkPackage({ projectId: f.projectId, requestId: newUuidV7(), actor: f.actor, changeSetId: cs.entityId,
      parentScopeItemId: roots.find(row => row.parentScopeItemId === null)!.scopeItemId, sortOrder: 99, title: "Missing estimate", tagIds: [], dimensionValueIds: [] });
    const preflight = await f.baselines.preflight(f.projectId);
    expect(preflight.issues).toContainEqual({ code: "WORK_PACKAGE_ESTIMATE_MISSING", message: "Missing estimate: an active complete estimate is required.", subjectId: missing.entityId });
    await expect(f.baselines.createBaseline({ projectId: f.projectId, name: "Invalid", actor: f.actor, observedSequence: preflight.snapshotSequence })).rejects.toMatchObject({ httpStatus: 422 });
    expect((await f.queries.list(f.projectId)).baselines).toHaveLength(0);
    expect(await sequence(f.projectId)).toBe(preflight.snapshotSequence);
  });

  it("reconstructs immutable baseline scope, estimate, lookup, allocation and phase history after later commits", async () => {
    const f = await fixture(); const a = await f.baselines.createBaseline({ projectId: f.projectId, name: "A", actor: f.actor });
    const snapshotA = await f.queries.snapshot(f.projectId, a.baselineId);
    const item = snapshotA.items.find(row => row.estimate?.modelFamilyKey === "direct_hours")!;
    const phase = item.estimate!.allocations[0]!.phase;
    const cs = await change(f);
    await f.service.reviseScopeItem({ projectId: f.projectId, requestId: newUuidV7(), actor: f.actor, changeSetId: cs.entityId,
      scopeItemId: item.id, baseRevisionId: item.revisionId, patch: { title: "Changed after A", outlineCode: "M5-RENAMED", tagIds: [], completionPercent: "42.75", contractType: "FIXED_PRICE" } });
    await f.planning.reviseEstimate({ projectId: f.projectId, requestId: newUuidV7(), actor: f.actor, changeSetId: cs.entityId,
      estimateId: item.estimate!.id, baseRevisionId: item.estimate!.revisionId,
      patch: { inputsJson: { ...item.estimate!.inputs, commercialBufferRate: "0.4" } } });
    await f.planning.revisePhase({ projectId: f.projectId, requestId: newUuidV7(), actor: f.actor, changeSetId: cs.entityId,
      phaseId: phase.id, baseRevisionId: phase.revisionId, patch: { name: "Changed phase after A", workingDurationMinutes: "480" } });
    const b = await f.baselines.createBaseline({ projectId: f.projectId, name: "B", actor: f.actor });
    const snapshotB = await f.queries.snapshot(f.projectId, b.baselineId);
    expect(await f.queries.snapshot(f.projectId, a.baselineId)).toEqual(snapshotA);
    const changed = snapshotB.items.find(row => row.id === item.id)!;
    expect(changed).toMatchObject({ title: "Changed after A", contractType: "FIXED_PRICE" });
    expect(item.contractType).toBeNull();
    const [baselineRevision] = await database.select({ completionPercent: schema.scopeItemRevisions.completionPercent })
      .from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.id, changed.revisionId));
    expect(baselineRevision?.completionPercent).toBe("42.75");
    expect(changed.estimate!.quotedEffortHours).not.toBe(item.estimate!.quotedEffortHours);
    expect(changed.estimate!.allocations[0]!.phase).toEqual(snapshotB.phases.find(row => row.id === phase.id));
    expect(snapshotB.phases.find(row => row.id === phase.id)!.name).toBe("Changed phase after A");
    expect(snapshotB.changes.filter(row => row.sequence > snapshotA.baseline.snapshotSequence).every(row => row.changeSetId === cs.entityId)).toBe(true);
    const beforeCompare = await sequence(f.projectId);
    for (const metric of comparisonMetrics) {
      const comparison = await f.queries.compare(f.projectId, a.baselineId, b.baselineId, metric);
      expect(comparison.reconciled).toBe(true);
      expect(comparison.ledgerTotal).toBe(comparison.delta);
      expect(comparison.items.find(row => row.scopeItemId === item.id)!.classifications).toEqual(expect.arrayContaining(["RENAMED", "RENUMBERED"]));
    }
    expect(await sequence(f.projectId)).toBe(beforeCompare);
    const listed = await f.queries.list(f.projectId);
    expect(listed.baselines.map(row => row.id)).toEqual([b.baselineId, a.baselineId]);
    expect(listed.baselines[1]).toEqual(snapshotA.baseline);
  });

  it("rejects cross-project baseline reconstruction and comparison without altering either project", async () => {
    const f = await fixture(); const other = await fixture();
    const a = await f.baselines.createBaseline({ projectId: f.projectId, name: "A", actor: f.actor });
    const b = await other.baselines.createBaseline({ projectId: other.projectId, name: "Other", actor: other.actor });
    const before = await Promise.all([sequence(f.projectId), sequence(other.projectId)]);
    await expect(f.queries.snapshot(other.projectId, a.baselineId)).rejects.toMatchObject({ httpStatus: 404 });
    await expect(f.queries.compare(f.projectId, a.baselineId, b.baselineId)).rejects.toMatchObject({ httpStatus: 404 });
    expect(await Promise.all([sequence(f.projectId), sequence(other.projectId)])).toEqual(before);
  });

  it("reads group history project-scoped in one snapshot and rejects foreign, work-package and unknown group ids (#493)", async () => {
    const f = await fixture(); const other = await fixture();
    const a = await f.baselines.createBaseline({ projectId: f.projectId, name: "A", actor: f.actor });
    await change(f);
    const b = await f.baselines.createBaseline({ projectId: f.projectId, name: "B", actor: f.actor });
    const foreign = await other.baselines.createBaseline({ projectId: other.projectId, name: "Other", actor: other.actor });
    const history = await f.queries.groupHistory(f.projectId);
    expect(history.baselines.map(row => row.id).sort()).toEqual([a.baselineId, b.baselineId].sort());
    expect(new Set(history.items.map(item => item.baselineId))).toEqual(new Set([a.baselineId, b.baselineId]));
    expect(history.items.some(item => item.baselineId === foreign.baselineId)).toBe(false);
    const snapshotB = await f.queries.snapshot(f.projectId, b.baselineId);
    expect(history.items.filter(item => item.baselineId === b.baselineId).map(item => item.scopeItemId).sort())
      .toEqual(snapshotB.items.map(item => item.id).sort());

    const selected = { a: a.baselineId, b: b.baselineId };
    const options = groupOptions(history.items.filter(item => item.baselineId === b.baselineId));
    expect(options.length).toBeGreaterThan(0);
    const level1 = options.filter(option => option.level === 1);
    // A trend (not a mismatch) means every baseline's Level 1 groups plus root packages equal its saved total.
    const trend = buildGroupTrend(history, "EXPECTED_EFFORT", selected, level1.slice(0, 5).map(option => option.id));
    expect(trend.kind).toBe("trend");
    const otherHistory = await other.queries.groupHistory(other.projectId);
    const foreignGroup = groupOptions(otherHistory.items)[0]!.id;
    const workPackage = snapshotB.items.find(item => item.nodeType === "WORK_PACKAGE")!.id;
    for (const requested of [[foreignGroup], [workPackage], ["019a0000-0000-7000-8000-000000000001"]]) {
      expect(buildGroupTrend(history, "EXPECTED_EFFORT", selected, requested)).toEqual({ kind: "invalid" });
    }
    expect(buildGroupTrend(history, "EXPECTED_EFFORT", { a: a.baselineId, b: foreign.baselineId }, null)).toEqual({ kind: "invalid" });
    await expect(f.queries.groupHistory(newUuidV7())).rejects.toMatchObject({ httpStatus: 404 });
  });

  it("keeps a baseline package's recorded history after it becomes a group: rise, then clear (#791 review)", async () => {
    const f = await fixture(); const cs = await change(f);
    const command = () => ({ projectId: f.projectId, requestId: newUuidV7(), actor: f.actor, changeSetId: cs.entityId });
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const draft = await f.queries.snapshot(f.projectId, (await f.baselines.createBaseline({ projectId: f.projectId, name: "Undated", actor: f.actor })).baselineId);
    const item = draft.items.find(row => row.estimate?.modelFamilyKey === "direct_hours" && row.estimate.allocations.some(a => a.category === "EXPECTED"))!;
    for (const phase of new Map(item.estimate!.allocations.map(a => [a.phase.id, a.phase])).values()) {
      await f.planning.revisePhase({ ...command(), phaseId: phase.id, baseRevisionId: phase.revisionId, patch: { startDate: day(-10), finishDate: day(10) } });
    }
    const rootId = draft.items.find(row => row.parentId === null)!.id;
    const early = await f.service.createWorkPackage({ ...command(), parentScopeItemId: rootId, sortOrder: 98, title: "Retired before baseline", actualEffortHours: "2" });
    await f.service.retireScopeSubtree({ ...command(), rootScopeItemId: early.entityId, baseRevisionIds: { [early.entityId]: (await database.select({ id: schema.scopeItems.currentRevisionId }).from(schema.scopeItems).where(eq(schema.scopeItems.id, early.entityId)))[0]!.id }, retiredReason: "SCOPE_REMOVED" });
    const baseline = await f.baselines.createBaseline({ projectId: f.projectId, name: "Dated", actor: f.actor });
    const late = await f.service.createWorkPackage({ ...command(), parentScopeItemId: rootId, sortOrder: 99, title: "Added after baseline" });
    const currentRevision = async () => (await database.select({ id: schema.scopeItems.currentRevisionId }).from(schema.scopeItems)
      .where(eq(schema.scopeItems.id, item.id)))[0]!.id;
    await f.service.reviseScopeItem({ ...command(), scopeItemId: item.id, baseRevisionId: await currentRevision(), patch: { actualEffortHours: "8" } });
    // Revisions are immutable; move the rise two days back (owner connection, triggers off) so rise and clear fall on different dates.
    const owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: TEST_FIXTURE_POOL_MAX });
    const client = await owner.connect();
    try {
      await client.query("begin"); await client.query("set local session_replication_role=replica");
      await client.query("update scope_item_revisions set created_at = created_at - interval '2 days' where id=$1", [await currentRevision()]);
      await client.query("commit");
    } finally { client.release(); await owner.end(); }
    const progress = async () => {
      const result = await readProjectProgress(database, f.projectId, { today: day(0), baselineId: baseline.baselineId, timeZone: "UTC" });
      if (result.status !== "READY") throw new Error("A baseline was expected.");
      return result.figures.series.spent;
    };
    const withoutPlanned = (await readProjectProgress(database, f.projectId, { today: day(0), baselineId: baseline.baselineId, timeZone: "UTC" }));
    if (withoutPlanned.status !== "READY") throw new Error("A baseline was expected.");
    const reasons = new Map(withoutPlanned.figures.withoutPlanned.map(row => [row.scopeItemId, row.reason]));
    expect([reasons.get(early.entityId), reasons.get(late.entityId)]).toEqual(["RETIRED_BEFORE_BASELINE", "ADDED_AFTER_BASELINE"]);
    // No statement carries one bind parameter per item: the parameter count stays flat as the project grows (PG limit 65,535).
    const query = Client.prototype.query;
    let most = 0;
    Client.prototype.query = function (this: Client, ...args: unknown[]) {
      const [config, values] = args as [{ values?: unknown[] } | string, unknown[] | undefined];
      most = Math.max(most, (typeof config === "object" && config?.values ? config.values.length : 0), values?.length ?? 0);
      return (query as (...rest: unknown[]) => unknown).apply(this, args);
    } as typeof Client.prototype.query;
    try { await progress(); } finally { Client.prototype.query = query; }
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(8);
    const risen = await progress();
    expect(risen[0]).toMatchObject({ date: day(-2) });
    expect(Number(risen[0]!.hours)).toBeGreaterThan(0);

    const [estimate] = await database.select({ revisionId: schema.estimates.currentRevisionId }).from(schema.estimates).where(eq(schema.estimates.id, item.estimate!.id));
    await f.planning.retireEstimate({ ...command(), estimateId: item.estimate!.id, baseRevisionId: estimate!.revisionId, retiredReason: "SCOPE_REMOVED" });
    await f.service.reviseScopeItem({ ...command(), scopeItemId: item.id, baseRevisionId: await currentRevision(), patch: { nodeType: "GROUP", actualEffortHours: null, departmentId: null } });
    expect(await progress()).toEqual([risen[0], { date: day(0), hours: "0" }]);
  });
});
