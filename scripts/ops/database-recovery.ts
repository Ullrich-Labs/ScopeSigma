import { recoveryToolEnvironment } from "./child-environment";
import { BACKUP_DOWNLOAD_RESERVE_MULTIPLIER, BACKUP_RESERVE_FLOOR_BYTES } from "./backup-space-policy";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, write } from "node:fs";
import { mkdir, open, readFile, readdir, stat, statfs, unlink } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { z } from "zod";
import { newUuidV7 } from "@/shared/uuid";
import { entraProfileUpdateColumns, entraSessionUpdateColumns, provisionApplicationRole, provisionPurgeRole, purgeRoleConnection, purgeFunctionSignatures, validatePurgeRoleConnection } from "./application-role";
import { verifyCurrentSchema } from "./database-support";
import { getDatabaseName, recoveryClientConfig, recoveryConnection, recoveryToolConnectionEnvironment } from "./recovery-connection";
import { assertRecoveryWorkerCurrent } from "./recovery-diagnostics-client";
import { assertExcludedTableDataEmpty, assertStoredRecoveryFacts, captureRecoveryManifest, fingerprint, quoteIdentifier, recoveryManifestSchema, sequenceState, sha256Schema, storedRecoveryFacts } from "./recovery-manifest";

const databasePropertiesSchema = z.object({
  encoding: z.string(), localeProvider: z.enum(["c", "i", "b"]), collation: z.string(), ctype: z.string(),
  locale: z.string().nullable(), icuRules: z.string().nullable(),
}).strict();
export const backupMetadataSchema = z.object({
  formatVersion: z.literal(1), status: z.literal("COMPLETE"), createdAt: z.iso.datetime(),
  application: z.object({ version: z.string(), sourceRevision: z.string(), sourceDirty: z.string() }).strict(),
  source: z.object({ databaseName: z.string(), serverVersion: z.string(), serverVersionNum: z.number().int(), database: databasePropertiesSchema }).strict(),
  tools: z.object({ pgDump: z.string(), pgRestore: z.string() }).strict(),
  backup: z.object({ filename: z.string(), bytes: z.number().int().positive(), sha256: sha256Schema }).strict(),
  manifest: recoveryManifestSchema,
  manifestSha256: sha256Schema,
}).strict();
export type BackupMetadata = z.infer<typeof backupMetadataSchema>;
export const restoreReceiptSchema = z.object({
  formatVersion: z.literal(1), status: z.literal("PASS"), createdAt: z.iso.datetime(),
  backup: z.object({ filename: z.string(), sha256: sha256Schema }).strict(),
  source: z.object({ databaseName: z.string() }).strict(),
  target: z.object({ host: z.string(), port: z.number().int().positive(), databaseName: z.string() }).strict(),
  verification: z.object({ manifestSha256: sha256Schema, tableCount: z.number().int(), baselineCount: z.number().int(), reportCount: z.number().int(),
    basis: z.literal("STORED_DATA_V1").optional(), storedFactsSha256: sha256Schema.optional() }).strict(),
  applicationRole: z.object({ name: z.string(), verified: z.literal(true) }).strict(),
}).strict();
export type RestoreReceipt = z.infer<typeof restoreReceiptSchema>;
export class BackupBusyError extends Error {
  constructor() { super("Another backup capture is already running."); this.name = "BackupBusyError"; }
}
/** A capture, verification or tool failure with an operator-actionable cause; a download answers it as retryable (#235). */
export class BackupOperationalError extends Error {}
export class BackupSpaceError extends Error {
  constructor() { super("Insufficient free space to prepare a fresh backup. Free backup storage and try again."); this.name = "BackupSpaceError"; }
}
/** Preserve ENOSPC through wrapped filesystem failures without exposing tool stderr. */
export function isBackupStorageFull(error: unknown): boolean {
  const visited = new Set<unknown>();
  while (error && typeof error === "object" && !visited.has(error)) {
    visited.add(error);
    if (error instanceof BackupSpaceError || ("code" in error && error.code === "ENOSPC")) return true;
    error = "cause" in error ? error.cause : undefined;
  }
  return false;
}
/** Admission reserve only; retained backups are never pruned (ADR-033). */
export async function assertBackupSpace(directory: string, filesystemStats: (directory: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }> = statfs, reserveMultiplier = 1, additionalBytes: number | bigint = 0): Promise<void> {
  const space = await filesystemStats(directory);
  let newest: { mtimeMs: number; size: number } | undefined;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".dump")) continue;
    const file = await stat(path.join(directory, entry.name));
    if (!newest || file.mtimeMs > newest.mtimeMs) newest = file;
  }
  const required = [BACKUP_RESERVE_FLOOR_BYTES, 3n * BigInt(newest?.size ?? 0)].reduce((a, b) => a > b ? a : b);
  if (BigInt(space.bavail) * BigInt(space.bsize) < required * BigInt(reserveMultiplier) + BigInt(additionalBytes)) throw new BackupSpaceError();
}
export const DOWNLOAD_METADATA_ALLOWANCE = 1024n * 1024n;
/** Conservative tar/gzip allocation, shared by capture and archive admission. */
export function archiveHeadroom(dumpBytes: bigint, metadataBytes: bigint): bigint {
  return 2n * (dumpBytes + metadataBytes) + 1024n * 1024n;
}
export function downloadByteBudget(free: bigint, newest: bigint, estimate: bigint, metadataBytes = DOWNLOAD_METADATA_ALLOWANCE): bigint {
  // free - c - m - archiveHeadroom(c, m) >= 2 * max(2 GiB, 3P, 3c).
  // Headroom is 2(c+m)+h: solve 3c <= free-2R-3m-h and
  // 9c <= free-3m-h, where R=max(2 GiB,3P). Integer bounds round down.
  const reserve = 3n * newest > BACKUP_RESERVE_FLOOR_BYTES ? 3n * newest : BACKUP_RESERVE_FLOOR_BYTES;
  const multiplier = BigInt(BACKUP_DOWNLOAD_RESERVE_MULTIPLIER);
  const overhead = metadataBytes + archiveHeadroom(0n, metadataBytes);
  const fixedBound = (free - multiplier * reserve - overhead) / 3n;
  const growthBound = (free - overhead) / (3n + 3n * multiplier);
  const budget = fixedBound < growthBound ? fixedBound : growthBound;
  if (budget < (estimate > newest ? estimate : newest) || budget <= 0n) throw new BackupSpaceError();
  return budget;
}
/** Check each pipe chunk before any of its bytes reach disk. No polling overshoot. */
export async function writeDownloadChunk(fd: number, chunk: Buffer, written: bigint, budget: bigint,
  writeBytes = (buffer: Buffer, offset: number) => new Promise<number>((resolve, reject) => {
    write(fd, buffer, offset, buffer.length - offset, null, (error, bytes) => error ? reject(error) : resolve(bytes));
  })): Promise<bigint> {
  if (written + BigInt(chunk.length) > budget) throw new BackupSpaceError();
  let offset = 0;
  while (offset < chunk.length) {
    const bytes = await writeBytes(chunk, offset);
    if (bytes <= 0) throw new BackupOperationalError("Backup writer made no progress.");
    offset += bytes;
  }
  return written + BigInt(chunk.length);
}
const targetNameSchema = z.string().regex(/^scopesigma_restore_[a-z0-9_]+$/).max(63);
const quoteLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;

