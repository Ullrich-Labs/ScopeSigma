export type IntegrityAuditReason = "INVALID_ARGUMENTS" | "CONNECTION_FAILED" | "UNSUPPORTED_SCHEMA" | "TIMEOUT" | "QUERY_FAILED";
export class IntegrityAuditError extends Error {
  constructor(readonly reason: IntegrityAuditReason) { super(reason); }
}
export function requireIntegrityAuditQueries(queries: readonly string[]): string {
  if (!queries.length) throw new IntegrityAuditError("UNSUPPORTED_SCHEMA");
  return queries.map(q => `(${q})`).join(" UNION ALL ");
}
