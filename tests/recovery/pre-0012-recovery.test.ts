import { assertRecoveryEnvironment } from "@/verification/recovery-environment";
import { proveRestoreWindow } from "./restore-window";
import { provisionApplicationRole, provisionPurgeRole, purgeRoleConnection } from "../../scripts/ops/application-role";
import { recoveryToolEnvironment } from "../../scripts/ops/child-environment";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { expect, it } from "vitest";
import { d089Fixture } from "@/application/d089-fixture";
import { comparisonMetrics } from "@/contracts/baseline-delta";
import * as schema from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { backupMetadataSchema, databaseConnection, restoreBackup, sha256File, verifyApplicationRecoveryRole } from "../../scripts/ops/database-recovery";
import { migrateDatabase } from "../../scripts/ops/database-support";
import { assertStoredRecoveryFacts, captureRecoveryManifest, fingerprint } from "../../scripts/ops/recovery-manifest";
import { oldBaselineQueries } from "../fixtures/d089-before/oracle";

const run = promisify(execFile);
const entraColumns = ["entra_tenant_id", "entra_object_id", "email", "email_source", "last_signed_in_at", "upn"];
const phaseLifecycleColumns = ["lifecycle_state", "ends_with_milestone", "milestone_label"];
const contractTypeMigration = "0034_scope_item_contract_type";

