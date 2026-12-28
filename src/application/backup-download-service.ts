import { escapeRegExpSource, PRODUCT_FILE_PREFIX } from "@/shared/product-name";
import { childEnvironment } from "../../scripts/ops/child-environment";
import { BACKUP_DOWNLOAD_RESERVE_MULTIPLIER, backupDownloadDirectory } from "../../scripts/ops/backup-space-policy";
import { spawn } from "node:child_process";
import { link, open, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { BackupFilenameConfigurationError, backupFilenameOptions, buildBackupFilename } from "@/application/backup-filename";
import { ApplicationError } from "@/application/errors";
import { readDatabaseEnvironment } from "@/config/environment";
import { archiveHeadroom, assertBackupSpace, BackupBusyError, BackupOperationalError, BackupSpaceError, isBackupStorageFull, createBackup, readVerifiedBackup } from "../../scripts/ops/database-recovery";
import { isOperationalBackupFailure } from "./backup-failure";


export type BackupDownload = { archivePath: string; filename: string; bytes: number; createdAt: string };

/** Only two server-created basenames enter the archive; existing files are never replaced. */
export async function createBackupDownloadArchive(dumpPath: string, metadataPath: string, filename: string): Promise<{ archivePath: string; bytes: number }> {
  if (!dumpPath.endsWith(".dump") || metadataPath !== `${dumpPath}.json`) throw new Error("Backup archive requires the matching dump and metadata pair.");
  if (!new RegExp(`^${escapeRegExpSource(PRODUCT_FILE_PREFIX)}-[A-Za-z0-9-]+\\.tar\\.gz$`).test(filename)) throw new Error("Invalid backup archive filename.");
  const archivePath = path.join(path.dirname(dumpPath), filename);
  // A failed tar must never look like a completed downloadable archive.
  const partialPath = `${archivePath}.partial`;
  const archive = await open(partialPath, "wx", 0o600);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("tar", ["-czf", "-", "-C", path.dirname(dumpPath), "--", path.basename(dumpPath), path.basename(metadataPath)],
        { shell: false, windowsHide: true, env: { ...childEnvironment(), LC_ALL: "C" }, stdio: ["ignore", archive.fd, "pipe"], timeout: 300_000 });
      let warned = false, storageFull = false, diagnosticTail = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        warned = true;
        const diagnostic = diagnosticTail + chunk.toString();
        storageFull ||= /No space left on device|ENOSPC/.test(diagnostic);
        diagnosticTail = diagnostic.slice(-64);
      });
      child.once("error", () => reject(new BackupOperationalError("The backup archive tool could not run.")));
      child.once("close", (code, signal) => {
        if (storageFull) reject(new BackupSpaceError());
        else if (code !== 0 || signal || warned) reject(new BackupOperationalError("The backup archive did not complete."));
        else resolve();
      });
    });
    await archive.sync();
  } catch (error) { await unlink(partialPath).catch(() => undefined); throw error; }
  finally { await archive.close(); }
  try {
    const bytes = (await stat(partialPath)).size;
    if (!bytes) throw new BackupOperationalError("The backup archive is empty.");
    // link is atomic and exclusive: never replace an older completed archive.
    await link(partialPath, archivePath);
    return { archivePath, bytes };
  } finally { await unlink(partialPath).catch(() => undefined); }
}

type BackupDependencies = {
  capture: typeof createBackup;
  verify: typeof readVerifiedBackup;
  archive: typeof createBackupDownloadArchive;
};
const defaultDependencies: BackupDependencies = {
  capture: createBackup, verify: readVerifiedBackup, archive: createBackupDownloadArchive,
};

/** Every invocation creates a fresh snapshot. No project or identity mutation is made. */
export async function createBackupDownload(
  environment: Record<string, string | undefined> = process.env,
  dependencies: BackupDependencies = defaultDependencies,
): Promise<BackupDownload> {
  try {
    const naming = backupFilenameOptions(environment);
    const { DATABASE_URL } = readDatabaseEnvironment(environment);
    const captured = await dependencies.capture({ connectionString: DATABASE_URL,
      directory: backupDownloadDirectory(environment),
      sourceRevision: environment.SOURCE_REVISION ?? "UNRECORDED", sourceDirty: environment.SOURCE_DIRTY ?? "UNKNOWN", serializeCapture: true, spaceReserveMultiplier: BACKUP_DOWNLOAD_RESERVE_MULTIPLIER, downloadBudget: true });
    const verified = await dependencies.verify(captured.dumpPath);
    try {
      const backupId = /([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.dump$/i.exec(verified.backup.filename)?.[1];
      if (!backupId) throw new Error("The verified backup filename does not contain its UUIDv7 identifier.");
      const filename = buildBackupFilename(verified.createdAt, backupId, naming);
      const dumpBytes = (await stat(captured.dumpPath)).size;
      const metadataBytes = (await stat(captured.metadataPath)).size;
      // Conservative gzip/tar headroom, in addition to twice the retained-backup reserve.
      await assertBackupSpace(path.dirname(captured.dumpPath), undefined, BACKUP_DOWNLOAD_RESERVE_MULTIPLIER, archiveHeadroom(BigInt(dumpBytes), BigInt(metadataBytes)));
      const archive = await dependencies.archive(captured.dumpPath, captured.metadataPath, filename);
      return { ...archive, filename: path.basename(archive.archivePath), createdAt: verified.createdAt };
    } catch (error) {
      if (!isOperationalBackupFailure(error)) throw error;
      // Keep the cause for the operator; the client gets one safe message (no paths or tool output).
      const cause = isBackupStorageFull(error) ? "STORAGE_FULL" : error instanceof Error ? error.name : "UNKNOWN";
      const code = typeof (error as { code?: unknown } | null)?.code === "string" ? ` ${(error as { code: string }).code}` : "";
      console.warn(`Backup download packaging failed after the verified backup was kept: ${cause}${code}.`);
      throw new ApplicationError({ code: "BACKUP_PACKAGING_FAILED", httpStatus: 503, retryable: false, details: { cause: cause === "STORAGE_FULL" ? "STORAGE_FULL" : "OTHER" },
        message: "The backup was kept on the server but could not be packaged for download. Ask the operator to check the server before trying again." });
    }
  } catch (error) {
    if (error instanceof BackupFilenameConfigurationError) throw new ApplicationError({ code: "INVALID_BACKUP_CONFIGURATION", httpStatus: 500, message: error.message });
    if (isBackupStorageFull(error)) throw new ApplicationError({ code: "BACKUP_STORAGE_FULL", httpStatus: 507, message: new BackupSpaceError().message });
    if (error instanceof BackupBusyError) throw new ApplicationError({ code: "BACKUP_BUSY", httpStatus: 409, retryable: true,
      message: "Another backup is being prepared. Wait for it to finish, then try again." });
    throw error;
  }
}
