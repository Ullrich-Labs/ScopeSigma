import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "./project-command-schemas";
import { createDatabasePool, type ScopeSigmaDatabase, type ScopeSigmaTransaction } from "@/db/client";
import { WRITE_PROTOCOL_WRITER_POOL_MAX } from "@/db/pool-limits";
import * as schema from "@/db/schema";
import type { EditingCommand, EditingMutationResult } from "@/contracts/editing";
import { refreshFixture } from "@/domain/project-refresh/fixtures";
import { newUuidV7 } from "@/shared/uuid";
import { isDatabaseUnavailable } from "./errors";
import { editingResponse } from "./editing-http";
import { baselineResponse } from "./baseline-http";
import { projectImportResponse } from "./project-import-http";
import { projectRefreshResponse } from "./project-refresh-http";
import { checkRecalculationParity } from "./recalculation-parity";
import { BaselineService } from "./baseline-service";
import { EditingQueries } from "./editing-queries";
import { EditingService } from "./editing-service";
import { createApprovedLegacyDefinitions } from "./legacy-definitions";
import { ProjectExportService } from "./project-export-service";
import { ProjectImportService } from "./project-import-service";
import { projectPurgeTables } from "@/shared/project-purge-tables";
import { ProjectRefreshService } from "./project-refresh-service";
import { ProjectService } from "./project-service";
import { PlanningService } from "./planning-service";
import { createTourPracticeProject } from "./tour-practice-service";
import { setProjectHidden } from "./project-visibility-service";
import { setProjectTemplate } from "./project-template-service";
import { localAccess } from "./project-access";
import { callDatabasePurge, readAdminDirectory } from "./admin-purge-database";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

// Each worker connection is identifiable independently of the observer/blocker.
// Poll actual PostgreSQL lock waits; never infer ordering from elapsed time.
const settledWriters = new WeakSet<Promise<unknown>>();
function startWriter<P extends Promise<unknown>>(pending: Promise<unknown>[], promise: P): P {
  pending.push(promise);
  // Attach both handlers immediately, while preserving the original rejection for assertions.
  void promise.then(() => settledWriters.add(promise), () => settledWriters.add(promise));
  return promise;
}
async function waitForLock(observer: Pool, applicationName: string, awaited: Promise<unknown>[], holder?: PoolClient, expectedQuery?: string) {
  const holderPid = holder ? (await holder.query("select pg_backend_pid() as pid")).rows[0].pid : undefined;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (awaited.some(writer => settledWriters.has(writer))) throw new Error(`Writer settled before its lock wait: ${applicationName}`);
    const { rows } = await observer.query(`select pid,query,pg_blocking_pids(pid) as blockers from pg_stat_activity
      where datname=current_database() and application_name=$1 and wait_event_type='Lock'
        and ($2::text is null or strpos(query,$2) > 0)`, [applicationName, expectedQuery ?? null]);
    if (rows.length >= awaited.length) {
      if (holderPid !== undefined && !rows.some(row => row.blockers.includes(holderPid))) {
        // A queued writer can own the tuple lock while waiting for the holder's transaction.
        // Follow that chain rather than requiring every waiter to block directly on the holder.
        const upstream = await observer.query(`with recursive blocking(pid) as (
          select unnest($1::int[]) union select unnest(pg_blocking_pids(pid)) from blocking
        ) select pid from blocking where pid=$2`, [rows.flatMap(row => row.blockers), holderPid]);
        expect(upstream.rows).toEqual([{ pid: holderPid }]);
      }
      return rows;
    }
  }
  throw new Error(`Did not observe ${awaited.length} blocked writer(s) for ${applicationName}${expectedQuery ? ` at ${expectedQuery}` : ""} within 10 s`);
}

const revisionTables = [
  ["scope_item_revisions", "scope_item_id", "project_sequence", "scope_items"],
  ["estimate_revisions", "estimate_id", "project_sequence", "estimates"],
  ["phase_revisions", "phase_id", "project_sequence", "phases"],
  ["tag_revisions", "tag_id", "change_sequence", "tags"],
  ["project_dimension_value_revisions", "dimension_value_id", "change_sequence", "project_dimension_values"],
  ["resource_type_revisions", "resource_type_id", "change_sequence", "resource_types"],
] as const;

