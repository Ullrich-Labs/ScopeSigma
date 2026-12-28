import { PRODUCT_FILE_PREFIX } from "@/shared/product-name";
export class BackupFilenameConfigurationError extends Error {}
export interface BackupFilenameOptions { label?: string; timeZone: string }

/** Validate before capture; configuration mistakes must never silently change names. */
export function backupFilenameOptions(environment: Record<string, string | undefined>): BackupFilenameOptions {
  const label = environment.SCOPESIGMA_BACKUP_LABEL;
  if (label !== undefined && (label.length < 1 || label.length > 32 || /[^A-Za-z0-9-]/.test(label))) {
    throw new BackupFilenameConfigurationError("Invalid SCOPESIGMA_BACKUP_LABEL: use 1–32 letters, digits or hyphens.");
  }
  const timeZone = environment.SCOPESIGMA_TIME_ZONE ?? "UTC";
  // Intl also accepts numeric offsets on newer runtimes; only named IANA zones
  // (including UTC) are allowed by this configuration contract.
  try {
    if (!timeZone || /^[+-]/.test(timeZone)) throw new Error("Not an IANA zone");
    new Intl.DateTimeFormat("en", { timeZone }).format(0);
  } catch {
    throw new BackupFilenameConfigurationError("Invalid SCOPESIGMA_TIME_ZONE: use an IANA time zone such as UTC or Europe/Berlin.");
  }
  return { label, timeZone };
}

/** The full UUID remains in the dump basename and its unchanged archive metadata. */
export function buildBackupFilename(createdAt: string, backupId: string, options: BackupFilenameOptions): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(backupId)) throw new Error("Backup filename requires its full UUIDv7 identifier.");
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: options.timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(createdAt));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)!.value;
  return `${PRODUCT_FILE_PREFIX}-${options.label === undefined ? "" : `${options.label}-`}${part("year")}-${part("month")}-${part("day")}-${part("hour")}${part("minute")}-${backupId.replaceAll("-", "").slice(-8).toLowerCase()}.tar.gz`;
}
