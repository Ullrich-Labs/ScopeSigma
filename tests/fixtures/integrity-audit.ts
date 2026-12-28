import { addStoredImportProvenance } from "./stored-import";
import guardManifest from "@/application/integrity-audit-manifest.json" with { type: "json" };
import { readIntegrityGuardManifest } from "@/application/integrity-audit-schema";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest";
import { BaselineService } from "@/application/baseline-service";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import { VocabularyService } from "@/application/vocabulary-service";
import * as schema from "@/db/schema";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";

export const q = (s: string) => `"${s.replaceAll('"', '""')}"`;

export function setupIntegrityAuditFixture() {
  let pool: Pool;
  let client: PoolClient;
  let seed: Awaited<ReturnType<typeof buildFixture>>;
  let tables: string[];
  const seedRows: string[] = [];
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    client = await pool.connect();
    await pool.query("truncate users, calculation_model_families, lookup_sets restart identity cascade");
    seed = await buildFixture();
    tables = (await client.query<{ name: string }>("select tablename as name from pg_tables where schemaname='public' order by tablename")).rows.map(row => row.name);
    // Data-only copies of the committed service-produced fixture. Keep PostgreSQL's
    // JSON text intact: parsing it in JS would round arbitrary-precision numerics.
    // No extra catalog objects are introduced into the audit's database.
    for (const table of tables) seedRows.push(await readSeedRows(table));
    await resetSeed();
    // Prove the reset round-trips every service-produced row, including exact
    // decimals/timestamps/JSON, before any corruption or DDL case relies on it.
    const restored: string[] = [];
    for (const table of tables) restored.push(await readSeedRows(table));
    expect(restored).toEqual(seedRows);
  });
  async function snapshotSchema() {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      await client.query("SET LOCAL search_path=pg_catalog,public");
      return await readIntegrityGuardManifest(client);
    } finally { await client.query("ROLLBACK"); }
  }
  afterEach(async () => {
    // Every DDL mutation must restore the exact original manifest, including source
    // hashes and internal FK triggers. Nothing can leak into the next test/file.
    expect(await snapshotSchema()).toEqual(guardManifest);
  });
  async function readSeedRows(table: string) {
    return (await client.query<{ rows: string }>(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)), '[]'::jsonb)::text as rows from public.${q(table)} t`)).rows[0]!.rows;
  }
  async function resetSeed() {
    await client.query("BEGIN");
    try {
      // Restore exact committed rows, including immutable history and sealed
      // baselines, without replaying application writes or deferred guards. This
      // administrator-only bypass is LOCAL to the reset transaction, never the audit.
      await client.query("SET LOCAL session_replication_role=replica");
      await client.query(`truncate ${tables.map(table => `public.${q(table)}`).join(",")} restart identity`);
      await client.query(`with ${tables.map((table, index) => `${q(`seed_${index}`)} as (insert into public.${q(table)} select * from jsonb_populate_recordset(null::public.${q(table)}, $${index + 1}::jsonb))`).join(",")} select 1`, seedRows);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  }
  beforeEach(resetSeed);
  afterAll(async () => { client.release(); await pool.end(); });

  async function buildFixture() {
    const database = drizzle({ client: pool, schema });
    const service = new ProjectService(database);
    const { userId } = await service.ensureLocalUser({ externalKey: "audit", name: "PRIVATE synthetic actor" });
    const actor = { userId, assurance: "LOCAL_UNVERIFIED" as const };
    const projectRequestId = newUuidV7();
    const project = await service.createProject({ requestId: projectRequestId, code: "AUDIT", name: "PRIVATE synthetic project", actor });
    const projectId = project.projectId;
    await seedSyntheticProject(database, { projectId, requestId: newUuidV7(), actor,
      dataset: createSyntheticDataset() });
    await addStoredImportProvenance(database, projectId, actor);
    const baselines = new BaselineService(database);
    const a = await baselines.createBaseline({ projectId, actor, name: "PRIVATE A" });
    const state = await baselines.reconstruct(a.baselineId);
    const changes = await service.createChangeSet({ projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "PRIVATE reason", sourceType: "SYSTEM" });
    const context = { projectId, actor, changeSetId: changes.entityId };
    const tag = await service.createTag({ ...context, requestId: newUuidV7(), category: "test", name: "PRIVATE tag" });
    const dimension = await service.createDimension({ ...context, requestId: newUuidV7(), key: "audit", name: "PRIVATE dimension", isMultiValue: false });
    const value = await service.createDimensionValue({ ...context, requestId: newUuidV7(), dimensionId: dimension.entityId, key: "a", label: "PRIVATE value", sortOrder: 0 });
    const value2 = await service.createDimensionValue({ ...context, requestId: newUuidV7(), dimensionId: dimension.entityId, key: "b", label: "PRIVATE value 2", sortOrder: 1 });
    const resource = await new PlanningService(database).createResourceType({ ...context, requestId: newUuidV7(), key: "audit", name: "PRIVATE resource", sortOrder: 0 });
    const vocabulary = new VocabularyService(database);
    for (const [kind, id] of [["TAG", tag.entityId], ["DIMENSION_VALUE", value.entityId], ["RESOURCE_TYPE", resource.entityId]] as const) {
      await vocabulary.execute({ ...context, action: "vocabulary.rename", requestId: newUuidV7(), kind, id, baseRevisionId: null, name: `PRIVATE renamed ${kind}` });
    }
    const work = state.scopes.find(s => s.nodeType === "WORK_PACKAGE")!;
    const phase = state.phases[0]!;
    const revised = await service.reviseScopeItem({ ...context, requestId: newUuidV7(), scopeItemId: work.scopeItemId, baseRevisionId: work.revisionId,
      patch: { title: "PRIVATE edited", tagIds: [tag.entityId], dimensionValueIds: [value.entityId], resourceAssignments: [{ resourceTypeId: resource.entityId, phaseId: phase.phaseId, phaseRevisionId: phase.revisionId, assignmentUnits: "1.2", sortOrder: 0 }] } });
    const retired = state.scopes.find(s => s.nodeType === "GROUP" && s.parentScopeItemId && !state.scopes.some(c => c.parentScopeItemId === s.scopeItemId))!;
    await service.retireScopeSubtree({ ...context, requestId: newUuidV7(), rootScopeItemId: retired.scopeItemId, baseRevisionIds: { [retired.scopeItemId]: retired.revisionId }, retiredReason: "SCOPE_REMOVED" });
    const retiredWork = state.scopes.find(s => s.nodeType === "WORK_PACKAGE" && s.scopeItemId !== work.scopeItemId)!;
    const retiredEstimate = state.estimates.find(e => e.scopeItemId === retiredWork.scopeItemId)!;
    await service.retireScopeSubtree({ ...context, requestId: newUuidV7(), rootScopeItemId: retiredWork.scopeItemId,
      baseRevisionIds: { [retiredWork.scopeItemId]: retiredWork.revisionId },
      baseEstimateRevisionIds: { [retiredEstimate.estimateId]: retiredEstimate.revisionId }, retiredReason: "SCOPE_REMOVED" });
    const b = await baselines.createBaseline({ projectId, actor, name: "PRIVATE B" });
    const root = state.scopes.find(s => s.parentScopeItemId === null)!;
    const estimate = state.estimates.find(e => e.scopeItemId === work.scopeItemId)!;
    const activeGroup = state.scopes.find(s => s.nodeType === "GROUP" && s.parentScopeItemId && s.scopeItemId !== retired.scopeItemId)!;
    const retiredCurrent = await pool.query("select current_revision_id from scope_items where id=$1", [retired.scopeItemId]);
    const current = await pool.query("select current_revision_id from scope_items where id=$1", [work.scopeItemId]);
    const evidence = await pool.query(`select
      (select id from audit_events where subject_id=$1 and subject_revision_id=$2 limit 1) as current_audit,
      (select id from audit_events where subject_id=$3 order by id limit 1) as tag_audit,
      (select request_id from project_mutation_requests order by request_id limit 1) as receipt,
      (select id from scope_item_revision_resource_assignments where scope_item_revision_id=$2 limit 1) as assignment,
      (select estimate_revision_id from estimate_revision_lookup_versions order by lookup_set_version_id,estimate_revision_id limit 1) as lookup_estimate`, [work.scopeItemId,current.rows[0].current_revision_id,tag.entityId]);
    return { projectId, projectRequestId, evidence: evidence.rows[0] as { current_audit: string; tag_audit: string; receipt: string; assignment: string; lookup_estimate: string }, baselineId: b.baselineId, firstBaselineId: a.baselineId, workId: work.scopeItemId, oldRevisionId: work.revisionId,
      revisionId: current.rows[0].current_revision_id as string, rootId: root.scopeItemId, rootRevisionId: root.revisionId,
      retiredId: retired.scopeItemId, retiredRevisionId: retired.revisionId, retiredCurrentRevisionId: retiredCurrent.rows[0].current_revision_id as string, activeGroupRevisionId: activeGroup.revisionId, estimateId: estimate.estimateId, estimateRevisionId: estimate.revisionId,
      phaseId: phase.phaseId, phaseRevisionId: phase.revisionId, tagId: tag.entityId, dimensionId: dimension.entityId, valueId: value.entityId,
      value2Id: value2.entityId, resourceId: resource.entityId, revised, context };
  }
  async function fixture() {
    // Every caller gets independent JS values and a fresh service handle. The
    // database reset is committed before the test, including snapshot/CLI cases
    // that deliberately use other connections; no enclosing rollback/savepoint.
    return { ...structuredClone(seed), service: new ProjectService(drizzle({ client: pool, schema })) };
  }
  async function corrupt(sql: string, values: unknown[] = []) {
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(sql, values);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  }

  return {
    get pool() { return pool; },
    get client() { return client; },
    fixture, corrupt, snapshotSchema,
  };
}
