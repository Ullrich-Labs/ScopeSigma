import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient, type QueryResult } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BaselineQueries } from "@/application/baseline-queries";
import { BaselineService } from "@/application/baseline-service";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";
import { provisionApplicationRole, provisionPurgeRole, purgeRoleConnection } from "../../scripts/ops/application-role";
import { captureRecoveryManifest } from "../../scripts/ops/recovery-manifest";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

describe.sequential("BP2 current pointers and coherent immutable history", () => {
  let pool: Pool; let admin: Pool; let database: ScopeSigmaDatabase;
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
    // Each integration file owns its synthetic fixture; exclude earlier large-fixture state.
    await admin.query("truncate users,calculation_model_families,lookup_sets restart identity cascade");
  });
  afterAll(async () => { await pool.end(); await admin.end(); });

  async function fixture(importRows = true) {
    const service = new ProjectService(database);
    const actor = { ...await service.ensureLocalUser({ externalKey: `bp2-${newUuidV7()}`, name: "BP2 synthetic actor" }), assurance: "LOCAL_UNVERIFIED" as const };
    const definitions = await createApprovedLegacyDefinitions(database, actor);
    const project = await service.createProject({ requestId: newUuidV7(), actor, code: `BP2-${newUuidV7()}`, name: "BP2 regression" });
    const preview = createSyntheticDataset();
    if (importRows) await seedSyntheticProject(database, { projectId: project.projectId, requestId: newUuidV7(), actor, dataset: preview });
    return { service, actor, definitions, preview, projectId: project.projectId,
      planning: new PlanningService(database), baselines: new BaselineService(database), queries: new BaselineQueries(database) };
  }
  async function fingerprint() {
    const tables = await admin.query<{ tablename: string }>("select tablename from pg_tables where schemaname='public' order by tablename");
    const result: Record<string, unknown> = {};
    for (const { tablename } of tables.rows) {
      const name = '"' + tablename.replaceAll('"', '""') + '"';
      result[tablename] = (await admin.query(`select count(*)::text as count, md5(coalesce(string_agg(row_to_json(t)::text, E'\\n' order by row_to_json(t)::text),'')) as digest from public.${name} t`)).rows[0];
    }
    return result;
  }
  async function removeBp2Guards(client: PoolClient) {
    // Only within a rolled-back owner transaction in the disposable test DB.
    for (const table of ["scope_items", "scope_item_revisions", "estimates", "estimate_revisions", "phases", "phase_revisions"]) {
      await client.query(`drop trigger ${table}_latest_pointer_valid on ${table}`);
    }
    await client.query("drop function validate_latest_current_revision()");
  }
  const migration = () => readFile("drizzle/0010_bp2_current_revision_consistency.sql", "utf8");

  it.each(["scope_items", "estimates", "phases"] as const)("rejects an application-role rewind of %s without changing any public row", async table => {
    const f = await fixture();
    const a = await f.baselines.createBaseline({ projectId: f.projectId, actor: f.actor, name: "Before" });
    const snapshot = await f.queries.snapshot(f.projectId, a.baselineId);
    const change = await f.service.createChangeSet({ projectId: f.projectId, actor: f.actor, requestId: newUuidV7(), reasonCode: "OTHER", internalReason: "BP2 regression", sourceType: "SYSTEM" });
    const common = { projectId: f.projectId, actor: f.actor, requestId: newUuidV7(), changeSetId: change.entityId };
    let id: string; let oldRevision: string;
    if (table === "scope_items") {
      const item = snapshot.items[0]!; id = item.id; oldRevision = item.revisionId;
      await f.service.reviseScopeItem({ ...common, scopeItemId: id, baseRevisionId: oldRevision, patch: { title: "Changed title" } });
    } else if (table === "estimates") {
      const estimate = snapshot.items.find(i => i.estimate)!.estimate!; id = estimate.id; oldRevision = estimate.revisionId;
      await f.planning.reviseEstimate({ ...common, estimateId: id, baseRevisionId: oldRevision, patch: { inputsJson: { ...estimate.inputs, commercialBufferRate: "0.4" } } });
    } else {
      const phase = snapshot.phases[0]!; id = phase.id; oldRevision = phase.revisionId;
      await f.planning.revisePhase({ ...common, phaseId: id, baseRevisionId: oldRevision, patch: { name: "Changed phase" } });
    }
    const current = await pool.query(`select current_revision_id from ${table} where project_id=$1 and id=$2`, [f.projectId, id]);
    expect(current.rows[0].current_revision_id).not.toBe(oldRevision);
    const before = await fingerprint();
    await expect(pool.query(`update ${table} set current_revision_id=$1 where project_id=$2 and id=$3`, [oldRevision, f.projectId, id]))
      .rejects.toMatchObject({ code: "23514", message: expect.stringContaining("latest revision") });
    expect(await fingerprint()).toEqual(before);
    // Reassigning the actual latest pointer remains harmless and supported.
    await pool.query(`update ${table} set current_revision_id=current_revision_id where project_id=$1 and id=$2`, [f.projectId, id]);
    expect(await fingerprint()).toEqual(before);
    expect(await f.queries.snapshot(f.projectId, a.baselineId)).toEqual(snapshot);
    const b = await f.baselines.createBaseline({ projectId: f.projectId, actor: f.actor, name: "After" });
    expect((await f.queries.snapshot(f.projectId, b.baselineId)).baseline.snapshotSequence).toBeGreaterThan(snapshot.baseline.snapshotSequence);
    // Emulate pre-BP2 corruption without committing it: the upgrade must refuse
    // every entity type, retain the bad pointer for investigation, and install nothing.
    const owner = await admin.connect();
    try {
      await owner.query("begin");
      await removeBp2Guards(owner);
      await owner.query(`update ${table} set current_revision_id=$1 where id=$2 and project_id=$3`, [oldRevision, id, f.projectId]);
      await owner.query("savepoint before_upgrade");
      await expect(owner.query(await migration())).rejects.toMatchObject({ code: "23514", message: expect.stringContaining(`BP2 migration refused: ${table}`) });
      await owner.query("rollback to savepoint before_upgrade");
      expect((await owner.query(`select current_revision_id from ${table} where id=$1`, [id])).rows[0].current_revision_id).toBe(oldRevision);
      expect((await owner.query("select to_regprocedure('validate_latest_current_revision()') as guard")).rows[0].guard).toBeNull();
    } finally { await owner.query("rollback"); owner.release(); }
  });

  it("upgrades populated consistent history without changing any public row", async () => {
    await fixture();
    const before = await fingerprint(); const owner = await admin.connect();
    const bp2Sql = await migration(), exactIdentitySql = await readFile("drizzle/0011_bp2_exact_identity_indexes.sql", "utf8");
    const functionNames = [...new Set([...`${bp2Sql}\n${exactIdentitySql}`.matchAll(/\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+"?([a-z_]+)"?\s*\(/gi)].map(match => match[1]!))];
    const functionDefinitions = async () => (await owner.query<{ name: string; signature: string; definition: string }>(
      `select p.proname as name,p.oid::regprocedure::text as signature,pg_get_functiondef(p.oid) as definition
       from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='public' and p.proname=any($1::text[]) order by signature`, [functionNames])).rows;
    const originalFunctions = await functionDefinitions();
    try {
      expect([...new Set(originalFunctions.map(row => row.name))].sort()).toEqual([...functionNames].sort());
      await owner.query("begin");
      await removeBp2Guards(owner);
      await owner.query(bp2Sql);
      // Recreate the pre-0011 schema inside this controlled synthetic upgrade transaction.
      for (const table of ["scope_items", "scope_item_revisions", "estimates", "estimate_revisions"]) {
        await owner.query(`drop index ${table}_exact_identity_index`);
      }
      await owner.query(exactIdentitySql);
      const guards = await owner.query("select tgdeferrable, tginitdeferred from pg_trigger where tgfoid='validate_latest_current_revision()'::regprocedure");
      expect(guards.rows).toHaveLength(6);
      expect(guards.rows.every(row => row.tgdeferrable && row.tginitdeferred)).toBe(true);
      await owner.query("commit");
    } finally {
      await owner.query("rollback");
      try {
        // Restore exactly the installed definitions, including future corrections
        // to any function overwritten by this historical upgrade proof.
        for (const { definition } of originalFunctions) await owner.query(definition);
        expect(await functionDefinitions()).toEqual(originalFunctions);
      } finally { owner.release(); }
    }
    // A real migration job reapplies grants after replacing functions. Restore
    // those ACLs after this historical upgrade fixture as well (ADR-053).
    await provisionApplicationRole(process.env.TEST_DATABASE_URL!, process.env.APP_TEST_DATABASE_URL!);
    await provisionPurgeRole(process.env.TEST_DATABASE_URL!, purgeRoleConnection(process.env.TEST_DATABASE_URL!));
    expect(await fingerprint()).toEqual(before);
  });

  it.each([
    ["scope_items", "scope_item_revisions", "scope_item_id"],
    ["estimates", "estimate_revisions", "estimate_id"],
    ["phases", "phase_revisions", "phase_id"],
  ] as const)("rejects a new %s revision without advancing its current pointer", async (table, revisions, entityColumn) => {
    const f = await fixture();
    const change = await f.service.createChangeSet({ projectId: f.projectId, actor: f.actor, requestId: newUuidV7(), reasonCode: "OTHER", internalReason: "BP2 missing pointer", sourceType: "SYSTEM" });
    const before = await fingerprint(); const client = await pool.connect();
    try {
      await client.query("begin");
      const { rows } = await client.query("select change_sequence from projects where id=$1 for update", [f.projectId]);
      await client.query(`insert into ${revisions} select (jsonb_populate_record(null::${revisions},
        to_jsonb(r) || jsonb_build_object('id',$2::uuid,'revision_number',r.revision_number+1,'project_sequence',$3::bigint,'change_set_id',$4::uuid))).*
        from ${table} i join ${revisions} r on r.id=i.current_revision_id and r.project_id=i.project_id and r.${entityColumn}=i.id where i.project_id=$1 limit 1`,
      [f.projectId, newUuidV7(), Number(rows[0].change_sequence) + 1, change.entityId]);
      await client.query("update projects set change_sequence=change_sequence+1 where id=$1", [f.projectId]);
      await expect(client.query("commit")).rejects.toMatchObject({ code: "23514", message: expect.stringContaining("latest revision") });
    } finally { await client.query("rollback"); client.release(); }
    expect(await fingerprint()).toEqual(before);
  });

  it("lists a coherent snapshot when a baseline commits between aggregate and row reads", async () => {
    const f = await fixture(); const reader = await pool.connect();
    const query = reader.query.bind(reader); let aggregateReads = 0; let releaseRows!: () => void;
    const aggregatesFinished = new Promise<void>(resolve => { releaseRows = resolve; });
    let committedId: string | undefined;
    // Hold only the baseline-row read, letting all three aggregates observe the
    // pre-commit state. The writer commits before the held read starts. No sleep.
    reader.query = (async (config: { text: string } | string, values?: unknown[]) => {
      const text = typeof config === "string" ? config : config.text ?? "";
      if (text.includes('from "baselines"')) await aggregatesFinished;
      const result = await query(config, values) as QueryResult;
      if (text.includes('group by "baseline_') && ++aggregateReads === 3) {
        try { committedId = (await f.baselines.createBaseline({ projectId: f.projectId, actor: f.actor, name: "Concurrent" })).baselineId; }
        finally { releaseRows(); }
      }
      return result;
    }) as PoolClient["query"];
    try {
      // The adapter uses the real checked-out connection; no SQL/result mock.
      const reading = drizzle({ client: reader, schema }) as unknown as ScopeSigmaDatabase;
      const listed = await new BaselineQueries(reading).list(f.projectId);
      expect(aggregateReads).toBe(3); expect(committedId).toBeDefined();
      expect(listed.baselines).toEqual([]);
      const fresh = await f.queries.list(f.projectId);
      expect(fresh.baselines).toHaveLength(1);
      expect(fresh.baselines[0]).toMatchObject({ id: committedId, scopeCount: expect.any(Number) });
      expect(fresh.baselines[0]!.scopeCount).toBeGreaterThan(0);
      expect(fresh.baselines[0]!.estimateCount).toBeGreaterThan(0);
      expect(fresh.baselines[0]!.phaseCount).toBeGreaterThan(0);
      expect(Number(fresh.baselines[0]!.totals.quotedEffortHours)).toBeGreaterThan(0);
    } finally { reader.query = query; reader.release(); }
  }, 20_000);

  it("keeps the backup snapshot open and unchanged throughout manifest capture", async () => {
    const f = await fixture();
    await f.baselines.createBaseline({ projectId: f.projectId, actor: f.actor, name: "Backup snapshot" });
    const reader = await admin.connect(), verifier = await admin.connect();
    try {
      await reader.query("begin isolation level repeatable read read only");
      const exported = (await reader.query<{ snapshot: string }>("select pg_export_snapshot() as snapshot")).rows[0]!.snapshot;
      const captured = await captureRecoveryManifest(reader);
      expect(captured.baselines.some(b => b.projectId === f.projectId)).toBe(true);
      expect((await reader.query("show transaction_read_only")).rows[0].transaction_read_only).toBe("on");
      await verifier.query("begin isolation level repeatable read read only");
      // Importing this original snapshot fails if any list/snapshot read ended its owner transaction.
      await verifier.query(`set transaction snapshot '${exported.replaceAll("'", "''")}'`);
      expect((await verifier.query("select count(*) from projects")).rows).toEqual((await reader.query("select count(*) from projects")).rows);
    } finally {
      await verifier.query("rollback"); await reader.query("rollback");
      verifier.release(); reader.release();
    }
  }, 20_000);

  it("refuses caller-owned reads without a read-only repeatable snapshot", async () => {
    const f = await fixture(false), reader = await pool.connect();
    try {
      const queries = new BaselineQueries(drizzle({ client: reader, schema }) as unknown as ScopeSigmaDatabase, "caller");
      await expect(queries.list(f.projectId)).rejects.toThrow("read-only REPEATABLE READ");
      await reader.query("begin isolation level repeatable read read write");
      await expect(queries.list(f.projectId)).rejects.toThrow("read-only REPEATABLE READ");
    } finally { await reader.query("rollback"); reader.release(); }
  });

});
