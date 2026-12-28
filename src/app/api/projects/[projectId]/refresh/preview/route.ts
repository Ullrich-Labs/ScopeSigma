import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { handleProjectRefresh } from "@/application/project-refresh-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handlePOST(request: Request, context: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await context.params;
  return handleProjectRefresh(getDatabase, request, projectId, "preview");
}

export const POST = withDiagnostics("/api/projects/[projectId]/refresh/preview", withProjectAccess("write", handlePOST));
