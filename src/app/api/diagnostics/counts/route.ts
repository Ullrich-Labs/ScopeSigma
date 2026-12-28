import { noteDiagnosticError } from "@/application/diagnostics/context";
import { readCounts } from "@/application/diagnostics/read";
import { withDiagnostics } from "@/application/diagnostics/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = withDiagnostics("/api/diagnostics/counts", async (...args: [
    Request
]) => {
    void args;
    try {
        return Response.json(await readCounts(), { headers: { "Cache-Control": "no-store" } });
    }
    catch (error) {
        noteDiagnosticError(error);
        return Response.json({ error: { code: "DIAGNOSTICS_UNAVAILABLE" } }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
});
