import { SINGLE_CONNECTION_TEST_POOL_MAX } from "@/db/pool-limits";
import { ScopeWorkspaceQueries } from "./scope-workspace-queries";
import { PlanningQueries } from "./planning-queries";
import { deriveWorkspace, emptyFilters, indexWorkspace } from "@/domain/workspace/project-view";
import { performance } from "node:perf_hooks";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { BaselineService } from "@/application/baseline-service";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import * as schema from "@/db/schema";
import { createSyntheticDataset, createLargeSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";
import { EditingService } from "./editing-service";
import { EditingQueries } from "./editing-queries";
import { F19_BASELINE_TOTAL_BUDGET_MS, F19_DATABASE_COMMIT_BUDGET_MS, F19_EDIT_DATABASE_COMMIT_BUDGET_MS, F19_EDIT_TOTAL_BUDGET_MS } from "../../tests/f19-budgets";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

describe.sequential("Statistics-independent deferred current-estimate validation", () => {
  let admin: Pool, app: Pool, projectService: ProjectService;
  let actor: { userId: string; assurance: "LOCAL_UNVERIFIED" };
  let definitions: Awaited<ReturnType<typeof createApprovedLegacyDefinitions>>;
  let project: Awaited<ReturnType<ProjectService["createProject"]>>;
  let estimate: { id: string; scope_item_id: string; current_revision_id: string };
  const commitDurations: number[] = [];
  let queryCount = 0;
  let demandImport: { projectId: string; resourceId: string } | null = null;
  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    // One session makes the explicit mode switch apply to every measured write,
    // including the editing snapshot's parallel query requests.
    app = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL, max: SINGLE_CONNECTION_TEST_POOL_MAX,
      options: "-c plan_cache_mode=force_custom_plan -c statement_timeout=15000" });
    app.on("connect", client => {
      const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
      let projectWrite = false;
      client.query = ((...args: unknown[]) => {
        queryCount++;
        const statement = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string })?.text;
        // Seeding includes read-only export/preview transactions and global definition
        // lookups. Measure only the project mutation (or baseline) commit, as before.
        if (statement?.trim().toLowerCase().startsWith("begin")) projectWrite = false;
        if (statement?.startsWith('update "projects" set "change_sequence"') || statement?.startsWith('insert into "baselines"')) projectWrite = true;
        // Synthetic-only extension: attach quantitative demand while seeded owners
        // are pending, immediately before the seed advances its sequence. All
        // normal association/current-state triggers execute; no history is rewritten.
        if (demandImport && statement?.startsWith('update "projects" set "change_sequence"')) {
          const target = demandImport; demandImport = null;
          return query(`insert into scope_item_revision_resource_assignments(id,project_id,scope_item_revision_id,resource_type_id,phase_id,phase_revision_id,assignment_units,sort_order)
            select uuidv7(),r.project_id,r.id,$2,p.phase_id,p.phase_revision_id,0.2,0
            from scope_item_revisions r join projects project on project.id=r.project_id
            join lateral (select a.phase_id,a.phase_revision_id from estimates e join phase_allocations a on a.estimate_revision_id=e.current_revision_id
              where e.project_id=r.project_id and e.scope_item_id=r.scope_item_id order by a.sort_order,a.id limit 1) p on true
            where r.project_id=$1 and r.node_type='WORK_PACKAGE' and r.project_sequence=project.change_sequence+1`, [target.projectId,target.resourceId]).then(() => query(...args));
        }
        if (statement?.trim().toLowerCase() !== "commit" || !projectWrite) return query(...args);
        const started = performance.now();
        return query(...args).then(result => { commitDurations.push(performance.now() - started); return result; });
      }) as typeof client.query;
    });
    await admin.query("truncate users,calculation_model_families,lookup_sets restart identity cascade");
    const database = drizzle({ client: app, schema }); projectService = new ProjectService(database);
    actor = { ...(await projectService.ensureLocalUser({ externalKey: "m7-guard", name: "Synthetic guard operator" })), assurance: "LOCAL_UNVERIFIED" };
    definitions = await createApprovedLegacyDefinitions(database, actor);
    project = await projectService.createProject({ actor, requestId: newUuidV7(), code: "M7-SMALL-GUARD", name: "Small statistics fixture" });
    await seedSyntheticProject(database, { projectId: project.projectId, actor, requestId: newUuidV7(),
      dataset: createSyntheticDataset() });
    await new BaselineService(database).createBaseline({ projectId: project.projectId, actor, name: "Small statistics baseline" });
    estimate = (await admin.query("select id,scope_item_id,current_revision_id from estimates where project_id=$1 order by id limit 1", [project.projectId])).rows[0];
  });
  afterAll(async () => { await app.end(); await admin.end(); });

  async function rejectsGuard(stage: (client: PoolClient, sequence: number) => Promise<void>, constraint = "estimate_current_state_valid") {
    const client = await admin.connect();
    try {
      await client.query("begin");
      const locked = await client.query("select change_sequence from projects where id=$1 for update", [project.projectId]);
      await stage(client, Number(locked.rows[0].change_sequence));
      await expect(client.query(`set constraints ${constraint} immediate`)).rejects.toMatchObject({ code: "23514", message: "estimate current state or active work-package ownership is invalid" });
    } finally { await client.query("rollback"); client.release(); }
  }

  it("rejects a missing exact current revision and lifecycle mirror mismatch", async () => {
    await rejectsGuard(async client => { await client.query("update estimates set current_revision_id=$2 where id=$1", [estimate.id, newUuidV7()]); });
    await rejectsGuard(async client => { await client.query("update estimates set lifecycle_state='RETIRED' where id=$1", [estimate.id]); });
  });

  it("rejects a future estimate revision even before the independent sequence guard fires", async () => {
    await rejectsGuard(async (client, sequence) => {
      const revision = newUuidV7();
      await client.query(`insert into estimate_revisions select (jsonb_populate_record(null::estimate_revisions,
        to_jsonb(r)||jsonb_build_object('id',$2::text,'revision_number',r.revision_number+1,'project_sequence',$3::bigint))).*
        from estimate_revisions r where id=$1`, [estimate.current_revision_id, revision, sequence + 1]);
      await client.query("update estimates set current_revision_id=$2 where id=$1", [estimate.id, revision]);
    });
  });

  it("rejects another estimate's otherwise valid pending revision before its deferred foreign key fires", async () => {
    await rejectsGuard(async (client, sequence) => {
      const revision = newUuidV7();
      await client.query(`insert into estimate_revisions select (jsonb_populate_record(null::estimate_revisions,
        to_jsonb(r)||jsonb_build_object('id',$3::text,'revision_number',r.revision_number+1,'project_sequence',$4::bigint))).*
        from estimates other join estimate_revisions r on r.project_id=other.project_id and r.id=other.current_revision_id
        where other.project_id=$1 and other.id<>$2 order by other.id limit 1`, [project.projectId, estimate.id, revision, sequence + 1]);
      await client.query("update estimates set current_revision_id=$2 where id=$1", [estimate.id, revision]);
      await client.query("update projects set change_sequence=$2 where id=$1", [project.projectId, sequence + 1]);
    });
  });

  it("retains immediate composite project/estimate/scope ownership enforcement", async () => {
    const client = await admin.connect();
    try {
      await client.query("begin");
      const locked = await client.query("select change_sequence from projects where id=$1 for update", [project.projectId]);
      await expect(client.query(`insert into estimate_revisions select (jsonb_populate_record(null::estimate_revisions,
        to_jsonb(r)||jsonb_build_object('id',$2::text,'revision_number',r.revision_number+1,'project_sequence',$3::bigint,
          'scope_item_id',(select scope_item_id from estimates where project_id=r.project_id and id<>r.estimate_id order by id limit 1)))).*
        from estimate_revisions r where id=$1`, [estimate.current_revision_id, newUuidV7(), Number(locked.rows[0].change_sequence) + 1]))
        .rejects.toMatchObject({ code: "23503", constraint: "estimate_revisions_estimate_scope_fk" });
    } finally { await client.query("rollback"); client.release(); }
  });

  it.each(["GROUP", "RETIRED"] as const)("rejects an active estimate after its owner changes to %s", async state => {
    await rejectsGuard(async (client, sequence) => {
      const revision = newUuidV7();
      await client.query(`insert into scope_item_revisions select (jsonb_populate_record(null::scope_item_revisions,
        to_jsonb(r)||jsonb_build_object('id',$2::text,'revision_number',r.revision_number+1,'project_sequence',$3::bigint,
          'node_type',case when $4='GROUP' then 'GROUP' else 'WORK_PACKAGE' end,
          'department_id',case when $4='GROUP' then null else r.department_id end,
          'lifecycle_state',case when $4='RETIRED' then 'RETIRED' else 'ACTIVE' end,
          'retired_reason',case when $4='RETIRED' then 'SCOPE_REMOVED' else null end))).*
        from scope_items item join scope_item_revisions r on r.project_id=item.project_id and r.id=item.current_revision_id where item.id=$1`,
      [estimate.scope_item_id, revision, sequence + 1, state]);
      await client.query("update scope_items set current_revision_id=$2,lifecycle_state=case when $3='RETIRED' then 'RETIRED'::lifecycle_state else 'ACTIVE'::lifecycle_state end where id=$1", [estimate.scope_item_id, revision, state]);
    }, "scope_estimate_ownership_valid");
  });

  it("keeps retired candidates in the scope-item caller's exact-pointer checks", async () => {
    await new PlanningService(drizzle({ client: app, schema })).retireEstimate({ projectId: project.projectId, actor,
      requestId: newUuidV7(), changeSetId: project.bootstrapChangeSetId, estimateId: estimate.id,
      baseRevisionId: estimate.current_revision_id, retiredReason: "SCOPE_REMOVED" });
    await rejectsGuard(async client => {
      await client.query("update estimates set current_revision_id=$2 where id=$1", [estimate.id, newUuidV7()]);
      await client.query("update scope_items set current_revision_id=current_revision_id where id=$1", [estimate.scope_item_id]);
    }, "scope_estimate_ownership_valid");
  });

  it.each(["historical-active", "future-retired", "missing-retired-with-active"] as const)("retired ownership guard rejects %s before independent deferred constraints", async corruption => {
    await rejectsGuard(async (client, sequence) => {
      if (corruption === "historical-active") {
        // The stable row stays retired; its old ACTIVE pointer must not be hidden
        // by candidate enumeration or masked by the terminal-retirement guard.
        await client.query("update estimates set current_revision_id=$2 where id=$1", [estimate.id, estimate.current_revision_id]);
      } else if (corruption === "future-retired") {
        const revision = newUuidV7();
        await client.query(`insert into estimate_revisions select (jsonb_populate_record(null::estimate_revisions,
          to_jsonb(r)||jsonb_build_object('id',$2::text,'revision_number',r.revision_number+1,'project_sequence',$3::bigint))).*
          from estimates e join estimate_revisions r on r.project_id=e.project_id and r.id=e.current_revision_id where e.id=$1`, [estimate.id, revision, sequence + 1]);
        await client.query("update estimates set current_revision_id=$2 where id=$1", [estimate.id, revision]);
      } else {
        // One valid active sibling must not conceal the invalid retired owner.
        // All temporary rows roll back, keeping the 12-estimate small fixture.
        const sibling = newUuidV7(), revision = newUuidV7();
        const current = (await client.query("select current_revision_id from estimates where id=$1", [estimate.id])).rows[0].current_revision_id;
        await client.query("insert into estimates(id,project_id,scope_item_id,current_revision_id) values($1,$2,$3,$4)", [sibling, project.projectId, estimate.scope_item_id, revision]);
        await client.query(`insert into estimate_revisions select (jsonb_populate_record(null::estimate_revisions,
          to_jsonb(r)||jsonb_build_object('id',$2::text,'estimate_id',$3::text,'revision_number',1,'project_sequence',$4::bigint,
            'lifecycle_state','ACTIVE','retired_reason',null))).* from estimate_revisions r where r.id=$1`, [current, revision, sibling, sequence + 1]);
        for (const table of ["estimate_components", "phase_allocations"]) {
          await client.query(`insert into ${table} select (jsonb_populate_record(null::${table},
            to_jsonb(r)||jsonb_build_object('id',uuidv7(),'estimate_revision_id',$2::text))).* from ${table} r where estimate_revision_id=$1`, [current, revision]);
        }
        await client.query("insert into estimate_revision_lookup_versions select project_id,$2,lookup_set_version_id from estimate_revision_lookup_versions where estimate_revision_id=$1", [current, revision]);
        await client.query("update projects set change_sequence=$2 where id=$1", [project.projectId, sequence + 1]);
        await client.query("update estimates set current_revision_id=$2 where id=$1", [estimate.id, newUuidV7()]);
      }
      await client.query("update scope_items set current_revision_id=current_revision_id where id=$1", [estimate.scope_item_id]);
    }, "scope_estimate_ownership_valid");
  });

  it.each(["forced-custom-stale", "normal"] as const)("imports, reads, edits and seals 3000 mixed estimates: %s", async mode => {
    app.options.options = mode === "normal" ? "-c statement_timeout=15000" : "-c plan_cache_mode=force_custom_plan -c statement_timeout=15000";
    // Set planning for already-open pool sessions too.
    const planningClient = await app.connect();
    await planningClient.query(`set plan_cache_mode=${mode === "normal" ? "auto" : "force_custom_plan"}`);
    planningClient.release();
    const databaseName = decodeURIComponent(new URL(process.env.TEST_DATABASE_URL!).pathname.slice(1));
    expect(databaseName).toMatch(/^scopesigma_.*(?:_test|_guard_check)[a-z0-9_]*$/);
    const controlledTables = ["scope_items", "scope_item_revisions", "estimates", "estimate_revisions",
      "baseline_scope_item_revisions", "baseline_estimate_revisions", "baseline_phase_revisions"];
    const changedOptions: string[] = [];
    try {
      for (const table of controlledTables) {
        const original = await admin.query("select reloptions from pg_class where oid=$1::regclass", [`public.${table}`]);
        expect((original.rows[0].reloptions as string[] | null)?.some(option => option.startsWith("autovacuum_enabled=")) ?? false).toBe(false);
        await admin.query(`alter table public.${table} set (autovacuum_enabled=false)`);
        changedOptions.push(table);
      }
    // The imported project is deliberately absent from these column statistics.
    // Its thousands of new rows become visible only inside the upcoming transaction.
    await admin.query("analyze projects,scope_items,scope_item_revisions,estimates,estimate_revisions,baseline_scope_item_revisions,baseline_estimate_revisions,baseline_phase_revisions");
    const stats = await admin.query("select reltuples::int as rows from pg_class where oid='estimates'::regclass");
    if (mode === "forced-custom-stale") expect(stats.rows[0].rows).toBe(12);
    if (mode === "forced-custom-stale") expect((await admin.query("select reltuples::int as rows from pg_class where oid='baseline_estimate_revisions'::regclass")).rows[0].rows).toBe(12);
    const large = await projectService.createProject({ actor, requestId: newUuidV7(), code: `M7-MIXED-${mode}`, name: "3000 mixed synthetic estimates" });
    const resource = await new PlanningService(drizzle({ client: app, schema })).createResourceType({ projectId: large.projectId, actor,
      requestId: newUuidV7(), changeSetId: large.bootstrapChangeSetId, key: "SW", name: "Software", sortOrder: 0 });
    const sequence = Number((await admin.query("select change_sequence from projects where id=$1", [large.projectId])).rows[0].change_sequence);
    const preview = createLargeSyntheticDataset();
    demandImport = { projectId: large.projectId, resourceId: resource.entityId };
    const previousCommits = commitDurations.length;
    const started = performance.now();
    const committed = await seedSyntheticProject(drizzle({ client: app, schema }), { projectId: large.projectId,
      actor, requestId: newUuidV7(), dataset: preview });
    const elapsed = performance.now() - started;
    expect(committed.committedSequence).toBe(sequence + 1);
    const importCommits = commitDurations.slice(previousCommits);
    console.info(`F-19 IMPORT ${mode}: ${elapsed.toFixed(1)} ms total; DB COMMIT ${importCommits[0]!.toFixed(1)} ms.`);
    expect(importCommits).toHaveLength(1);
    expect(importCommits[0]).toBeLessThan(F19_DATABASE_COMMIT_BUDGET_MS);
    const actual = await admin.query(`select count(*)::int as estimates,sum(r.expected_effort_hours)::text as expected,
      sum(r.quoted_effort_hours)::text as quoted,count(distinct r.model_version_id)::int as models
      from estimates e join estimate_revisions r on r.project_id=e.project_id and r.id=e.current_revision_id where e.project_id=$1`, [large.projectId]);
    expect(actual.rows[0]).toEqual({ estimates: 3000, expected: preview.summary.expectedEffortHours, quoted: preview.summary.quotedEffortHours, models: 2 });
    if (mode === "forced-custom-stale") expect((await admin.query("select reltuples::int as rows from pg_class where oid='estimates'::regclass")).rows[0].rows).toBe(12);
    const phase = (await admin.query(`select p.id,p.current_revision_id from phases p where p.project_id=$1 and exists
      (select 1 from scope_item_revision_resource_assignments a where a.project_id=p.project_id and a.phase_id=p.id) order by p.id limit 1`, [large.projectId])).rows[0];
    const rowsBefore = (await admin.query("select (select count(*) from scope_item_revisions where project_id=$1)::int as scopes,(select count(*) from estimate_revisions where project_id=$1)::int as estimates,(select count(*) from scope_item_revision_resource_assignments where project_id=$1)::int as assignments", [large.projectId])).rows[0];
    // One bootstrap root revision precedes the seeded dataset revision.
    expect(rowsBefore).toEqual({ scopes: 3032, estimates: 3000, assignments: 3000 });
    async function measureReads(label: string) {
      let q = queryCount, t = performance.now();
      const workspace = await new ScopeWorkspaceQueries(drizzle({ client: app, schema })).snapshot(large.projectId);
      const workspaceMs = performance.now()-t, workspaceQueries = queryCount-q;
      t = performance.now();
      const derived = deriveWorkspace(workspace,indexWorkspace(workspace.items),emptyFilters,[]);
      const dailyMs = performance.now()-t;
      q = queryCount; t = performance.now();
      const planning = await new PlanningQueries(drizzle({ client: app, schema })).fteDemand(large.projectId);
      const planningMs = performance.now()-t, planningQueries = queryCount-q;
      expect(planning.values).toEqual(derived.fteBuckets);
      // D-208 adds two constant reads: the department vocabulary and its converted-from index.
      // D-222 adds one constant read: the billing packages list at the snapshot sequence.
      expect(workspaceQueries).toBeLessThanOrEqual(23); expect(planningQueries).toBeLessThanOrEqual(8);
      expect(workspace.items.filter(i => i.nodeType === "WORK_PACKAGE")).toHaveLength(3000);
      expect(new Set(derived.fteBuckets.map(b => `${b.resourceTypeId}:${b.phaseId}`)).size).toBe(derived.fteBuckets.length);
      console.info(`D089 ${mode} ${label} reads: workspace ${workspaceMs.toFixed(1)} ms/${workspaceQueries} queries; Daily ${dailyMs.toFixed(1)} ms; planning ${planningMs.toFixed(1)} ms/${planningQueries} queries; ${derived.fteBuckets.length} stable buckets.`);
      return derived;
    }
    await measureReads("before");
    const beforePhaseCommits = commitDurations.length, phaseStarted = performance.now();
    await new PlanningService(drizzle({ client: app, schema })).revisePhase({ projectId: large.projectId, actor, requestId: newUuidV7(),
      changeSetId: large.bootstrapChangeSetId, phaseId: phase.id, baseRevisionId: phase.current_revision_id,
      patch: { workingDurationMinutes: "14400", name: "Revised working period" } });
    const phaseMs = performance.now()-phaseStarted, phaseCommit = commitDurations.slice(beforePhaseCommits);
    console.info(`F-19 PHASE_EDIT ${mode}: ${phaseMs.toFixed(1)} ms total; DB COMMIT ${phaseCommit[0]!.toFixed(1)} ms; no dependent revisions.`);
    expect(phaseCommit).toHaveLength(1); expect(phaseCommit[0]).toBeLessThan(F19_DATABASE_COMMIT_BUDGET_MS);
    const rowsAfter = (await admin.query("select (select count(*) from scope_item_revisions where project_id=$1)::int as scopes,(select count(*) from estimate_revisions where project_id=$1)::int as estimates,(select count(*) from scope_item_revision_resource_assignments where project_id=$1)::int as assignments", [large.projectId])).rows[0];
    expect(rowsAfter).toEqual(rowsBefore);
    const derivedAfter = await measureReads("after");
    expect(derivedAfter.fteBuckets.find(b => b.phaseId===phase.id)!.resourceDemandHours).not.toBeNull();
    // Reuse the populated mixed fixture and exercise the same service as HTTP
    // editing. Custom mode retains stale statistics; normal mode has fresh stats.
    if (mode === "normal") await admin.query("analyze projects,scope_items,scope_item_revisions,estimates,estimate_revisions,phases,phase_revisions,baseline_scope_item_revisions,baseline_estimate_revisions,baseline_phase_revisions");
    const editingDb = drizzle({ client: app, schema }), editing = new EditingService(editingDb);
    const beforeEdit = await new EditingQueries(editingDb).snapshot(large.projectId);
    const item = beforeEdit.items.find(i => i.estimate?.values.modelVersionId === definitions.modelVersionIds.directHours)!;
    const measuredEdit = async (label: string, command: Parameters<EditingService["execute"]>[1]) => {
      const before = commitDurations.length, start = performance.now();
      await editing.execute(large.projectId, command, actor);
      const totalMs = performance.now() - start, commits = commitDurations.slice(before);
      expect(commits).toHaveLength(1);
      console.info(`F-19 ${label} ${mode}: ${totalMs.toFixed(1)} ms total; DB COMMIT ${commits[0]!.toFixed(1)} ms.`);
      expect(totalMs).toBeLessThan(F19_EDIT_TOTAL_BUDGET_MS);
      expect(commits[0]).toBeLessThan(F19_EDIT_DATABASE_COMMIT_BUDGET_MS);
    };
    await measuredEdit("SCOPE_EDIT", { action: "scope.revise", requestId: newUuidV7(), changeSetId: large.bootstrapChangeSetId,
      scopeItemId: item.id, baseRevisionId: item.revisionId, patch: { title: "Single-item edit on 3000-item fixture", contractType: "EFFORT_BASED" } });
    await measuredEdit("ESTIMATE_EDIT", { action: "estimate.revise", requestId: newUuidV7(), changeSetId: large.bootstrapChangeSetId,
      estimateId: item.estimate!.id, baseRevisionId: item.estimate!.revisionId,
      patch: { inputsJson: { ...item.estimate!.values.inputsJson, commercialMode: "FIXED", commercialBufferRate: "0.3" } } });
    const afterEdit = await new EditingQueries(editingDb).snapshot(large.projectId), edited = afterEdit.items.find(i => i.id === item.id)!;
    expect(afterEdit.sequence).toBe(beforeEdit.sequence + 2);
    expect(edited.values.title).toBe("Single-item edit on 3000-item fixture");
    expect(edited.revisionNumber).toBe(item.revisionNumber + 1);
    expect(edited.estimate!.revisionNumber).toBe(item.estimate!.revisionNumber + 1);
    expect(edited.estimate!.expectedEffortHours).toBe(item.estimate!.expectedEffortHours);
    expect(edited.estimate!.commercialBufferHours).not.toBe(item.estimate!.commercialBufferHours);
    expect((await admin.query("select count(*)::int as n from scope_item_revisions where project_id=$1", [large.projectId])).rows[0].n).toBe(rowsBefore.scopes + 1);
    expect((await admin.query("select count(*)::int as n from estimate_revisions where project_id=$1", [large.projectId])).rows[0].n).toBe(rowsBefore.estimates + 1);
    const beforeBaselineCommits = commitDurations.length, baselineStarted = performance.now();
    const baseline = await new BaselineService(drizzle({ client: app, schema })).createBaseline({ projectId: large.projectId,
      actor, name: "Mixed 3000 stale-statistics baseline" });
    const baselineMs = performance.now() - baselineStarted;
    expect(baseline).toMatchObject({ scopeCount: 3031, estimateCount: 3000 });
    const baselineCommits = commitDurations.slice(beforeBaselineCommits);
    console.info(`F-19 BASELINE ${mode}: ${baselineMs.toFixed(1)} ms total; DB COMMIT ${baselineCommits[0]!.toFixed(1)} ms.`);
    expect(baselineCommits).toHaveLength(1);
    expect(baselineCommits[0]).toBeLessThan(F19_DATABASE_COMMIT_BUDGET_MS);
    expect(baselineMs).toBeLessThan(F19_BASELINE_TOTAL_BUDGET_MS);
    expect(Number((await admin.query("select count(*) from baseline_membership_seals where baseline_id=$1", [baseline.baselineId])).rows[0].count)).toBe(1);
    console.info(`D089 runtime: Node ${process.version}; ${(await admin.query("select version() as v")).rows[0].v}; fixture 3000 estimates/assignments, 3031 scopes, ${baseline.phaseCount} phases.`);
    } finally {
      demandImport = null;
      for (const table of changedOptions) await admin.query(`alter table public.${table} reset (autovacuum_enabled)`);
    }
  }, 180_000);
});
