import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { httpFailure } from "@/application/http-error-envelope";
import { readStaffingExport } from "@/application/staffing-service";
import { renderStaffingXlsx } from "@/application/staffing-xlsx";
import { workspaceId } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";
import { staffingExportDisposition } from "@/shared/staffing-export-filename";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(_request: Request, context: { params: Promise<{ projectId: string }> }) {
  try {
    const projectId = workspaceId.parse((await context.params).projectId);
    const { project, matrix } = await readStaffingExport(getDatabase(), projectId);
    const exportedAt = new Date().toISOString();
    const workbook = renderStaffingXlsx({ project, exportedAt, matrix });
    return new Response(new Uint8Array(workbook), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": staffingExportDisposition(project.code, exportedAt),
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return httpFailure(error, {
      invalid: "Choose a valid project to export staffing.",
      details: false,
      unavailable: { code: "WORKSPACE_UNAVAILABLE", message: "The staffing export is unavailable. Check the database connection and retry." },
    });
  }
}

export const GET = withDiagnostics("/api/projects/[projectId]/staffing/xlsx", withProjectAccess("read", handleGET));
