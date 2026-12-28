import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { BaselineQueries } from "@/application/baseline-queries";
import { baselineResponse } from "@/application/baseline-http";
import { workspaceId } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(_request: Request, context: { params: Promise<{ projectId: string; baselineId: string }> }) {
  return baselineResponse(async () => {
    const { projectId, baselineId } = await context.params;
    return new BaselineQueries(getDatabase()).snapshot(workspaceId.parse(projectId), workspaceId.parse(baselineId));
  });
}

export const GET = withDiagnostics("/api/projects/[projectId]/baselines/[baselineId]", withProjectAccess("read", handleGET));
