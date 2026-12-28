import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { readStaffing } from "@/application/staffing-service";
import { workspaceId, workspaceResponse } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(_request: Request, context: { params: Promise<{ projectId: string }> }) {
  return workspaceResponse(async () => {
    const { projectId } = await context.params;
    return readStaffing(getDatabase(), workspaceId.parse(projectId));
  });
}

export const GET = withDiagnostics("/api/projects/[projectId]/staffing", withProjectAccess("read", handleGET));
