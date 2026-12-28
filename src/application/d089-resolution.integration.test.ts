import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { BaselineService } from "./baseline-service";
import { BaselineQueries } from "./baseline-queries";
import { phasesAtSequence } from "./phase-resolution-queries";
import { localAccess } from "./project-access";
import { ProjectExportService } from "./project-export-service";
import { ProjectPlanQueries } from "./project-plan-queries";
import { readProjectProgress } from "./progress-service";
import { setProjectTemplate } from "./project-template-service";
import { readStaffing } from "./staffing-service";
import { ScopeWorkspaceQueries } from "./scope-workspace-queries";
import { PlanningQueries } from "./planning-queries";
import { EditingQueries } from "./editing-queries";
import { EditingService } from "./editing-service";
import { d089Fixture } from "./d089-fixture";
import { deriveWorkspace, emptyFilters, indexWorkspace } from "@/domain/workspace/project-view";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL"]);

describe.sequential("D-089 working reads and association-scoped conflicts", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL }); });
  afterAll(async () => pool.end());
  const database = () => drizzle({ client: pool, schema });
  it("resolves at S without owner writes, freezes captured A/B and exposes phase reasons", async () => {
    const db = database(), f = await d089Fixture(db), reads = new ScopeWorkspaceQueries(db), captures = new BaselineService(db), baselines = new BaselineQueries(db);
    const before = await reads.snapshot(f.projectId), owner = before.items.find(i => i.id === f.itemId)!;
    const a = await captures.createBaseline({ projectId: f.projectId, actor: f.actor, name: "A" });
    const frozenA = await baselines.snapshot(f.projectId, a.baselineId);
    const pinned = await new ScopeWorkspaceQueries(db, async () => {
      await f.planning.revisePhase({ ...f.command(), phaseId: f.phaseId, baseRevisionId: f.r1.id,
        patch: { name: "Implementation extended", startDate: "2026-11-01", finishDate: "2026-12-31", workingDurationMinutes: "14400" } });
    }).snapshot(f.projectId);
    expect(pinned).toEqual(before);
    const after = await reads.snapshot(f.projectId), changed = after.items.find(i => i.id === f.itemId)!;
    expect(changed.revisionId).toBe(owner.revisionId); expect(changed.estimate!.revisionId).toBe(owner.estimate!.revisionId);
    expect(changed.resources[0]).toMatchObject({ savedPhaseRevisionId: f.r1.id, resourceDemandHours: "62.480000", phase: { name: "Implementation extended", revisionNumber: 2, workingDurationMinutes: "14400.000000", change: { code: "D089-DURATION" } } });
    expect(changed.estimate!.allocations[0]!.hours).toBe("10.000000");
    const view = deriveWorkspace(after, indexWorkspace(after.items), emptyFilters, []);
    expect(view.fteBuckets).toHaveLength(1); expect(view.fteBuckets[0]!.resourceDemandHours).toBe("62.480000");
    expect((await new PlanningQueries(db).fteDemand(f.projectId, before.sequence)).values[0]!.resourceDemandHours).toBe("31.240000");
    expect((await reads.snapshot(f.projectId, before.sequence)).historicalPhaseNotice).toContain("formal historical record");
    const b = await captures.createBaseline({ projectId: f.projectId, actor: f.actor, name: "B" });
    const r2 = await f.currentPhase();
    await f.planning.revisePhase({ ...f.command(), phaseId: f.phaseId, baseRevisionId: r2.id, patch: { finishDate: "2027-01-29", workingDurationMinutes: "19200" } });
    expect(await baselines.snapshot(f.projectId, a.baselineId)).toEqual(frozenA);
    const c = await baselines.compare(f.projectId, a.baselineId, b.baselineId);
    expect(c.resourceLedger.summaries).toHaveLength(1);
    expect(c.resourceLedger.summaries[0]).toMatchObject({ beforeHours: "31.240000", afterHours: "62.480000", deltaHours: "31.240000", deltaUnits: "0.000000", beforePinningEffectHours: "0.000000", bridgeReconciled: true });
    expect(c.items.find(i => i.scopeItemId === f.itemId)!.classifications).toEqual(["UNCHANGED"]);
    expect(c.items.find(i => i.scopeItemId === f.itemId)!.estimateChanges).toEqual([]);
    expect(c.delta).toBe("0.000000"); expect(c.changeContext.some(row => row.phaseId === f.phaseId)).toBe(true);
    expect((await pool.query("select count(*)::int as n from scope_item_revisions where scope_item_id=$1", [f.itemId])).rows[0].n).toBe(1);
  });
  it("preserves old pins for effective submissions, 409s changed stale associations and replays safely", async () => {
    const db = database(), f = await d089Fixture(db), editing = new EditingService(db), reads = new EditingQueries(db);
    const initial = await reads.snapshot(f.projectId), item = initial.items.find(i => i.id === f.itemId)!;
    await f.planning.revisePhase({ ...f.command(), phaseId: f.phaseId, baseRevisionId: f.r1.id, patch: { workingDurationMinutes: "14400" } });
    const effective = await reads.snapshot(f.projectId), effectiveItem = effective.items.find(i => i.id === f.itemId)!;
    const r2 = await f.currentPhase();
    expect(effectiveItem.values.resourceAssignments[0]).toMatchObject({ phaseRevisionId: r2.id, savedPhaseRevisionId: f.r1.id });
    await f.planning.revisePhase({ ...f.command(), phaseId: f.phaseId, baseRevisionId: r2.id, patch: { finishDate: "2026-12-31" } });
    const r3 = await f.currentPhase();
    const command = { action: "scope.revise" as const, requestId: newUuidV7(), changeSetId: f.command().changeSetId, scopeItemId: f.itemId, baseRevisionId: item.revisionId,
      patch: { title: "Unrelated edit", resourceAssignments: effectiveItem.values.resourceAssignments } };
    await editing.execute(f.projectId, command, f.actor);
    expect(await editing.execute(f.projectId, command, f.actor)).toMatchObject({ replayed: true });
    const current = (await reads.snapshot(f.projectId)).items.find(i => i.id === f.itemId)!;
    expect(current.values.resourceAssignments[0]!.savedPhaseRevisionId).toBe(f.r1.id);
    await expect(editing.execute(f.projectId, { ...command, requestId: newUuidV7() }, f.actor)).rejects.toMatchObject({ httpStatus: 409 });
    const beforeSequence = (await reads.snapshot(f.projectId)).sequence;
    await expect(f.projects.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: current.revisionId,
      patch: { resourceAssignments: [{ ...f.assignment, assignmentUnits: "0.3" }] } })).rejects.toMatchObject({ httpStatus: 409 });
    const values = { ...item.estimate!.values, allocations: [{ ...item.estimate!.values.allocations[0]!, hours: "9" }] };
    await expect(editing.execute(f.projectId, { action: "estimate.preview", scopeItemId: f.itemId, estimateId: f.estimateId, baseRevisionId: item.estimate!.revisionId, values }, f.actor)).rejects.toMatchObject({ httpStatus: 409 });
    await expect(editing.execute(f.projectId, { action: "estimate.revise", requestId: newUuidV7(), changeSetId: f.command().changeSetId,
      estimateId: f.estimateId, baseRevisionId: item.estimate!.revisionId, patch: { allocations: values.allocations } }, f.actor)).rejects.toMatchObject({ httpStatus: 409 });
    expect((await reads.snapshot(f.projectId)).sequence).toBe(beforeSequence);
    // A newer observed context is not a request to replace an unchanged saved pin.
    await f.planning.reviseEstimate({ ...f.command(), estimateId: f.estimateId, baseRevisionId: item.estimate!.revisionId,
      patch: { allocations: [{ ...f.allocation, phaseRevisionId: r2.id }] } });
    expect((await reads.snapshot(f.projectId)).items.find(i => i.id === f.itemId)!.estimate!.values.allocations[0]!.savedPhaseRevisionId).toBe(f.r1.id);
    await f.projects.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: current.revisionId,
      patch: { resourceAssignments: [{ ...f.assignment, phaseRevisionId: r3.id, assignmentUnits: "0.3" }] } });
    expect((await reads.snapshot(f.projectId)).items.find(i => i.id === f.itemId)!.values.resourceAssignments[0]!.savedPhaseRevisionId).toBe(r3.id);
  });
  it("rejects missing/cross-project captured phases, late members, seal forgery and bad latest pointers through the restricted role", async () => {
    const db = database(), f = await d089Fixture(db), other = await d089Fixture(db);
    const a = await new BaselineService(db).createBaseline({ projectId: f.projectId, actor: f.actor, name: "Sealed A" });
    await expect(pool.query("insert into baseline_phase_revisions(project_id,baseline_id,phase_id,phase_revision_id) values($1,$2,$3,$4)",
      [f.projectId,a.baselineId,f.phaseId,f.r1.id])).rejects.toMatchObject({ code: "55000" });
    await expect(pool.query("insert into baseline_membership_seals(project_id,baseline_id) values($1,$2)", [f.projectId,newUuidV7()])).rejects.toMatchObject({ code: "42501" });
    await f.planning.revisePhase({ ...f.command(), phaseId: f.phaseId, baseRevisionId: f.r1.id, patch: { name: "Latest phase" } });
    for (const crossProject of [false,true]) {
      const client = await pool.connect(), id = newUuidV7();
      try {
        await client.query("begin");
        const locked = await client.query("select change_sequence from projects where id=$1 for update", [f.projectId]);
        await client.query("insert into baselines(id,project_id,name,snapshot_sequence,created_by,actor_assurance,phase_resolution_mode) values($1,$2,'Bad capture',$3,$4,'LOCAL_UNVERIFIED','CAPTURED_PHASE')",
          [id,f.projectId,locked.rows[0].change_sequence,f.actor.userId]);
        await client.query("insert into baseline_scope_item_revisions select project_id,$2,id,current_revision_id from scope_items where project_id=$1", [f.projectId,id]);
        await client.query("insert into baseline_estimate_revisions select project_id,$2,id,current_revision_id from estimates where project_id=$1", [f.projectId,id]);
        if (crossProject) {
          await expect(client.query("insert into baseline_phase_revisions(project_id,baseline_id,phase_id,phase_revision_id) values($1,$2,$3,$4)",
            [f.projectId,id,other.phaseId,other.r1.id])).rejects.toMatchObject({ code: "23514" });
        } else await expect(client.query("commit")).rejects.toMatchObject({ code: "23514", message: expect.stringContaining("baseline phase membership") });
      } finally { await client.query("rollback"); client.release(); }
      expect((await pool.query("select id from baselines where id=$1",[id])).rowCount).toBe(0);
    }
    const client = await pool.connect();
    try {
      await client.query("begin"); await client.query("select id from projects where id=$1 for update",[f.projectId]);
      await client.query("update phases set current_revision_id=$2 where id=$1",[f.phaseId,f.r1.id]);
      await expect(client.query("commit")).rejects.toMatchObject({ code: "23514", message: expect.stringContaining("latest revision") });
    } finally { await client.query("rollback"); client.release(); }
  });

});

