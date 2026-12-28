import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { getDatabase } from "@/db/client";
import { ProjectExportService } from "@/application/project-export-service";
import { projectExportResponse } from "@/application/project-export-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(_request: Request, context: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await context.params;
  return projectExportResponse(projectId, id => new ProjectExportService(getDatabase()).export(id));
}

export const GET = withDiagnostics("/api/projects/[projectId]/export", withProjectAccess("read", handleGET));
