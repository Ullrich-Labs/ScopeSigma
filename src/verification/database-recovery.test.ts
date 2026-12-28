import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertCompatiblePostgres, assertRestoreReceiptTarget, databaseConnection, readVerifiedBackup, restoreReceiptSchema, sha256File,
  validateRestoreName, type RestoreReceipt } from "../../scripts/ops/database-recovery";
import { assertStoredRecoveryFacts, fingerprint, type RecoveryManifest } from "../../scripts/ops/recovery-manifest";

const receipt: RestoreReceipt = { formatVersion: 1, status: "PASS", createdAt: "2026-10-03T12:00:00.000Z",
  backup: { filename: "test.dump", sha256: "a".repeat(64) }, source: { databaseName: "scopesigma" },
  target: { host: "recovery-postgres", port: 5432, databaseName: "scopesigma_restore_test" },
  verification: { manifestSha256: "b".repeat(64), tableCount: 35, baselineCount: 2, reportCount: 5 },
  applicationRole: { name: "scopesigma_app", verified: true } };

describe("Recovery safety guards", () => {
  const storedManifest: RecoveryManifest = { schemaSha256: "a".repeat(64),
    tables: [{ schema: "public", name: "scope_item_revisions", rowCount: 1, sha256: "b".repeat(64) }],
    sequences: [{ schema: "drizzle", name: "__drizzle_migrations_id_seq", lastValue: "13", isCalled: true }],
    migrations: [{ id: 13, hash: "migration", createdAt: "1792340000000" }], baselines: [], reports: [] };
  it("accepts legacy code-dependent diagnostics while comparing every stored integrity field", () => {
    const producedByOtherCode: RecoveryManifest = { ...storedManifest,
      baselines: [{ projectId: "01900000-0000-7000-8000-000000000001", baselineId: "01900000-0000-7000-8000-000000000002", snapshotSequence: 1, sha256: "c".repeat(64) }],
      reports: [{ projectId: "01900000-0000-7000-8000-000000000001", baselineAId: "01900000-0000-7000-8000-000000000002",
        baselineBId: "01900000-0000-7000-8000-000000000002", metric: "EXPECTED_EFFORT", comparisonSha256: "d".repeat(64), reportSha256: "e".repeat(64) }] };
    expect(() => assertStoredRecoveryFacts(producedByOtherCode, storedManifest)).not.toThrow();
    for (const changed of [
      { schemaSha256: "f".repeat(64) }, { tables: [] },
      { tables: [{ ...storedManifest.tables[0]!, sha256: "f".repeat(64) }] },
      { tables: [{ ...storedManifest.tables[0]!, rowCount: 2 }] },
      { sequences: [{ ...storedManifest.sequences[0]!, lastValue: "14" }] },
      { migrations: [{ ...storedManifest.migrations[0]!, hash: "tampered" }] },
    ]) expect(() => assertStoredRecoveryFacts(producedByOtherCode, { ...storedManifest, ...changed })).toThrow("differ");
  });
  it("rejects existing/live-style names, SQL injection and source-name restores", () => {
    for (const name of ["scopesigma", "postgres", "template0", "scopesigma_test", 'scopesigma_restore_x"; drop database scopesigma;--']) {
      expect(() => validateRestoreName(name, "scopesigma")).toThrow();
    }
    expect(() => validateRestoreName("scopesigma_restore_test", "scopesigma_restore_test")).toThrow("differ");
    expect(validateRestoreName("scopesigma_restore_test", "scopesigma")).toBe("scopesigma_restore_test");
  });
  it("binds restore receipts to the exact host, port and database and requires verified status", () => {
    const connection = "postgresql://app:secret@recovery-postgres:5432/scopesigma_restore_test";
    expect(() => assertRestoreReceiptTarget(connection, receipt)).not.toThrow();
    for (const wrong of [connection.replace("recovery-postgres", "postgres"), connection.replace(":5432", ":5433"), connection.replace("restore_test", "restore_other")]) {
      expect(() => assertRestoreReceiptTarget(wrong, receipt)).toThrow("does not match");
    }
    expect(() => restoreReceiptSchema.parse({ ...receipt, status: "FAILED" })).toThrow();
    expect(() => restoreReceiptSchema.parse({ ...receipt, applicationRole: { name: "app", verified: false } })).toThrow();
    expect(databaseConnection(connection, "scopesigma_restore_other")).toContain("/scopesigma_restore_other");
  });
  it("requires explicitly matching supported PostgreSQL client/server major versions", () => {
    expect(() => assertCompatiblePostgres(190000, "pg_dump (PostgreSQL) 19.0", "pg_restore (PostgreSQL) 19.0")).not.toThrow();
    for (const values of [[180007, "pg_dump (PostgreSQL) 18.7", "pg_restore (PostgreSQL) 18.7"],
      [190000, "pg_dump (PostgreSQL) 18.7", "pg_restore (PostgreSQL) 19.0"],
      [190000, "pg_dump (PostgreSQL) 19.0", "pg_restore (PostgreSQL) 20.0"]] as const) {
      expect(() => assertCompatiblePostgres(values[0], values[1], values[2])).toThrow("matching PostgreSQL 19");
    }
  });
  it("refuses corrupt dumps and tampered manifests before connecting to a database", async () => {
    const directory = path.join(tmpdir(), "scopesigma-recovery-unit"); await mkdir(directory, { recursive: true });
    const run = await mkdtemp(path.join(directory, "guard-")), dump = path.join(run, "test.dump");
    await writeFile(dump, "damaged archive", { flag: "wx" });
    const manifest = { schemaSha256: "a".repeat(64), tables: [], sequences: [], migrations: [], baselines: [], reports: [] };
    const metadata = { formatVersion: 1, status: "COMPLETE", createdAt: receipt.createdAt,
      application: { version: "0.0.0", sourceRevision: "TEST", sourceDirty: "true" },
      source: { databaseName: "scopesigma", serverVersion: "19.0", serverVersionNum: 190000,
        database: { encoding: "UTF8", localeProvider: "c", collation: "C", ctype: "C", locale: null, icuRules: null } },
      tools: { pgDump: "pg_dump (PostgreSQL) 19.0", pgRestore: "pg_restore (PostgreSQL) 19.0" },
      backup: { filename: "test.dump", bytes: 15, sha256: "a".repeat(64) }, manifest, manifestSha256: fingerprint(manifest) };
    await writeFile(`${dump}.json`, JSON.stringify(metadata), { flag: "wx" });
    await expect(readVerifiedBackup(dump)).rejects.toThrow("does not match");
    metadata.backup.sha256 = await sha256File(dump);
    await writeFile(`${dump}.json`, JSON.stringify(metadata));
    await expect(readVerifiedBackup(dump)).resolves.toMatchObject({ status: "COMPLETE" });
    // Even derived diagnostic fields remain protected by the artifact checksum.
    // Compatibility only changes the restored-data comparison, not this guard.
    await writeFile(`${dump}.json`, JSON.stringify({ ...metadata, manifest: { ...manifest,
      baselines: [{ projectId: "01900000-0000-7000-8000-000000000001", baselineId: "01900000-0000-7000-8000-000000000002",
        snapshotSequence: 1, sha256: "c".repeat(64) }] } }));
    await expect(readVerifiedBackup(dump)).rejects.toThrow("does not match");
    await expect(readVerifiedBackup(path.join(run, "missing.dump"))).rejects.toThrow();
  });
});
