import { z } from "zod";
import { noteDiagnosticError } from "./diagnostics/context";
import { ApplicationError, isDatabaseUnavailable, postgresErrorCode } from "./errors";

type CodeAndText = { code: string; message: string };

/**
 * How one HTTP surface words the failures it does not raise itself (#235). Codes, statuses and
 * retryability are fixed by `classifyHttpError`; a surface chooses only the text and its
 * unavailable code.
 */
export type HttpErrorPolicy = {
  /** Retryable 503 when the database is unavailable (connection loss, lock, recovery). */
  unavailable: CodeAndText;
  /** 400 INVALID_REQUEST text for a schema (Zod) failure; omit when the surface has no schema input. */
  invalid?: string;
  /** Adds Zod issue paths to `details.issues` for the editor's field highlighting. */
  invalidIssues?: boolean;
  /** 400 INVALID_REQUEST text for malformed JSON; defaults to `invalid`; `null` treats it as unexpected. */
  syntax?: string | null;
  /** 422 VALIDATION_FAILED text for PostgreSQL classes 22/23; omit to treat them as unexpected. */
  validation?: string;
  /** 422 text for 54000 (value too long), used with `validation`. */
  tooLong?: string;
  /** 503 DATABASE_TIMEOUT text for a statement timeout (57014). */
  timeout?: string;
  /** Non-retryable 500 for anything else; defaults to INTERNAL_ERROR. */
  unexpected?: CodeAndText;
  /** Include `details` of an ApplicationError in the body (default true). */
  details?: boolean;
  /** Extra response headers for a failure (Retry-After). */
  headers?: (failure: ApplicationError) => Record<string, string> | undefined;
};

const timeoutText = "That took longer than the 15-second database limit. Try again later.";
const tooLongText = "A value is too long to store. Shorten it and retry.";
// The client's existing INTERNAL_ERROR wording (no new visible text); http-error-mapping.test.ts pins
// it to plain-language without making server routes import the client vocabulary.
export const UNEXPECTED_ERROR: CodeAndText = { code: "INTERNAL_ERROR", message: "The request could not be completed. Try again." };

/**
 * The one error mapper (#235). Order: statement timeout, explicit ApplicationError, schema and JSON
 * failures, PostgreSQL validation, database unavailability, then a non-retryable 500. An unknown
 * error is never reported as retryable: retrying a programming error repeats it.
 */
export function classifyHttpError(error: unknown, policy: HttpErrorPolicy): ApplicationError {
  const code = postgresErrorCode(error);
  if (code === "57014") return new ApplicationError({ code: "DATABASE_TIMEOUT", httpStatus: 503, retryable: false, message: policy.timeout ?? timeoutText });
  if (error instanceof ApplicationError) return error;
  if (error instanceof z.ZodError && policy.invalid !== undefined) return new ApplicationError({ code: "INVALID_REQUEST", httpStatus: 400, message: policy.invalid,
    details: policy.invalidIssues ? { issues: error.issues.map(issue => ({ path: issue.path.map(part => typeof part === "number" ? part : String(part)), message: issue.message })) } : undefined });
  const syntax = policy.syntax === undefined ? policy.invalid : policy.syntax ?? undefined;
  if (error instanceof SyntaxError && syntax !== undefined) return new ApplicationError({ code: "INVALID_REQUEST", httpStatus: 400, message: syntax });
  if (policy.validation !== undefined && code === "54000") return new ApplicationError({ code: "VALIDATION_FAILED", httpStatus: 422, message: policy.tooLong ?? tooLongText });
  if (policy.validation !== undefined && code && /^(22|23)/.test(code)) return new ApplicationError({ code: "VALIDATION_FAILED", httpStatus: 422, message: policy.validation });
  if (isDatabaseUnavailable(error)) return new ApplicationError({ ...policy.unavailable, httpStatus: 503, retryable: true });
  return new ApplicationError({ ...(policy.unexpected ?? UNEXPECTED_ERROR), httpStatus: 500, retryable: false });
}

/** The one error envelope: `{ error: { code, message, retryable, details? } }`, never cached. */
export function httpErrorResponse(failure: ApplicationError, policy: Pick<HttpErrorPolicy, "details" | "headers"> = {}): Response {
  const details = policy.details === false ? undefined : failure.details;
  return Response.json({ error: { code: failure.code, message: failure.message, retryable: failure.retryable, ...(details ? { details } : {}) } },
    { status: failure.httpStatus, headers: { "Cache-Control": "no-store", ...policy.headers?.(failure) } });
}

/** Note the error for the request's diagnosis event (logged at error level for 5xx), then map it. */
export function httpFailure(error: unknown, policy: HttpErrorPolicy): Response {
  noteDiagnosticError(error);
  return httpErrorResponse(classifyHttpError(error, policy), policy);
}

/** Run a JSON action: its result as an uncached 200, or any failure through the one envelope. */
export async function jsonResponse(action: () => Promise<unknown>, policy: HttpErrorPolicy): Promise<Response> {
  try { return Response.json(await action(), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return httpFailure(error, policy); }
}
