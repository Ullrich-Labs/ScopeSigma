import { buildBackupFilename } from "@/application/backup-filename";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { createBackupDownload, createBackupDownloadArchive } from "@/application/backup-download-service";
import { BackupBusyError, BackupOperationalError, backupMetadataSchema, readVerifiedBackup } from "../../scripts/ops/database-recovery";
import { newUuidV7 } from "@/shared/uuid";
import { fingerprint } from "../../scripts/ops/recovery-manifest";

const archiveName = "ScopeSigma-2026-10-03-1200-abcdef12.tar.gz";
const execute = promisify(execFile);
const environment = { DATABASE_URL: "postgresql://restricted:secret@postgres/scopesigma_synthetic", BACKUP_DIRECTORY: "/private/backups" };

async function syntheticPair() {
  const root = path.resolve(".tmp/backup-download-unit"); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "pair-")), dumpPath = path.join(directory, `scopesigma-2026-10-03T12-00-00-000Z-${newUuidV7()}.dump`);
  const content = Buffer.from("PGDMP synthetic archive packaging fixture\n");
  const manifest = { schemaSha256: "a".repeat(64), tables: [], sequences: [], migrations: [], baselines: [], reports: [] };
  const metadata = backupMetadataSchema.parse({ formatVersion: 1, status: "COMPLETE", createdAt: "2026-10-03T12:00:00.000Z",
    application: { version: "0.0.0", sourceRevision: "SYNTHETIC-ARCHIVE-TEST", sourceDirty: "true" },
    source: { databaseName: "scopesigma_synthetic", serverVersion: "19.0", serverVersionNum: 190000,
      database: { encoding: "UTF8", localeProvider: "c", collation: "C", ctype: "C", locale: null, icuRules: null } },
    tools: { pgDump: "pg_dump (PostgreSQL) 19.0", pgRestore: "pg_restore (PostgreSQL) 19.0" },
    backup: { filename: path.basename(dumpPath), bytes: content.length, sha256: createHash("sha256").update(content).digest("hex") },
    manifest, manifestSha256: fingerprint(manifest) });
  await writeFile(dumpPath, content, { flag: "wx", mode: 0o600 });
  const metadataPath = `${dumpPath}.json`;
  await writeFile(metadataPath, JSON.stringify(metadata), { flag: "wx", mode: 0o600 });
  return { dumpPath, metadataPath, metadata };
}

describe("Fresh backup archive orchestration", () => {
  it("packages exactly the dump and matching metadata as recoverable basenames without overwriting an existing archive", async () => {
    const pair = await syntheticPair();
    await readVerifiedBackup(pair.dumpPath);
    const archive = await createBackupDownloadArchive(pair.dumpPath, pair.metadataPath, archiveName);
    const listing = await execute("tar", ["-tzf", archive.archivePath]);
    expect(listing.stdout.trim().split(/\r?\n/)).toEqual([path.basename(pair.dumpPath), path.basename(pair.metadataPath)]);
    const dumped = await execute("tar", ["-xOzf", archive.archivePath, path.basename(pair.dumpPath)], { encoding: "buffer" });
    const metadata = await execute("tar", ["-xOzf", archive.archivePath, path.basename(pair.metadataPath)], { encoding: "buffer" });
    expect(dumped.stdout).toEqual(await readFile(pair.dumpPath));
    expect(metadata.stdout).toEqual(await readFile(pair.metadataPath));
    expect(createHash("sha256").update(dumped.stdout).digest("hex")).toBe(pair.metadata.backup.sha256);
    const originalArchive = await readFile(archive.archivePath);
    await expect(createBackupDownloadArchive(pair.dumpPath, pair.metadataPath, archiveName)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(archive.archivePath)).toEqual(originalArchive);
  });

  it("rejects a mismatched metadata path", async () => {
    const pair = await syntheticPair();
    await expect(createBackupDownloadArchive(pair.dumpPath, `${pair.dumpPath}.other.json`, archiveName)).rejects.toThrow("matching");
  });

  it("captures and verifies afresh on every request, recording honest missing source identity", async () => {
    const first = await syntheticPair(), second = await syntheticPair();
    const capture = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const verify = vi.fn(readVerifiedBackup), archive = vi.fn(createBackupDownloadArchive);
    const dependencies = { capture, verify, archive };
    const a = await createBackupDownload(environment, dependencies), b = await createBackupDownload(environment, dependencies);
    expect(a.archivePath).not.toBe(b.archivePath);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture).toHaveBeenCalledWith({ connectionString: environment.DATABASE_URL, directory: environment.BACKUP_DIRECTORY,
      sourceRevision: "UNRECORDED", sourceDirty: "UNKNOWN", serializeCapture: true, spaceReserveMultiplier: 2, downloadBudget: true });
    expect(verify.mock.calls.map(args => args[0])).toEqual([first.dumpPath, second.dumpPath]);
    expect(a.createdAt).toBe(first.metadata.createdAt);
    expect(a.filename).toMatch(/^ScopeSigma-2026-10-03-1200-[0-9a-f]{8}\.tar\.gz$/);
    expect(archive.mock.calls[0]?.[2]).toBe(a.filename);
  });

  it("never archives an older pair after capture or verification failure", async () => {
    const pair = await syntheticPair();
    const archive = vi.fn(createBackupDownloadArchive);
    const capture = vi.fn(async () => { throw new Error("capture failed"); });
    await expect(createBackupDownload(environment, { capture, verify: readVerifiedBackup, archive })).rejects.toThrow("capture failed");
    expect(archive).not.toHaveBeenCalled();
    await writeFile(pair.dumpPath, "corrupted synthetic bytes");
    await expect(createBackupDownload(environment, { capture: async () => pair, verify: readVerifiedBackup, archive })).rejects.toThrow("does not match");
    expect(archive).not.toHaveBeenCalled();
  });

  it("maps a busy snapshot session to a retryable failure without verifying or archiving anything", async () => {
    const capture = vi.fn(async () => { throw new BackupBusyError(); }), verify = vi.fn(), archive = vi.fn();
    await expect(createBackupDownload(environment, { capture, verify, archive })).rejects.toMatchObject({ code: "BACKUP_BUSY", httpStatus: 409, retryable: true });
    expect(verify).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  });
});

