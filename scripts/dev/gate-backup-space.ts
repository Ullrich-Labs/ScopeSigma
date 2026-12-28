import { statfs } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { BACKUP_DOWNLOAD_RESERVE_MULTIPLIER, BACKUP_RESERVE_FLOOR_BYTES } from "../ops/backup-space-policy";

const minimumGateFreeBytes = 2n * BigInt(BACKUP_DOWNLOAD_RESERVE_MULTIPLIER) * BACKUP_RESERVE_FLOOR_BYTES;
const gib = (bytes: bigint) => (Number(bytes) / 1024 ** 3).toFixed(2);

async function readFreeDiskBytes(directory: string): Promise<bigint> {
  try {
    const { bavail, bsize } = await statfs(directory, { bigint: true });
    return bavail * bsize;
  } catch (error) {
    // Fresh quality containers may have yet to create the backup directory.
    const parent = dirname(directory);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === directory) throw error;
    return readFreeDiskBytes(parent);
  }
}

export async function assertGateBackupSpace(backupDirectory: string, readFreeBytes = readFreeDiskBytes): Promise<void> {
  const directory = resolve(backupDirectory);
  const free = await readFreeBytes(directory);
  if (free < minimumGateFreeBytes) {
    throw new Error(`Low disk space on the Docker backup filesystem (${directory}): ${gib(free)} GiB free, ${gib(minimumGateFreeBytes)} GiB required. Free disk space on the Docker host and rerun the gate.`);
  }
}
