import { spawn } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { newUuidV7 } from "@/shared/uuid";
import { recoveryToolEnvironment } from "./child-environment";
import { databaseConnection, restoreBackup, validateRestoreName, type RestoreReceipt } from "./database-recovery";
import { getDatabaseName, recoveryClientConfig, recoveryConnection } from "./recovery-connection";
import { quoteIdentifier } from "./recovery-manifest";

const ARCHIVE_ENTRY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ALWAYS_FORBIDDEN_DATABASES = ["scopesigma", "postgres", "template0", "template1"] as const;
const MAINTENANCE_DATABASE = "postgres";

export type DbRestoreCliCommand =
  | { mode: "restore"; dumpPath: string; targetDatabase: string }
  | { mode: "check"; archivePath: string; targetDatabase?: string; receiptDirectory?: string };

export function parseDbRestoreArgs(rawArgs: readonly string[]): DbRestoreCliCommand {
  const args = rawArgs.filter(value => value !== "--");
  if (args[0] === "--check") {
    const archivePath = args[1];
    if (!archivePath || archivePath.startsWith("-")) {
      throw new Error("Usage: pnpm db:restore -- --check /backups/<archive>.tar.gz [--database scopesigma_restore_<unique_name>] [--receipt-dir /backups]");
    }
    let targetDatabase: string | undefined;
    let receiptDirectory: string | undefined;
    for (let index = 2; index < args.length; index += 2) {
      const flag = args[index];
      const value = args[index + 1];
      if (!value || value.startsWith("-")) {
        throw new Error(`Missing value for ${flag ?? "option"}.`);
      }
      if (flag === "--database") {
        if (targetDatabase !== undefined) throw new Error("Duplicate --database option.");
        targetDatabase = value;
      } else if (flag === "--receipt-dir") {
        if (receiptDirectory !== undefined) throw new Error("Duplicate --receipt-dir option.");
        receiptDirectory = value;
      } else {
        throw new Error(`Unknown option: ${flag}.`);
      }
    }
    return { mode: "check", archivePath, targetDatabase, receiptDirectory };
  }
  if (args.length !== 3 || args[1] !== "--database") {
    throw new Error("Usage: pnpm db:restore -- /backups/<backup>.dump --database scopesigma_restore_<unique_name>\n       pnpm db:restore -- --check /backups/<archive>.tar.gz [--database scopesigma_restore_<unique_name>] [--receipt-dir /backups]");
  }
  return { mode: "restore", dumpPath: args[0]!, targetDatabase: args[2]! };
}

export function assertRestoreCheckTargetName(
  targetDatabase: string,
  forbiddenDatabaseNames: readonly string[] = [],
): string {
  const validated = validateRestoreName(targetDatabase, "__restore_check__");
  const forbidden = new Set<string>([...ALWAYS_FORBIDDEN_DATABASES, ...forbiddenDatabaseNames]);
  if (forbidden.has(validated)) {
    throw new Error("Restore check target must differ from the live and administrative databases.");
  }
  return validated;
}

export function generateRestoreCheckDatabaseName(): string {
  return `scopesigma_restore_check_${newUuidV7().replaceAll("-", "")}`;
}

export function assertAdminMaintenanceDatabase(
  adminConnectionString: string,
  liveDatabaseName?: string,
): string {
  const adminUrl = recoveryConnection(adminConnectionString);
  const databaseName = getDatabaseName(adminUrl);
  if (databaseName !== MAINTENANCE_DATABASE) {
    throw new Error("Restore check administrative connection must use the postgres maintenance database, never the live database.");
  }
  if (liveDatabaseName !== undefined && databaseName === liveDatabaseName) {
    throw new Error("Restore check administrative connection must not target the configured live database.");
  }
  return databaseName;
}

