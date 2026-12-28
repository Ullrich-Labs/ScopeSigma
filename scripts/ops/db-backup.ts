import "dotenv/config";
import { createBackup } from "./database-recovery";

try {
  if (process.argv.slice(2).filter(value => value !== "--").length) throw new Error("db:backup takes no arguments; configure BACKUP_DIRECTORY and DATABASE_URL in the operations container.");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for backup.");
  const result = await createBackup({ connectionString: process.env.DATABASE_URL,
    directory: process.env.BACKUP_DIRECTORY ?? "/backups", sourceRevision: process.env.SOURCE_REVISION ?? "UNRECORDED", sourceDirty: process.env.SOURCE_DIRTY ?? "UNKNOWN" });
  console.info(JSON.stringify({ status: "COMPLETE", dumpPath: result.dumpPath, metadataPath: result.metadataPath,
    sha256: result.metadata.backup.sha256, tables: result.metadata.manifest.tables.length,
    baselines: result.metadata.manifest.baselines.length, reports: result.metadata.manifest.reports.length }, null, 2));
} catch (error) {
  console.error(error instanceof Error && !('code' in error) && error.name !== "ZodError" ? error.message : "Backup failed. Check the configured database, private artifacts and container logs; no recovery success was recorded.");
  process.exitCode = 1;
}
