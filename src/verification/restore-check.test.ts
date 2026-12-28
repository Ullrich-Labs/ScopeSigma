import { execFileSync } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  readVerifiedBackup,
  restoreReceiptSchema,
  sha256File,
  validateRestoreName,
  type RestoreReceipt,
} from "../../scripts/ops/database-recovery";
import { fingerprint } from "../../scripts/ops/recovery-manifest";
import {
  assertAdminMaintenanceDatabase,
  assertRestoreCheckTargetName,
  dropTemporaryRestoreDatabase,
  parseDbRestoreArgs,
  resolveCheckAdminConnection,
  restoreCheck,
} from "../../scripts/ops/restore-check";

const mocks = vi.hoisted(() => ({
  databases: new Set<string>(["postgres", "scopesigma"]),
  droppedDatabases: [] as string[],
  createdDatabases: [] as string[],
  pgQueries: [] as string[],
  connectCalls: 0,
  failPgRestore: false,
}));

vi.mock("node:child_process", async importOriginal => {
  const original = await importOriginal<typeof import("node:child_process")>();
  return {
    ...original,
    spawn(command: string, args: string[], options: SpawnOptions) {
      if (command === "pg_dump" || command === "pg_restore") {
        const isVersion = args.includes("--version");
        const isList = args.includes("--list");
        const child = Object.assign(new EventEmitter(), {
          stdout: isVersion ? Readable.from([Buffer.from(`${command} (PostgreSQL) 19.0\n`)]) : null,
          stderr: null,
          kill: vi.fn(),
        });
        const exitCode = isVersion || isList ? 0 : mocks.failPgRestore ? 42 : 0;
        queueMicrotask(() => child.emit("close", exitCode, null));
        return child;
      }
      return original.spawn(command, args, options);
    },
  };
});

vi.mock("pg", async importOriginal => ({
  ...await importOriginal<typeof import("pg")>(),
  Client: class {
    connect = vi.fn().mockImplementation(async () => {
      mocks.connectCalls += 1;
    });
    end = vi.fn().mockResolvedValue(undefined);
    on = vi.fn();
    removeListener = vi.fn();

    async query(sql: string, params?: unknown[]) {
      mocks.pgQueries.push(sql);
      if (sql.includes("current_database()")) {
        return {
          rows: [{
            databaseName: "postgres",
            serverVersion: "19.0",
            serverVersionNum: 190000,
            encoding: "UTF8",
            localeProvider: "c",
            collation: "C",
            ctype: "C",
            locale: null,
            icuRules: null,
          }],
        };
      }
      if (sql.includes("select 1 from pg_database where datname=$1")) {
        const name = String(params?.[0] ?? "");
        return { rowCount: mocks.databases.has(name) ? 1 : 0, rows: mocks.databases.has(name) ? [{ "?column?": 1 }] : [] };
      }
      const createMatch = sql.match(/^create database "([^"]+)"/i);
      if (createMatch) {
        const name = createMatch[1]!;
        mocks.databases.add(name);
        mocks.createdDatabases.push(name);
        return { rows: [], rowCount: 0 };
      }
      const dropMatch = sql.match(/^drop database if exists "([^"]+)"/i);
      if (dropMatch) {
        const name = dropMatch[1]!;
        mocks.databases.delete(name);
        mocks.droppedDatabases.push(name);
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    }
  },
}));

const ADMIN_URL = "postgresql://scopesigma_owner:synthetic-owner@postgres:5432/postgres";
const APP_URL = "postgresql://scopesigma_app:synthetic-app@postgres:5432/scopesigma";
const PURGE_URL = "postgresql://scopesigma_purge:synthetic-purge@postgres:5432/scopesigma";