export function databaseConnection(value: string, databaseName: string): string {
  const url = recoveryConnection(value); url.pathname = `/${encodeURIComponent(databaseName)}`; return url.toString();
}
export function validateRestoreName(target: string, source: string): string {
  const name = targetNameSchema.parse(target);
  if (name === source) throw new Error("Restore target must differ from the backup source database.");
  return name;
}
export function assertRestoreReceiptTarget(connectionString: string, receipt: RestoreReceipt): void {
  restoreReceiptSchema.parse(receipt);
  const url = recoveryConnection(connectionString), name = getDatabaseName(connectionString);
  validateRestoreName(name, receipt.source.databaseName);
  if (url.hostname !== receipt.target.host || Number(url.port || 5432) !== receipt.target.port || name !== receipt.target.databaseName) throw new Error("Connection does not match the verified restore target.");
}
export function postgresMajor(version: string): number {
  const found = version.match(/\(PostgreSQL\)\s+(\d+)(?:\.|\s|$)/);
  if (!found) throw new BackupOperationalError("Unable to identify the PostgreSQL client version.");
  return Number(found[1]);
}
export function assertCompatiblePostgres(serverVersionNum: number, dumpVersion: string, restoreVersion: string): void {
  const supportedMajor = 19;
  const major = Math.floor(serverVersionNum / 10000);
  if (major !== supportedMajor || postgresMajor(dumpVersion) !== major || postgresMajor(restoreVersion) !== major) {
    throw new BackupOperationalError(`Recovery requires matching PostgreSQL ${supportedMajor} server, pg_dump and pg_restore major versions.`);
  }
}