export function resolveCheckAdminConnection(env: Record<string, string | undefined>): {
  adminConnectionString: string;
  forbiddenDatabaseNames: string[];
  liveDatabaseName?: string;
} {
  const forbidden = new Set<string>(ALWAYS_FORBIDDEN_DATABASES);
  for (const key of ["DATABASE_URL", "DATABASE_ADMIN_URL", "APPLICATION_DATABASE_URL"] as const) {
    const value = env[key];
    if (!value) continue;
    forbidden.add(getDatabaseName(recoveryConnection(value)));
  }
  const liveDatabaseName = env.DATABASE_URL
    ? getDatabaseName(recoveryConnection(env.DATABASE_URL))
    : env.POSTGRES_DB || undefined;
  if (liveDatabaseName) forbidden.add(liveDatabaseName);
  const adminConnectionString = env.DATABASE_ADMIN_URL
    ? env.DATABASE_ADMIN_URL
    : env.DATABASE_URL
      ? databaseConnection(env.DATABASE_URL, MAINTENANCE_DATABASE)
      : undefined;
  if (!adminConnectionString) {
    throw new Error("DATABASE_ADMIN_URL or DATABASE_URL is required for the restore check.");
  }
  assertAdminMaintenanceDatabase(adminConnectionString, liveDatabaseName);
  return { adminConnectionString, forbiddenDatabaseNames: [...forbidden], liveDatabaseName };
}

async function runTar(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", args, {
      shell: false,
      windowsHide: true,
      env: { ...recoveryToolEnvironment(), LC_ALL: "C" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 300_000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 1_000_000) stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 64_000) stderr += chunk.toString();
    });
    child.once("error", () => {
      reject(new Error("tar could not run. Use the operations container and check its tar installation."));
    });
    child.once("close", (code, signal) => {
      if (code !== 0 || signal) {
        reject(new Error(`tar failed${signal ? ` (${signal})` : ` (exit ${code})`}${stderr.trim() ? `: ${stderr.trim()}` : "."}`));
      } else {
        resolve(stdout);
      }
    });
  });
}