async function createSyntheticArchive(
  directory: string,
  options: { archiveName?: string; dumpName?: string; corruptChecksum?: boolean } = {},
): Promise<{ archivePath: string; dumpName: string; sha256: string }> {
  const staging = await mkdtemp(path.join(directory, "archive-src-"));
  try {
    const dumpName = options.dumpName ?? "scopesigma-2026-11-27-synthetic.dump";
    const dumpPath = path.join(staging, dumpName);
    await writeFile(dumpPath, "synthetic-pg-custom-dump-payload");
    const dumpSha = await sha256File(dumpPath);
    const manifest = {
      excludedTableData: [],
      schemaSha256: "a".repeat(64),
      tables: [{ schema: "public", name: "baselines", rowCount: 1, sha256: "b".repeat(64) }],
      sequences: [],
      migrations: [],
      baselines: [],
      reports: [],
    };
    const metadata = {
      formatVersion: 1,
      status: "COMPLETE",
      createdAt: "2026-11-27T12:00:00.000Z",
      application: { version: "0.6.1", sourceRevision: "TEST", sourceDirty: "false" },
      source: {
        databaseName: "scopesigma",
        serverVersion: "19.0",
        serverVersionNum: 190000,
        database: { encoding: "UTF8", localeProvider: "c", collation: "C", ctype: "C", locale: null, icuRules: null },
      },
      tools: { pgDump: "pg_dump (PostgreSQL) 19.0", pgRestore: "pg_restore (PostgreSQL) 19.0" },
      backup: {
        filename: dumpName,
        bytes: Buffer.byteLength("synthetic-pg-custom-dump-payload"),
        sha256: options.corruptChecksum ? "0".repeat(64) : dumpSha,
      },
      manifest,
      manifestSha256: fingerprint(manifest),
    };
    await writeFile(`${dumpPath}.json`, `${JSON.stringify(metadata, null, 2)}\n`);
    const archivePath = path.join(directory, options.archiveName ?? "ScopeSigma-2026-11-27-1200-abcdef12.tar.gz");
    execFileSync("tar", ["-czf", archivePath, "-C", staging, "--", dumpName, `${dumpName}.json`]);
    return { archivePath, dumpName, sha256: dumpSha };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function resetStubDatabaseState() {
  mocks.databases.clear();
  mocks.databases.add("postgres");
  mocks.databases.add("scopesigma");
  mocks.droppedDatabases.length = 0;
  mocks.createdDatabases.length = 0;
  mocks.pgQueries.length = 0;
  mocks.connectCalls = 0;
  mocks.failPgRestore = false;
}

describe("Self-hoster restore check (#360)", () => {
  it("runs three restore checks leaving three receipts and zero restore databases or dump copies behind", async () => {
    resetStubDatabaseState();
    const root = await mkdtemp(path.join(tmpdir(), "scopesigma-restore-check-three-"));
    try {
      const archiveDir = path.join(root, "off-device");
      const receiptDir = path.join(root, "backups");
      await rm(archiveDir, { recursive: true, force: true });
      const { mkdir } = await import("node:fs/promises");
      await mkdir(archiveDir, { recursive: true });
      await mkdir(receiptDir, { recursive: true });
      const { archivePath } = await createSyntheticArchive(archiveDir);

      const seenTargets = new Set<string>();
      const stubRestore: NonNullable<Parameters<typeof restoreCheck>[1]>["restore"] = async options => {
        const metadata = await readVerifiedBackup(options.dumpPath);
        const target = validateRestoreName(options.targetDatabase, metadata.source.databaseName);
        if (mocks.databases.has(target)) throw new Error("Restore target already exists.");
        mocks.databases.add(target);
        mocks.createdDatabases.push(target);
        options.onDatabaseCreated?.(target);
        const receipt: RestoreReceipt = {
          formatVersion: 1,
          status: "PASS",
          createdAt: "2026-11-27T12:05:00.000Z",
          backup: { filename: metadata.backup.filename, sha256: metadata.backup.sha256 },
          source: { databaseName: metadata.source.databaseName },
          target: { host: "postgres", port: 5432, databaseName: target },
          verification: {
            manifestSha256: metadata.manifestSha256,
            tableCount: metadata.manifest.tables.length,
            baselineCount: 1,
            reportCount: 0,
            basis: "STORED_DATA_V1",
            storedFactsSha256: "c".repeat(64),
          },
          applicationRole: { name: "scopesigma_app", verified: true },
        };
        const receiptPath = path.join(
          options.receiptDirectory ?? path.dirname(options.dumpPath),
          `${path.basename(options.dumpPath)}.restore-${target}.json`,
        );
        await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx" });
        return { receipt, receiptPath };
      };

      const receipts: string[] = [];
      for (let run = 0; run < 3; run++) {
        const result = await restoreCheck({
          archivePath,
          adminConnectionString: ADMIN_URL,
          applicationConnectionString: APP_URL,
          purgeConnectionString: PURGE_URL,
          receiptDirectory: receiptDir,
        }, { restore: stubRestore });
        expect(result.receipt.status).toBe("PASS");
        expect(result.cleanedUp).toBe(true);
        expect(result.targetDatabase).toMatch(/^scopesigma_restore_check_[0-9a-f]{32}$/);
        seenTargets.add(result.targetDatabase);
        receipts.push(result.receiptPath);
      }

      expect(seenTargets.size).toBe(3);
      expect(mocks.createdDatabases).toHaveLength(3);
      expect(mocks.droppedDatabases).toEqual(mocks.createdDatabases);
      // Zero scopesigma_restore_* databases remain and live scopesigma is untouched.
      expect([...mocks.databases].sort()).toEqual(["postgres", "scopesigma"]);

      // Only the 3 PASS receipts remain in receiptDir; zero dump copies or temp dirs remain.
      const remainingBackups = await readdir(receiptDir);
      expect(remainingBackups).toHaveLength(3);
      for (const receiptPath of receipts) {
        expect(remainingBackups).toContain(path.basename(receiptPath));
        const parsed = restoreReceiptSchema.parse(JSON.parse(await readFile(receiptPath, "utf8")));
        expect(parsed.status).toBe("PASS");
      }
      expect(remainingBackups.some(name => name.endsWith(".dump") || name.endsWith(".dump.json") || name.startsWith(".scopesigma-restore-check-"))).toBe(false);
      // The copied-back archive itself is preserved untouched.
      expect(await readdir(archiveDir)).toEqual([path.basename(archivePath)]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("drops the temporary restore database and removes extracted dump copies on failure after database creation", async () => {
    resetStubDatabaseState();
    mocks.failPgRestore = true;
    const root = await mkdtemp(path.join(tmpdir(), "scopesigma-restore-check-fail-"));
    try {
      const { archivePath } = await createSyntheticArchive(root);
      const receiptDir = path.join(root, "receipts");

      await expect(restoreCheck({
        archivePath,
        adminConnectionString: ADMIN_URL,
        applicationConnectionString: APP_URL,
        purgeConnectionString: PURGE_URL,
        receiptDirectory: receiptDir,
      })).rejects.toThrow(/Restore check failed; temporary database scopesigma_restore_check_[0-9a-f]{32} and dump copy were removed\. pg_restore failed \(exit 42\)/);

      expect(mocks.createdDatabases).toHaveLength(1);
      expect(mocks.droppedDatabases).toEqual(mocks.createdDatabases);
      expect([...mocks.databases].sort()).toEqual(["postgres", "scopesigma"]);
      expect(await readdir(receiptDir)).toEqual([]);

      // When cleanup itself fails after a restore failure, report that leftovers may remain.
      await expect(restoreCheck({
        archivePath,
        adminConnectionString: ADMIN_URL,
        applicationConnectionString: APP_URL,
        purgeConnectionString: PURGE_URL,
        receiptDirectory: receiptDir,
      }, {
        dropDatabase: async () => { throw new Error("simulated drop failure"); },
      })).rejects.toThrow(/Restore check failed and cleanup of temporary artifacts also failed/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses DATABASE_ADMIN_URL pointing to the live or any non-maintenance database before connecting", async () => {
    resetStubDatabaseState();
    const root = await mkdtemp(path.join(tmpdir(), "scopesigma-restore-check-admin-guard-"));
    try {
      const { archivePath } = await createSyntheticArchive(root);
      const receiptDir = path.join(root, "receipts");
      for (const badAdminUrl of [
        "postgresql://scopesigma_owner:synthetic-owner@postgres:5432/scopesigma",
        "postgresql://scopesigma_owner:synthetic-owner@postgres:5432/scopesigma_live",
        "postgresql://scopesigma_owner:synthetic-owner@postgres:5432/scopesigma_restore_existing",
      ]) {
        expect(() => assertAdminMaintenanceDatabase(badAdminUrl)).toThrow("postgres maintenance database");
        expect(() => resolveCheckAdminConnection({
          DATABASE_ADMIN_URL: badAdminUrl,
          DATABASE_URL: "postgresql://scopesigma_owner:synthetic-owner@postgres:5432/scopesigma",
          APPLICATION_DATABASE_URL: APP_URL,
        })).toThrow("postgres maintenance database");
        await expect(restoreCheck({
          archivePath,
          adminConnectionString: badAdminUrl,
          applicationConnectionString: APP_URL,
          purgeConnectionString: PURGE_URL,
          receiptDirectory: receiptDir,
        })).rejects.toThrow("postgres maintenance database");
        await expect(dropTemporaryRestoreDatabase(badAdminUrl, "scopesigma_restore_temp")).rejects.toThrow("postgres maintenance database");
      }
      expect(mocks.pgQueries).toEqual([]);
      expect(mocks.connectCalls).toBe(0);
      expect(mocks.createdDatabases).toEqual([]);
      expect(mocks.droppedDatabases).toEqual([]);

      // When the configured live database itself is named "postgres" (POSTGRES_DB=postgres),
      // both explicit and derived admin URLs pointing to /postgres must be refused before any connection.
      const livePostgresUrl = "postgresql://scopesigma_owner:synthetic-owner@postgres:5432/postgres";
      expect(() => resolveCheckAdminConnection({
        DATABASE_URL: livePostgresUrl,
        DATABASE_ADMIN_URL: livePostgresUrl,
        APPLICATION_DATABASE_URL: APP_URL,
      })).toThrow("configured live database");
      expect(() => resolveCheckAdminConnection({
        DATABASE_URL: livePostgresUrl,
        APPLICATION_DATABASE_URL: APP_URL,
      })).toThrow("configured live database");
      expect(() => resolveCheckAdminConnection({
        DATABASE_ADMIN_URL: livePostgresUrl,
        POSTGRES_DB: "postgres",
        APPLICATION_DATABASE_URL: APP_URL,
      })).toThrow("configured live database");
      await expect(restoreCheck({
        archivePath,
        adminConnectionString: livePostgresUrl,
        applicationConnectionString: APP_URL,
        purgeConnectionString: PURGE_URL,
        receiptDirectory: receiptDir,
        liveDatabaseName: "postgres",
      })).rejects.toThrow("configured live database");
      await expect(dropTemporaryRestoreDatabase(livePostgresUrl, "scopesigma_restore_temp", [], "postgres"))
        .rejects.toThrow("configured live database");
      expect(mocks.connectCalls).toBe(0);
      expect(mocks.pgQueries).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses non-restore-prefixed or live targets before touching files or PostgreSQL, and never drops pre-existing databases", async () => {
    resetStubDatabaseState();
    const root = await mkdtemp(path.join(tmpdir(), "scopesigma-restore-check-guard-"));
    try {
      const { archivePath } = await createSyntheticArchive(root);
      const receiptDir = path.join(root, "receipts");

      for (const badTarget of [
        "scopesigma",
        "postgres",
        "template0",
        "template1",
        "scopesigma_live",
        "scopesigma_restore_",
        "scopesigma_restore_UPPER",
        'scopesigma_restore_x"; drop database scopesigma;--',
        `scopesigma_restore_${"a".repeat(50)}`,
      ]) {
        expect(() => assertRestoreCheckTargetName(badTarget)).toThrow();
        await expect(restoreCheck({
          archivePath,
          targetDatabase: badTarget,
          adminConnectionString: ADMIN_URL,
          applicationConnectionString: APP_URL,
          purgeConnectionString: PURGE_URL,
          receiptDirectory: receiptDir,
        })).rejects.toThrow();
        await expect(dropTemporaryRestoreDatabase(ADMIN_URL, badTarget)).rejects.toThrow();
      }
      expect(mocks.pgQueries).toEqual([]);
      expect(mocks.droppedDatabases).toEqual([]);

      // A pre-existing scopesigma_restore_* database is refused and NOT dropped by cleanup.
      mocks.databases.add("scopesigma_restore_existing");
      await expect(restoreCheck({
        archivePath,
        targetDatabase: "scopesigma_restore_existing",
        adminConnectionString: ADMIN_URL,
        applicationConnectionString: APP_URL,
        purgeConnectionString: PURGE_URL,
        receiptDirectory: receiptDir,
      })).rejects.toThrow("already exists");
      expect(mocks.databases.has("scopesigma_restore_existing")).toBe(true);
      expect(mocks.droppedDatabases).toEqual([]);
      expect(await readdir(receiptDir)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects malformed or symlinked archives and parses CLI arguments and admin connection safely", async () => {
    resetStubDatabaseState();
    const root = await mkdtemp(path.join(tmpdir(), "scopesigma-restore-check-archive-"));
    try {
      const receiptDir = path.join(root, "receipts");
      const notTarGz = path.join(root, "backup.dump");
      await writeFile(notTarGz, "x");
      await expect(restoreCheck({
        archivePath: notTarGz,
        adminConnectionString: ADMIN_URL,
        applicationConnectionString: APP_URL,
        receiptDirectory: receiptDir,
      })).rejects.toThrow(".tar.gz");

      const { archivePath } = await createSyntheticArchive(root);
      const linkPath = path.join(root, "linked.tar.gz");
      await symlink(archivePath, linkPath);
      await expect(restoreCheck({
        archivePath: linkPath,
        adminConnectionString: ADMIN_URL,
        applicationConnectionString: APP_URL,
        receiptDirectory: receiptDir,
      })).rejects.toThrow("regular non-symlink");

      // Archive with wrong entry count is rejected and leaves no temp dir.
      const singleSrc = path.join(root, "single.dump");
      await writeFile(singleSrc, "only-one");
      const singleArchive = path.join(root, "single.tar.gz");
      execFileSync("tar", ["-czf", singleArchive, "-C", root, "--", "single.dump"]);
      await expect(restoreCheck({
        archivePath: singleArchive,
        adminConnectionString: ADMIN_URL,
        applicationConnectionString: APP_URL,
        receiptDirectory: receiptDir,
      })).rejects.toThrow("exactly two entries");
      expect(await readdir(receiptDir)).toEqual([]);

      expect(parseDbRestoreArgs(["--", "/backups/a.dump", "--database", "scopesigma_restore_1"])).toEqual({
        mode: "restore",
        dumpPath: "/backups/a.dump",
        targetDatabase: "scopesigma_restore_1",
      });
      expect(parseDbRestoreArgs(["--", "--check", "/backups/a.tar.gz", "--database", "scopesigma_restore_2", "--receipt-dir", "/backups/receipts"])).toEqual({
        mode: "check",
        archivePath: "/backups/a.tar.gz",
        targetDatabase: "scopesigma_restore_2",
        receiptDirectory: "/backups/receipts",
      });
      expect(() => parseDbRestoreArgs(["--check"])).toThrow("Usage:");
      expect(() => parseDbRestoreArgs(["--check", "/backups/a.tar.gz", "--unknown", "x"])).toThrow("Unknown option");

      const derived = resolveCheckAdminConnection({
        DATABASE_URL: "postgresql://scopesigma_owner:secret@postgres:5432/scopesigma",
        APPLICATION_DATABASE_URL: APP_URL,
      });
      expect(derived.adminConnectionString).toBe("postgresql://scopesigma_owner:secret@postgres:5432/postgres");
      expect(derived.forbiddenDatabaseNames).toContain("scopesigma");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
