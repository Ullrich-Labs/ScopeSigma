import { diagnostics } from "@/application/diagnostics";
import { performance } from "node:perf_hooks";
import type { QueryConfig } from "pg";
import nextPackage from "next/package.json";
import type { AboutDetails, AboutMigration } from "@/contracts/about";
import { getDatabasePool } from "@/db/client";
import { formatCommitTimestamp, formatMigrationTimestamp, RELEASE_LABEL, recordedValue, shortRevision } from "@/shared/about-format";

interface MigrationRecord { applied_count: number; id: number | null; created_at: string | null }

/** Uses DATABASE_URL's existing application role; no provisioning connection. */
export async function readAppliedMigration(): Promise<AboutMigration> {
  const result = await getDatabasePool().query<MigrationRecord>({
    // One statement gives count and latest record from the same read snapshot.
    // The runtime image has no journal: never infer a migration tag from count/id.
    text: `select counts.applied_count, latest.id, latest.created_at::text
      from (select count(*)::integer as applied_count from drizzle.__drizzle_migrations) counts
      left join lateral (select id, created_at from drizzle.__drizzle_migrations
        order by id desc, created_at desc nulls last limit 1) latest on true`,
    // pg honours query_timeout at runtime; its QueryConfig type omits it.
    query_timeout: 5_000,
  } as QueryConfig);
  const record = result.rows[0];
  if (!record) throw new Error("Migration metadata is unavailable.");
  return { status: "available", appliedCount: record.applied_count, latestId: record.id,
    latestCreatedAt: formatMigrationTimestamp(record.created_at) };
}

interface AboutDependencies {
  readMigration: () => Promise<AboutMigration>;
  serverStartedAt: string;
  nodeVersion: string;
  nextVersion: string;
}
const runtime = { serverStartedAt: new Date(performance.timeOrigin).toISOString(), nodeVersion: process.version, nextVersion: nextPackage.version };

export async function getAboutDetails(
  environment: Record<string, string | undefined> = process.env,
  dependencies: AboutDependencies = { readMigration: readAppliedMigration, ...runtime },
): Promise<AboutDetails> {
  let migration: AboutMigration;
  try { migration = await dependencies.readMigration(); }
  catch (error) {
    // Preserve build details when configuration, connectivity or DB grants fail.
    // Error text may contain connection details: log only its class/code, never the message.
    diagnostics.warn({ action: "server.migration_metadata_unavailable", error });
    migration = { status: "unavailable", appliedCount: null, latestId: null, latestCreatedAt: "UNKNOWN" };
  }
  const sourceRevision = recordedValue(environment.SOURCE_REVISION);
  return { releaseLabel: RELEASE_LABEL, sourceRevision, sourceRevisionShort: shortRevision(sourceRevision),
    sourceDirty: recordedValue(environment.SOURCE_DIRTY, "UNKNOWN"),
    sourceCommittedAt: formatCommitTimestamp(environment.SOURCE_COMMITTED_AT),
    serverStartedAt: recordedValue(dependencies.serverStartedAt, "UNKNOWN"), migration,
    nodeVersion: recordedValue(dependencies.nodeVersion, "UNKNOWN"), nextVersion: recordedValue(dependencies.nextVersion, "UNKNOWN") };
}
