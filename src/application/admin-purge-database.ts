import type { Pool, PoolClient } from "pg";
import { ApplicationError } from "@/application/errors";
import { projectPurgeTables, type ProjectRowCounts } from "@/shared/project-purge-tables";
import type { AdminDirectory, AdminProject, PurgeRequest, PurgeResult } from "@/contracts/admin";
import { countProjectGrantRows, localAccess, type Access } from "./project-access";
import type { ProjectLockOptions } from "./project-lock-timeout";

async function snapshotProject(client: PoolClient, projectId: string, access: Access): Promise<AdminProject | undefined> {
  const result = await client.query(`select id,code,name,created_at as "createdAt",change_sequence::float8 as "changeSequence",hidden from public.projects where id=$1`, [projectId]);
  const project = result.rows[0];
  if (!project) return undefined;
  const rowCounts = {} as ProjectRowCounts;
  for (const table of projectPurgeTables) rowCounts[table] = table === "project_access_grants"
    ? await countProjectGrantRows(client, projectId)
    : Number((await client.query(`select count(*) as count from public.${table} where project_id=$1`, [projectId])).rows[0].count);
  const baselines = access.mode === "entra" ? [] : (await client.query('select name,snapshot_sequence::float8 as sequence from public.baselines where project_id=$1 order by snapshot_sequence,id', [projectId])).rows;
  return { ...project, createdAt: project.createdAt.toISOString(), rowCounts, baselines };
}
async function readSnapshot<T>(pool: Pool, read: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("begin isolation level repeatable read read only");
    await client.query("set local statement_timeout='15s'");
    const result = await read(client);
    await client.query("commit");
    return result;
  } catch (error) {
    try { await client.query("rollback"); }
    catch { broken = new Error("Snapshot connection could not be rolled back."); }
    throw error;
  } finally { client.release(broken); }
}
export async function readAdminDirectory(pool: Pool, access: Access = localAccess): Promise<AdminDirectory> {
  return readSnapshot(pool, async client => {
    const ids = (await client.query("select id from public.projects order by code,id")).rows;
    const projects: AdminProject[] = [];
    for (const { id } of ids) projects.push((await snapshotProject(client, id, access))!);
    const purges = (await client.query(`select id,project_id as "projectId",project_code as "projectCode",project_name as "projectName",
      purged_at as "purgedAt",actor_name as "actorName",backup_filename as "backupFilename",backup_bytes::float8 as "backupBytes",backup_sha256 as "backupSha256",row_counts as "rowCounts"
      from public.admin_project_purges order by purged_at desc,id desc`)).rows.map(row => ({ ...row, purgedAt: row.purgedAt.toISOString(), rowCounts: { project_access_grants: 0, ...row.rowCounts } }));
    return { projects, purges };
  });
}
export async function precheckPurge(pool: Pool, projectId: string, input: PurgeRequest, access: Access = localAccess): Promise<void> {
  await readSnapshot(pool, async client => {
    const project = await snapshotProject(client, projectId, access);
    if (!project) throw new ApplicationError({ code: "PURGE_NOT_FOUND", httpStatus: 404, message: "The project no longer exists. Check the purge log." });
    if (!project.hidden || project.code !== input.confirmCode) throw new ApplicationError({ code: "PURGE_PRECONDITION", httpStatus: 422, message: "Hide the project and type its exact code before purging." });
    if (project.changeSequence !== input.expected.changeSequence || projectPurgeTables.some(table => project.rowCounts[table] !== input.expected.rowCounts[table])) {
      throw new ApplicationError({ code: "PURGE_STATE_CHANGED", httpStatus: 409, message: "The project changed. Refresh and review its counters before trying again." });
    }
  });
}
export class PurgeDatabaseError extends Error {
  constructor(readonly code: string | undefined, readonly commitSent: boolean, readonly rollbackConfirmed: boolean) {
    // Never retain the original error: it may contain bind data or SQL context.
    super("Database purge failed.");
  }
}
export function sqlState(error: unknown): string | undefined {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}
export function connectionUnavailable(backup?: PurgeResult["backup"] | string) {
  const retained = typeof backup === "string" ? ` Backup retained: ${backup}.`
    : backup ? ` Verified backup retained: ${backup.filename} (SHA-256 ${backup.sha256}).` : " No backup was taken.";
  return new ApplicationError({ code: "PURGE_CONNECTION_UNAVAILABLE", httpStatus: 503, retryable: true,
    message: `The dedicated purge connection is unavailable. Nothing was deleted.${retained}`,
    details: typeof backup === "object" ? { backup } : undefined });
}
export async function callDatabasePurge(connection: Pool | PoolClient, args: unknown[], assertSession: () => void | Promise<void> = () => {},
  { lockTimeoutMs = 2_000 }: ProjectLockOptions = {}): Promise<ProjectRowCounts> {
  let client: PoolClient;
  try { client = "release" in connection ? connection : await connection.connect(); }
  catch { throw connectionUnavailable(); }
  let commitSent = false, broken: Error | undefined;
  let failure: PurgeDatabaseError | ApplicationError | undefined;
  try {
    await client.query("begin isolation level read committed");
    if (lockTimeoutMs === 2_000) {
      await client.query("set local lock_timeout='2s'");
    } else {
      await client.query("select set_config('lock_timeout', $1, true)", [`${lockTimeoutMs}ms`]);
    }
    await assertSession();
    const result = await client.query<{ counts: ProjectRowCounts | null }>("select public.admin_purge_project($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10) as counts", args);
    if (!result.rows[0]?.counts) throw new Error("Purge returned no result.");
    commitSent = true;
    await client.query("commit");
    return result.rows[0].counts;
  } catch (error) {
    let rollbackConfirmed = false;
    try { await client.query("rollback"); rollbackConfirmed = true; }
    catch { broken = new Error("Purge connection could not be rolled back."); }
    if (error instanceof ApplicationError && ["ADMIN_SESSION_EXPIRED", "ADMIN_REQUIRED"].includes(error.code)) { failure = error; throw error; }
    failure = new PurgeDatabaseError(sqlState(error), commitSent, rollbackConfirmed);
    throw failure;
  } finally {
    try { client.release(broken); }
    catch { throw failure ?? new PurgeDatabaseError(undefined, commitSent, false); }
  }
}
