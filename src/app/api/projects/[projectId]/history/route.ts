import { withDiagnostics } from "@/application/diagnostics/http";
import { withProjectAccess, type Access } from "@/application/project-access";
import { readHistoryRequest } from "@/application/project-history-http";
import { projectHistory } from "@/application/project-history-queries";
import { workspaceId, workspaceResponse } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(request: Request, context: { access: Access; params: Promise<{ projectId: string }> }) {
  return workspaceResponse(async () => {
    const projectId = workspaceId.parse((await context.params).projectId);
    const { filters, cursor } = readHistoryRequest(request.url);
    return projectHistory(getDatabase(), context.access, projectId, filters, cursor);
  });
}

export const GET = withDiagnostics("/api/projects/[projectId]/history", withProjectAccess("read", handleGET));
