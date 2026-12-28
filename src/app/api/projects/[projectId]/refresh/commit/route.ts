import { withProjectAccess, type Access } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { handleProjectRefresh } from "@/application/project-refresh-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handlePOST(request: Request, context: { access: Access; params: Promise<{ projectId: string }> }) {
  const { projectId } = await context.params;
  return handleProjectRefresh(getDatabase, request, projectId, "commit", context.access);
}

export const POST = withDiagnostics("/api/projects/[projectId]/refresh/commit", withProjectAccess("write", handlePOST));