/** Never interpolate a connection string into a shell command or process arguments. */
async function postgresTool(command: "pg_dump" | "pg_restore", args: string[], connectionString?: string, outputFd?: number, signal?: AbortSignal, byteBudget?: bigint): Promise<string> {
  const connectionEnvironment = connectionString ? recoveryToolConnectionEnvironment(connectionString) : {};
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true,
      env: { ...recoveryToolEnvironment(), ...connectionEnvironment, LC_ALL: "C" },
      stdio: ["ignore", byteBudget === undefined ? outputFd ?? "pipe" : "pipe", "pipe"], timeout: 300_000, signal });
    let output = ""; let warnings = false; let diagnosticTail = ""; let storageFull = false;
    let bytes = 0n;
    let writeFailure: unknown;
    // Async iteration pulls the next chunk only after the disk write completes.
    const drained = (async () => {
      if (!child.stdout) return;
      try {
        for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
          if (byteBudget !== undefined) bytes = await writeDownloadChunk(outputFd!, chunk, bytes, byteBudget);
          else if (output.length < 2_000_000) output += chunk.toString();
        }
      } catch (error) {
        writeFailure = error; storageFull ||= isBackupStorageFull(error); child.kill("SIGTERM");
      }
    })();
    child.stderr?.on("data", (chunk: Buffer) => {
      warnings = true;
      const diagnostic = diagnosticTail + chunk.toString();
      // Only pg_dump's own output write; server-side ENOSPC is a database problem, not backup storage.
      storageFull ||= command === "pg_dump" && outputFd !== undefined && /could not write to output file: No space left on device/.test(diagnostic);
      diagnosticTail = diagnostic.slice(-64);
    });
    child.once("error", () => {
      // An aborted running process must close before its file or snapshot is released.
      if (!signal?.aborted) reject(new BackupOperationalError(`${command} could not run. Use the operations container and check its PostgreSQL client installation.`));
    });
    child.once("close", async (code, signal) => {
      await drained;
      if (storageFull) reject(new BackupSpaceError());
      else if (writeFailure) reject(writeFailure);
      else if (code !== 0 || signal) reject(new BackupOperationalError(`${command} failed${signal ? ` (${signal})` : ` (exit ${code})`}. The partial artifact or new target is retained; no existing database was replaced.`));
      else if (warnings) reject(new BackupOperationalError(`${command} reported a warning; recovery has not been accepted. Retained artifacts require investigation.`));
      else resolve(output.trim());
    });
  });
}
export async function sha256File(filename: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}
async function writeExclusiveJson(filename: string, value: unknown): Promise<void> {
  const file = await open(filename, "wx", 0o600);
  try { await file.writeFile(JSON.stringify(value, null, 2) + "\n"); await file.sync(); }
  finally { await file.close(); }
}
async function connectedClient(connectionString: string): Promise<Client> {
  const client = new Client(recoveryClientConfig(connectionString));
  try { await client.connect(); return client; }
  catch { await client.end().catch(() => undefined); throw new BackupOperationalError("Recovery could not connect to the configured database. Check the container network and credentials."); }
}
async function serverFacts(client: Client) {
  const result = await client.query<{ databaseName: string; serverVersion: string; serverVersionNum: number;
    encoding: string; localeProvider: "c" | "i" | "b"; collation: string; ctype: string; locale: string | null; icuRules: string | null }>(
    `select current_database() as "databaseName",current_setting('server_version') as "serverVersion",
      current_setting('server_version_num')::int as "serverVersionNum",pg_encoding_to_char(encoding) as encoding,
      datlocprovider as "localeProvider",datcollate as collation,datctype as ctype,datlocale as locale,daticurules as "icuRules"
      from pg_database where datname=current_database()`);
  const { databaseName, serverVersion, serverVersionNum, ...database } = result.rows[0]!;
  return { databaseName, serverVersion, serverVersionNum, database };
}

