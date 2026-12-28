import { withSystemAdmin } from "@/application/project-access";
import { noteDiagnosticError } from "@/application/diagnostics/context";
import { z } from "zod";
import { diagnosticDownloadStream, withDiagnostics } from "@/application/diagnostics/http";
import { diagnosticsQueryInput, EXPORT_LIMIT, exportEvents, exportQuerySchema, type DiagnosticRow } from "@/application/diagnostics/read";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** One JSON line per pull, so the response holds at most the service's current batch. */
function jsonLines(request: Request, rows: AsyncGenerator<DiagnosticRow>) {
  const encoder = new TextEncoder();
  return diagnosticDownloadStream<Uint8Array>(request, "/api/diagnostics/export", {
    async pull(controller) { const next = await rows.next(); if (next.done) controller.close(); else controller.enqueue(encoder.encode(JSON.stringify(next.value) + "\n")); },
    async cancel() { await rows.return(undefined); },
  });
}
export const GET = withDiagnostics("/api/diagnostics/export", withSystemAdmin(async (request: Request) => {
  try {
    const input = exportQuerySchema.parse(diagnosticsQueryInput(new URL(request.url).searchParams));
    const { count, cut, rows } = await exportEvents(input, { limit: EXPORT_LIMIT });
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    return new Response(jsonLines(request, rows), { headers: {
      "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="scopesigma-diagnostics-${stamp}.txt"`,
      "X-Diagnostics-Count": String(count), ...(cut ? { "X-Diagnostics-Cut": String(EXPORT_LIMIT) } : {}),
    } });
  }
  catch (error) { noteDiagnosticError(error); return Response.json({ error: { code: error instanceof z.ZodError ? "INVALID_REQUEST" : "DIAGNOSTICS_UNAVAILABLE" } }, { status: error instanceof z.ZodError ? 400 : 503, headers: { "Cache-Control": "no-store" } }); }
}));
