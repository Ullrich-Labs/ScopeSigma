import { diagnostics } from "@/application/diagnostics";
import { REMOVED_BUG_REPORT_VARIABLES } from "./bug-report-removed";
import { SOURCE_REPOSITORY_URL } from "@/shared/product-name";
export type BugReportConfiguration = { enabled: false } | { enabled: true; url: string };
/** Serialized (percent-encoded) length limit, so the base always fits the 2,000-character link with room for the body (ADR-091). */
export const MAX_BASE_URL_LENGTH = 500;
const defaultUrl = `${SOURCE_REPOSITORY_URL}/issues/new`;
let deprecatedWarned = false;
type WarningAction = "bug.report_configuration_invalid" | "bug.report_configuration_deprecated";
/** Environment values never enter diagnostics. The legacy check names variables only. */
export function readBugReportConfiguration(
  source: Record<string, string | undefined> = process.env,
  log: (line: string, action: WarningAction) => void = (_line, action) => diagnostics.warn({ action }),
): BugReportConfiguration {
  const removed = REMOVED_BUG_REPORT_VARIABLES;
  if (!deprecatedWarned && removed.some(name => source[name]?.trim())) {
    deprecatedWarned = true;
    log(`Removed bug-report variables are still set: ${removed.join(", ")}.`, "bug.report_configuration_deprecated");
  }
  const url = source.SCOPESIGMA_BUG_REPORT_URL?.trim() || defaultUrl;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password || parsed.hash || url.length > MAX_BASE_URL_LENGTH || parsed.href.length > MAX_BASE_URL_LENGTH) throw Error();
    return { enabled: true, url };
  } catch {
    log("Bug report configuration is invalid.", "bug.report_configuration_invalid");
    return { enabled: false };
  }
}
let cached: BugReportConfiguration | undefined;
export function bugReportConfiguration(): BugReportConfiguration {
  cached ??= readBugReportConfiguration();
  return cached;
}
