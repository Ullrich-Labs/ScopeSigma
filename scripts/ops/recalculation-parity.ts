// Exit codes: 0 every revision matches and all model metadata was checked;
// 1 at least one mismatch; 2 execution/report error; 3 every revision matches but
// at least one referenced model version has no maintained metadata artifact.
// Imports load inside the try so a broken runtime exits 2, never 1; only the builtin
// fs import is static so the requested report is removed before anything else can fail.
import { rename, rm, writeFile } from "node:fs/promises";
let pool: { end(): Promise<void> } | undefined;
try {
  const args = process.argv.slice(2).filter((arg, index) => !(index === 0 && arg === "--"));
  if (!(args.length === 0 || (args.length === 2 && args[0] === "--json" && args[1]))) throw new Error("ARGUMENTS");
  const reportPath = args[1];
  // A failed run must never leave an older report at the requested path: remove it before config loading.
  if (reportPath) await rm(reportPath, { force: true });
  await import("dotenv/config");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { Pool } = await import("pg");
  const schema = await import("../../src/db/schema");
  const { checkRecalculationParity } = await import("../../src/application/recalculation-parity");
  const { RECALCULATION_PARITY_POOL_MAX } = await import("../../src/db/pool-limits");
  const client = new Pool({ connectionString: process.env.DATABASE_URL, max: RECALCULATION_PARITY_POOL_MAX, connectionTimeoutMillis: 5000,
    application_name: "scopesigma-recalculation-parity" });
  pool = client;
  client.on("error", () => { console.error("Recalculation parity database connection failed."); process.exitCode = 2; });
  const report = await checkRecalculationParity(drizzle({ client, schema }));
  if (reportPath) {
    const temporary = `${reportPath}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await rename(temporary, reportPath);
  }
  console.info(JSON.stringify(report));
  if (process.exitCode !== 2) process.exitCode = report.totals.mismatches ? 1 : report.metadataUncheckedModelVersionIds.length ? 3 : 0;
} catch {
  console.error("Recalculation parity failed: check arguments, DATABASE_URL, database access and report path.");
  process.exitCode = 2;
} finally {
  await pool?.end().catch(() => { process.exitCode = 2; });
}
