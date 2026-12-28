import { readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { escapeRegExpSource, PRODUCT_FILE_PREFIX } from "../shared/product-name";
// Exact shape emitted by buildBackupFilename, including an optional operator label.
export const DOWNLOAD_ARCHIVE_PATTERN = new RegExp(`^${escapeRegExpSource(PRODUCT_FILE_PREFIX)}-(?:[A-Za-z0-9-]{1,32}-)?\\d{4}-\\d{2}-\\d{2}-\\d{4}-[0-9a-f]{8}\\.tar\\.gz(?:\\.partial)?$`);
export function cleanupDownloadArchives(directory: string): void {
  try {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isFile() && DOWNLOAD_ARCHIVE_PATTERN.test(entry.name)) unlinkSync(join(directory, entry.name));
    }
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
      console.warn("Stale download archive cleanup failed; check backup directory access.");
  }
}
