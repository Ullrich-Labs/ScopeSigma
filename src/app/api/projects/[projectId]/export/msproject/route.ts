import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { httpFailure } from "@/application/http-error-envelope";
import { guardWriteRequest } from "@/application/http-request-guard";
import { readJsonBody } from "@/application/json-body";
import { MsProjectExportService, msProjectExportRequest } from "@/application/msproject-export-service";
import { renderMsProjectXlsx } from "@/application/msproject-xlsx";
import { requireSignedInActor } from "@/application/request-actor";
import { workspaceId } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Read-only MS Project export (D-215 / ADR-113, #937); everyone who may read the project may export. POST only so that up
 * to 1,000 ticked groups fit in the body; it writes nothing. `format: "summary"` answers the dialog's group tree and
 * totals as JSON; `format: "xlsx"` answers the workbook.
 */
async function handlePOST(request: Request, context: { params: Promise<{ projectId: string }> }) {
  try {
    // Same-origin JSON like every POST; signed in, the session is the actor. A local browser needs no profile.
    guardWriteRequest(request, "msProjectExport");
    await requireSignedInActor(request);
    const projectId = workspaceId.parse((await context.params).projectId);
    const body = msProjectExportRequest.parse(await readJsonBody(request));
    const { summary, rows } = await new MsProjectExportService(getDatabase()).export(projectId, body.groups);
    if (body.format === "summary") return Response.json(summary, { headers: { "Cache-Control": "no-store" } });
    return new Response(new Uint8Array(renderMsProjectXlsx(rows)), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${summary.file}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return httpFailure(error, {
      invalid: "Tick valid groups of this project, then try again.",
      unavailable: { code: "MS_PROJECT_EXPORT_UNAVAILABLE", message: "The MS Project export could not be prepared. Check the connection and try again." },
    });
  }
}

export const POST = withDiagnostics("/api/projects/[projectId]/export/msproject", withProjectAccess("read", handlePOST), { private: true });