export async function createBackup(options: { connectionString: string; directory: string; sourceRevision: string; sourceDirty: string; serializeCapture?: boolean;
  statfs?: Parameters<typeof assertBackupSpace>[1];
  spaceReserveMultiplier?: number;
  downloadBudget?: boolean;
  onProgress?: (event: "snapshot-exported") => Promise<void> }): Promise<{ dumpPath: string; metadataPath: string; metadata: BackupMetadata }> {
  recoveryConnection(options.connectionString);
  const pgDump = await postgresTool("pg_dump", ["--version"]), pgRestore = await postgresTool("pg_restore", ["--version"]);
  // Refuse a stale or missing diagnostics worker before any snapshot or dump file exists.
  await assertRecoveryWorkerCurrent();
  const directory = path.resolve(options.directory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const createdAt = new Date().toISOString();
  const dumpPath = path.join(directory, `scopesigma-${createdAt.replaceAll(/[:.]/g, "-")}-${newUuidV7()}.dump`);
  const metadataPath = `${dumpPath}.json`;
  const client = await connectedClient(options.connectionString);
  const dumpCancellation = new AbortController();
  let sessionLost = false;
  const loseSession = () => { sessionLost = true; dumpCancellation.abort(); };
  const assertSession = () => { if (sessionLost) throw new BackupOperationalError("The backup snapshot connection was lost. No complete backup was accepted."); };
  client.on("error", loseSession);
  client.on("end", loseSession);
  let output: Awaited<ReturnType<typeof open>> | undefined;
  try {
    if (options.serializeCapture) {
      // The lock belongs to the very session whose transaction supplies the snapshot
      // and manifest. Losing it also invalidates capture, and cancels pg_dump.
      const lock = await client.query<{ acquired: boolean }>("select pg_try_advisory_lock(1396917317, 1111573323) as acquired");
      if (!lock.rows[0]?.acquired) throw new BackupBusyError();
    }
    await assertBackupSpace(directory, options.statfs, options.spaceReserveMultiplier);
    let byteBudget: bigint | undefined;
    let previousDumpBytes = 0n;
    if (options.downloadBudget) {
      const files = await Promise.all((await readdir(directory)).filter(name => name.endsWith(".dump")).map(name => stat(path.join(directory, name))));
      files.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const newest = BigInt(files[0]?.size ?? 0);
      previousDumpBytes = newest;
      // pg_database_size is available to the app role for its own database.
      // Admission is deliberately conservative: the dump is usually compressed.
      let estimate = newest;
      try { estimate = BigInt((await client.query("select pg_database_size(current_database())::text as bytes")).rows[0].bytes); } catch { /* use newest retained dump */ }
      const space = await (options.statfs ?? statfs)(directory);
      byteBudget = downloadByteBudget(BigInt(space.bavail) * BigInt(space.bsize), newest, estimate);
    }
    await client.query("begin isolation level repeatable read read only");
    await client.query("set local lock_timeout='5s'");
    await client.query("set local statement_timeout='120s'");
    const source = await serverFacts(client);
    assertCompatiblePostgres(source.serverVersionNum, pgDump, pgRestore);
    await verifyCurrentSchema({ recoveryUrl: options.connectionString });
    const exported = await client.query<{ snapshot: string }>("select pg_export_snapshot() as snapshot");
    const sequencesBefore = await sequenceState(client);
    await options.onProgress?.("snapshot-exported");
    assertSession();
    output = await open(dumpPath, "wx", 0o600);
    // Both consumers finish before closing the exporting transaction, including failure paths.
    const [dumped, captured] = await Promise.allSettled([
      postgresTool("pg_dump", ["--exclude-table-data=public.diagnostic_events", "--format=custom", "--no-owner", "--no-acl", "--lock-wait-timeout=5000", `--snapshot=${exported.rows[0]!.snapshot}`], options.connectionString, output.fd, dumpCancellation.signal, byteBudget),
      captureRecoveryManifest(client, { signal: dumpCancellation.signal }),
    ]);
    if (dumped.status === "rejected") throw dumped.reason;
    if (captured.status === "rejected") throw captured.reason;
    assertSession();
    if (fingerprint(sequencesBefore) !== fingerprint(await sequenceState(client))) throw new BackupOperationalError("A database sequence changed during backup. Stop schema changes and retry; the partial dump is retained.");
    await output.sync(); await output.close(); output = undefined;
    await client.query("commit");
    const packageJson = JSON.parse(await readFile(path.resolve("package.json"), "utf8")) as { version: string };
    const metadata = backupMetadataSchema.parse({ formatVersion: 1, status: "COMPLETE", createdAt,
      application: { version: packageJson.version, sourceRevision: options.sourceRevision, sourceDirty: options.sourceDirty }, source,
      tools: { pgDump, pgRestore }, backup: { filename: path.basename(dumpPath), bytes: (await stat(dumpPath)).size, sha256: await sha256File(dumpPath) },
      manifest: captured.value, manifestSha256: fingerprint(captured.value) });
    assertSession();
    if (options.downloadBudget) {
      // Recheck with the actual metadata size before accepting the retained pair.
      const metadataBytes = BigInt(Buffer.byteLength(JSON.stringify(metadata, null, 2) + "\n"));
      const space = await (options.statfs ?? statfs)(directory);
      const dumpBytes = BigInt(metadata.backup.bytes);
      // Reuse the exact bound with current free space and actual metadata, also
      // retaining the previous dump reserve if metadata exceeded the allowance.
      downloadByteBudget(BigInt(space.bavail) * BigInt(space.bsize) + dumpBytes, previousDumpBytes, dumpBytes, metadataBytes);
    }
    await writeExclusiveJson(metadataPath, metadata);
    assertSession();
    return { dumpPath, metadataPath, metadata };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (options.downloadBudget && isBackupStorageFull(error)) {
      await output?.close(); output = undefined;
      await unlink(dumpPath).catch(() => undefined);
      await unlink(metadataPath).catch(() => undefined);
    }
    throw error;
  }
  finally {
    try { await output?.close(); }
    finally {
      client.removeListener("end", loseSession);
      await client.end();
      assertSession();
    }
  }
}

export async function readVerifiedBackup(dumpPath: string): Promise<BackupMetadata> {
  const metadata = backupMetadataSchema.parse(JSON.parse(await readFile(`${dumpPath}.json`, "utf8")));
  if (metadata.backup.filename !== path.basename(dumpPath) || metadata.backup.bytes !== (await stat(dumpPath)).size ||
    metadata.backup.sha256 !== await sha256File(dumpPath) || metadata.manifestSha256 !== fingerprint(metadata.manifest)) throw new BackupOperationalError("Backup checksum, size, filename or manifest does not match its metadata. Restore refused.");
  return metadata;
}


/** Reassert both historical ACLs after restore, even if the tool reports a warning. */
export async function revokePublicPurgeFunctions(connectionString: string): Promise<void> {
  const client = await connectedClient(connectionString);
  try {
    for (const signature of [...await purgeFunctionSignatures(client), "public.project_purge_authorized(uuid)"]) {
      if ((await client.query("select to_regprocedure($1) as object", [signature])).rows[0]?.object) {
        await client.query(`revoke all on function ${signature} from public`);
      }
    }
  } finally { await client.end(); }
}

/** Catalog checks do not mutate restored data, including when a permission is unexpectedly broad. */
export async function verifyApplicationRecoveryRole(applicationUrl: string): Promise<string> {
  const client = await connectedClient(applicationUrl);
  try {
    const role = await client.query<{ name: string; unsafe: boolean }>(`select rolname as name,
      rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls or rolinherit as unsafe from pg_roles where rolname=current_user`);
    if (!role.rows[0] || role.rows[0].unsafe) throw new Error("Restored application role has an unsafe role attribute.");
    const unsafe = await client.query(`select 1 from pg_auth_members where member=(select oid from pg_roles where rolname=current_user)
      union all select 1 from pg_class where relowner=(select oid from pg_roles where rolname=current_user)
      union all select 1 from pg_database where datname=current_database() and datdba=(select oid from pg_roles where rolname=current_user)
      union all select 1 where has_schema_privilege('public','CREATE') or has_database_privilege(current_database(),'CREATE,TEMP')
      union all select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','drizzle') and c.relkind in ('r','p') and has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER')
      union all select 1 where has_table_privilege('public.baseline_membership_seals','INSERT')
      union all select 1 from pg_tables where schemaname='public' and tablename not in ('projects','scope_items','estimates','phases','calculation_model_versions','lookup_set_versions','tags','project_dimension_values','resource_types','departments','billing_packages','users','user_sessions','project_access_grants','system_admin_grants')
        and has_any_column_privilege(quote_ident(schemaname)||'.'||quote_ident(tablename),'UPDATE')`);
    for (const [table, mirrors, revisions] of [
      ["tags", ["name", "normalized_name", "lifecycle_state", "current_revision_id"], "tag_revisions"],
      ["project_dimension_values", ["label", "lifecycle_state", "current_revision_id"], "project_dimension_value_revisions"],
      ["resource_types", ["name", "lifecycle_state", "current_revision_id"], "resource_type_revisions"],
      ["departments", ["name", "lifecycle_state", "current_revision_id"], "department_revisions"],
      // D-222 / migration 0037: the billing package list follows the same guarded-mirror pattern.
      ["billing_packages", ["code", "name", "modul", "lifecycle_state", "current_revision_id"], "billing_package_revisions"],
    ] as const) {
      const columns = await client.query<{ name: string }>("select column_name as name from information_schema.columns where table_schema='public' and table_name=$1", [table]);
      const revised = columns.rows.some(row => row.name === "current_revision_id");
      for (const { name } of columns.rows) {
        const allowed = (await client.query("select has_column_privilege($1,$2,'UPDATE') as allowed", [`public.${table}`, name])).rows[0].allowed;
        const expected = revised && mirrors.some(column => column === name);
        if (allowed !== expected) throw new Error("Application vocabulary UPDATE grants must match the guarded mirrors at this schema level.");
      }
      if (revised) for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"] as const) {
        const allowed = (await client.query("select has_table_privilege($1,$2) as allowed", [`public.${revisions}`, privilege])).rows[0].allowed;
        if (allowed !== (privilege === "SELECT" || privilege === "INSERT")) throw new Error("Application vocabulary revisions must be readable and append-only.");
      }
    }
    for (const table of ["admin_settings", "admin_project_purges"]) {
      if ((await client.query("select to_regclass($1) as object", [`public.${table}`])).rows[0]?.object) {
        const grants = await client.query("select has_table_privilege($1,'SELECT') as readable, has_table_privilege($1,'INSERT,UPDATE,DELETE') or has_any_column_privilege($1,'INSERT,UPDATE') as unsafe", [`public.${table}`]);
        if (grants.rows[0]?.unsafe) throw new Error("Application role must not write admin tables.");
        if (!grants.rows[0]?.readable) throw new Error(`Restored application role is missing required SELECT on ${table}.`);
      }
    }
    if ((await client.query("select to_regclass('public.company_logo_revisions') as object")).rows[0]?.object) {
      const grants = (await client.query(`select has_table_privilege('public.company_logo_revisions','SELECT') as readable,
        has_table_privilege('public.company_logo_revisions','INSERT') as insertable,
        has_any_column_privilege('public.company_logo_revisions','UPDATE') as writable`)).rows[0];
      if (!grants.readable || !grants.insertable || grants.writable) throw new Error("Company logo revisions must be readable and append-only.");
    }
    if ((await client.query("select to_regclass('public.diagnostic_events') as object")).rows[0]?.object) {
      const grants = (await client.query(`select has_table_privilege('public.diagnostic_events','SELECT') as readable,
        has_table_privilege('public.diagnostic_events','INSERT') as insertable,
        has_table_privilege('public.diagnostic_events','UPDATE,DELETE,TRUNCATE') as unsafe,
        has_function_privilege('public.diagnostic_events_prune()','EXECUTE') as prune`)).rows[0];
      if (!grants.readable || !grants.insertable || grants.unsafe || !grants.prune) throw new Error("Diagnosis log grants must be append-only with bounded prune.");
    }
    const hasEntra = Boolean((await client.query("select to_regclass('public.user_sessions') as object")).rows[0]?.object);
    const hasUpn = hasEntra && Boolean((await client.query(`select 1 from pg_attribute
      where attrelid='public.users'::regclass and attname='upn' and attnum>0 and not attisdropped`)).rowCount);
    const userMetadata = hasEntra ? entraProfileUpdateColumns.filter(column => column !== "upn" || hasUpn) : [];
    const updateGrants = hasEntra ? [["public.users", userMetadata], ["public.user_sessions", entraSessionUpdateColumns]] as const
      : [["public.users", userMetadata]] as const;
    for (const [table, expected] of updateGrants) {
      const actual = await client.query<{ name: string }>(`select attname as name from pg_attribute
        where attrelid=$1::regclass and attnum > 0 and not attisdropped
          and has_column_privilege(attrelid, attnum, 'UPDATE')`, [table]);
      if (JSON.stringify(actual.rows.map(row => row.name).sort()) !== JSON.stringify(expected)) {
        throw new Error("Application Entra UPDATE grants must match the mutable profile and session columns.");
      }
    }
    if (hasEntra) {
      const grants = (await client.query(`select has_table_privilege('public.user_sessions','SELECT') as readable,
        has_table_privilege('public.user_sessions','INSERT') as insertable`)).rows[0];
      if (!grants.readable || !grants.insertable) throw new Error("Application Entra sessions require SELECT and INSERT.");
    }
    for (const table of ["public.project_access_grants", "public.system_admin_grants"]) {
      if (!(await client.query("select to_regclass($1) as object", [table])).rows[0]?.object) continue;
      const grants = (await client.query(`select has_table_privilege($1,'SELECT') as readable,
        has_table_privilege($1,'INSERT') as insertable,
        has_table_privilege($1,'UPDATE,DELETE') as unsafe,
        array(select attname::text from pg_attribute where attrelid=$1::regclass and attnum>0 and not attisdropped
          and has_column_privilege(attrelid,attnum,'UPDATE') order by attname) as writable`, [table])).rows[0];
      if (!grants.readable || !grants.insertable || grants.unsafe || JSON.stringify(grants.writable) !== JSON.stringify(["end_reason", "ended_at", "ended_by"])) {
        throw new Error("Application access grant privileges must allow reads, inserts and end stamps only.");
      }
    }
    for (const signature of await purgeFunctionSignatures(client)) {
      const grants = await client.query(`select has_function_privilege($1::regprocedure,'EXECUTE') as app,
        exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          where p.oid=$1::regprocedure and a.grantee=0 and a.privilege_type='EXECUTE') as public`, [signature]);
      if (grants.rows[0].public) throw new Error("PUBLIC must not execute the purge function.");
      if (grants.rows[0].app) throw new Error("Application role must not execute admin_purge_project.");
    }
    if ((await client.query("select 1 from information_schema.columns where table_schema='public' and table_name='projects' and column_name='hidden'")).rowCount
      && !(await client.query("select has_column_privilege('public.projects','hidden','UPDATE') as allowed")).rows[0]?.allowed) {
      throw new Error("Restored application role is missing required UPDATE on projects.hidden.");
    }
    if (unsafe.rowCount) throw new Error("Restored application role has administrative, ownership or historical rewrite privileges.");
    for (const table of ["projects", "scope_item_revisions", "estimate_revisions", "baselines", "baseline_membership_seals", "phase_allocations"]) await client.query(`select count(*) from public.${quoteIdentifier(table)}`);
    const writes = await client.query<{ allowed: boolean }>(`select has_table_privilege('public.scope_item_revisions','INSERT') and
      has_table_privilege('public.estimate_revisions','INSERT') and has_table_privilege('public.baselines','INSERT') and
      has_column_privilege('public.projects','change_sequence','UPDATE') and has_column_privilege('public.scope_items','current_revision_id','UPDATE') as allowed`);
    if (!writes.rows[0]?.allowed) throw new Error("Restored application role is missing required application write grants.");
    return role.rows[0].name;
  } finally { await client.end(); }
}

