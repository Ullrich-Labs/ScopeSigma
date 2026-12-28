import { createHash } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Client } from "pg";
import { z } from "zod";
import { BaselineQueries } from "@/application/baseline-queries";
import { comparisonMetrics } from "@/contracts/baseline-delta";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";

import { fingerprint } from "./recovery-canonical";
import { assertRecoveryWorkerCurrent, RecoveryDiagnosticsClient } from "./recovery-diagnostics-client";

export { canonicalJson, fingerprint } from "./recovery-canonical";
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const quoteIdentifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

export const DIAGNOSTIC_TABLE_DATA = "public.diagnostic_events" as const;
export const recoveryManifestSchema = z.object({
  excludedTableData: z.array(z.literal(DIAGNOSTIC_TABLE_DATA)).max(1).default([]),
  schemaSha256: sha256Schema,
  tables: z.array(z.object({ schema: z.string(), name: z.string(), rowCount: z.number().int().nonnegative(), sha256: sha256Schema }).strict()),
  sequences: z.array(z.object({ schema: z.string(), name: z.string(), lastValue: z.string(), isCalled: z.boolean() }).strict()),
  migrations: z.array(z.object({ id: z.number(), hash: z.string(), createdAt: z.string() }).strict()),
  baselines: z.array(z.object({ projectId: z.uuid(), baselineId: z.uuid(), snapshotSequence: z.number().int(), sha256: sha256Schema }).strict()),
  reports: z.array(z.object({ projectId: z.uuid(), baselineAId: z.uuid(), baselineBId: z.uuid(), metric: z.enum(comparisonMetrics),
    comparisonSha256: sha256Schema, reportSha256: sha256Schema }).strict()),
}).strict();
export type RecoveryManifest = Omit<z.infer<typeof recoveryManifestSchema>, "excludedTableData"> & { excludedTableData?: (typeof DIAGNOSTIC_TABLE_DATA)[] };

/** All persisted facts, including baseline memberships and any stored report rows.
 * BaselineQueries snapshots/comparisons/rendered text are code-dependent diagnostics,
 * not stored bytes. Older manifests remain usable without their producing renderer.
 */
export function storedRecoveryFacts(manifest: RecoveryManifest) {
  const { schemaSha256, tables, sequences, migrations } = manifest;
  return { schemaSha256, tables, sequences, migrations, ...(manifest.excludedTableData?.length ? { excludedTableData: manifest.excludedTableData } : {}) };
}

export function assertStoredRecoveryFacts(expected: RecoveryManifest, actual: RecoveryManifest): void {
  if (fingerprint(storedRecoveryFacts(expected)) !== fingerprint(storedRecoveryFacts(actual))) {
    throw new Error("Restored schema, stored rows, sequences or migrations differ from the exported snapshot.");
  }
}

export async function sequenceState(client: Client): Promise<RecoveryManifest["sequences"]> {
  const sequences = await client.query<{ schema: string; name: string }>(`select n.nspname as schema,c.relname as name
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where c.relkind='S' and n.nspname in ('public','drizzle') order by n.nspname,c.relname`);
  const result: RecoveryManifest["sequences"] = [];
  for (const row of sequences.rows) {
    const state = await client.query<{ last_value: string; is_called: boolean }>(`select last_value::text,is_called from ${quoteIdentifier(row.schema)}.${quoteIdentifier(row.name)}`);
    result.push({ ...row, lastValue: state.rows[0]!.last_value, isCalled: state.rows[0]!.is_called });
  }
  return result;
}

/** OIDs, owners and ACLs intentionally differ after a restore. Definitions must not. */
async function schemaFingerprint(client: Client): Promise<string> {
  const definitions = [];
  for (const query of [
    `select n.nspname,c.relname,c.relkind,a.attnum,a.attname,format_type(a.atttypid,a.atttypmod) as type,
      a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid) as default_expression,
      co.collname as collation from pg_class c join pg_namespace n on n.oid=c.relnamespace
      join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
      left join pg_attrdef d on d.adrelid=c.oid and d.adnum=a.attnum left join pg_collation co on co.oid=a.attcollation
      where n.nspname in ('public','drizzle') and c.relkind in ('r','p','v','m') order by n.nspname,c.relname,a.attnum`,
    `select n.nspname,c.relname,con.conname,con.convalidated,pg_get_constraintdef(con.oid,true) as definition
      from pg_constraint con join pg_class c on c.oid=con.conrelid join pg_namespace n on n.oid=c.relnamespace
      where n.nspname in ('public','drizzle') order by n.nspname,c.relname,con.conname`,
    `select schemaname,tablename,indexname,indexdef from pg_indexes where schemaname in ('public','drizzle') order by schemaname,tablename,indexname`,
    `select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as arguments,pg_get_functiondef(p.oid) as definition
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','drizzle') order by n.nspname,p.proname,arguments`,
    `select n.nspname,c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid,true) as definition
      from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
      where not t.tgisinternal and n.nspname in ('public','drizzle') order by n.nspname,c.relname,t.tgname`,
    `select n.nspname,t.typname,e.enumsortorder,e.enumlabel from pg_enum e join pg_type t on t.oid=e.enumtypid
      join pg_namespace n on n.oid=t.typnamespace where n.nspname in ('public','drizzle') order by n.nspname,t.typname,e.enumsortorder`,
    `select schemaname,sequencename,data_type,start_value::text,min_value::text,max_value::text,increment_by::text,cycle,cache_size::text
      from pg_sequences where schemaname in ('public','drizzle') order by schemaname,sequencename`,
  ]) definitions.push((await client.query(query)).rows);
  return fingerprint(definitions);
}

