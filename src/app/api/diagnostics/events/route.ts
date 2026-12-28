import { withSystemAdmin } from "@/application/project-access";
import { noteDiagnosticError } from "@/application/diagnostics/context";
import { z } from "zod";
import { withDiagnostics } from "@/application/diagnostics/http";
import { diagnosticsQueryInput, eventQuerySchema, readEvents } from "@/application/diagnostics/read";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = withDiagnostics("/api/diagnostics/events", withSystemAdmin(async (request: Request) => {
  try { return Response.json(await readEvents(eventQuerySchema.parse(diagnosticsQueryInput(new URL(request.url).searchParams))), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { noteDiagnosticError(error); return Response.json({ error: { code: error instanceof z.ZodError ? "INVALID_REQUEST" : "DIAGNOSTICS_UNAVAILABLE" } }, { status: error instanceof z.ZodError ? 400 : 503 }); }
}));
