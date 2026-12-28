import { Pool } from "pg";
import { readDatabaseEnvironment } from "@/config/environment";
import { DIAGNOSTIC_POOL_MAX } from "@/db/pool-limits";
let stopped = false;
export function stopDiagnosticPools() { stopped = true; }
function assertRunning() { if (stopped) throw new Error("Diagnostics stopped."); }
let pool: Pool | undefined;
let maintenance: Pool | undefined;
let probePool: Pool | undefined;
/** Logging never waits for or occupies a request's connection/transaction. */
export function getDiagnosticPool() {
  assertRunning();
  pool ??= new Pool({ connectionString: readDatabaseEnvironment().DATABASE_URL,
    application_name: "scopesigma-diagnostics", max: DIAGNOSTIC_POOL_MAX, connectionTimeoutMillis: 1000,
    query_timeout: 5000, options: "-c statement_timeout=5000 -c lock_timeout=500", idleTimeoutMillis: 1000, allowExitOnIdle: true }).on("error", () => {});
  return pool;
}

/** Pruning cannot occupy the write sink's sole connection. Large outage backlogs
 * may take longer than request statements; this maintenance-only pool gets 60 s. */
export function getDiagnosticMaintenancePool() {
  assertRunning();
  maintenance ??= new Pool({ connectionString: readDatabaseEnvironment().DATABASE_URL,
    application_name: "scopesigma-diagnostic-maintenance", max: DIAGNOSTIC_POOL_MAX, connectionTimeoutMillis: 1000,
    options: "-c statement_timeout=60000 -c lock_timeout=500", query_timeout: 65000,
    idleTimeoutMillis: 1000, allowExitOnIdle: true }).on("error", () => {});
  return maintenance;
}

export function getDiagnosticProbePool() {
  assertRunning();
  probePool ??= new Pool({ connectionString: readDatabaseEnvironment().DATABASE_URL,
    application_name: "scopesigma-diagnostic-probe", max: DIAGNOSTIC_POOL_MAX, connectionTimeoutMillis: 1000,
    query_timeout: 5000, options: "-c statement_timeout=5000", idleTimeoutMillis: 1000, allowExitOnIdle: true }).on("error", () => {});
  return probePool;
}
export async function closeDiagnosticPools() {
  stopDiagnosticPools();
  const pools = [pool, maintenance, probePool]; pool = maintenance = probePool = undefined;
  await Promise.allSettled(pools.map(pool => pool?.end()));
}
