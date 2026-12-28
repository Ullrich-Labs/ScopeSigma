import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { performance } from "node:perf_hooks";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { BaselineService } from "@/application/baseline-service";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { seedBrowserData } from "../../tests/e2e/seed-data";
import { F19_BASELINE_TOTAL_BUDGET_MS } from "../../tests/f19-budgets";
import { describeWithDatabase } from "../../tests/helpers/database-test";

const databaseDescribe = describeWithDatabase();

databaseDescribe("Bounded whole-project baseline ownership seals", () => {
  let pool: Pool; let appPool: Pool; let database: ScopeSigmaDatabase;
  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    appPool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL,
      options: "-c statement_timeout=15000 -c plan_cache_mode=force_custom_plan" });
    database = drizzle({ client: pool, schema });
  });
  beforeEach(async () => { await pool.query("truncate users, calculation_model_families, lookup_sets restart identity cascade"); });
  afterAll(async () => { await pool.end(); await appPool.end(); });

  async function fixture(withEstimate: boolean) {
    const service = new ProjectService(database), planning = new PlanningService(database);
    const actor = { ...(await service.ensureLocalUser({ externalKey: "seal-test", name: "Synthetic seal test" })), assurance: "LOCAL_UNVERIFIED" as const };
    const project = await service.createProject({ requestId: newUuidV7(), actor, code: "SEAL-TEST", name: "Synthetic baseline seal validation" });
    const command = () => ({ projectId: project.projectId, requestId: newUuidV7(), changeSetId: project.bootstrapChangeSetId, actor });
    const root = await reviseSyntheticRoot(service, { ...command(), patch: { title: "Root" } });
    const item = await service.createWorkPackage({ ...command(), title: "Package", parentScopeItemId: root.entityId, sortOrder: 0 });
    if (withEstimate) {
      const definitions = await createApprovedLegacyDefinitions(database, actor);
      const phase = await planning.createPhase({ ...command(), parentPhaseId: null, name: "Implementation", sortOrder: 0, startDate: null, finishDate: null, workingDurationMinutes: null });
      const phaseRow = await pool.query("select current_revision_id from phases where id=$1", [phase.entityId]);
      await planning.createCalculatedEstimate({ ...command(), scopeItemId: item.entityId, modelVersionId: definitions.modelVersionIds.directHours,
        inputsJson: { directEffortHours: "10", commercialMode: "FIXED", commercialBufferRate: "0", sourceFormula: null, sourceKind: "DIRECT" }, lookupSetVersionIds: [],
        allocations: [{ allocationTargetKey: "direct_hours/direct_effort", phaseId: phase.entityId, phaseRevisionId: phaseRow.rows[0].current_revision_id,
          basisType: "HOURS", basisValue: "10", resolvedHours: "10", sortOrder: 0 }] });
    }
    return { projectId: project.projectId, actor, itemId: item.entityId, changeSetId: project.bootstrapChangeSetId };
  }

  async function captureMembership(client: PoolClient, f: Awaited<ReturnType<typeof fixture>>) {
    const baselineId = newUuidV7();
    const project = await client.query("select change_sequence from projects where id=$1 for update", [f.projectId]);
    const sequence = Number(project.rows[0].change_sequence);
    await client.query("insert into baselines(id,project_id,name,snapshot_sequence,created_by,actor_assurance,phase_resolution_mode) values($1,$2,'Malformed test',$3,$4,'LOCAL_UNVERIFIED','CAPTURED_PHASE')", [baselineId, f.projectId, sequence, f.actor.userId]);
    await client.query(`insert into baseline_scope_item_revisions(project_id,baseline_id,scope_item_id,scope_item_revision_id)
      select project_id,$2,id,current_revision_id from scope_items where project_id=$1 and lifecycle_state='ACTIVE'`, [f.projectId, baselineId]);
    await client.query(`insert into baseline_estimate_revisions(project_id,baseline_id,estimate_id,estimate_revision_id)
      select project_id,$2,id,current_revision_id from estimates where project_id=$1 and lifecycle_state='ACTIVE'`, [f.projectId, baselineId]);
    await client.query(`insert into baseline_phase_revisions(project_id,baseline_id,phase_id,phase_revision_id)
      select project_id,$2,id,current_revision_id from phases where project_id=$1`, [f.projectId, baselineId]);
    return { baselineId, sequence };
  }

  it("rejects complete memberships containing a work package without an estimate at commit", async () => {
    const f = await fixture(false), client = await pool.connect();
    let baselineId = "";
    try {
      await client.query("begin");
      ({ baselineId } = await captureMembership(client, f));
      await expect(client.query("commit")).rejects.toMatchObject({ code: "23514", message: "baseline work packages and estimates are not complete" });
    } finally { await client.query("rollback"); client.release(); }
    expect((await pool.query("select id from baselines where id=$1", [baselineId])).rowCount).toBe(0);
    expect((await pool.query("select baseline_id from baseline_membership_seals where baseline_id=$1", [baselineId])).rowCount).toBe(0);
  });

  it("rejects estimates whose captured owner is a group without bypassing deferred state guards", async () => {
    const f = await fixture(true), client = await pool.connect();
    let baselineId = "";
    try {
      await client.query("begin");
      const project = await client.query("select change_sequence from projects where id=$1 for update", [f.projectId]);
      const sequence = Number(project.rows[0].change_sequence) + 1, revisionId = newUuidV7();
      // Construct an invalid, still-pending candidate and exercise the seal itself.
      // No trigger is disabled; rollback also leaves the normal deferred guards intact.
      await client.query(`insert into scope_item_revisions(id,project_id,scope_item_id,revision_number,project_sequence,node_type,parent_scope_item_id,
        sort_order,title,lifecycle_state,change_set_id,created_by,actor_assurance)
        select $1,revision.project_id,revision.scope_item_id,revision.revision_number+1,$2,'GROUP',revision.parent_scope_item_id,
          revision.sort_order,revision.title,'ACTIVE',$3,$4,'LOCAL_UNVERIFIED'
        from scope_items item join scope_item_revisions revision on revision.id=item.current_revision_id and revision.project_id=item.project_id
        where item.project_id=$5 and item.id=$6`, [revisionId, sequence, f.changeSetId, f.actor.userId, f.projectId, f.itemId]);
      await client.query("update scope_items set current_revision_id=$1 where project_id=$2 and id=$3", [revisionId, f.projectId, f.itemId]);
      await client.query("update projects set change_sequence=$1 where id=$2", [sequence, f.projectId]);
      const captured = await captureMembership(client, f); baselineId = captured.baselineId;
      await expect(client.query("select assert_complete_baseline_membership($1,$2,$3)", [f.projectId, baselineId, captured.sequence]))
        .rejects.toMatchObject({ code: "23514", message: "baseline work packages and estimates are not complete" });
    } finally { await client.query("rollback"); client.release(); }
    expect((await pool.query("select id from baselines where id=$1", [baselineId])).rowCount).toBe(0);
    expect((await new BaselineService(database).preflight(f.projectId)).valid).toBe(true);
  });

  it("seals 3,000 work packages despite statistics describing only preceding small baselines", async () => {
    await seedBrowserData(database);
    // Reproduce the regression: membership statistics know only the small projects,
    // while the next baseline adds all 3,000 estimates in one transaction.
    await pool.query("analyze baseline_scope_item_revisions");
    await pool.query("analyze baseline_estimate_revisions");
    await pool.query("analyze scope_item_revisions");
    await pool.query("analyze estimate_revisions");
    const project = await pool.query("select id,created_by from projects where code='PERF-3000'");
    const appDatabase = drizzle({ client: appPool, schema });
    const started = performance.now();
    const baseline = await new BaselineService(appDatabase).createBaseline({ projectId: project.rows[0].id,
      actor: { userId: project.rows[0].created_by, assurance: "LOCAL_UNVERIFIED" }, name: "Bounded seal performance regression" });
    const creationMs = performance.now() - started;
    console.info(`F-19 BASELINE_SEAL forced-custom-stale: ${creationMs.toFixed(1)} ms total; 3000 work packages; membership statistics: small baselines only.`);
    expect(creationMs).toBeLessThan(F19_BASELINE_TOTAL_BUDGET_MS);
    const members = await pool.query("select count(*)::integer as count from baseline_estimate_revisions where baseline_id=$1", [baseline.baselineId]);
    expect(members.rows[0].count).toBe(3000);
    expect((await pool.query("select baseline_id from baseline_membership_seals where baseline_id=$1", [baseline.baselineId])).rowCount).toBe(1);
  }, 60_000);
});