describe.sequential("phase removal and milestone revisions (#960)", () => {
  let pool: Pool;
  const statements: string[] = [];
  beforeAll(() => { pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL }); });
  afterAll(async () => pool.end());

  const connect = () => drizzle({ client: pool, schema, logger: { logQuery(query) { statements.push(query); } } });
  async function fixture() {
    const db = connect();
    const f = await d089Fixture(db);
    const changeSet = await f.projects.createChangeSet({ ...f.command(), reasonCode: "OTHER", internalReason: "Remove an obsolete phase", sourceType: "MANUAL" });
    const command = () => ({ ...f.command(), changeSetId: changeSet.entityId });
    const phase = (name: string, parentPhaseId: string | null = null, milestoneLabel: string | null = null) =>
      f.planning.createPhase({ ...command(), name, parentPhaseId, sortOrder: 0, startDate: "2026-11-02", finishDate: "2026-11-06",
        workingDurationMinutes: null, endsWithMilestone: true, milestoneLabel });
    const current = async (phaseId: string) =>
      (await db.select({ revision: schema.phaseRevisions }).from(schema.phases)
        .innerJoin(schema.phaseRevisions, and(eq(schema.phaseRevisions.projectId, schema.phases.projectId),
          eq(schema.phaseRevisions.id, schema.phases.currentRevisionId)))
        .where(eq(schema.phases.id, phaseId)))[0]!.revision;
    const sequence = async () =>
      (await db.select({ sequence: schema.projects.changeSequence }).from(schema.projects).where(eq(schema.projects.id, f.projectId)))[0]!.sequence;
    return { ...f, db, phase, current, sequence, command };
  }

  it("checks the phase and child bases under the project lock, then moves direct children in one Change Set", async () => {
    const f = await fixture();
    const grandparent = await f.phase("Delivery");
    const parent = await f.phase("M1 - Assembly", grandparent.entityId);
    const child = await f.phase("M1 - Fit out", parent.entityId, " FAT ");
    const grandchild = await f.phase("Test setup", child.entityId);
    const [parentBase, childBase, grandchildBase] = await Promise.all([f.current(parent.entityId), f.current(child.entityId), f.current(grandchild.entityId)]);
    const baseline = new BaselineService(f.db);
    const prior = await baseline.createBaseline({ projectId: f.projectId, actor: f.actor, name: "Before removal" });
    const before = await f.sequence();
    const editing = new EditingService(f.db);
    const retire = { action: "phase.retire", requestId: newUuidV7(), changeSetId: f.command().changeSetId,
      phaseId: parent.entityId, baseRevisionId: parentBase.id, childBaseRevisionIds: { [child.entityId]: childBase.id } };

    await expect(editing.execute(f.projectId, { ...retire, baseRevisionId: newUuidV7() }, f.actor)).rejects.toMatchObject({ httpStatus: 409 });
    await expect(editing.execute(f.projectId, { ...retire, childBaseRevisionIds: {} }, f.actor)).rejects.toMatchObject({ httpStatus: 409 });
    expect(await f.sequence()).toBe(before);
    expect((await readStaffing(f.db, f.projectId)).matrix.columns.find(column => column.id === parent.entityId))
      .toMatchObject({ endsWithMilestone: true, milestoneLabel: null, resolvedMilestoneLabel: "Assembly", finishDate: "2026-11-06" });

    statements.length = 0;
    const receipt = await editing.execute(f.projectId, retire, f.actor);
    expect(statements[0]).toMatch(/^begin isolation level read committed/i);
    expect(statements.find(statement => /\b(from|join)\b/i.test(statement))).toMatch(/from "projects".*for update/i);
    expect(receipt).toMatchObject({ committedSequence: before + 1, entityId: parent.entityId, replayed: false });
    expect(await editing.execute(f.projectId, retire, f.actor)).toMatchObject({ replayed: true, committedSequence: before + 1 });
    expect((await f.current(grandchild.entityId)).id).toBe(grandchildBase.id);
    const revisions = await f.db.select().from(schema.phaseRevisions).where(and(eq(schema.phaseRevisions.projectId, f.projectId),
      eq(schema.phaseRevisions.projectSequence, before + 1)));
    expect(revisions).toHaveLength(2);
    expect(revisions).toEqual(expect.arrayContaining([
      expect.objectContaining({ phaseId: parent.entityId, revisionNumber: 2, lifecycleState: "RETIRED", changeSetId: retire.changeSetId }),
      expect.objectContaining({ phaseId: child.entityId, revisionNumber: 2, parentPhaseId: grandparent.entityId,
        endsWithMilestone: true, milestoneLabel: "FAT", changeSetId: retire.changeSetId }),
    ]));
    const events = await f.db.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.projectId, f.projectId),
      eq(schema.auditEvents.projectSequence, before + 1)));
    expect(events.map(event => event.eventType).sort()).toEqual(["PHASE_RETIRED", "PHASE_REVISED"]);

    const retired = await f.current(parent.entityId);
    await expect(f.planning.revisePhase({ ...f.command(), phaseId: parent.entityId, baseRevisionId: retired.id,
      patch: { name: "Attempt to revive" } })).rejects.toMatchObject({ httpStatus: 409, message: "This phase has already been removed." });
    expect((await new EditingQueries(f.db).snapshot(f.projectId)).phases.map(row => row.id)).not.toContain(parent.entityId);
    expect((await readStaffing(f.db, f.projectId)).matrix.columns.map(row => row.id)).not.toContain(parent.entityId);
    const plan = new ProjectPlanQueries(f.db);
    expect((await plan.snapshot(f.projectId)).phases.map(row => row.id)).not.toContain(parent.entityId);
    expect((await plan.snapshot(f.projectId, before)).phases.map(row => row.id)).toContain(parent.entityId);

    const after = await baseline.createBaseline({ projectId: f.projectId, actor: f.actor, name: "After removal" });
    const snapshots = new BaselineQueries(f.db);
    expect((await snapshots.snapshot(f.projectId, prior.baselineId)).phases.find(row => row.id === parent.entityId))
      .toMatchObject({ revisionId: parentBase.id, lifecycleState: "ACTIVE", endsWithMilestone: true, milestoneLabel: null });
    expect((await snapshots.snapshot(f.projectId, after.baselineId)).phases.find(row => row.id === parent.entityId))
      .toMatchObject({ revisionId: retired.id, lifecycleState: "RETIRED" });
    const progress = await readProjectProgress(f.db, f.projectId, { baselineId: after.baselineId, today: "2026-12-04", timeZone: "UTC" });
    expect(progress).toMatchObject({ status: "READY", figures: { phases: expect.arrayContaining([expect.objectContaining({ phaseId: child.entityId })]) } });
    if (progress.status !== "READY") throw new Error("Expected a baseline-backed Progress response.");
    expect(progress.figures.phases.map(row => row.phaseId)).not.toContain(parent.entityId);

    const exported = (await new ProjectExportService(f.db).export(f.projectId)).document;
    expect(exported.phases?.find(row => row.name === "Delivery")?.children).toMatchObject([{ name: "M1 - Fit out", endsWithMilestone: true, milestoneLabel: "FAT" }]);
    expect(JSON.stringify(exported.phases)).not.toContain(parent.entityId);

    await setProjectTemplate(f.db, localAccess, { projectId: f.projectId, actor: f.actor, requestId: newUuidV7(), baseRevisionId: null, isTemplate: true });
    const copy = await f.projects.createProject({ actor: f.actor, requestId: newUuidV7(), code: `PHASE-COPY-${newUuidV7()}`,
      name: "Milestone template copy", templateProjectId: f.projectId });
    const copied = await phasesAtSequence(f.db, copy.projectId, copy.committedSequence);
    expect(copied.map(row => row.name)).not.toContain("M1 - Assembly");
    expect(copied.find(row => row.name === "M1 - Fit out")).toMatchObject({ endsWithMilestone: true, milestoneLabel: "FAT" });
  });

  it("blocks current hour allocations and resource assignments, while retaining their historical pins", async () => {
    const f = await fixture();
    const alternative = await f.phase("Replacement");
    const replacement = await f.current(alternative.entityId);
    const retire = { ...f.command(), phaseId: f.phaseId, baseRevisionId: f.r1.id, childBaseRevisionIds: {} };
    const prior = await new BaselineService(f.db).createBaseline({ projectId: f.projectId, actor: f.actor, name: "Prior allocation" });
    const before = await f.sequence();
    await expect(f.planning.retirePhase(retire)).rejects.toMatchObject({ httpStatus: 422, message: expect.stringContaining("effort allocations") });
    expect(await f.sequence()).toBe(before);

    const [estimate] = await f.db.select().from(schema.estimates).where(eq(schema.estimates.id, f.estimateId));
    await f.planning.reviseEstimate({ ...f.command(), estimateId: f.estimateId, baseRevisionId: estimate!.currentRevisionId,
      patch: { allocations: [{ ...f.allocation, phaseId: alternative.entityId, phaseRevisionId: replacement.id }] } });
    await expect(f.planning.retirePhase(retire)).rejects.toMatchObject({ httpStatus: 422, message: expect.stringContaining("resource assignments") });
    expect(await f.sequence()).toBe(before + 1);

    const [item] = await f.db.select().from(schema.scopeItems).where(eq(schema.scopeItems.id, f.itemId));
    await f.projects.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: item!.currentRevisionId, patch: { resourceAssignments: [] } });
    expect(await f.planning.retirePhase(retire)).toMatchObject({ committedSequence: before + 3 });

    const [updated] = await f.db.select().from(schema.scopeItems).where(eq(schema.scopeItems.id, f.itemId));
    await expect(f.projects.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: updated!.currentRevisionId,
      patch: { resourceAssignments: [f.assignment] } })).rejects.toMatchObject({ httpStatus: 409 });
    expect(await f.sequence()).toBe(before + 3);
    const progress = await readProjectProgress(f.db, f.projectId, { baselineId: prior.baselineId, today: "2026-12-04", timeZone: "UTC" });
    expect(progress).toMatchObject({ status: "READY", baselineIncludesRemovedPhases: true, figures: { totals: { plannedHours: "10" } } });
    if (progress.status !== "READY") throw new Error("Expected a baseline-backed Progress response.");
    expect(progress.figures.phases.map(row => row.phaseId)).not.toContain(f.phaseId);
    expect((await f.db.select().from(schema.phaseAllocations).where(eq(schema.phaseAllocations.phaseId, f.phaseId)))[0]).toMatchObject({ phaseRevisionId: f.r1.id });
  });

  it("enforces milestone label constraints, immutable rows and terminal retirement in PostgreSQL", async () => {
    const f = await fixture();
    const created = await f.phase("Temporary phase");
    const active = await f.current(created.entityId);

    const insert = (previous: typeof active, label: string | null) =>
      f.projects.runProjectMutation(f.command(), "TEST_PHASE_REVISION", async (tx, sequence) => {
        await tx.insert(schema.phaseRevisions).values({ ...previous, id: newUuidV7(), revisionNumber: previous.revisionNumber + 1,
          projectSequence: sequence, lifecycleState: "ACTIVE", changeSetId: f.command().changeSetId, milestoneLabel: label });
        return { entityType: "PHASE", entityId: created.entityId };
      });
    for (const label of ["", " MHO ", "1234567890123", "\t", "\t \r\n", "\u00a0", "\ufeff", "MHO\t"]) {
      await expect(insert(active, label)).rejects.toMatchObject({ cause: { constraint: "phase_revisions_milestone_label_valid" } });
    }
    await f.planning.retirePhase({ ...f.command(), phaseId: active.phaseId, baseRevisionId: active.id, childBaseRevisionIds: {} });
    const retired = await f.current(active.phaseId);
    await expect(insert(retired, null)).rejects.toMatchObject({ cause: { code: "23514", message: "phase retirement is terminal" } });
    await expect(f.db.update(schema.phaseRevisions).set({ endsWithMilestone: false }).where(eq(schema.phaseRevisions.id, retired.id)))
      .rejects.toMatchObject({ cause: { code: "42501" } });
  });

  it("rejects reactivation even when the phase pointer is updated before inserting the revision", async () => {
    const f = await fixture();
    const { entityId: phaseId } = await f.phase("Removed phase");
    const active = await f.current(phaseId);
    await f.planning.retirePhase({ ...f.command(), phaseId, baseRevisionId: active.id, childBaseRevisionIds: {} });
    const retired = await f.current(phaseId);
    const before = await f.sequence();
    const id = newUuidV7();
    const command = f.command();

    await expect(f.projects.runProjectMutation(command, "TEST_PHASE_REVISION", async (tx, sequence) => {
      await tx.update(schema.phases).set({ currentRevisionId: id }).where(eq(schema.phases.id, phaseId));
      await tx.insert(schema.phaseRevisions).values({ ...retired, id, lifecycleState: "ACTIVE",
        revisionNumber: retired.revisionNumber + 1, projectSequence: sequence, changeSetId: command.changeSetId });
      return { entityType: "PHASE", entityId: phaseId };
    })).rejects.toMatchObject({ cause: { code: "23514", message: "phase retirement is terminal" } });

    expect((await f.current(phaseId)).id).toBe(retired.id);
    expect(await f.sequence()).toBe(before);
    expect(await f.db.select().from(schema.phaseRevisions).where(eq(schema.phaseRevisions.id, id))).toEqual([]);
  });
});
