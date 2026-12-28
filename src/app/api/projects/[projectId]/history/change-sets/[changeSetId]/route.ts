import { withDiagnostics } from "@/application/diagnostics/http";
import { withProjectAccess, type Access } from "@/application/project-access";
import { readEventsCursor } from "@/application/project-history-http";
import { changeSetEvents } from "@/application/project-history-queries";
import { workspaceId, workspaceResponse } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(request: Request, context: { access: Access; params: Promise<{ projectId: string; changeSetId: string }> }) {
  return workspaceResponse(async () => {
    const params = await context.params;
    return changeSetEvents(getDatabase(), context.access, workspaceId.parse(params.projectId), workspaceId.parse(params.changeSetId), readEventsCursor(request.url));
  });
}

export const GET = withDiagnostics("/api/projects/[projectId]/history/change-sets/[changeSetId]", withProjectAccess("read", handleGET));