export async function extractBackupArchive(
  archivePath: string,
  destinationRoot: string,
): Promise<{ workDir: string; dumpPath: string; metadataPath: string }> {
  const resolvedArchive = path.resolve(archivePath);
  if (!resolvedArchive.endsWith(".tar.gz")) {
    throw new Error("Restore check requires a .tar.gz backup archive.");
  }
  const archiveStats = await lstat(resolvedArchive);
  if (!archiveStats.isFile() || archiveStats.isSymbolicLink()) {
    throw new Error("Restore check archive must be a regular non-symlink file.");
  }

  const listing = (await runTar(["-tzf", resolvedArchive]))
    .split(/\r?\n/)
    .filter(line => line.length > 0);
  if (listing.length !== 2) {
    throw new Error("Backup archive must contain exactly two entries: one .dump file and its matching .dump.json metadata.");
  }
  for (const entry of listing) {
    if (!ARCHIVE_ENTRY_PATTERN.test(entry) || entry.includes("..")) {
      throw new Error("Backup archive contains an unsafe or unsupported entry name.");
    }
  }
  const dumpEntry = listing.find(entry => entry.endsWith(".dump"));
  const metadataEntry = dumpEntry ? `${dumpEntry}.json` : undefined;
  if (!dumpEntry || !metadataEntry || !listing.includes(metadataEntry)) {
    throw new Error("Backup archive must contain one .dump file and its matching .dump.json metadata.");
  }

  const resolvedRoot = path.resolve(destinationRoot);
  await mkdir(resolvedRoot, { recursive: true, mode: 0o700 });
  const workDir = await mkdtemp(path.join(resolvedRoot, ".scopesigma-restore-check-"));
  try {
    await runTar(["-xzf", resolvedArchive, "-C", workDir, "--", dumpEntry, metadataEntry]);
    const extracted = (await readdir(workDir)).sort();
    if (JSON.stringify(extracted) !== JSON.stringify([dumpEntry, metadataEntry].sort())) {
      throw new Error("Extracted archive contents did not match the verified entry list.");
    }
    const dumpPath = path.join(workDir, dumpEntry);
    const metadataPath = path.join(workDir, metadataEntry);
    for (const file of [dumpPath, metadataPath]) {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink()) {
        throw new Error("Extracted archive entry must be a regular non-symlink file.");
      }
    }
    return { workDir, dumpPath, metadataPath };
  } catch (error) {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function dropTemporaryRestoreDatabase(
  adminConnectionString: string,
  targetDatabase: string,
  forbiddenDatabaseNames: readonly string[] = [],
  liveDatabaseName?: string,
): Promise<void> {
  const safeTarget = assertRestoreCheckTargetName(targetDatabase, forbiddenDatabaseNames);
  const adminDb = assertAdminMaintenanceDatabase(adminConnectionString, liveDatabaseName);
  if (adminDb === safeTarget) {
    throw new Error("Refusing to drop the administrative connection database.");
  }
  const client = new Client(recoveryClientConfig(adminConnectionString));
  await client.connect();
  try {
    await client.query(`drop database if exists ${quoteIdentifier(safeTarget)} with (force)`);
  } finally {
    await client.end();
  }
}

export interface RestoreCheckOptions {
  archivePath: string;
  adminConnectionString: string;
  applicationConnectionString: string;
  purgeConnectionString?: string;
  targetDatabase?: string;
  receiptDirectory: string;
  workDirectory?: string;
  forbiddenDatabaseNames?: readonly string[];
  liveDatabaseName?: string;
}

export interface RestoreCheckResult {
  receipt: RestoreReceipt;
  receiptPath: string;
  targetDatabase: string;
  cleanedUp: true;
}

export async function restoreCheck(
  options: RestoreCheckOptions,
  dependencies: {
    restore?: typeof restoreBackup;
    dropDatabase?: typeof dropTemporaryRestoreDatabase;
  } = {},
): Promise<RestoreCheckResult> {
  const restore = dependencies.restore ?? restoreBackup;
  const dropDatabase = dependencies.dropDatabase ?? dropTemporaryRestoreDatabase;

  const adminDb = assertAdminMaintenanceDatabase(options.adminConnectionString, options.liveDatabaseName);
  const appUrl = recoveryConnection(options.applicationConnectionString);
  const forbidden = [
    ...(options.forbiddenDatabaseNames ?? []),
    ...(options.liveDatabaseName ? [options.liveDatabaseName] : []),
    adminDb,
    getDatabaseName(appUrl),
  ];
  const targetDatabase = options.targetDatabase
    ? assertRestoreCheckTargetName(options.targetDatabase, forbidden)
    : generateRestoreCheckDatabaseName();

  const receiptDirectory = path.resolve(options.receiptDirectory);
  const workDirectory = path.resolve(options.workDirectory ?? receiptDirectory);
  await mkdir(receiptDirectory, { recursive: true, mode: 0o700 });

  let workDir: string | undefined;
  let databaseCreated = false;
  let primaryError: unknown;
  let result: { receipt: RestoreReceipt; receiptPath: string } | undefined;
  const cleanupErrors: unknown[] = [];

  try {
    const extracted = await extractBackupArchive(options.archivePath, workDirectory);
    workDir = extracted.workDir;
    result = await restore({
      dumpPath: extracted.dumpPath,
      targetDatabase,
      adminConnectionString: options.adminConnectionString,
      applicationConnectionString: options.applicationConnectionString,
      purgeConnectionString: options.purgeConnectionString,
      receiptDirectory,
      onDatabaseCreated: () => {
        databaseCreated = true;
      },
    });
  } catch (error) {
    primaryError = error;
  } finally {
    if (databaseCreated) {
      try {
        await dropDatabase(options.adminConnectionString, targetDatabase, forbidden, options.liveDatabaseName);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (workDir) {
      try {
        await rm(workDir, { recursive: true, force: true });
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
  }

  if (primaryError !== undefined) {
    const rawDetail = primaryError instanceof Error ? primaryError.message : "Restore check failed.";
    const detail = rawDetail.replace(
      `Recovery verification failed; the new database ${targetDatabase} is retained for investigation. `,
      "",
    );
    if (cleanupErrors.length > 0) {
      throw new Error(
        `Restore check failed and cleanup of temporary artifacts also failed (${targetDatabase} or temporary dump copy may remain). ${detail}`,
        { cause: primaryError },
      );
    }
    if (databaseCreated) {
      throw new Error(
        `Restore check failed; temporary database ${targetDatabase} and dump copy were removed. ${detail}`,
        { cause: primaryError },
      );
    }
    throw primaryError;
  }
  if (cleanupErrors.length > 0) {
    const detail = cleanupErrors[0] instanceof Error ? cleanupErrors[0].message : "Cleanup failed.";
    throw new Error(`Restore verified, but cleanup of temporary restore artifacts failed: ${detail}`, { cause: cleanupErrors[0] });
  }

  return {
    receipt: result!.receipt,
    receiptPath: result!.receiptPath,
    targetDatabase,
    cleanedUp: true,
  };
}
