import "dotenv/config";
import { restoreBackup } from "./database-recovery";
import { parseDbRestoreArgs, resolveCheckAdminConnection, restoreCheck } from "./restore-check";

let mode: "restore" | "check" = "restore";

try {
  const command = parseDbRestoreArgs(process.argv.slice(2));
  mode = command.mode;
  if (command.mode === "check") {
    if (!process.env.APPLICATION_DATABASE_URL) {
      throw new Error("APPLICATION_DATABASE_URL is required for the restore check.");
    }
    const { adminConnectionString, forbiddenDatabaseNames, liveDatabaseName } = resolveCheckAdminConnection(process.env);
    const receiptDirectory = command.receiptDirectory ?? process.env.BACKUP_DIRECTORY ?? "/backups";
    const result = await restoreCheck({
      archivePath: command.archivePath,
      targetDatabase: command.targetDatabase,
      adminConnectionString,
      applicationConnectionString: process.env.APPLICATION_DATABASE_URL,
      receiptDirectory,
      forbiddenDatabaseNames,
      liveDatabaseName,
    });
    console.info(JSON.stringify({ ...result.receipt, receiptPath: result.receiptPath, cleanedUp: result.cleanedUp }, null, 2));
  } else {
    if (!process.env.DATABASE_ADMIN_URL || !process.env.APPLICATION_DATABASE_URL) {
      throw new Error("DATABASE_ADMIN_URL and APPLICATION_DATABASE_URL are required for the restore destination.");
    }
    const result = await restoreBackup({
      dumpPath: command.dumpPath,
      targetDatabase: command.targetDatabase,
      adminConnectionString: process.env.DATABASE_ADMIN_URL,
      applicationConnectionString: process.env.APPLICATION_DATABASE_URL,
    });
    console.info(JSON.stringify({ ...result.receipt, receiptPath: result.receiptPath }, null, 2));
  }
} catch (error) {
  const fallback = mode === "check"
    ? "Restore check refused or failed. Check the private artifacts and container logs. The live database was not touched."
    : "Restore refused or failed. Check the private artifacts and container logs. Existing databases were not replaced; any new target is retained.";
  console.error(error instanceof Error && !("code" in error) && error.name !== "ZodError" ? error.message : fallback);
  process.exitCode = 1;
}
