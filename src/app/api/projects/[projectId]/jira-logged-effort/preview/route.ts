import { withDiagnostics } from "@/application/diagnostics/http";
import { handleJiraEffort } from "@/application/jira-logged-effort-http";
import { withProjectAccess, type Access } from "@/application/project-access";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(request: Request, context: { access: Access; params: Promise<{ projectId: string }> }) {
  return handleJiraEffort(getDatabase, request, (await context.params).projectId, context.access, "preview");
}

export const POST = withDiagnostics("/api/projects/[projectId]/jira-logged-effort/preview", withProjectAccess("write", handlePOST));
