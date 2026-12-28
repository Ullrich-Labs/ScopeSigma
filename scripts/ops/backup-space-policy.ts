import { resolve } from "node:path";

export const BACKUP_RESERVE_FLOOR_BYTES = 2n * 1024n ** 3n;
export const BACKUP_DOWNLOAD_RESERVE_MULTIPLIER = 2;

export function backupDownloadDirectory(environment: Record<string, string | undefined>): string {
  return environment.BACKUP_DIRECTORY ?? resolve("reports/private/backups");
}