describe.sequential("N5 mutation-family write protocol (restricted application role)", () => {
  let observer: Pool, writers: Pool, database: ScopeSigmaDatabase, projects: ProjectService, actor: Actor;
  const applicationName = "scopesigma-n5-writers", queries: string[] = [], poolErrors: Error[] = [];
  beforeAll(() => {
    observer = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    writers = createDatabasePool({ connectionString: process.env.APP_TEST_DATABASE_URL, application_name: applicationName, max: WRITE_PROTOCOL_WRITER_POOL_MAX }, error => poolErrors.push(error));
    database = drizzle({ client: writers, schema, logger: { logQuery(query) { queries.push(query); } } });
    projects = new ProjectService(database);
  });
  beforeEach(async () => {
    await observer.query("truncate users,calculation_model_families,lookup_sets restart identity cascade");
    actor = { ...await projects.ensureLocalUser({ externalKey: newUuidV7(), name: "N5 protocol author" }), assurance: "LOCAL_UNVERIFIED" };
    queries.length = 0; poolErrors.length = 0;
  });
  afterAll(async () => { await writers.end(); await observer.end(); });

  async function state(projectId: string, tx?: ScopeSigmaTransaction) {
    // Compare every project row, association, revision, receipt and audit, not only counts.
    const parts = ["'project', (select to_jsonb(p) from projects p where id=$1)", ...projectPurgeTables.map(table =>
      `'${table}', (select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) from ${table} t where project_id=$1)` )];
    const query = `select jsonb_build_object(${parts.join(",")}) as state`;
    if (tx) {
      const statement = sql.join(query.split("$1").map(part => sql.raw(part)), sql`${projectId}`);
      return (await tx.execute(statement)).rows[0]!.state;
    }
    return (await observer.query(query, [projectId])).rows[0].state;
  }
  async function sequence(projectId: string): Promise<number> {
    return Number((await observer.query("select change_sequence from projects where id=$1", [projectId])).rows[0].change_sequence);
  }
  async function lock(projectId: string) {
    const client = await observer.connect();
    await client.query("begin");
    await client.query("select id from projects where id=$1 for update", [projectId]);
    return client;
  }
  async function unlock(client: PoolClient) { await client.query("rollback"); client.release(); }
  async function emptyProject() {
    return projects.createProject({ actor, requestId: newUuidV7(), code: `N5-${newUuidV7()}`, name: "Protocol fixture" });
  }
  async function fixture() {
    const doc = refreshFixture(); doc.project.code = `N5-${newUuidV7()}`;
    const content = JSON.stringify(doc), importer = new ProjectImportService(database), preview = await importer.preview({ content });
    expect(preview.errors).toEqual([]);
    const imported = await importer.commit({ actor, requestId: newUuidV7(), content, code: doc.project.code, name: doc.project.name,
      sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map(w => w.id),
      changeSet: { reasonCode: "OTHER", internalReason: "N5 fixture" } });
    const change = await changeSet(imported.projectId);
    const ineligibleSets: string[] = [];
    await projects.runProjectMutation({ projectId: imported.projectId, actor, requestId: newUuidV7() }, "N5_ELIGIBILITY_FIXTURE", async (tx, seq) => {
      for (const closed of [true, false]) {
        const id = newUuidV7(); ineligibleSets.push(id);
        await tx.insert(schema.changeSets).values({ id, projectId: imported.projectId, createdSequence: seq, code: closed ? "CLOSED-MANUAL" : "IMPORT", sourceType: "MANUAL", reasonCode: "OTHER",
          internalReason: "N5 eligibility fixture", createdBy: actor.userId, actorAssurance: actor.assurance, createdAt: sql`transaction_timestamp()`, ...(closed ? { closedAt: sql`transaction_timestamp()` } : {}) });
        if (!closed) await projects.recordAuditEvent(tx, { projectId: imported.projectId, projectSequence: seq, changeSetId: id, eventType: "PROJECT_IMPORTED",
          subjectType: "PROJECT", subjectId: imported.projectId, subjectRevisionId: null, summaryJson: {}, actor });
      }
      return { entityType: "CHANGE_SET", entityId: ineligibleSets[0]! };
    });
    const prior = await new EditingQueries(database).snapshot(imported.projectId);
    const oldPhase = prior.phases.find(p => p.isCurrent && p.values.name === "Design")!;
    await new EditingService(database).execute(imported.projectId, { action: "phase.revise", requestId: newUuidV7(), changeSetId: change.entityId,
      phaseId: oldPhase.id, baseRevisionId: oldPhase.revisionId, patch: { notes: "N5 phase history" } }, actor);
    const context = await new EditingQueries(database).snapshot(imported.projectId);
    const currentPhase = context.phases.find(p => p.isCurrent && p.values.name === "Design")!;
    const oldX = context.items.find(i => i.values.title === "X")!;
    await new EditingService(database).execute(imported.projectId, { action: "scope.revise", requestId: newUuidV7(), changeSetId: change.entityId,
      scopeItemId: oldX.id, baseRevisionId: oldX.revisionId, patch: { contractType: "EFFORT_BASED", resourceAssignments: [{ resourceTypeId: context.resourceTypes[0]!.id,
        phaseId: currentPhase.id, phaseRevisionId: currentPhase.revisionId, assignmentUnits: "0.2", sortOrder: 0 }] } }, actor);
    const department = await projects.createDepartment({ projectId: imported.projectId, changeSetId: change.entityId, actor, requestId: newUuidV7(), name: "Software" });
    const snapshot = await new EditingQueries(database).snapshot(imported.projectId);
    const x = snapshot.items.find(i => i.values.title === "X")!, group = snapshot.items.find(i => i.values.title === "H")!;
    const phase = snapshot.phases.find(p => p.isCurrent && p.values.name === "Design")!;
    const resource = snapshot.resourceTypes[0]!;
    return { projectId: imported.projectId, changeSetId: change.entityId, snapshot, x, group, phase, resource, ineligibleSets, priorPhaseRevisionId: oldPhase.revisionId, departmentId: department.entityId };
  }
  function changeSet(projectId: string, requestId = newUuidV7()) {
    return projects.createChangeSet({ projectId, actor, requestId, sourceType: "MANUAL", reasonCode: "OTHER", internalReason: "Concurrent manual work" });
  }
  function assertFirstLock() {
    const reversedIndex = [...queries].reverse().findIndex(q => q.startsWith("begin"));
    const begin = reversedIndex < 0 ? -1 : queries.length - 1 - reversedIndex;
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(queries[begin]).toContain("read committed");
    expect(queries[begin + 1]).toContain("lock_timeout");
    expect(queries[begin + 2]).toMatch(/select .* from "projects" .* for update$/);
  }
  type ProjectState = Awaited<ReturnType<typeof state>>;
  async function ownChangeSet(projectId: string, seq: number, sourceType: string) {
    const sets = (await observer.query("select id,source_type from change_sets where project_id=$1 and created_sequence=$2 order by id", [projectId, seq])).rows;
    expect(sets).toHaveLength(1);
    expect(sets[0].source_type).toBe(sourceType);
    return sets[0].id as string;
  }
  async function assertCommit(projectId: string, seq: number, requestId: string, changeSetId: string, before?: ProjectState, needsRevision = false) {
    const receipts = (await observer.query("select request_id,committed_sequence from project_mutation_requests where project_id=$1 and committed_sequence=$2", [projectId, seq])).rows;
    expect(receipts).toEqual([{ request_id: requestId, committed_sequence: String(seq) }]);
    expect((await observer.query("select request_id from project_mutation_requests where request_id=$1", [requestId])).rows).toEqual([{ request_id: requestId }]);
    const audits = (await observer.query("select project_sequence,created_by,change_set_id from audit_events where project_id=$1 and project_sequence=$2", [projectId, seq])).rows;
    expect(audits.length).toBeGreaterThan(0);
    for (const audit of audits) expect(audit).toEqual({ project_sequence: String(seq), created_by: actor.userId, change_set_id: changeSetId });
    let revisionCount = 0;
    for (const [table, entity, seqColumn, stable] of revisionTables) {
      expect((await observer.query(`select ${entity} from ${table} where project_id=$1 group by ${entity},${seqColumn} having count(*)>1`, [projectId])).rows).toEqual([]);
      const revisions = (await observer.query(`select r.*, s.current_revision_id from ${table} r join ${stable} s on s.project_id=r.project_id and s.id=r.${entity}
        where r.project_id=$1 and r.${seqColumn}=$2`, [projectId, seq])).rows;
      revisionCount += revisions.length;
      for (const revision of revisions) {
        expect(Number(revision[seqColumn])).toBe(seq);
        expect(revision.current_revision_id).toBe(revision.id);
        expect(revision.change_set_id).toBe(changeSetId);
        if (before) {
          expect(before[table].some((old: { id: string }) => old.id === revision.id)).toBe(false);
          const old = before[stable].find((old: { id: string }) => old.id === revision[entity]);
          if (old) expect(old.current_revision_id).not.toBe(revision.id);
        }
      }
      // Catch a newly inserted revision with an incorrect sequence as well.
      if (before || seq === 1) {
        const after = (await observer.query(`select id,${seqColumn} as seq from ${table} where project_id=$1`, [projectId])).rows;
        const prior = before?.[table] ?? [];
        for (const revision of after.filter(row => !prior.some((old: { id: string }) => old.id === row.id))) {
          expect(Number(revision.seq)).toBe(seq);
        }
      }
    }
    if (needsRevision) expect(revisionCount).toBeGreaterThan(0);
  }

  // N9 reuses N5's complete state and commit checks. EXCLUSIVE permits the
  // receipt lookup (ACCESS SHARE) but blocks its INSERT, after the other writes.
  it.each(["editing", "baseline", "transfer", "refresh"] as const)("N9 %s: connection dies after writes, rolls back completely, recovers and replays", async family => {
    const f = await fixture();
    const projectId = f.projectId, requestId = newUuidV7(), seq = await sequence(projectId);
    let run: () => Promise<unknown>;
    let respond = editingResponse;
    let changeSetId: string | undefined;
    if (family === "editing") {
      const item = (await new EditingQueries(database).snapshot(projectId)).items[0]!;
      changeSetId = (f as Awaited<ReturnType<typeof fixture>>).changeSetId;
      run = () => new EditingService(database).execute(projectId, { action: "scope.revise", requestId,
        changeSetId: changeSetId!, scopeItemId: item.id, baseRevisionId: item.revisionId, patch: { title: "N9 changed" } }, actor);
    } else if (family === "baseline") {
      respond = baselineResponse;
      run = () => new BaselineService(database).createBaseline({ projectId, actor, name: "N9 snapshot", observedSequence: seq });
    } else if (family === "transfer") {
      respond = projectImportResponse;
      const doc = refreshFixture(); doc.project.code = `N9-${newUuidV7()}`;
      const content = JSON.stringify(doc), service = new ProjectImportService(database), p = await service.preview({ content });
      run = () => service.commit({ actor, requestId, content, code: doc.project.code, name: doc.project.name, sha256: p.sha256, fingerprint: p.fingerprint,
        acknowledgedWarningIds: p.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "N9 transfer" } });
    } else {
      respond = projectRefreshResponse;
      const doc = (await new ProjectExportService(database).export(projectId)).document; doc.scope!.title = "N9 refreshed";
      const content = JSON.stringify(doc), service = new ProjectRefreshService(database), p = await service.preview(projectId, { content });
      run = () => service.commit({ projectId, actor, requestId, content, sha256: p.sha256, fingerprint: p.fingerprint,
        observedSequence: p.observedSequence, resolutions: p.resolutions, acknowledgedWarningIds: p.warnings.map(w => w.id),
        changeSet: { reasonCode: "OTHER", internalReason: "N9 refresh" } });
    }
    const before = await state(projectId);
    const allBefore = (await observer.query("select id from projects order by id")).rows;
    const held = await observer.connect();
    const pending: Promise<unknown>[] = [];
    await held.query("begin");
    await held.query(`lock table ${family === "baseline" ? "baseline_scope_item_revisions" : "project_mutation_requests"} in exclusive mode`);
    try {
      const attempt = startWriter(pending, respond(run));
      const waiting = await waitForLock(observer, applicationName, [attempt], held);
      expect(waiting).toHaveLength(1);
      expect(waiting[0].query).toMatch(/^insert into/);
      expect((await observer.query("select pg_terminate_backend($1) as terminated", [waiting[0].pid])).rows).toEqual([{ terminated: true }]);
      const response = await attempt;
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body).toMatchObject({ error: { retryable: true, message: expect.any(String) } });
      expect(JSON.stringify(body)).not.toMatch(/stack|insert into|Connection terminated/i);
    } finally { await unlock(held); await Promise.allSettled(pending); }
    expect(await state(projectId)).toEqual(before);
    expect((await observer.query("select id from projects order by id")).rows).toEqual(allBefore);
    expect((await observer.query("select count(*)::int as count from project_mutation_requests where request_id=$1", [requestId])).rows[0].count).toBe(0);
    expect((await checkRecalculationParity(database)).totals.mismatches).toBe(0);
    // Recovery on the same pool. Discard this successful response to model a
    // committed transaction whose HTTP response never reached the caller.
    const committed = await run() as { projectId?: string; baselineId?: string; committedSequence: number };
    if (family === "baseline") {
      // Baselines have no request id / receipt in V0. A repeat is a clear 409,
      // with the existing baseline id, and cannot create another snapshot.
      const saved = await state(projectId);
      const repeated = await respond(run);
      expect(repeated.status).toBe(409);
      expect(await repeated.json()).toMatchObject({ error: { details: { baselineId: committed.baselineId } } });
      expect(await state(projectId)).toEqual(saved);
    } else {
      const committedProject = committed.projectId ?? projectId;
      const committedSeq = family === "transfer" ? 1 : seq + 1;
      const setId = changeSetId ?? await ownChangeSet(committedProject, committedSeq, "MANUAL");
      await assertCommit(committedProject, committedSeq, requestId, setId, family === "transfer" ? undefined : before, true);
      const saved = await state(committedProject);
      expect(await run()).toMatchObject({ committedSequence: committedSeq, replayed: true });
      expect(await state(committedProject)).toEqual(saved);
    }
    expect((await checkRecalculationParity(database)).totals.mismatches).toBe(0);
    expect(poolErrors.length).toBeGreaterThan(0);
    for (const error of poolErrors) expect(isDatabaseUnavailable(error)).toBe(true);
  }, 20_000);

  type Fixture = Awaited<ReturnType<typeof fixture>>;
  type DirectCommand = {
    [K in "createTag" | "createDimension" | "createDimensionValue"]: Omit<Parameters<ProjectService[K]>[0], "projectId" | "actor"> & { action: K }
  }["createTag" | "createDimension" | "createDimensionValue"] | {
    [K in "createResourceType" | "retireEstimate"]: Omit<Parameters<PlanningService[K]>[0], "projectId" | "actor"> & { action: K }
  }["createResourceType" | "retireEstimate"];
  type MutationCommand = Exclude<EditingCommand, { action: "estimate.preview" | "retirement.preview" }> | DirectCommand;
  type EditingCase = { name: string; command: (f: Fixture) => MutationCommand; stale?: (c: MutationCommand, f: Fixture) => MutationCommand };
  const phaseValues = { parentPhaseId: null, phaseCode: null, name: "New phase", sortOrder: 4, startDate: null, finishDate: null, workingDurationMinutes: null, calendarName: null, notes: null, endsWithMilestone: false, milestoneLabel: null };
  const identity = (f: Fixture) => ({ requestId: newUuidV7(), changeSetId: f.changeSetId });
  const staleBase = (c: MutationCommand) => ({ ...c, baseRevisionId: newUuidV7() }) as MutationCommand;
  const cases: EditingCase[] = [
    { name: "changeSet.create", command: () => ({ action: "changeSet.create", requestId: newUuidV7(), code: "N5", reasonCode: "OTHER", internalReason: "Protocol test", customerExplanation: null }) },
    { name: "scope.create", command: f => ({ ...identity(f), action: "scope.create", values: { ...f.x.values, title: "Added work", sortOrder: 5, outlineCode: null, departmentId: f.departmentId,
      resourceAssignments: [{ resourceTypeId: f.resource.id, phaseId: f.phase.id, phaseRevisionId: f.phase.revisionId, assignmentUnits: "0.2", sortOrder: 0 }] } }),
      stale: (c, f) => { const cmd = c as Extract<EditingCommand, { action: "scope.create" }>; return { ...cmd, values: { ...cmd.values, resourceAssignments: cmd.values.resourceAssignments.map(r => ({ ...r, phaseRevisionId: f.priorPhaseRevisionId })) } }; } },
    { name: "scope.revise", command: f => ({ ...identity(f), action: "scope.revise", scopeItemId: f.x.id, baseRevisionId: f.x.revisionId,
      patch: { title: "Revised work", resourceAssignments: [{ resourceTypeId: f.resource.id, phaseId: f.phase.id, phaseRevisionId: f.phase.revisionId, assignmentUnits: "1.2", sortOrder: 0 }] } }), stale: staleBase },
    { name: "scope.retire", command: f => ({ ...identity(f), action: "scope.retire", rootScopeItemId: f.group.id,
      baseRevisionIds: { [f.group.id]: f.group.revisionId, [f.x.id]: f.x.revisionId }, baseEstimateRevisionIds: { [f.x.estimate!.id]: f.x.estimate!.revisionId }, retiredReason: "SCOPE_REMOVED" }),
      stale: c => { const cmd = c as Extract<EditingCommand, { action: "scope.retire" }>; return { ...cmd, baseRevisionIds: Object.fromEntries(Object.keys(cmd.baseRevisionIds).map(id => [id, newUuidV7()])) }; } },
    { name: "phase.create", command: f => ({ ...identity(f), action: "phase.create", values: phaseValues }) },
    { name: "phase.revise", command: f => ({ ...identity(f), action: "phase.revise", phaseId: f.phase.id, baseRevisionId: f.phase.revisionId, patch: { name: "Revised design" } }), stale: staleBase },
    { name: "estimate.create", command: f => ({ ...identity(f), action: "estimate.create", scopeItemId: f.x.id,
      values: { ...f.x.estimate!.values, allocations: f.x.estimate!.values.allocations.map(a => ({ ...a, phaseRevisionId: f.phase.revisionId })) } }),
      stale: (c, f) => { const cmd = c as Extract<EditingCommand, { action: "estimate.create" }>; return { ...cmd, values: { ...cmd.values, allocations: cmd.values.allocations.map(a => ({ ...a, phaseRevisionId: f.priorPhaseRevisionId })) } }; } },
    { name: "estimate.revise", command: f => ({ ...identity(f), action: "estimate.revise", estimateId: f.x.estimate!.id, baseRevisionId: f.x.estimate!.revisionId,
      patch: { inputsJson: { ...f.x.estimate!.values.inputsJson, directEffortHours: "12" }, allocations: f.x.estimate!.values.allocations.map(a => ({ ...a, phaseRevisionId: f.phase.revisionId, hours: "12" })) } }), stale: staleBase },
    { name: "projectSetup.add", command: f => ({ ...identity(f), action: "projectSetup.add", values: { tags: [{ category: "FEATURE", name: "Added tag" }], resourceTypes: [], dimensions: [], dimensionValues: [], departments: [] } }) },
    { name: "vocabulary.rename", command: f => ({ ...identity(f), action: "vocabulary.rename", kind: "TAG", id: f.snapshot.tags[0]!.id, baseRevisionId: f.snapshot.tags[0]!.currentRevisionId ?? null, name: "Renamed tag" }), stale: staleBase },
    { name: "vocabulary.retire", command: f => ({ ...identity(f), action: "vocabulary.retire", kind: "TAG", id: f.snapshot.tags[0]!.id, baseRevisionId: f.snapshot.tags[0]!.currentRevisionId ?? null }), stale: staleBase },
    { name: "ProjectService.createTag", command: f => ({ ...identity(f), action: "createTag", category: "FEATURE", name: "Direct tag" }) },
    { name: "ProjectService.createDimension", command: f => ({ ...identity(f), action: "createDimension", key: "direct", name: "Direct dimension", isMultiValue: false }) },
    { name: "ProjectService.createDimensionValue", command: f => ({ ...identity(f), action: "createDimensionValue", dimensionId: f.snapshot.dimensions[0]!.id, key: "direct", label: "Direct value", sortOrder: 3 }) },
    { name: "PlanningService.createResourceType", command: f => ({ ...identity(f), action: "createResourceType", key: "direct", name: "Direct resource", sortOrder: 3 }) },
    { name: "PlanningService.retireEstimate", command: f => ({ ...identity(f), action: "retireEstimate", estimateId: f.x.estimate!.id, baseRevisionId: f.x.estimate!.revisionId, retiredReason: "SCOPE_REMOVED" }), stale: staleBase },
  ];

  it.each(cases)("$name: lock first, timeout rollback, queued commits, replay and cross-project conflict", async row => {
    const f = await fixture();
    // Give estimate.create an unestimated leaf while retaining allocations in its command.
    const command = row.command(f);
    if (command.action === "estimate.create") {
      const leaf = await projects.createWorkPackage({ projectId: f.projectId, actor, requestId: newUuidV7(), changeSetId: f.changeSetId,
        parentScopeItemId: f.group.id, sortOrder: 7, title: "Unestimated leaf" });
      command.scopeItemId = leaf.entityId;
    }
    let timeoutMs = 100;
    const run = (cmd = command, projectId = f.projectId, attribution = actor) => {
      const input = { ...cmd, projectId, actor: attribution }, direct = new ProjectService(database, { lockTimeoutMs: timeoutMs }), planning = new PlanningService(database, { lockTimeoutMs: timeoutMs });
      switch (input.action) {
        case "createTag": return direct.createTag(input);
        case "createDimension": return direct.createDimension(input);
        case "createDimensionValue": return direct.createDimensionValue(input);
        case "createResourceType": return planning.createResourceType(input);
        case "retireEstimate": return planning.retireEstimate(input);
        default: return new EditingService(database, { lockTimeoutMs: timeoutMs }).execute(projectId, cmd, attribution) as Promise<EditingMutationResult>;
      }
    };
    const before = await state(f.projectId), seq = await sequence(f.projectId);
    if (row.stale) {
      // A valid UUID that is not current must be rejected atomically.
      await expect(run(row.stale(command, f))).rejects.toMatchObject({ httpStatus: 409 });
      expect(await state(f.projectId)).toEqual(before);
    }
    // Every manual command that accepts a Change Set must reject closed and file sets.
    if ("changeSetId" in command) {
      const fileSet = (await observer.query("select id from change_sets where project_id=$1 and code='IMPORT' order by created_sequence,id", [f.projectId])).rows[0].id;
      for (const changeSetId of [fileSet, ...f.ineligibleSets]) {
        await expect(run({ ...command, changeSetId })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
        expect(await state(f.projectId)).toEqual(before);
      }
    }
    const held = await lock(f.projectId), pending: Promise<unknown>[] = [];
    try {
      queries.length = 0;
      await expect(run()).rejects.toMatchObject({ code: "PROJECT_LOCK_TIMEOUT", httpStatus: 503, retryable: true });
      assertFirstLock();
      expect(await state(f.projectId)).toEqual(before);
      timeoutMs = 2000;
      const first = startWriter(pending, run()); await waitForLock(observer, applicationName, [first], held);
      const secondId = newUuidV7();
      const sameBase = ["scope.revise", "phase.revise", "estimate.revise", "vocabulary.rename", "vocabulary.retire"].includes(command.action);
      const second = startWriter(pending, sameBase ? run({ ...command, requestId: secondId }) : changeSet(f.projectId, secondId));
      await waitForLock(observer, applicationName, [first, second], held);
      const replay = startWriter(pending, run());
      await waitForLock(observer, applicationName, [first, second, replay], held);
      await held.query("commit");
      const committed = await first;
      expect(committed).toMatchObject({ committedSequence: seq + 1, replayed: false });
      expect(await replay).toMatchObject({ committedSequence: seq + 1, replayed: true });
      const afterFirst = await state(f.projectId);
      if (sameBase) {
        await expect(second).rejects.toMatchObject({ code: "STALE_REVISION", httpStatus: 409 });
        expect(await state(f.projectId)).toEqual(afterFirst);
        expect(await sequence(f.projectId)).toBe(seq + 1);
        expect((await observer.query("select request_id from project_mutation_requests where request_id=$1", [secondId])).rows).toEqual([]);
      } else {
        expect(await second).toMatchObject({ committedSequence: seq + 2 });
        expect(await sequence(f.projectId)).toBe(seq + 2);
        await assertCommit(f.projectId, seq + 2, secondId, await ownChangeSet(f.projectId, seq + 2, "MANUAL"));
      }
      const needsRevision = ["scope.create", "scope.revise", "scope.retire", "phase.create", "phase.revise", "estimate.create", "estimate.revise", "retireEstimate", "vocabulary.rename", "vocabulary.retire"].includes(command.action);
      await assertCommit(f.projectId, seq + 1, command.requestId, "changeSetId" in command ? command.changeSetId : committed.entityId, before, needsRevision);
      if (["createTag", "createDimensionValue", "createResourceType"].includes(command.action)) {
        const stable = command.action === "createTag" ? "tags" : command.action === "createDimensionValue" ? "project_dimension_values" : "resource_types";
        const savedDefinition = (await observer.query(`select current_revision_id from ${stable} where project_id=$1 and id=$2`, [f.projectId, committed.entityId])).rows;
        expect(savedDefinition).toEqual([{ current_revision_id: null }]); // initial definition; rename/retire introduce revisions
      }
      if (command.action === "estimate.revise") {
        const savedItem = (await new EditingQueries(database).snapshot(f.projectId)).items.find(i => i.id === f.x.id)!;
        expect(savedItem.values.resourceAssignments).toEqual(f.x.values.resourceAssignments);
        expect(savedItem.estimate!.values.allocations.map(a => a.hours)).toEqual(["12.000000"]);
      }
      if (command.action === "scope.retire") {
        const scopes = (await observer.query("select scope_item_id from scope_item_revisions where project_id=$1 and project_sequence=$2", [f.projectId, seq + 1])).rows;
        expect(scopes.map(r => r.scope_item_id).sort()).toEqual([f.group.id, f.x.id].sort());
        expect((await observer.query("select estimate_id from estimate_revisions where project_id=$1 and project_sequence=$2", [f.projectId, seq + 1])).rows).toEqual([{ estimate_id: f.x.estimate!.id }]);
      }
    } finally { await unlock(held); await Promise.allSettled(pending); }
    const saved = await state(f.projectId);
    expect(await run()).toMatchObject({ committedSequence: seq + 1, replayed: true });
    await expect(run(command, f.projectId, { ...actor, userId: newUuidV7() })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", httpStatus: 409 });
    expect(await state(f.projectId)).toEqual(saved);
    const other = await emptyProject(), otherBefore = await state(other.projectId);
    await expect(run(command, other.projectId)).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", httpStatus: 409 });
    expect(await state(other.projectId)).toEqual(otherBefore);
  }, 20_000);

  it.each(["visibility", "refresh commit"] as const)("%s: serializes, times out atomically, rejects stale state, and replays across projects safely", async family => {
    const f = await fixture(), projectId = f.projectId;
    const requestId = newUuidV7(), seq = await sequence(projectId);
    let timeoutMs = 100;
    let run: (projectId?: string, attribution?: Actor) => Promise<{ committedSequence: number; replayed: boolean }>;
    let stale: () => Promise<unknown>;
    if (family === "visibility") {
      run = (id = projectId, attribution = actor) => setProjectHidden(database, { projectId: id, actor: attribution, requestId, hidden: true, expectedHidden: false }, { lockTimeoutMs: timeoutMs });
      stale = () => setProjectHidden(database, { projectId, actor, requestId, hidden: false, expectedHidden: true });
    } else {
      const doc = (await new ProjectExportService(database).export(projectId)).document;
      doc.scope!.title = "Refreshed root";
      const content = JSON.stringify(doc), service = new ProjectRefreshService(database, { lockTimeoutMs: 2000 }), p = await service.preview(projectId, { content });
      expect(p.errors).toEqual([]);
      const input = { projectId, actor, requestId, content, sha256: p.sha256, fingerprint: p.fingerprint, observedSequence: p.observedSequence,
        resolutions: p.resolutions, acknowledgedWarningIds: p.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER" as const, internalReason: "N5 refresh" } };
      run = (id = projectId, attribution = actor) => new ProjectRefreshService(database, { lockTimeoutMs: timeoutMs }).commit({ ...input, projectId: id, actor: attribution });
      stale = () => service.commit({ ...input, observedSequence: 0 });
    }
    const before = await state(projectId);
    await expect(stale()).rejects.toMatchObject({ httpStatus: 409 }); expect(await state(projectId)).toEqual(before);
    const held = await lock(projectId), pending: Promise<unknown>[] = [];
    try {
      queries.length = 0;
      await expect(run()).rejects.toMatchObject({ code: "PROJECT_LOCK_TIMEOUT", httpStatus: 503, retryable: true });
      assertFirstLock(); expect(await state(projectId)).toEqual(before);
      timeoutMs = 2000;
      const first = startWriter(pending, run()); await waitForLock(observer, applicationName, [first], held);
      const secondId = newUuidV7(), second = startWriter(pending, changeSet(projectId, secondId));
      await waitForLock(observer, applicationName, [first, second], held);
      const replay = startWriter(pending, run());
      await waitForLock(observer, applicationName, [first, second, replay], held); await held.query("commit");
      expect(await first).toMatchObject({ committedSequence: seq + 1, replayed: false });
      expect(await second).toMatchObject({ committedSequence: seq + 2 });
      expect(await replay).toMatchObject({ committedSequence: seq + 1, replayed: true });
      await assertCommit(projectId, seq + 2, secondId, await ownChangeSet(projectId, seq + 2, "MANUAL"));
    } finally { await unlock(held); await Promise.allSettled(pending); }
    expect(await sequence(projectId)).toBe(seq + 2);
    const result = await run(); expect(result).toMatchObject({ committedSequence: seq + 1, replayed: true });
    await assertCommit(projectId, seq + 1, requestId, await ownChangeSet(projectId, seq + 1, family === "visibility" ? "SYSTEM" : "MANUAL"), before, family !== "visibility");
    const saved = await state(projectId);
    expect(await run()).toEqual({ ...result, replayed: true });
    await expect(run(projectId, { ...actor, userId: newUuidV7() })).rejects.toMatchObject({ httpStatus: 409, code: "IDEMPOTENCY_KEY_REUSED" });
    expect(await state(projectId)).toEqual(saved);
    const other = await emptyProject(), otherBefore = await state(other.projectId);
    await expect(run(other.projectId)).rejects.toMatchObject({ httpStatus: 409, code: "IDEMPOTENCY_KEY_REUSED" });
    expect(await state(other.projectId)).toEqual(otherBefore);
  }, 20_000);

  it("baseline create: locks first, captures a queued writer's exact revision and sequence, rejects stale/duplicate snapshots without working-state writes", async () => {
    const f = await fixture(), seq = await sequence(f.projectId), baseline = new BaselineService(database, { lockTimeoutMs: 100 });
    const input = { projectId: f.projectId, actor, name: "Protocol snapshot", observedSequence: seq };
    const before = await state(f.projectId), held = await lock(f.projectId), pending: Promise<unknown>[] = [];
    const requestId = newUuidV7();
    // Record the writer's complete expected state inside its transaction, independently of the baseline attempt.
    let afterWriter!: ProjectState;
    let created!: Awaited<ReturnType<BaselineService["createBaseline"]>>;
    const writerDatabase = new Proxy(database, { get(target, key, receiver) {
      if (key !== "transaction") return Reflect.get(target, key, receiver);
      return (action: Parameters<ScopeSigmaDatabase["transaction"]>[0], options: Parameters<ScopeSigmaDatabase["transaction"]>[1]) =>
        target.transaction(async tx => { const result = await action(tx); afterWriter = await state(f.projectId, tx); return result; }, options);
    } });
    try {
      queries.length = 0;
      await expect(baseline.createBaseline(input)).rejects.toMatchObject({ code: "PROJECT_LOCK_TIMEOUT", httpStatus: 503, retryable: true });
      assertFirstLock(); expect(await state(f.projectId)).toEqual(before);
      const writer = startWriter(pending, new ProjectService(writerDatabase).reviseScopeItem({ projectId: f.projectId, actor, requestId, changeSetId: f.changeSetId,
        scopeItemId: f.x.id, baseRevisionId: f.x.revisionId, patch: { title: "Captured queued revision" } }));
      await waitForLock(observer, applicationName, [writer], held);
      const capture = startWriter(pending, new BaselineService(database).createBaseline({ ...input, observedSequence: seq + 1 }));
      await waitForLock(observer, applicationName, [writer, capture], held); await held.query("commit");
      expect(await writer).toMatchObject({ committedSequence: seq + 1 });
      created = await capture;
      expect(created.snapshotSequence).toBe(seq + 1);
    } finally { await unlock(held); await Promise.allSettled(pending); }
    await assertCommit(f.projectId, seq + 1, requestId, f.changeSetId, before, true);
    const workingState = (snapshot: ProjectState) => Object.fromEntries(Object.entries(snapshot).filter(([table]) => table !== "baselines" && !table.startsWith("baseline_")));
    const newRevision = (await observer.query("select current_revision_id from scope_items where project_id=$1 and id=$2", [f.projectId, f.x.id])).rows[0].current_revision_id;
    expect(newRevision).not.toBe(f.x.revisionId);
    const saved = await state(f.projectId);
    expect(workingState(saved)).toEqual(workingState(afterWriter));
    expect(saved.baseline_scope_item_revisions.filter((row: { scope_item_id: string }) => row.scope_item_id === f.x.id))
      .toEqual([{ project_id: f.projectId, baseline_id: created.baselineId, scope_item_id: f.x.id, scope_item_revision_id: newRevision }]);
    await expect(baseline.createBaseline(input)).rejects.toMatchObject({ httpStatus: 409, code: "STALE_REVISION" });
    expect(await state(f.projectId)).toEqual(saved);
    await expect(baseline.createBaseline({ ...input, observedSequence: seq + 1 })).rejects.toMatchObject({ httpStatus: 409 });
    expect(await state(f.projectId)).toEqual(saved);
  }, 20_000);

  it.each(["shared mutation", "visibility", "createProject", "importProject"] as const)("F-16 %s: global request-ID race rolls back the loser after its receipt unique-index wait", async family => {
    const a = await emptyProject(), b = await emptyProject(), requestId = newUuidV7(), beforeB = await state(b.projectId);
    const code = `N5-LOSER-${newUuidV7()}`, importer = new ProjectImportService(database), doc = refreshFixture(); doc.project.code = code;
    const content = JSON.stringify(doc), preview = await importer.preview({ content });
    const contend = () => {
      if (family === "visibility") return setProjectHidden(database, { projectId: b.projectId, actor, requestId, hidden: true, expectedHidden: false });
      if (family === "createProject") return projects.createProject({ actor, requestId, code, name: "Losing creation" });
      if (family === "importProject") return importer.commit({ actor, requestId, code, name: doc.project.name, content, sha256: preview.sha256, fingerprint: preview.fingerprint,
        acknowledgedWarningIds: preview.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Losing import" } });
      return changeSet(b.projectId, requestId);
    };
    let signalInserted!: () => void, release!: () => void;
    const inserted = new Promise<void>(resolve => { signalInserted = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const heldDatabase = new Proxy(database, { get(target, key, receiver) {
      if (key !== "transaction") return Reflect.get(target, key, receiver);
      return (action: Parameters<ScopeSigmaDatabase["transaction"]>[0], options: Parameters<ScopeSigmaDatabase["transaction"]>[1]) =>
        target.transaction(async tx => { const result = await action(tx); signalInserted(); await released; return result; }, options);
    } });
    const pending: Promise<unknown>[] = [];
    const winner = startWriter(pending, new ProjectService(heldDatabase).createChangeSet({ projectId: a.projectId, actor, requestId, sourceType: "MANUAL", reasonCode: "OTHER", internalReason: "Winner" }));
    try {
      await Promise.race([inserted, winner.then(() => { throw new Error("Winner completed before receipt barrier"); })]);
      const loser = startWriter(pending, contend());
      // A transient earlier lock is not evidence of waiting on the receipt.
      const receiptInsert = 'insert into "project_mutation_requests"';
      const blocked = await waitForLock(observer, applicationName, [loser], undefined, receiptInsert);
      expect(blocked.some(row => row.query.includes(receiptInsert))).toBe(true);
      release(); const committed = await winner;
      await assertCommit(a.projectId, committed.committedSequence, requestId, committed.entityId);
      await expect(loser).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", httpStatus: 409, details: { requestId } });
      expect(await state(b.projectId)).toEqual(beforeB);
      expect((await observer.query("select id from projects where code=$1", [code])).rows).toEqual([]);
    } finally { release(); await Promise.allSettled(pending); }
  }, 20_000);

  // #234: every entry point emits the protocol in the same order; the visibility flag
  // changes only in the sequence UPDATE (ADR-049) and a new project moves from 0 to 1.
  it.each(["changeSet", "visibility", "createProject", "templateProject", "importProject"] as const)("%s: shares the protocol statement order", async family => {
    const requestId = newUuidV7();
    const base = family === "changeSet" || family === "visibility" ? await emptyProject() : undefined;
    let template: string | undefined;
    if (family === "templateProject") {
      const source = await emptyProject();
      await setProjectTemplate(database, localAccess, { projectId: source.projectId, actor, requestId: newUuidV7(), baseRevisionId: null, isTemplate: true });
      template = source.projectId;
    }
    const doc = refreshFixture(); doc.project.code = `N5-ORDER-${newUuidV7()}`;
    const content = JSON.stringify(doc), preview = family === "importProject" ? await new ProjectImportService(database).preview({ content }) : undefined;
    const run = async () => {
      if (family === "changeSet") return changeSet(base!.projectId, requestId);
      if (family === "visibility") return setProjectHidden(database, { projectId: base!.projectId, actor, requestId, hidden: true, expectedHidden: false });
      if (family === "importProject") return new ProjectImportService(database).commit({ requestId, actor, code: doc.project.code, name: doc.project.name, content,
        sha256: preview!.sha256, fingerprint: preview!.fingerprint, acknowledgedWarningIds: preview!.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Order" } });
      return projects.createProject({ requestId, actor, code: doc.project.code, name: "Order", ...(template ? { templateProjectId: template } : {}) });
    };
    queries.length = 0;
    const result = await run() as { projectId?: string; committedSequence: number; replayed: boolean };
    const projectId = result.projectId ?? base!.projectId;
    const begin = queries.map(q => q.startsWith("begin")).lastIndexOf(true);
    const statements = queries.slice(begin), isWrite = (q: string) => /^(insert|update|delete)\b/.test(q);
    const writes = statements.filter(isWrite), finalUpdate = writes.at(-1) ?? "";
    const target = (q = "") => /^(?:insert into|update|delete from) "([a-z_]+)"/.exec(q)?.[1];
    expect({
      transaction: statements[0]?.includes("read committed"),
      timeout: statements[1]?.includes("lock_timeout"),
      lock: statements[2]?.includes("pg_advisory_xact_lock") ? "project-code" : /select .* from "projects" .* for update$/.test(statements[2] ?? "") ? "project-row" : statements[2],
      // A missing receipt read (-1) or missing write must fail, not compare as "before".
      receiptReadBeforeWrites: (receiptRead => receiptRead >= 0 && receiptRead < statements.findIndex(isWrite))(statements.findIndex(q => /^select .* from "project_mutation_requests"/.test(q))),
      firstWrite: base ? "handler" : target(writes[0]),
      lastWrites: writes.slice(-2).map(q => target(q)),
      sequenceUpdates: writes.filter(q => target(q) === "projects" && q.startsWith("update")).length,
      hiddenInSequenceUpdate: [/^update "projects" set .*"hidden" = \$\d+.* where /, / where .*"hidden" = \$\d+/].every(pattern => pattern.test(finalUpdate)),
      guardedByPreviousSequence: /"change_sequence" = \$\d+/.test(finalUpdate.split(" where ")[1] ?? ""),
    }).toEqual({
      transaction: true, timeout: true, lock: base ? "project-row" : "project-code", receiptReadBeforeWrites: true,
      firstWrite: base ? "handler" : "projects", lastWrites: ["project_mutation_requests", "projects"], sequenceUpdates: 1,
      hiddenInSequenceUpdate: family === "visibility", guardedByPreviousSequence: true,
    });
    const seq = base ? 2 : 1;
    expect(result).toMatchObject({ committedSequence: seq, replayed: false });
    expect(await sequence(projectId)).toBe(seq);
    const sourceType = family === "visibility" ? "SYSTEM" : family === "createProject" ? "SYSTEM" : "MANUAL";
    await assertCommit(projectId, seq, requestId, await ownChangeSet(projectId, seq, sourceType));
    const saved = await state(projectId);
    expect(await run()).toMatchObject({ committedSequence: seq, replayed: true });
    expect(await state(projectId)).toEqual(saved);
  });

  it("revision tables enforce one revision per stable entity and sequence in PostgreSQL", async () => {
    for (const [table, entity, seq] of revisionTables) {
      const { rows } = await observer.query(`select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid=$1::regclass and contype='u'`, [table]);
      expect(rows.map(r => r.definition)).toContain(`UNIQUE (project_id, ${entity}, ${seq})`);
    }
  });

  it.each(["createProject", "importProject", "mixed"] as const)("%s: same-code advisory-lock race, timeout rollback and creation receipt replay", async family => {
    const code = `N5-CODE-${newUuidV7()}`, held = await observer.connect(), options = { lockTimeoutMs: 100 };
    const doc = refreshFixture(); doc.project.code = code;
    const content = JSON.stringify(doc), preview = await new ProjectImportService(database).preview({ content });
    const create = async (requestId = newUuidV7(), useImport = family === "importProject", targetCode = code) => {
      if (!useImport) return new ProjectService(database, options).createProject({ requestId, actor, code: targetCode, name: "Code race" });
      return new ProjectImportService(database, options).commit({ requestId, actor, code: targetCode, name: doc.project.name, content, sha256: preview.sha256, fingerprint: preview.fingerprint,
        acknowledgedWarningIds: preview.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Code race" } });
    };
    const pending: Promise<unknown>[] = [];
    await held.query("begin"); await held.query("select pg_advisory_xact_lock(hashtext($1))", [`scopesigma/project-code:${code.toLowerCase()}`]);
    try {
      await expect(create()).rejects.toMatchObject({ httpStatus: 503, retryable: true });
      expect((await observer.query("select id from projects where code=$1", [code])).rows).toEqual([]);
      options.lockTimeoutMs = 2000;
      const firstId = newUuidV7(), first = startWriter(pending, create(firstId)); await waitForLock(observer, applicationName, [first], held);
      const second = startWriter(pending, create(newUuidV7(), family !== "createProject")); await waitForLock(observer, applicationName, [first, second], held);
      const replay = startWriter(pending, create(firstId)); await waitForLock(observer, applicationName, [first, second, replay], held);
      await held.query("commit");
      const result = await first; await expect(second).rejects.toMatchObject({ code: "PROJECT_CODE_EXISTS", httpStatus: 409 });
      expect(await replay).toEqual({ ...result, replayed: true });
      expect((await observer.query("select id,change_sequence from projects where code=$1", [code])).rows).toEqual([{ id: result.projectId, change_sequence: "1" }]);
      await assertCommit(result.projectId, 1, firstId, await ownChangeSet(result.projectId, 1, family === "importProject" ? "MANUAL" : "SYSTEM"), undefined, family === "importProject");
      const saved = await state(result.projectId);
      expect(await create(firstId)).toEqual({ ...result, replayed: true });
      await expect(create(firstId, family === "importProject", code + "-OTHER")).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", httpStatus: 409 });
      expect(await state(result.projectId)).toEqual(saved);
      expect((await observer.query("select id from projects where code=$1", [code + "-OTHER"])).rows).toEqual([]);
    } finally { await unlock(held); await Promise.allSettled(pending); }
  }, 20_000);

  it("practice project: concurrent same-code starts wait, then create distinct hidden projects with a baseline", async () => {
    await createApprovedLegacyDefinitions(database, actor);
    const held = await observer.connect(), now = new Date("2031-01-02T03:04:05Z"), pending: Promise<unknown>[] = [];
    await held.query("begin");
    await held.query("select pg_advisory_xact_lock(hashtext($1))", ["scopesigma/project-code:tour-20310102-030405"]);
    try {
      const first = startWriter(pending, createTourPracticeProject(database, actor, now)); await waitForLock(observer, applicationName, [first], held);
      const second = startWriter(pending, createTourPracticeProject(database, actor, now)); await waitForLock(observer, applicationName, [first, second], held);
      await held.query("commit");
      const results = await Promise.all([first, second]);
      expect(new Set(results.map(r => r.projectId)).size).toBe(2);
      for (const result of results) {
        const saved = await state(result.projectId);
        expect(saved.project.hidden).toBe(true);
        expect(saved.baselines).toHaveLength(1);
        expect(Number(saved.baselines[0].snapshot_sequence)).toBe(await sequence(result.projectId));
      }
    } finally { await unlock(held); await Promise.allSettled(pending); }
  }, 20_000);

  it("purge vs concurrent writer: database function waits for project lock then rejects the stale counters without deleting anything", async () => {
    const f = await emptyProject(); await setProjectHidden(database, { projectId: f.projectId, actor, requestId: newUuidV7(), hidden: true, expectedHidden: false });
    const target = (await readAdminDirectory(writers)).projects.find(p => p.id === f.projectId)!;
    const purge = new Pool({ connectionString: process.env.PURGE_DATABASE_URL, application_name: "scopesigma-n5-purge" });
    const held = await lock(f.projectId), before = await state(f.projectId), pending: Promise<unknown>[] = [];
    try {
      const args = () => [newUuidV7(), f.projectId, target.code, target.changeSequence, target.rowCounts,
        "scopesigma-2026-11-03T00-00-00-000Z-n5.dump", 100, "a".repeat(64), actor.userId, "SYNTHETIC"];
      await expect(callDatabasePurge(purge, args(), undefined, { lockTimeoutMs: 100 })).rejects.toMatchObject({ code: "55P03", rollbackConfirmed: true });
      expect(await state(f.projectId)).toEqual(before);
      const writerId = newUuidV7(), writer = startWriter(pending, changeSet(f.projectId, writerId)); await waitForLock(observer, applicationName, [writer], held);
      const deletion = startWriter(pending, callDatabasePurge(purge, args()));
      await waitForLock(observer, "scopesigma-n5-purge", [deletion], held); await held.query("commit");
      const committed = await writer; const saved = await state(f.projectId);
      await assertCommit(f.projectId, committed.committedSequence, writerId, committed.entityId);
      await expect(deletion).rejects.toMatchObject({ code: "P1006", rollbackConfirmed: true });
      expect(await state(f.projectId)).toEqual(saved);
      expect(saved.scope_items).toEqual(before.scope_items);
      expect((await observer.query("select id from admin_project_purges where project_id=$1", [f.projectId])).rows).toEqual([]);
    } finally { await unlock(held); await Promise.allSettled(pending); await purge.end(); }
  }, 20_000);
});
