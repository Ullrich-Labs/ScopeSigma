import { PRODUCT_NAME } from "@/shared/product-name";
import { isAllowedRequestHost, readAllowedHosts } from "@/config/request-host";
import { ApplicationError } from "./errors";
import { assertActorPresent } from "./request-actor";
import { isCrossOriginRequest } from "./request-origin";

type Surface = {
  /** Error-code prefix: `<prefix>_ORIGIN_REJECTED`, `<prefix>_JSON_REQUIRED`. */
  prefix: string;
  origin: string;
  json: string;
  /** Local mode: a valid browser actor; signed-in mode: a session cookie. */
  actor: boolean;
  /** Exact Host allowlist (ADR-035), checked before everything else. */
  host?: { code: string; message: string };
  /** One public code for both rejections instead of the prefixed pair. */
  code?: string;
  /** The Origin header must be present; with sign-in it must then equal the public origin. */
  requireOrigin?: boolean;
};

/**
 * Every browser write surface and its rejection text (#235). Codes and messages are part of the
 * HTTP contract; `write-route-contract.test.ts` pins them per route.
 */
export const WRITE_SURFACES = {
  baseline: { prefix: "BASELINE", actor: true, origin: `Open ${PRODUCT_NAME} directly to validate or create a baseline.`,
    json: `Baseline requests must use JSON. Reload ${PRODUCT_NAME} and retry.` },
  editing: { prefix: "EDITING", actor: true, origin: `Open ${PRODUCT_NAME} directly to preview or save changes.`,
    json: `Editing requests must use JSON. Reload ${PRODUCT_NAME} and retry.` },
  projectCreate: { prefix: "PROJECT_CREATE", actor: true, origin: `Open ${PRODUCT_NAME} directly to create a project.`,
    json: `Project creation requests must use JSON. Reload ${PRODUCT_NAME} and retry.` },
  import: { prefix: "IMPORT", actor: true, origin: `Open ${PRODUCT_NAME} directly to import a project.`, json: "Import requests must use JSON." },
  refresh: { prefix: "REFRESH", actor: true, origin: `Open ${PRODUCT_NAME} directly to refresh a project.`, json: "Refresh requests must use JSON." },
  admin: { prefix: "ADMIN", actor: false, origin: `Open ${PRODUCT_NAME} directly to use super admin.`, json: "Admin requests must use JSON.",
    host: { code: "HOST_REJECTED", message: `Open ${PRODUCT_NAME} using an approved address.` } },
  backup: { prefix: "BACKUP", actor: false, origin: `Open ${PRODUCT_NAME} directly to download a backup.`,
    json: `Backup requests must use JSON. Reload ${PRODUCT_NAME} and retry.`,
    host: { code: "BACKUP_HOST_REJECTED", message: `Open ${PRODUCT_NAME} using an approved address to download a backup.` } },
  // Read-only POST (#744): the body carries up to 1,000 ticked groups. No local actor: View mode may export.
  jiraExport: { prefix: "JIRA_EXPORT", actor: false, origin: `Open ${PRODUCT_NAME} directly to export to Jira.`,
    json: `Jira export requests must use JSON. Reload ${PRODUCT_NAME} and retry.` },
  // Read-only POST (D-215, #937): the body carries up to 1,000 ticked groups. No local actor: View mode may export.
  msProjectExport: { prefix: "MS_PROJECT_EXPORT", actor: false, origin: `Open ${PRODUCT_NAME} directly to export to MS Project.`,
    json: `MS Project export requests must use JSON. Reload ${PRODUCT_NAME} and retry.` },
  jiraEffort: { prefix: "JIRA_EFFORT", actor: true, origin: `Open ${PRODUCT_NAME} directly to read Jira logged effort.`,
    json: "Jira logged-effort requests must use JSON." },
  // Signed-in mode only (sign-out answers 404 otherwise); a request without Origin is refused.
  signOut: { prefix: "SIGN_OUT", actor: false, requireOrigin: true, origin: "Open this application directly to sign out.", json: "Sign-out requires JSON." },
  // Diagnostic ingestion has always answered both rejections with INVALID_REQUEST.
  diagnostics: { prefix: "DIAGNOSTICS", code: "INVALID_REQUEST", actor: false, origin: `Open ${PRODUCT_NAME} directly to send diagnostics.`,
    json: "Diagnostic requests must use JSON." },
} as const satisfies Record<string, Surface>;
export type WriteSurface = keyof typeof WRITE_SURFACES;

export function isJsonRequest(request: Request): boolean {
  return request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

/** Exact Host allowlist; an unreadable allowlist, a missing Host or a non-HTTP URL fails closed. */
export function guardRequestHost(request: Request, surface: WriteSurface): void {
  const host = (WRITE_SURFACES[surface] as Surface).host;
  if (!host) return;
  const header = request.headers.get("host");
  let allowed: readonly string[] = [];
  try { allowed = readAllowedHosts(process.env.SCOPESIGMA_ALLOWED_HOSTS); } catch { /* fail closed below */ }
  if (!["http:", "https:"].includes(new URL(request.url).protocol) || header === null || !isAllowedRequestHost(header, allowed)) {
    throw new ApplicationError({ code: host.code, httpStatus: 403, message: host.message });
  }
}

/**
 * The one request guard for browser writes (#235), in contract order: Host allowlist (where the
 * surface has one), same-origin, JSON content type (except binary uploads), then actor presence. Body size and parsing
 * follow through `readRequestBytes`/`readJsonBody` in `json-body.ts`.
 */
export function guardWriteRequest(request: Request, surface: WriteSurface, body: "json" | "bytes" = "json"): void {
  const rules: Surface = WRITE_SURFACES[surface];
  guardRequestHost(request, surface);
  if ((rules.requireOrigin && request.headers.get("origin") === null) || isCrossOriginRequest(request)) throw new ApplicationError({ code: rules.code ?? `${rules.prefix}_ORIGIN_REJECTED`, httpStatus: 403, message: rules.origin });
  if (body === "json" && !isJsonRequest(request)) throw new ApplicationError({ code: rules.code ?? `${rules.prefix}_JSON_REQUIRED`, httpStatus: 415, message: rules.json });
  if (rules.actor) assertActorPresent(request);
}