it("rejects invalid naming configuration before any snapshot or archive work", async () => {
  const capture = vi.fn(), verify = vi.fn(), archive = vi.fn();
  for (const config of [{ SCOPESIGMA_BACKUP_LABEL: "bad/label" }, { SCOPESIGMA_TIME_ZONE: "invalid/zone" }]) {
    await expect(createBackupDownload({ ...environment, ...config }, { capture, verify, archive })).rejects.toMatchObject({ code: "INVALID_BACKUP_CONFIGURATION", httpStatus: 500, retryable: false });
  }
  expect(capture).not.toHaveBeenCalled(); expect(verify).not.toHaveBeenCalled(); expect(archive).not.toHaveBeenCalled();
});

it("rejects caller path components in an archive filename", async () => {
  const pair = await syntheticPair();
  await expect(createBackupDownloadArchive(pair.dumpPath, pair.metadataPath, "../ScopeSigma-other.tar.gz")).rejects.toThrow("Invalid backup archive filename");
});

it("N9 failed tar removes partial, never publishes a final archive and retains the source dump", async () => {
  const pair = await syntheticPair();
  await expect(createBackupDownloadArchive(pair.dumpPath, `${pair.dumpPath}.json`, archiveName + "bad")).rejects.toThrow();
  const missing = path.join(path.dirname(pair.dumpPath), "missing.dump");
  await expect(createBackupDownloadArchive(missing, `${missing}.json`, archiveName)).rejects.toThrow("did not complete");
  expect((await readdir(path.dirname(pair.dumpPath))).filter(name => name.endsWith(".tar.gz"))).toEqual([]);
  expect((await readdir(path.dirname(pair.dumpPath))).filter(name => name.endsWith(".partial"))).toHaveLength(0);
  await expect(readVerifiedBackup(pair.dumpPath)).resolves.toMatchObject({ status: "COMPLETE" });
});

it("N9 filesystem ENOSPC wrapped by a dependency maps to 507 without exposing diagnostics", async () => {
  const capture = vi.fn().mockRejectedValue(new Error("private filesystem detail", { cause: Object.assign(new Error("private path"), { code: "ENOSPC" }) }));
  await expect(createBackupDownload(environment, { capture, verify: vi.fn(), archive: vi.fn() })).rejects.toMatchObject({ code: "BACKUP_STORAGE_FULL", httpStatus: 507 });
});

it("accepts a builder-produced archive name and rejects a different prefix (#70)", async () => {
  const pair = await syntheticPair();
  const filename = buildBackupFilename(pair.metadata.createdAt, newUuidV7(), { timeZone: "UTC" });
  await expect(createBackupDownloadArchive(pair.dumpPath, pair.metadataPath, filename)).resolves.toMatchObject({ archivePath: path.join(path.dirname(pair.dumpPath), filename) });
  await expect(createBackupDownloadArchive(pair.dumpPath, pair.metadataPath, filename.replace(/^ScopeSigma-/, "OtherProduct-"))).rejects.toThrow("Invalid backup archive filename");
});

it.each([
  { error: new BackupOperationalError("tar failed"), cause: "OTHER", logged: "Error" },
  { error: Object.assign(new Error("disk full"), { code: "ENOSPC" }), cause: "STORAGE_FULL", logged: "STORAGE_FULL ENOSPC" },
])("clearly reports a retained backup when packaging fails and logs the cause: $cause", async ({ error, cause, logged }) => {
  const pair = await syntheticPair();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await expect(createBackupDownload(environment, {
      capture: async () => pair, verify: readVerifiedBackup, archive: async () => { throw error; },
    })).rejects.toMatchObject({ code: "BACKUP_PACKAGING_FAILED", httpStatus: 503, details: { cause },
      message: "The backup was kept on the server but could not be packaged for download. Ask the operator to check the server before trying again." });
    expect(warn).toHaveBeenCalledWith(`Backup download packaging failed after the verified backup was kept: ${logged}.`);
  } finally { warn.mockRestore(); }
  await expect(readVerifiedBackup(pair.dumpPath)).resolves.toMatchObject({ status: "COMPLETE" });
});
