import { diagnostics } from "@/application/diagnostics";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";

import { readDatabaseEnvironment } from "@/config/environment";
import { APPLICATION_POOL_MAX } from "@/db/pool-limits";
import * as schema from "@/db/schema";

const globalWithDatabase = globalThis as typeof globalThis & {
  scopeSigmaPool?: Pool;
};

/** A checked-out transaction client has no pg-pool idle error listener. Keep a
 * listener for its lifetime so a fatal reply followed by EOF cannot crash Node.
 * Queries still reject; pg-pool removes non-queryable clients on release. */
export function createDatabasePool(options: PoolConfig, report: (error: Error) => void = error => diagnostics.error({ action: "database.pool_failed", error })): Pool {
  return new Pool(options)
    .on("connect", client => { client.on("error", report); })
    .on("error", report);
}

export function getDatabasePool(): Pool {
  if (!globalWithDatabase.scopeSigmaPool) {
    const { DATABASE_URL } = readDatabaseEnvironment();

    globalWithDatabase.scopeSigmaPool = createDatabasePool({
      connectionString: DATABASE_URL,
      application_name: "scopesigma",
      max: APPLICATION_POOL_MAX,
      options: "-c statement_timeout=15000",
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
    });
  }

  return globalWithDatabase.scopeSigmaPool;
}

export function getDatabase() {
  return drizzle({ client: getDatabasePool(), schema });
}

export type ScopeSigmaDatabase = ReturnType<typeof getDatabase>;
export type ScopeSigmaTransaction = Parameters<
  Parameters<ScopeSigmaDatabase["transaction"]>[0]
>[0];