/** Caller owns one read-only REPEATABLE READ transaction, shared with pg_dump. */
export async function captureRecoveryManifest(client: Client, options: { includeDerivedDiagnostics?: boolean; signal?: AbortSignal; excludedTableData?: (typeof DIAGNOSTIC_TABLE_DATA)[] } = {}): Promise<RecoveryManifest> {
  await client.query("set local timezone='UTC'");
  await client.query("set local search_path=public,pg_catalog");
  const tables = await client.query<{ schema: string; name: string }>(`select n.nspname as schema,c.relname as name
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where c.relkind in ('r','p') and n.nspname not in ('information_schema','pg_catalog') and n.nspname not like 'pg_toast%'
    order by n.nspname,c.relname`);
  if (tables.rows.some(row => !["public", "drizzle"].includes(row.schema))) throw new Error("Recovery verification found an unsupported application schema.");
  const excludedTableData = options.excludedTableData ?? (tables.rows.some(table => `${table.schema}.${table.name}` === DIAGNOSTIC_TABLE_DATA) ? [DIAGNOSTIC_TABLE_DATA] : []);
  recoveryManifestSchema.shape.excludedTableData.parse(excludedTableData);
  const tableFingerprints: RecoveryManifest["tables"] = [];
  for (const table of tables.rows) {
    if (excludedTableData.includes(`${table.schema}.${table.name}` as typeof DIAGNOSTIC_TABLE_DATA)) continue;
    const hash = createHash("sha256"); let rowCount = 0;
    // A server cursor bounds memory; C collation makes ordering independent of host locale.
    await client.query(`declare recovery_rows no scroll cursor for select to_jsonb(t)::text as value
      from ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)} t order by to_jsonb(t)::text collate "C"`);
    try {
      while (true) {
        const batch = await client.query<{ value: string }>("fetch forward 500 from recovery_rows");
        if (!batch.rows.length) break;
        for (const row of batch.rows) { hash.update(row.value).update("\n"); rowCount += 1; }
      }
    } finally { await client.query("close recovery_rows"); }
    tableFingerprints.push({ ...table, rowCount, sha256: hash.digest("hex") });
  }
  const migrations = (await client.query<{ id: number; hash: string; createdAt: string }>(
    'select id,hash,created_at::text as "createdAt" from drizzle.__drizzle_migrations order by id')).rows;
  if (options.includeDerivedDiagnostics === false) return recoveryManifestSchema.parse({
    excludedTableData, schemaSha256: await schemaFingerprint(client), tables: tableFingerprints,
    sequences: await sequenceState(client), migrations, baselines: [], reports: [],
  });
  // Drizzle accepts a connected Client. No query may acquire an unrelated pool connection.
  // Baseline detail queries use Promise.all for pools; serialize them on this snapshot
  // connection, avoiding the deprecated node-postgres concurrent Client.query API.
  let pending: Promise<unknown> = Promise.resolve();
  const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
  const serialClient = new Proxy(client, { get(target, key, receiver) {
    if (key !== "query") return Reflect.get(target, key, receiver);
    return (...args: unknown[]) => {
      const result = pending.then(() => query(...args));
      pending = result.catch(() => undefined);
      return result;
    };
  } });
  const queries = new BaselineQueries(drizzle({ client: serialClient, schema }) as unknown as ScopeSigmaDatabase, "caller");
  const projects = (await client.query<{ id: string }>("select id from projects order by id")).rows;
  const baselines: RecoveryManifest["baselines"] = [], reports: RecoveryManifest["reports"] = [];
  await assertRecoveryWorkerCurrent();
  const diagnostics = new RecoveryDiagnosticsClient(options.signal);
  try {
    for (const project of projects) {
      const listed = await queries.list(project.id);
      const ordered = [...listed.baselines].sort((a, b) => a.snapshotSequence - b.snapshotSequence || a.id.localeCompare(b.id));
      for (const baseline of ordered) {
        // Every read stays on the caller's exported snapshot connection. Only the
        // fetched DTO crosses to the worker; it has no database access.
        const snapshot = await queries.snapshot(project.id, baseline.id);
        const result = await diagnostics.capture({ projectId: project.id, snapshot, onlyBaseline: ordered.length === 1 });
        baselines.push(result.baseline);
        reports.push(...result.reports);
      }
    }
  } finally { await diagnostics.close(); }
  return recoveryManifestSchema.parse({ excludedTableData, schemaSha256: await schemaFingerprint(client), tables: tableFingerprints,
    sequences: await sequenceState(client), migrations, baselines, reports });
}

/** Explicitly verify excluded contents separately; their schema is still fingerprinted. */
export async function assertExcludedTableDataEmpty(client: Client, excluded: readonly string[]) {
  recoveryManifestSchema.shape.excludedTableData.parse(excluded);
  if (!excluded.length) return;
  const exists = await client.query("select to_regclass('public.diagnostic_events') as name");
  if (!exists.rows[0]?.name) throw new Error("Excluded diagnosis table is missing after restore.");
  if ((await client.query("select 1 from public.diagnostic_events limit 1")).rowCount) throw new Error("Excluded diagnosis table is not empty after restore.");
}
