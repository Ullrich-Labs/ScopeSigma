import "dotenv/config";
import { Client } from "pg";
import { runIntegrityAudit } from "../../src/application/integrity-audit";
import { IntegrityAuditError } from "../../src/application/integrity-audit-errors";
import { integrityAuditConnection, integrityAuditFailure } from "./integrity-audit-support";

let client: Client | undefined;
let connected = false;
let connectionFailure: unknown;
try {
  const args = process.argv.slice(2).filter(value => value !== "--");
  if (args.length !== 0 && (args.length !== 2 || args[0] !== "--database" || !args[1])) throw new IntegrityAuditError("INVALID_ARGUMENTS");
  client = new Client({ connectionString: integrityAuditConnection(process.env,args[1]), application_name: "scopesigma-integrity-audit", connectionTimeoutMillis: 10_000 });
  client.on("error", error => { connectionFailure = error; });
  await client.connect(); connected = true;
  const result = await runIntegrityAudit(client);
  console.info(JSON.stringify({ ok: result.ok,
    // Schema names printed here are committed-manifest keys (missing/changed) or fixed
    // category labels; unexpected live objects are only counted.
    checks: result.checks.map(({ id, violationCount, offendingIds, offendingNames, unexpectedCount, severity }) => ({ id, violationCount, offendingIds,
      ...(offendingNames ? { offendingNames } : {}), ...(unexpectedCount !== undefined ? { unexpectedCount } : {}), ...(severity ? { severity } : {}) })),
    summary: { checkCount: result.checks.length, violationCount: result.checks.filter(c => !c.severity).reduce((n,c) => n+c.violationCount,0),
      warningCount: result.checks.filter(c => c.severity).reduce((n,c) => n+c.violationCount,0),
      revisionTables: result.metadata.revisionTables, referencePairCount: result.metadata.projectReferences.length,
      manifestCounts: result.metadata.manifestCounts },
  }, null, 2));
  process.exitCode = result.ok ? 0 : 1;
} catch (error) {
  console.error(JSON.stringify(integrityAuditFailure(connectionFailure ?? error,connected)));
  process.exitCode = 2;
} finally {
  // Cleanup failures must never escape as Node's unhandled-error exit 1 or print error content.
  try { await client?.end(); } catch { /* Preserve the result's exit code. */ }
}
