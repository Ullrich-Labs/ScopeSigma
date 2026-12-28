import { escapeRegExpSource, PROJECT_EXPORT_FILE_SUFFIX } from "@/shared/product-name";

/** Safe basename with a conservative ASCII fallback and RFC 5987 Unicode variant. */
export function projectExportDisposition(code: string, sequence: number): string {
  const safe = code.replace(/[^\p{L}\p{N}._-]/gu, "-").replace(/^[.-]+/, "") || "project";
  const ascii = safe.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[.-]+/, "") || "project";
  const suffix = `-seq${sequence}${PROJECT_EXPORT_FILE_SUFFIX}`;
  const extended = /[^\x20-\x7e]/.test(code)
    ? `; filename*=UTF-8''${encodeURIComponent(safe + suffix).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)}` : "";
  return `attachment; filename="${ascii}${suffix}"${extended}`;
}

export function projectExportDownloadFilename(disposition: string | null): string {
  const extended = /(?:^|;)\s*filename\*=UTF-8''([^;]+)/i.exec(disposition ?? "")?.[1];
  const fallback = /(?:^|;)\s*filename="([^"]+)"/i.exec(disposition ?? "")?.[1];
  let filename: string | undefined;
  try { filename = extended ? decodeURIComponent(extended) : fallback; } catch { filename = fallback; }
  if (!filename || !new RegExp(`^[\\p{L}\\p{N}._-]+-seq\\d+${escapeRegExpSource(PROJECT_EXPORT_FILE_SUFFIX)}$`, "u").test(filename) || filename.startsWith(".")) {
    throw new Error("The project export did not return a valid filename. Try again.");
  }
  return filename;
}