it.each([12, 13, 14, 21, 29, 30, 31])("restores a pre-%s dump with current operations code before forward migration, preserving all other data", async level => {
  const { sourceAdmin: sourceConnection, targetAdmin: targetConnection, application } = assertRecoveryEnvironment(process.env);
  const sourceAdminUrl = sourceConnection.href, targetAdminUrl = targetConnection.href;
  const applicationUrl = application.href;
  const id = newUuidV7().replaceAll("-", ""), sourceName = level >= 21 ? `scopesigma_recovery_proof_${id}` : `scopesigma_pre${level}_${id}`, targetName = `scopesigma_restore_${id}`;
  const sourceUrl = databaseConnection(sourceAdminUrl, sourceName), targetUrl = databaseConnection(targetAdminUrl, targetName);
  const directory = path.resolve(process.env.BACKUP_DIRECTORY ?? ".tmp/recovery-proof", `pre${level}-${id}`);
  const migrationDirectory = await mkdtemp(path.join(tmpdir(), "scopesigma-pre0012-"));
  const sourceAdmin = new Client({ connectionString: sourceAdminUrl });
  const source = new Client({ connectionString: sourceUrl }), target = new Client({ connectionString: targetUrl });
  const pool = new Pool({ connectionString: sourceUrl });
  await sourceAdmin.connect();
  try {
    await sourceAdmin.query(`create database "${sourceName}" template template0`);
    // Apply the real migration history up to the requested historical level.
    const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8")) as { entries: Array<{ idx: number; tag: string }> };
    const oldJournal = { ...journal, entries: journal.entries.filter(entry => entry.idx < level) };
    const needsContractType = !oldJournal.entries.some(entry => entry.tag === contractTypeMigration);
    await mkdir(path.join(migrationDirectory, "meta"));
    await writeFile(path.join(migrationDirectory, "meta/_journal.json"), JSON.stringify(oldJournal));
    for (const entry of oldJournal.entries) await copyFile(`drizzle/${entry.tag}.sql`, path.join(migrationDirectory, `${entry.tag}.sql`));
    await migrate(drizzle({ client: pool }), { migrationsFolder: migrationDirectory });
    // Seed through current typed writers with temporary additive columns, then
    // remove them before taking the honest historical schema/data snapshot.
    await source.connect();
    if (level < 14) await source.query("alter table projects add column hidden boolean not null default false");
    for (const [table, original] of (level < 16 ? [["tags", "original_name"], ["project_dimension_values", "original_label"], ["resource_types", "original_name"]] : [])) {
      await source.query(`alter table ${table} add column ${original} text not null default '', add column lifecycle_state lifecycle_state not null default 'ACTIVE', add column current_revision_id uuid`);
    }
    if (level < 20) await source.query("alter table calculation_model_versions add column configured_definition_json jsonb, add column draft_revision integer not null default 0");
    if (level < 21) await source.query("alter table scope_item_revisions add column actual_effort_hours numeric(18,6)");
    if (level < 32) await source.query("alter table scope_item_revisions add column completion_percent numeric(5,2)");
    // D-208: current project creation adds the starter Department/Expertise list (0032).
    if (level < 33) await source.query(`create table departments (id uuid primary key, project_id uuid not null, name text not null, original_name text not null,
      converted_from text, lifecycle_state lifecycle_state not null default 'ACTIVE', current_revision_id uuid, sort_order integer not null, created_at timestamptz not null default now());
      alter table scope_item_revisions add column department_id uuid`);
    if (needsContractType) await source.query(await readFile(`drizzle/${contractTypeMigration}.sql`, "utf8"));
    await source.query(`alter table phase_revisions add column lifecycle_state lifecycle_state not null default 'ACTIVE',
      add column ends_with_milestone boolean not null default false, add column milestone_label text`);
    // D-222 (0037): current scope writers fill the nullable billing package column; removed again below.
    await source.query("alter table scope_item_revisions add column billing_package_id uuid");
    const database = drizzle({ client: pool, schema }), f = await d089Fixture(database);
    await f.planning.revisePhase({ ...f.command(), phaseId: f.phaseId, baseRevisionId: f.r1.id, patch: { workingDurationMinutes: "14400" } });
    // Historical baseline insert protocol, including complete memberships and seal.
    const baselineId = newUuidV7();
    await source.query("begin");
    const locked = await source.query("select change_sequence from projects where id=$1 for update", [f.projectId]);
    await source.query(`insert into baselines(id,project_id,name,snapshot_sequence,created_by,actor_assurance${level >= 13 ? ",phase_resolution_mode" : ""}) values($1,$2,'Historical recovery checkpoint',$3,$4,'LOCAL_UNVERIFIED'${level >= 13 ? ",'CAPTURED_PHASE'" : ""})`, [baselineId, f.projectId, locked.rows[0].change_sequence, f.actor.userId]);
    for (const [membership, entities, revision] of [
      ["baseline_scope_item_revisions", "scope_items", "scope_item"],
      ["baseline_estimate_revisions", "estimates", "estimate"],
      ["baseline_phase_revisions", "phases", "phase"],
    ]) await source.query(`insert into ${membership}(project_id,baseline_id,${revision}_id,${revision}_revision_id) select project_id,$2,id,current_revision_id from ${entities} where project_id=$1`, [f.projectId, baselineId]);
    await source.query("commit");
    if (level < 14) await source.query("alter table projects drop column hidden");
    for (const [table, original] of (level < 16 ? [["tags", "original_name"], ["project_dimension_values", "original_label"], ["resource_types", "original_name"]] : [])) {
      await source.query(`alter table ${table} drop column ${original}, drop column lifecycle_state, drop column current_revision_id`);
    }
    if (level < 20) await source.query("alter table calculation_model_versions drop column configured_definition_json, drop column draft_revision");
    if (level < 21) await source.query("alter table scope_item_revisions drop column actual_effort_hours");
    if (level < 32) await source.query("alter table scope_item_revisions drop column completion_percent");
    if (level < 33) {
      // Pre-0032 history has no departments: remove the temporary table, column and their audit rows.
      await source.query("drop table departments; alter table scope_item_revisions drop column department_id");
      await source.query("set session_replication_role = replica");
      await source.query("delete from audit_events where event_type = 'DEPARTMENT_CREATED'");
      await source.query("set session_replication_role = origin");
    }
    if (needsContractType) await source.query("alter table scope_item_revisions drop column contract_type; drop type contract_type");
    await source.query("alter table phase_revisions drop column lifecycle_state, drop column ends_with_milestone, drop column milestone_label");
    await source.query("alter table scope_item_revisions drop column billing_package_id");
    if (level === 14) await source.query("insert into admin_settings values(true,sha256(convert_to('synthetic historical digest','UTF8')),now())");
    // Current capture uses the new schema; construct an honest synthetic format-1
    // artifact using old query diagnostics and the same exported stored-data snapshot.
    await mkdir(directory, { recursive: true });
    await source.query("begin isolation level repeatable read read only");
    const snapshot = (await source.query("select pg_export_snapshot() as snapshot")).rows[0].snapshot;
    const manifest = await captureRecoveryManifest(source, { includeDerivedDiagnostics: false });
    const OldQueries = await oldBaselineQueries(), oldQueries = new OldQueries(database);
    manifest.baselines = [{ projectId: f.projectId, baselineId, snapshotSequence: Number(locked.rows[0].change_sequence),
      sha256: fingerprint(await oldQueries.snapshot(f.projectId, baselineId)) }];
    for (const metric of comparisonMetrics) manifest.reports.push({ projectId: f.projectId, baselineAId: baselineId, baselineBId: baselineId, metric,
      comparisonSha256: fingerprint(await oldQueries.compare(f.projectId, baselineId, baselineId, metric)),
      reportSha256: fingerprint(`Synthetic pre-0012 report: ${metric}`) });
    const facts = (await source.query(`select current_database() as "databaseName",current_setting('server_version') as "serverVersion",
      current_setting('server_version_num')::int as "serverVersionNum",pg_encoding_to_char(encoding) as encoding,
      datlocprovider as "localeProvider",datcollate as collation,datctype as ctype,datlocale as locale,daticurules as "icuRules"
      from pg_database where datname=current_database()`)).rows[0];
    const { databaseName, serverVersion, serverVersionNum, ...properties } = facts;
    const connection = new URL(sourceUrl);
    const toolEnvironment = { ...recoveryToolEnvironment(), PGHOST: connection.hostname, PGPORT: connection.port || "5432",
      PGUSER: decodeURIComponent(connection.username), PGPASSWORD: decodeURIComponent(connection.password), PGDATABASE: sourceName };
    const dumpPath = path.join(directory, "pre-0012.dump");
    await run("pg_dump", ["--format=custom", "--no-owner", "--no-acl", `--snapshot=${snapshot}`, "--file", dumpPath], { env: toolEnvironment });
    await source.query("commit");
    const metadata = backupMetadataSchema.parse({ formatVersion: 1, status: "COMPLETE", createdAt: new Date().toISOString(),
      application: { version: "0.0.0", sourceRevision: "SYNTHETIC-PRE-0012", sourceDirty: "true" },
      source: { databaseName, serverVersion, serverVersionNum, database: properties },
      tools: { pgDump: (await run("pg_dump", ["--version"], { env: recoveryToolEnvironment() })).stdout.trim(),
        pgRestore: (await run("pg_restore", ["--version"], { env: recoveryToolEnvironment() })).stdout.trim() },
      backup: { filename: path.basename(dumpPath), bytes: (await stat(dumpPath)).size, sha256: await sha256File(dumpPath) },
      manifest, manifestSha256: fingerprint(manifest) });
    await writeFile(`${dumpPath}.json`, JSON.stringify(metadata, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    expect(manifest.migrations).toHaveLength(level);
    const result = await proveRestoreWindow(() => restoreBackup({ dumpPath, adminConnectionString: targetAdminUrl, applicationConnectionString: applicationUrl, targetDatabase: targetName }));
    expect(result.receipt).toMatchObject({ status: "PASS", verification: { basis: "STORED_DATA_V1", baselineCount: 1 } });
    await target.connect();
    expect((await target.query("select column_name from information_schema.columns where table_name='projects' and column_name='hidden'")).rowCount).toBe(level < 14 ? 0 : 1);
    expect((await target.query("select to_regtype('public.contract_type')::text as type")).rows)
      .toEqual([{ type: needsContractType ? null : "contract_type" }]);
    async function restoredManifest() {
      await target.query("begin isolation level repeatable read read only");
      try { return await captureRecoveryManifest(target, { includeDerivedDiagnostics: false }); }
      finally { await target.query("rollback"); }
    }
    assertStoredRecoveryFacts(manifest, await restoredManifest());
    // Prove the migration transaction restores both the populated table and old
    // function if a statement fails after DROP FUNCTION.
    if (level === 14) {
      const journal14 = { ...journal, entries: journal.entries.filter(entry => entry.idx <= 14) };
      await writeFile(path.join(migrationDirectory, "meta/_journal.json"), JSON.stringify(journal14));
      const entry = journal.entries.find(entry => entry.idx === 14)!;
      const sql = await readFile(`drizzle/${entry.tag}.sql`, "utf8");
      for (const injected of [sql.replace("--> statement-breakpoint", "--> statement-breakpoint\nSELECT 1/0;\n--> statement-breakpoint"), `${sql}\n--> statement-breakpoint\nSELECT 1/0;`]) {
        await writeFile(path.join(migrationDirectory, `${entry.tag}.sql`), injected);
        const failedPool = new Pool({ connectionString: targetUrl });
        try { await expect(migrate(drizzle({ client: failedPool }), { migrationsFolder: migrationDirectory })).rejects.toThrow(); }
        finally { await failedPool.end(); }
        assertStoredRecoveryFacts(manifest, await restoredManifest());
        expect((await target.query("select count(*)::int as count from admin_settings")).rows[0].count).toBe(1);
        expect((await target.query("select to_regprocedure('public.admin_purge_project(uuid,uuid,text,text,bigint,jsonb,text,bigint,text,uuid,text)') as old")).rows[0].old).not.toBeNull();
      }
    }
    const functionDefinitions = "select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname<>'admin_purge_project' order by name";
    const otherFunctions = (await target.query(functionDefinitions)).rows;
    // Forward migration is separate and must happen only AFTER verified restore.
    await migrateDatabase(targetUrl);
    const after = await restoredManifest();
    const identityGuard = await target.query<{ definition: string }>("select pg_get_functiondef('public.guard_user_identity()'::regprocedure) as definition");
    const guardAllowsUpnUpdate = expect.stringContaining("'upn'");
    const expectedIdentityGuard = level >= 30
      ? otherFunctions.find(row => row.name === "guard_user_identity()")?.definition
      : guardAllowsUpnUpdate;
    expect(identityGuard.rows[0]!.definition).toEqual(expectedIdentityGuard);
    if (level === 14) {
      // 0017 replaces two validators. 0019 and 0022 protect publication.
      // 0028 extends historical estimate and lookup validation. Pin each replacement
      // to its latest committed SQL body (a later migration wins); all other
      // historical functions still have to remain byte-identical.
      const copyMigration = journal.entries.find(entry => entry.tag.endsWith("_scope_item_copy_provenance"))!;
      const replacementSql = await Promise.all(["0017_maintenance_deferred_lookups", "0019_configured_calculators", "0022_configured_calculator_identity_guard", copyMigration.tag]
        .map(tag => readFile(`drizzle/${tag}.sql`, "utf8")));
      const latestBodies = new Map<string, string>();
      for (const match of replacementSql.join("\n").matchAll(/CREATE OR REPLACE FUNCTION (?:public\.)?"?(\w+)"?\(\) RETURNS trigger\s+LANGUAGE plpgsql AS \$\$([\s\S]*?)\$\$;/g)) latestBodies.set(match[1]!, match[2]!);
      const replacements = [...latestBodies].map(([name, body]) => ({ name, body })).sort((a, b) => a.name.localeCompare(b.name));
      expect(replacements).toHaveLength(5);
      const replacedNames = new Set(replacements.map(row => `${row.name}()`));
      const unchangedFunctions = otherFunctions.filter(row => !replacedNames.has(row.name));
      // 0018 only pins generic plans on named row guards; strip exactly that
      // declared SET clause and require the remaining definition to be identical.
      const planModeSql = await readFile("drizzle/0018_generic_plans_for_row_guards.sql", "utf8");
      const planModeNames = new Set([...planModeSql.matchAll(/^ALTER FUNCTION (\w+)\(\) SET plan_cache_mode = force_generic_plan;$/gm)].map(match => `${match[1]!}()`));
      expect(planModeNames.size).toBe(10);
      const planModeClause = "\n SET plan_cache_mode TO 'force_generic_plan'";
      const actual = (await target.query<{ name: string; definition: string }>(functionDefinitions)).rows
        .map(row => {
          if (!planModeNames.has(row.name)) return row;
          expect(row.definition).toContain(planModeClause);
          return { ...row, definition: row.definition.replace(planModeClause, "") };
        });
      expect(actual.filter(row => unchangedFunctions.some(prior => prior.name === row.name))).toEqual(unchangedFunctions);
      expect((await target.query("select p.proname as name,p.prosrc as body from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=any($1::text[]) order by p.proname", [replacements.map(row => row.name)])).rows).toEqual(replacements);
    }
    expect((await target.query("select id,phase_resolution_mode from baselines")).rows).toEqual([{ id: baselineId, phase_resolution_mode: level === 12 ? "LEGACY_PINNED" : "CAPTURED_PHASE" }]);
    const addedScopeColumns = [
      ...(level < 21 ? ["actual_effort_hours"] : []),
      ...(level < 32 ? ["completion_percent"] : []),
      ...(level < 33 ? ["department_id"] : []),
      ...(needsContractType ? ["contract_type"] : []),
      // Every historical level predates 0037.
      "billing_package_id",
    ];
    const unchangedTables = manifest.tables.filter(table => !(table.schema === "drizzle" && table.name === "__drizzle_migrations") && !(table.schema === "public" && ["baselines", "projects", "admin_settings", "tags", "project_dimension_values", "resource_types", "phase_revisions", ...(level < 20 ? ["calculation_model_versions"] : []), ...(addedScopeColumns.length ? ["scope_item_revisions"] : []), "users"].includes(table.name)));
    expect(after.tables.filter(table => unchangedTables.some(before => before.schema === table.schema && before.name === table.name))).toEqual(unchangedTables);
    const phaseRows = await target.query<{ value: string }>(`select (to_jsonb(r)-$1::text[])::text as value
      from phase_revisions r order by (to_jsonb(r)-$1::text[])::text collate "C"`, [phaseLifecycleColumns]);
    const phaseHash = createHash("sha256");
    for (const row of phaseRows.rows) phaseHash.update(row.value).update("\n");
    expect(phaseHash.digest("hex")).toBe(manifest.tables.find(table => table.schema === "public" && table.name === "phase_revisions")!.sha256);
    expect((await target.query(`select 1 from phase_revisions where lifecycle_state <> 'ACTIVE'
      or ends_with_milestone or milestone_label is not null`)).rowCount).toBe(0);
    const addedUserColumns = level < 26 ? entraColumns : level < 30 ? ["upn"] : [];
    const historicalUsers = await target.query<{ value: string }>(`select (to_jsonb(u)-$1::text[])::text as value
      from users u order by (to_jsonb(u)-$1::text[])::text collate "C"`, [addedUserColumns]);
    const usersHash = createHash("sha256");
    for (const row of historicalUsers.rows) usersHash.update(row.value).update("\n");
    expect(usersHash.digest("hex")).toBe(manifest.tables.find(table => table.schema === "public" && table.name === "users")!.sha256);
    expect((await target.query("select 1 from users where entra_tenant_id is not null or entra_object_id is not null or email is not null or email_source is not null or last_signed_in_at is not null or upn is not null")).rowCount).toBe(0);
    for (const name of ["user_sessions", "project_access_grants", "system_admin_grants", "scope_item_copy_provenance", "project_template_revisions", "departments", "department_revisions", "project_staffing_setting_revisions", "project_weekly_hours_setting_revisions", "weekly_hours_snapshots", "billing_packages", "billing_package_revisions", "company_logo_revisions"]) {
      expect(after.tables.find(table => table.schema === "public" && table.name === name)).toMatchObject({ rowCount: 0 });
    }
    if (level === 14) {
      expect(after.tables.map(table => `${table.schema}.${table.name}`)).toEqual([...manifest.tables.filter(table => table.name !== "admin_settings").map(table => `${table.schema}.${table.name}`), "public.tag_revisions", "public.project_dimension_value_revisions", "public.resource_type_revisions", "public.calculator_definition_events", "public.user_sessions", "public.project_access_grants", "public.system_admin_grants", "public.scope_item_copy_provenance", "public.project_template_revisions", "public.departments", "public.department_revisions", "public.project_staffing_setting_revisions", "public.project_weekly_hours_setting_revisions", "public.weekly_hours_snapshots", "public.billing_packages", "public.company_logo_revisions", "public.billing_package_revisions"].sort());
      expect((await target.query("select to_regprocedure('public.admin_purge_project(uuid,uuid,text,text,bigint,jsonb,text,bigint,text,uuid,text)') as old")).rows[0].old).toBeNull();
      expect((await target.query("select to_regclass('public.admin_settings') as settings")).rows[0].settings).toBeNull();
      expect(after.tables.find(table => table.name === "projects")).toEqual(manifest.tables.find(table => table.name === "projects"));
    }
    for (const [table, original] of (level < 16 ? [["tags", "original_name"], ["project_dimension_values", "original_label"], ["resource_types", "original_name"]] : [])) {
      const before = manifest.tables.find(row => row.schema === "public" && row.name === table)!;
      const hash = createHash("sha256");
      for (const row of (await target.query(`select (to_jsonb(t)-ARRAY['${original}','lifecycle_state','current_revision_id'])::text as value from ${table} t order by (to_jsonb(t)-ARRAY['${original}','lifecycle_state','current_revision_id'])::text collate "C"`)).rows) hash.update(row.value).update("\n");
      expect(hash.digest("hex")).toBe(before.sha256);
    }
    if (level < 20) {
    const originalModels = manifest.tables.find(table => table.schema === "public" && table.name === "calculation_model_versions")!;
    const modelHash = createHash("sha256");
    for (const row of (await target.query("select (to_jsonb(t)-ARRAY['configured_definition_json','draft_revision'])::text as value from calculation_model_versions t order by (to_jsonb(t)-ARRAY['configured_definition_json','draft_revision'])::text collate \"C\"" )).rows) modelHash.update(row.value).update("\n");
    expect(modelHash.digest("hex")).toBe(originalModels.sha256);
    expect((await target.query("select count(*)::int as count from calculation_model_versions where configured_definition_json is not null or draft_revision<>0")).rows[0].count).toBe(0);
    expect(after.tables.find(table => table.name === "calculator_definition_events")?.rowCount).toBe(0);
    } else {
      expect(after.tables.find(table => table.name === "calculation_model_versions")).toEqual(manifest.tables.find(table => table.name === "calculation_model_versions"));
    }
    if (addedScopeColumns.length) {
      // Forward migrations leave these fields null and preserve every historical value.
      // The synthetic work packages have no legacy discipline text for 0032 to link.
      const scopeRevisionHash = createHash("sha256");
      for (const row of (await target.query("select (to_jsonb(t)-$1::text[])::text as value from scope_item_revisions t order by (to_jsonb(t)-$1::text[])::text collate \"C\"", [addedScopeColumns])).rows) scopeRevisionHash.update(row.value).update("\n");
      expect(scopeRevisionHash.digest("hex")).toBe(manifest.tables.find(table => table.schema === "public" && table.name === "scope_item_revisions")!.sha256);
      expect((await target.query(`select count(*)::int as count from scope_item_revisions where ${addedScopeColumns.map(column => `${column} is not null`).join(" or ")}`)).rows[0].count).toBe(0);
    }
    const oldProjectHash = createHash("sha256");
    for (const row of (await target.query("select (to_jsonb(t)-'hidden')::text as value from projects t order by (to_jsonb(t)-'hidden')::text collate \"C\" ")).rows) oldProjectHash.update(row.value).update("\n");
    if (level < 14) expect(oldProjectHash.digest("hex")).toBe(manifest.tables.find(table => table.name === "projects")!.sha256);
    expect((await target.query("select hidden from projects")).rows).toEqual([{ hidden: false }]);
    const oldBaselineHash = createHash("sha256");
    for (const row of (await target.query(level === 12 ? "select (to_jsonb(t)-'phase_resolution_mode')::text as value from baselines t order by (to_jsonb(t)-'phase_resolution_mode')::text collate \"C\"" : "select to_jsonb(t)::text as value from baselines t order by to_jsonb(t)::text collate \"C\"")).rows) oldBaselineHash.update(row.value).update("\n");
    expect(oldBaselineHash.digest("hex")).toBe(manifest.tables.find(table => table.name === "baselines")!.sha256);
    expect(after.tables.find(table => table.name === "scope_item_copy_provenance")?.rowCount).toBe(0);
    expect(after.migrations).toHaveLength(journal.entries.length);
    expect(after.migrations.slice(0, level)).toEqual(manifest.migrations);
    expect(after.sequences.filter(sequence => sequence.schema !== "drizzle")).toEqual(manifest.sequences.filter(sequence => sequence.schema !== "drizzle"));
    expect(after.sequences.find(sequence => sequence.schema === "drizzle")?.lastValue).toBe(String(journal.entries.length));
    // Provisioning before 0013 skipped new objects; forward provisioning grants them.
    await provisionApplicationRole(targetUrl, databaseConnection(applicationUrl, targetName), { preserveExistingRole: true });
    await provisionPurgeRole(targetUrl, purgeRoleConnection(targetUrl), { preserveExistingRole: true });
    await verifyApplicationRecoveryRole(databaseConnection(applicationUrl, targetName));
    await writeFile(path.join(directory, "proof.json"), JSON.stringify({ status: "PASS", sourceDatabase: sourceName, targetDatabase: targetName,
      verifiedBeforeMigration: true, baselineMode: "LEGACY_PINNED", unchangedTableCount: unchangedTables.length,
      originalBaselineFieldsUnchanged: true, migrationCountBefore: level, migrationCountAfter: after.migrations.length, receiptPath: result.receiptPath }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } finally {
    await source.end(); await target.end(); await pool.end(); await sourceAdmin.end();
    await rm(migrationDirectory, { recursive: true, force: true });
  }
});
