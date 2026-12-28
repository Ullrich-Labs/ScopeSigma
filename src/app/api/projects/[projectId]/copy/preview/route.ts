import { withProjectAccess, type Access } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { handleProjectCopy } from "@/application/project-copy-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(request: Request, context: { access: Access; params: Promise<{ projectId: string }> }) {
  const { projectId } = await context.params;
  return handleProjectCopy(getDatabase, request, projectId, "preview", context.access);
}

export const POST = withDiagnostics("/api/projects/[projectId]/copy/preview", withProjectAccess("write", handlePOST));
