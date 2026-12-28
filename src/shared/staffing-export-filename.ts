const STAFFING_EXPORT_SUFFIX = ".xlsx";
const STAFFING_FILENAME_PATTERN = /^[\p{L}\p{N}._-]+-staffing-\d{4}-\d{2}-\d{2}\.xlsx$/u;

function parseExportDate(exportedAt: string): Date {
  const date = new Date(exportedAt);
  if (Number.isNaN(date.getTime())) throw new RangeError("Invalid export timestamp.");
  return date;
}

/** ISO UTC timestamp formatted for the Excel header block (`YYYY-MM-DD HH:MM:SS UTC`). */
export function formatStaffingExportUtc(exportedAt: string): string {
  const iso = parseExportDate(exportedAt).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

/** UTC calendar date (`YYYY-MM-DD`) used in the Staffing export filename. */
export function staffingExportDate(exportedAt: string): string {
  return parseExportDate(exportedAt).toISOString().slice(0, 10);
}

function safeCodePart(code: string): string {
  return [...code.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[.-]+|[.-]+$/g, "")].slice(0, 48).join("") || "project";
}

function asciiCodePart(code: string): string {
  return safeCodePart(code).normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "") || "project";
}

/** Filename required by #930: `<project-code>-staffing-<yyyy-mm-dd>.xlsx`. */
export function staffingExportFilename(projectCode: string, exportedAt: string): string {
  return `${safeCodePart(projectCode)}-staffing-${staffingExportDate(exportedAt)}${STAFFING_EXPORT_SUFFIX}`;
}

/** Safe RFC 6266 Content-Disposition with an ASCII fallback and UTF-8 `filename*`. */
export function staffingExportDisposition(projectCode: string, exportedAt: string): string {
  const date = staffingExportDate(exportedAt);
  const unicode = staffingExportFilename(projectCode, exportedAt);
  const ascii = `${asciiCodePart(projectCode)}-staffing-${date}${STAFFING_EXPORT_SUFFIX}`;
  const encoded = encodeURIComponent(unicode).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Extracts and validates the Staffing Excel download filename on the client. */
export function staffingExportDownloadFilename(disposition: string | null): string {
  const extended = /(?:^|;)\s*filename\*=UTF-8''([^;]+)/i.exec(disposition ?? "")?.[1];
  const fallback = /(?:^|;)\s*filename="([^"]+)"/i.exec(disposition ?? "")?.[1];
  let filename: string | undefined;
  try { filename = extended ? decodeURIComponent(extended) : fallback; } catch { filename = fallback; }
  if (!filename || !STAFFING_FILENAME_PATTERN.test(filename) || filename.startsWith(".")) {
    throw new Error("The staffing export did not include a valid filename. Please try again.");
  }
  return filename;
}
