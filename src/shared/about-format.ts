import type { AboutDetails, AboutMigration } from "@/contracts/about";
import { PRODUCT_NAME } from "@/shared/product-name";

/** The release label shown in About, the status bar and bug reports (D-091, D-151, D-155). */
export const RELEASE_LABEL = "v0.8.4";

export function recordedValue(value: string | undefined, fallback = "UNRECORDED"): string {
  return value?.trim() || fallback;
}

export function shortRevision(revision: string): string {
  // Do not shorten missing/unknown labels into something resembling an identifier.
  return /^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(revision) ? revision.slice(0, 7) : revision;
}

/** Deploy timestamps must include a time and explicit zone, as git %cI does. */
export function formatCommitTimestamp(value: string | undefined): string {
  const timestamp = recordedValue(value);
  if (timestamp === "UNRECORDED") return timestamp;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(timestamp);
  if (!parts || !Number.isFinite(Date.parse(timestamp))) return "INVALID";
  const year = Number(parts[1]), month = Number(parts[2]), day = Number(parts[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]!) return "INVALID";
  return timestamp;
}

export function formatMigrationTimestamp(milliseconds: string | null | undefined): string {
  if (milliseconds == null) return "UNKNOWN";
  const parsed = Number(milliseconds);
  if (!milliseconds.trim() || !Number.isSafeInteger(parsed)) return "UNKNOWN";
  const date = new Date(parsed);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "UNKNOWN";
}

export function migrationSummary(migration: AboutMigration): string {
  if (migration.status === "unavailable") return "UNAVAILABLE";
  if (migration.appliedCount === 0) return "0 applied; no latest migration";
  return `${migration.appliedCount ?? "UNKNOWN"} applied; latest record #${migration.latestId ?? "UNKNOWN"}; created_at ${migration.latestCreatedAt}`;
}

export function aboutFields(details: AboutDetails): { label: string; value: string }[] {
  return [
    { label: "Release", value: details.releaseLabel },
    { label: "Source revision (full)", value: details.sourceRevision },
    { label: "Source revision (short)", value: details.sourceRevisionShort },
    { label: "Source committed at", value: details.sourceCommittedAt },
    { label: "Source dirty", value: details.sourceDirty },
    { label: "Server process started at", value: details.serverStartedAt },
    { label: "Latest applied database migration", value: migrationSummary(details.migration) },
    { label: "Node.js version", value: details.nodeVersion },
    { label: "Next.js version", value: details.nextVersion },
  ];
}

export function aboutPlainText(details: AboutDetails): string {
  return [`About ${PRODUCT_NAME}`, ...aboutFields(details).map(field => `${field.label}: ${field.value}`)].join("\n");
}
