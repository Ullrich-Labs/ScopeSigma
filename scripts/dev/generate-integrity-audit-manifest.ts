import "dotenv/config";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Client } from "pg";
import { readIntegrityGuardManifest } from "../../src/application/integrity-audit-schema";
import { integrityAuditFailure } from "../ops/integrity-audit-support";
import { IntegrityAuditError } from "../../src/application/integrity-audit-errors";
import { migrateDatabase } from "../ops/database-support";
import { assertIntegrityManifestTarget } from "../../src/verification/integrity-manifest-target";

// pnpm db:integrity-manifest (in the isolated project's quality container):
//   docker compose --profile tools run --rm -v "$PWD/src/application:/app/src/application" quality pnpm db:integrity-manifest
// Creates and migrates its own throwaway database (never live/restored data), writes
// src/application/integrity-audit-manifest.json and drops the database again.
// Review and commit the resulting JSON with the migration that changed the guards.
const throwawayDatabase = `scopesigma_integrity_manifest_${randomUUID().replaceAll("-", "")}`;
let created = false;
let adminUrl: string | undefined;
let targetUrl: string | undefined;
let client: Client | undefined;
let connected = false;
let connectionFailure: unknown;
try {
  if (process.argv.slice(2).filter(value => value !== "--").length) throw new IntegrityAuditError("INVALID_ARGUMENTS");
  adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new IntegrityAuditError("INVALID_ARGUMENTS");
  const target = new URL(adminUrl);
  target.pathname = `/${throwawayDatabase}`;
  targetUrl = target.toString();
  assertIntegrityManifestTarget(targetUrl, throwawayDatabase);
  const admin = new Client({ connectionString: adminUrl });
  try {
    await admin.connect();
    // No initial DROP: even an improbable name collision must fail closed.
    await admin.query(`create database "${throwawayDatabase}"`);
    created = true;
  } finally { await admin.end(); }
  await migrateDatabase(targetUrl);
  client = new Client({ connectionString: targetUrl, connectionTimeoutMillis: 10_000 });
  client.on("error", error => { connectionFailure = error; });
  await client.connect(); connected = true;
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL search_path = pg_catalog, public");
  await client.query("SET LOCAL statement_timeout='15s'");
  await client.query("SET LOCAL transaction_timeout='120s'");
  const manifest = await readIntegrityGuardManifest(client);
  await client.query("ROLLBACK");
  await writeFile("src/application/integrity-audit-manifest.json", `${JSON.stringify(manifest,null,2)}\n`);
} catch (error) {
  console.error(JSON.stringify(integrityAuditFailure(connectionFailure ?? error,connected))); process.exitCode = 2;
} finally {
  if (client) { try { await client.end(); } catch { /* Keep the generator exit code. */ } }
  if (created && adminUrl && targetUrl) {
    const admin = new Client({ connectionString: adminUrl });
    try {
      assertIntegrityManifestTarget(targetUrl, throwawayDatabase);
      await admin.connect();
      await admin.query(`drop database if exists "${throwawayDatabase}" with (force)`);
    } catch { process.exitCode = 2; console.error(JSON.stringify({ reason: "CLEANUP_FAILED" })); }
    finally { try { await admin.end(); } catch { /* Keep the generator exit code. */ } }
  }
}
