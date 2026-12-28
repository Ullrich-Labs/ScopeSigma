import { guardWriteRequest } from "./http-request-guard";
import { classifyHttpError, httpErrorResponse, type HttpErrorPolicy } from "./http-error-envelope";
import { parseJsonBytes, readRequestBytes } from "./json-body";
import { noteDiagnosticError } from "@/application/diagnostics/context";
import { diagnosticDownloadStream } from "@/application/diagnostics/http";
import { diagnostics } from "@/application/diagnostics";
import { PRODUCT_NAME } from "@/shared/product-name";
import { createDownloadAdmission } from "./backup-download-cooldown";
import { open, unlink } from "node:fs/promises";
import { Readable } from "node:stream";
import { ApplicationError } from "@/application/errors";
import { createBackupDownload } from "@/application/backup-download-service";
import { isOperationalBackupFailure } from "./backup-failure";

const maximumBodyBytes = 1024;
const requestFailure = (code: string, httpStatus: number, message: string) => new ApplicationError({ code, httpStatus, message });

export async function validateBackupDownloadRequest(request: Request): Promise<void> {
  // Same exact Host allowlist as the application-wide proxy (ADR-035): an unapproved
  // or missing Host, including a DNS-rebinding name, never reaches capture.
  guardWriteRequest(request, "backup");
  const tooLarge = () => requestFailure("BACKUP_REQUEST_TOO_LARGE", 413, `The backup request is too large. Reload ${PRODUCT_NAME} and retry.`);
  try {
    const value: unknown = parseJsonBytes(await readRequestBytes(request, { limit: maximumBodyBytes, tooLarge }));
    if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 0) throw new Error("Expected empty object.");
  } catch (error) {
    noteDiagnosticError(error);
    if (error instanceof ApplicationError) throw error;
    throw requestFailure("INVALID_BACKUP_REQUEST", 400, `The backup request must be an empty JSON object. Reload ${PRODUCT_NAME} and retry.`);
  }
}

/**
 * Known operational preparation failures (marked at their source, see `isOperationalBackupFailure`)
 * keep the retryable BACKUP_UNAVAILABLE; anything else reaches the envelope's non-retryable 500 (#235).
 */
const backupUnavailable = { code: "BACKUP_UNAVAILABLE", message: "A fresh backup could not be prepared. No previous backup was downloaded. Check the application and backup storage, then try again." };
function preparationFailed(error: unknown): unknown {
  if (error instanceof ApplicationError || !isOperationalBackupFailure(error)) return error;
  noteDiagnosticError(error);
  return new ApplicationError({ ...backupUnavailable, httpStatus: 503, retryable: true });
}
const backupErrors: HttpErrorPolicy = { unavailable: backupUnavailable, details: false,
  headers: failure => failure.retryable ? { "Retry-After": String(failure.details?.retryAfter ?? 10) } : undefined };

const admission = createDownloadAdmission();

export async function backupDownloadResponse(request: Request, prepare = createBackupDownload): Promise<Response> {
  let started = false;
  try {
    await validateBackupDownloadRequest(request);
    started = true;
    diagnostics.info({ action: "backup.started" });
    // Injected preparation is used by boundary unit tests; real requests share one admission.
    const guard = prepare === createBackupDownload ? admission : createDownloadAdmission();
    guard.enter();
    let backup;
    try { backup = await prepare(); }
    catch (error) { guard.finish(false); throw preparationFailed(error); }
    const cleanup = async () => {
      await Promise.all([backup.archivePath, `${backup.archivePath}.partial`].map(name => unlink(name).catch(error => {
        if (error.code !== "ENOENT") diagnostics.warn({ action: "backup.archive_cleanup_failed", error });
      })));
    };
    let file;
    try { file = await open(backup.archivePath, "r"); }
    catch (error) { guard.finish(false); await cleanup(); throw preparationFailed(error); }
    const source = file.createReadStream();
    source.once("close", () => { void cleanup(); });
    const abort = () => source.destroy();
    request.signal.addEventListener("abort", abort, { once: true });
    source.once("close", () => request.signal.removeEventListener("abort", abort));
    if (request.signal.aborted) source.destroy();
    guard.finish(true);
    diagnostics.info({ action: "backup.finished", outcome: "ok" });
    const stream = Readable.toWeb(source) as ReadableStream<Uint8Array>;
    const reader = stream.getReader();
    const body = diagnosticDownloadStream<Uint8Array>(request, "/api/backups/download", {
      async pull(controller) { const next = await reader.read(); if (next.done) controller.close(); else controller.enqueue(next.value); },
      async cancel(reason) { await reader.cancel(reason); },
    });
    return new Response(body, { headers: { "Content-Type": "application/gzip", "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${backup.filename}"`, "Content-Length": String(backup.bytes),
      "X-Backup-Created-At": backup.createdAt, "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    noteDiagnosticError(error);
    if (started) diagnostics[error instanceof ApplicationError && error.httpStatus < 500 ? "warn" : "error"]({ action: "backup.finished", outcome: error instanceof ApplicationError && error.httpStatus < 500 ? "rejected" : "failed", error });
    return httpErrorResponse(classifyHttpError(error, backupErrors), backupErrors);
  }
}
