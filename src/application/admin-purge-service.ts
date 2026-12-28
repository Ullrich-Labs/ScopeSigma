import { localAccess, type Access } from "./project-access";
import { diagnosticBackupCapture } from "./diagnostics/backup";
import { diagnostics } from "@/application/diagnostics";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { ApplicationError, isDatabaseUnavailable } from "@/application/errors";
import { purgeRequestSchema, type PurgeRequest, type PurgeResult } from "@/contracts/admin";
import { newUuidV7 } from "@/shared/uuid";
import { PURGE_POOL_MAX } from "@/db/pool-limits";
import { purgeConnectionProblem } from "@/config/database-connections";
import { BackupBusyError, isBackupStorageFull, createBackup, readVerifiedBackup } from "../../scripts/ops/database-recovery";
import { callDatabasePurge, connectionUnavailable, precheckPurge, PurgeDatabaseError, sqlState } from "./admin-purge-database";

export { callDatabasePurge, precheckPurge, PurgeDatabaseError, readAdminDirectory } from "./admin-purge-database";

function backupBusy() {
  return new ApplicationError({ code: "BACKUP_BUSY", httpStatus: 409, retryable: true,
    message: "Another purge or backup is running. Wait, then retry." });
}
const heldPurgePools = new WeakSet<Pool>();
const failedPurgeConnections = new WeakSet<PoolClient>();
function assertPurgeConnectionAvailable(client: PoolClient, backup?: PurgeResult["backup"] | string) {
  if (failedPurgeConnections.has(client)) throw connectionUnavailable(backup);
}
function checkPurgeConfiguration(environment: Record<string, string | undefined>) {
  const problem = purgeConnectionProblem(environment);
  if (problem) throw new ApplicationError({ code: problem, httpStatus: 503,
    message: "The dedicated purge connection configuration is invalid. Nothing was deleted; no backup was taken." });
}
export async function acquirePurgeConnection(application: Pool, purge: Pool): Promise<PoolClient> {
  // Claim before awaiting connect: a second request must report contention,
  // rather than timing out while the single client is held during a backup.
  if (heldPurgePools.has(purge) || purge.waitingCount > 0
    || (purge.totalCount >= (purge.options?.max ?? 1) && purge.idleCount === 0)) throw backupBusy();
  heldPurgePools.add(purge);
  let client: PoolClient | undefined;
  try {
    client = await purge.connect();
    failedPurgeConnections.delete(client);
    const acquired = client, release = client.release.bind(client);
    let released = false;
    const onError = (error: Error) => {
      failedPurgeConnections.add(acquired);
      try { acquired.release(error); } catch { /* Never throw from an error event listener. */ }
    };
    client.release = error => {
      if (released) return;
      released = true;
      heldPurgePools.delete(purge);
      try { release(error); }
      finally { acquired.removeListener("error", onError); }
    };
    client.on("error", onError);
    const query = { text: "select current_database() as name", query_timeout: 5000 };
    const [appDatabase, purgeDatabase] = await Promise.all([application.query(query), client.query(query)]);
    assertPurgeConnectionAvailable(client);
    if (!appDatabase.rows[0]?.name || appDatabase.rows[0].name !== purgeDatabase.rows[0]?.name) {
      throw new ApplicationError({ code: "PURGE_CONNECTION_MISMATCH", httpStatus: 503,
        message: "The purge and application connections target different databases. Nothing was deleted; no backup was taken." });
    }
    return client;
  } catch (error) {
    heldPurgePools.delete(purge);
    try { client?.release(new Error("Purge connection preflight failed.")); } catch { /* Never expose a driver error. */ }
    if (error instanceof ApplicationError) throw error;
    throw connectionUnavailable();
  }
}
const shared = globalThis as typeof globalThis & { scopeSigmaPurgePool?: { url: string; pool: Pool } };
export function getPurgePool(environment: Record<string, string | undefined> = process.env): Pool {
  checkPurgeConfiguration(environment);
  if (shared.scopeSigmaPurgePool && shared.scopeSigmaPurgePool.url !== environment.PURGE_DATABASE_URL) {
    throw new ApplicationError({ code: "PURGE_CONNECTION_MISMATCH", httpStatus: 503, message: "Purge connection configuration changed; recreate the runtime. Nothing was deleted." });
  }
  shared.scopeSigmaPurgePool ??= { url: environment.PURGE_DATABASE_URL!, pool: new Pool({ connectionString: environment.PURGE_DATABASE_URL, application_name: "scopesigma-purge", max: PURGE_POOL_MAX, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 }).on("error", () => diagnostics.error({ action: "database.purge_pool_failed" })) };
  return shared.scopeSigmaPurgePool.pool;
}
const defaults = { precheck: precheckPurge, capture: createBackup, verify: readVerifiedBackup, purge: callDatabasePurge, purgePool: getPurgePool, acquire: acquirePurgeConnection };
export async function purgeProject(pool: Pool, projectId: string, rawInput: PurgeRequest, assertSession: () => void | Promise<void>,
  actor: () => Promise<{ userId: string }>, environment: Record<string, string | undefined> = process.env, dependencies = defaults, access: Access = localAccess): Promise<PurgeResult> {
  const input = purgeRequestSchema.parse(rawInput);
  checkPurgeConfiguration(environment);
  await dependencies.precheck(pool, projectId, input, access);
  const { userId } = await actor();
  const client = await dependencies.acquire(pool, dependencies.purgePool(environment));
  let handedToPurge = false;
  try {
    let backup: PurgeResult["backup"] | undefined, retainedFilename: string | undefined;
    try {
      backup = await diagnosticBackupCapture(async () => {
        const captured = await dependencies.capture({ connectionString: environment.DATABASE_URL!, directory: environment.BACKUP_DIRECTORY ?? path.resolve("reports/private/backups"),
          sourceRevision: environment.SOURCE_REVISION ?? "UNRECORDED", sourceDirty: environment.SOURCE_DIRTY ?? "UNKNOWN", serializeCapture: true });
        retainedFilename = path.basename(captured.dumpPath);
        return (await dependencies.verify(captured.dumpPath)).backup;
      });
    } catch (error) {
      assertPurgeConnectionAvailable(client, retainedFilename);
      if (error instanceof BackupBusyError) throw backupBusy();
      if (isBackupStorageFull(error)) throw new ApplicationError({ code: "PURGE_BACKUP_STORAGE_FULL", httpStatus: 507,
        message: "Not enough free disk space to create the safety backup first. Nothing was deleted. Free up backup space and try again." });
      throw new ApplicationError({ code: "PURGE_BACKUP_FAILED", httpStatus: 503, retryable: true, message: "The pre-purge backup could not be verified. Nothing was deleted." });
    }
    assertPurgeConnectionAvailable(client, backup);
    const purgeId = newUuidV7();
    try {
      await assertSession();
      handedToPurge = true;
      const deletedCounts = await dependencies.purge(client, [purgeId, projectId, input.confirmCode, input.expected.changeSequence, input.expected.rowCounts,
        backup.filename, backup.bytes, backup.sha256, userId, environment.SOURCE_REVISION ?? "UNRECORDED"], assertSession);
      return { purgeId, deletedCounts, backup };
    } catch (error) {
      if (error instanceof ApplicationError && error.code === "ADMIN_SESSION_EXPIRED") {
        throw new ApplicationError({ code: error.code, httpStatus: 401,
          message: `Your super admin session has expired. Nothing was deleted. Enter the admin password again. Verified backup retained: ${backup.filename} (SHA-256 ${backup.sha256}).`,
          details: { purgeId, backup } });
      }
      if (error instanceof ApplicationError && error.code === "ADMIN_REQUIRED") throw error;
      const code = sqlState(error);
      if (!code || (error instanceof PurgeDatabaseError && error.commitSent)) {
        throw new ApplicationError({ code: "PURGE_OUTCOME_UNKNOWN", httpStatus: 503,
          message: `Purge outcome is unknown. Check the purge log on the Admin page for purge ID ${purgeId} before retrying. Verified backup retained: ${backup.filename} (SHA-256 ${backup.sha256}).`,
          details: { purgeId, backup } });
      }
      const rolledBack = error instanceof PurgeDatabaseError && error.rollbackConfirmed;
      const outcome = rolledBack ? "Purge was rolled back; nothing was deleted." : "Purge failed; rollback could not be confirmed.";
      if (code === "P1009") {
        throw new ApplicationError({ code: "ADMIN_REQUIRED", httpStatus: 403,
          message: "System admin access is required.", details: { purgeId, backup } });
      }
      if (code === "55P03") {
        // Project-lock timeout: retryable only once the rollback is confirmed. A purge-specific code keeps this
        // message (rollback outcome, retained backup) instead of the generic "project is busy" text in the admin UI.
        throw new ApplicationError({ code: "PURGE_PROJECT_BUSY", httpStatus: 503, retryable: rolledBack,
          message: `The project was busy with another change. ${outcome} The verified backup is retained. ${rolledBack ? "Try the purge again in a moment." : "Refresh the project and check the purge log on the Admin page before retrying."}`,
          details: { purgeId, backup } });
      }
      if (code === "57014") {
        throw new ApplicationError({ code: "DATABASE_TIMEOUT", httpStatus: 503, retryable: false,
          message: `The database operation took too long. ${outcome} The verified backup is retained. Refresh the project and check the purge log before retrying.`,
          details: { purgeId, backup } });
      }
      if (isDatabaseUnavailable(error)) {
        // Transient failure before COMMIT (deadlock, serialization, too many connections, admin shutdown, 08xxx):
        // as for 55P03, retryable only once the rollback is confirmed.
        throw new ApplicationError({ code: "PURGE_DATABASE_UNAVAILABLE", httpStatus: 503, retryable: rolledBack,
          message: `The database was temporarily unavailable. ${outcome} The verified backup is retained. ${rolledBack ? "Try the purge again in a moment." : "Refresh the project and check the purge log on the Admin page before retrying."}`,
          details: { purgeId, backup } });
      }
      const status = code === "P1003" ? 404 : code === "P1006" ? 409 : 422;
      throw new ApplicationError({ code: code === "P1006" ? "PURGE_STATE_CHANGED" : "PURGE_FAILED", httpStatus: status,
        message: `${outcome} The verified backup is retained. Refresh the project and check the purge log on the Admin page before retrying.`, details: { purgeId, backup } });
    }
  } finally { if (!handedToPurge) client.release(); }
}
