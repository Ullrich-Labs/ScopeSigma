import { IntegrityAuditError, type IntegrityAuditReason } from "../../src/application/integrity-audit-errors";

/** Admin URLs normally select postgres; preserve credentials but select the application's database. */
export function integrityAuditConnection(env: Record<string,string | undefined>, database?: string): string {
  try {
    const connection = env.DATABASE_ADMIN_URL || env.DATABASE_URL;
    if (!connection) throw new Error();
    const url = new URL(connection);
    if (!database && env.DATABASE_ADMIN_URL) {
      if (!env.DATABASE_URL) throw new Error();
      database = decodeURIComponent(new URL(env.DATABASE_URL).pathname.slice(1));
      if (!database) throw new Error();
    }
    if (database) url.pathname = `/${encodeURIComponent(database)}`;
    if (!url.pathname.slice(1) || !["postgres:","postgresql:"].includes(url.protocol)) throw new Error();
    return url.toString();
  } catch { throw new IntegrityAuditError("INVALID_ARGUMENTS"); }
}
export function integrityAuditFailure(error: unknown, connected: boolean): { reason: IntegrityAuditReason; sqlstate?: string } {
  const sqlstate = typeof error === "object" && error !== null && "code" in error
    && "severity" in error && typeof error.severity === "string" && typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : undefined;
  const reason = error instanceof IntegrityAuditError ? error.reason
    : ["57014","55P03","25P04"].includes(sqlstate ?? "") ? "TIMEOUT"
    : !connected || sqlstate?.startsWith("08") ? "CONNECTION_FAILED"
    : ["42P01","42703","42704","42883"].includes(sqlstate ?? "") ? "UNSUPPORTED_SCHEMA" : "QUERY_FAILED";
  return { reason, ...(sqlstate ? { sqlstate } : {}) };
}
