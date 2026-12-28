import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { getDatabase } from "@/db/client";
import { ProjectPlanQueries } from "@/application/project-plan-queries";
import { readSequence, workspaceId, workspaceResponse } from "@/application/workspace-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(request: Request, context: { params: Promise<{ projectId: string }> }) {
  return workspaceResponse(async () => {
    const { projectId } = await context.params;
    const id = workspaceId.parse(projectId);
    const sequence = readSequence(request.url);
    return new ProjectPlanQueries(getDatabase()).snapshot(id, sequence);
  });
}

export const GET = withDiagnostics("/api/projects/[projectId]/plan", withProjectAccess("read", handleGET));