export async function restoreBackup(options: { dumpPath: string; adminConnectionString: string; applicationConnectionString: string; purgeConnectionString?: string; targetDatabase: string; receiptDirectory?: string; onDatabaseCreated?: (databaseName: string) => void }): Promise<{ receipt: RestoreReceipt; receiptPath: string }> {
  const dumpPath = path.resolve(options.dumpPath);
  // Validate artifacts and target identity before opening a database connection.
  const metadata = await readVerifiedBackup(dumpPath);
  const target = validateRestoreName(options.targetDatabase, metadata.source.databaseName);
  const adminUrl = recoveryConnection(options.adminConnectionString), appUrl = recoveryConnection(options.applicationConnectionString);
  if (adminUrl.host !== appUrl.host || adminUrl.username === appUrl.username || !appUrl.password) throw new Error("Restore requires matching target hosts and a distinct application role with a password.");
  const targetAdminUrl = databaseConnection(options.adminConnectionString, target), targetAppUrl = databaseConnection(options.applicationConnectionString, target);
  const targetPurgeUrl = options.purgeConnectionString ? databaseConnection(options.purgeConnectionString, target) : purgeRoleConnection(targetAdminUrl);
  const purgeRole = validatePurgeRoleConnection(targetAdminUrl, targetPurgeUrl);
  if (purgeRole.role === decodeURIComponent(new URL(targetAppUrl).username)) throw new Error("Application and purge roles must be distinct.");
  const pgDump = await postgresTool("pg_dump", ["--version"]), pgRestore = await postgresTool("pg_restore", ["--version"]);
  assertCompatiblePostgres(metadata.source.serverVersionNum, pgDump, pgRestore);
  await postgresTool("pg_restore", ["--list", dumpPath]);
  const admin = await connectedClient(options.adminConnectionString);
  let created = false;
  try {
    const destinationServer = await serverFacts(admin);
    assertCompatiblePostgres(destinationServer.serverVersionNum, pgDump, pgRestore);
    if ((await admin.query("select 1 from pg_database where datname=$1", [target])).rowCount) throw new Error("Restore target already exists. Choose a new name; existing databases are never overwritten or removed.");
    const database = metadata.source.database;
    const provider = { c: "libc", i: "icu", b: "builtin" }[database.localeProvider];
    const locale = database.localeProvider === "c" ? "" : ` ${database.localeProvider === "i" ? "ICU_LOCALE" : "BUILTIN_LOCALE"}=${quoteLiteral(database.locale ?? "")}`;
    const rules = database.icuRules ? ` ICU_RULES=${quoteLiteral(database.icuRules)}` : "";
    await admin.query(`create database ${quoteIdentifier(target)} template template0 encoding=${quoteLiteral(database.encoding)}
      locale_provider=${provider} lc_collate=${quoteLiteral(database.collation)} lc_ctype=${quoteLiteral(database.ctype)}${locale}${rules}`);
    created = true;
    options.onDatabaseCreated?.(target);
    // Close the restore window before any function is created, including on retained failed targets.
    await admin.query(`revoke connect, temporary on database ${quoteIdentifier(target)} from public`);
    const locked = await connectedClient(targetAdminUrl);
    try { await locked.query("alter default privileges revoke execute on functions from public"); }
    finally { await locked.end(); }
    try {
      await postgresTool("pg_restore", ["--no-owner", "--no-acl", "--exit-on-error", "--single-transaction", "--dbname", target, dumpPath], targetAdminUrl);
    } finally {
      // A committed restore with a tool warning is also a retained failed target.
      await revokePublicPurgeFunctions(targetAdminUrl);
    }
    await verifyCurrentSchema({ recoveryUrl: targetAdminUrl });
    const restored = await connectedClient(targetAdminUrl);
    let manifest: Awaited<ReturnType<typeof captureRecoveryManifest>>;
    try {
      await restored.query("begin isolation level repeatable read read only");
      const facts = await serverFacts(restored);
      if (fingerprint(facts.database) !== fingerprint(metadata.source.database)) throw new Error("Restored database locale or encoding does not match the backup.");
      manifest = await captureRecoveryManifest(restored, { includeDerivedDiagnostics: false, excludedTableData: metadata.manifest.excludedTableData });
      await assertExcludedTableDataEmpty(restored, metadata.manifest.excludedTableData);
      await restored.query("commit");
    } finally { await restored.end(); }
    assertStoredRecoveryFacts(metadata.manifest, manifest);
    await provisionApplicationRole(targetAdminUrl, targetAppUrl, { preserveExistingRole: true });
    await provisionPurgeRole(targetAdminUrl, targetPurgeUrl, { preserveExistingRole: true });
    await verifyPurgeRecoveryRole(targetPurgeUrl);
    const name = await verifyApplicationRecoveryRole(targetAppUrl);
    const receipt = restoreReceiptSchema.parse({ formatVersion: 1, status: "PASS", createdAt: new Date().toISOString(),
      backup: { filename: metadata.backup.filename, sha256: metadata.backup.sha256 }, source: { databaseName: metadata.source.databaseName },
      target: { host: adminUrl.hostname, port: Number(adminUrl.port || 5432), databaseName: target },
      verification: { manifestSha256: metadata.manifestSha256, tableCount: manifest.tables.length,
        baselineCount: manifest.tables.find(table => table.schema === "public" && table.name === "baselines")?.rowCount ?? 0,
        reportCount: metadata.manifest.reports.length, basis: "STORED_DATA_V1", storedFactsSha256: fingerprint(storedRecoveryFacts(manifest)) },
      applicationRole: { name, verified: true } });
    const receiptFilename = `${path.basename(dumpPath)}.restore-${target}-${newUuidV7()}.json`;
    const receiptPath = options.receiptDirectory
      ? path.join(path.resolve(options.receiptDirectory), receiptFilename)
      : path.join(path.dirname(dumpPath), receiptFilename);
    await writeExclusiveJson(receiptPath, receipt);
    return { receipt, receiptPath };
  } catch (error) {
    if (created) throw new Error(`Recovery verification failed; the new database ${target} is retained for investigation. ${error instanceof Error && !('code' in error) ? error.message : "Inspect the private recovery evidence and database logs."}`);
    throw error;
  } finally { await admin.end(); }
}

