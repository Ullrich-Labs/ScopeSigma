import { diagnosticContext, noteDiagnosticError } from "./context";
import { diagnosticActor } from "@/application/request-actor";
import { diagnostics } from "./index";
import type { DiagnosticInput } from "./logger";
/**
 * `private`: a route whose use must leave no trace (the Jira export, #744). A success records nothing, even in
 * verbose mode, and a failure is recorded without the project.
 */
export function withDiagnostics<A extends unknown[]>(route: string, handler: (...args: A) => Promise<Response>, options: { private?: boolean } = {}) {
  return async (...args: A): Promise<Response> => diagnosticContext.run({}, async () => {
    const request = args[0] instanceof Request ? args[0] : null;
    const started = performance.now(); let status = 500; let failure: unknown;
    try { const response = await handler(...args); status = response.status; return response; }
    catch (error) { failure = error; throw error; }
    finally {
      try {
        const context = args[1] as { params?: Promise<{ projectId?: string }> } | undefined;
        const params = await context?.params;
        const input: DiagnosticInput = { action: "http.request", http_route: route,
          http_method: request?.method, http_status: status, duration_ms: Math.round(performance.now() - started),
          subject_project_id: options.private ? undefined : params?.projectId, ...(request ? diagnosticActor(request) : {}),
          request_id: request?.headers.get("X-Request-Id") ?? undefined,
          outcome: status >= 500 ? "failed" : status === 409 ? "conflict" : status >= 400 ? "rejected" : "ok", error: status >= 500 ? diagnosticContext.getStore()?.error ?? failure : undefined };
        if (route === "/api/admin/projects/[projectId]/purge") diagnostics.info({ action: "purge.attempted", outcome: input.outcome });
        if (options.private && status < 400) { /* A private route's success leaves no record. */ }
        else if (route === "/api/diagnostics/client-events" && status === 429) { /* summarized by ingestion */ }
        else if (status >= 500) diagnostics.error(input); else if (status >= 400) diagnostics.warn(input); else if (["/api/health", "/api/diagnostics/status", "/api/diagnostics/client-events"].includes(route)) diagnostics.debug(input); else diagnostics.info(input);
      } catch { /* Instrumentation cannot affect the response. */ }
    }
  });
}

/** A response has already recorded status 200; record a later body failure separately. */
export function diagnosticDownloadStream<T>(request: Request, route: string, source: {
  pull: (controller: ReadableStreamDefaultController<T>) => Promise<void>;
  cancel: (reason: unknown) => Promise<void>;
}): ReadableStream<T> {
  let cancelled = false, failed = false;
  return new ReadableStream<T>({
    async pull(controller) {
      try { await source.pull(controller); }
      catch (error) {
        if (!cancelled && !request.signal.aborted && !failed) {
          failed = true;
          try {
            diagnosticContext.run({}, () => {
              noteDiagnosticError(error);
              diagnostics.error({ action: "http.request", http_route: route, http_method: request.method,
                http_status: 200, outcome: "failed", error: diagnosticContext.getStore()?.error,
                request_id: request.headers.get("X-Request-Id") ?? undefined });
            });
          } catch { /* Instrumentation cannot prevent the stream from erroring. */ }
        }
        controller.error(error);
      }
    },
    async cancel(reason) { cancelled = true; await source.cancel(reason); },
  });
}