/** The purge login has no user-table/sequence rights and exactly one user-function grant at admin schema levels. */
export async function verifyPurgeRecoveryRole(purgeUrl: string): Promise<string> {
  const client = await connectedClient(purgeUrl);
  try {
    const role = (await client.query(`select rolname as name, rolsuper or rolcreatedb or rolcreaterole or rolinherit or rolreplication or rolbypassrls or not rolcanlogin as unsafe
      from pg_roles where rolname=current_user`)).rows[0];
    if (!role || role.unsafe) throw new Error("Purge role has unsafe attributes.");
    const unsafe = await client.query(`select 1 from pg_auth_members where member=(select oid from pg_roles where rolname=current_user) or roleid=(select oid from pg_roles where rolname=current_user)
      union all select 1 from pg_database where datdba=(select oid from pg_roles where rolname=current_user)
      union all select 1 from pg_namespace where nspowner=(select oid from pg_roles where rolname=current_user)
      union all select 1 from pg_class where relowner=(select oid from pg_roles where rolname=current_user)
      union all select 1 from pg_proc where proowner=(select oid from pg_roles where rolname=current_user)
      union all select 1 where has_database_privilege(current_database(),'CREATE,TEMP') or has_schema_privilege('public','CREATE') or not has_schema_privilege('public','USAGE')
      union all select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname not in ('pg_catalog','information_schema') and n.nspname !~ '^pg_toast'
        and ((c.relkind in ('r','p','v','m','f') and (has_table_privilege(c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') or has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
          or (c.relkind='S' and has_sequence_privilege(c.oid,'USAGE,SELECT,UPDATE')))`);
    if (unsafe.rowCount) throw new Error("Purge role has table, sequence, ownership, membership or administrative privileges.");
    const signatures = await purgeFunctionSignatures(client);
    const functions = await client.query(`select p.oid::regprocedure::text as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname not in ('pg_catalog','information_schema') and has_function_privilege(p.oid,'EXECUTE') order by p.oid`);
    if (JSON.stringify(functions.rows.map(row => `public.${row.signature.replace(/^public\./, "")}`)) !== JSON.stringify(signatures)) throw new Error("Purge role must execute only admin_purge_project, with required EXECUTE at this schema level.");
    for (const signature of signatures) {
      const unexpected = await client.query(`select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        where p.oid=$1::regprocedure and a.privilege_type='EXECUTE' and a.grantee<>p.proowner and a.grantee<>(select oid from pg_roles where rolname=current_user)`, [signature]);
      if (unexpected.rowCount) throw new Error("Only the purge login may execute admin_purge_project.");
    }
    return role.name;
  } finally { await client.end(); }
}
