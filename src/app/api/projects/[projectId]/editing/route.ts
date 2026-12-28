import { withProjectAccess, type Access } from "@/application/project-access";
import { requestActor } from "@/application/request-actor";
import { withDiagnostics } from "@/application/diagnostics/http";
import { readJsonBody, EDITING_BODY_LIMIT } from "@/application/json-body";
import { EditingQueries } from "@/application/editing-queries";
import { EditingService } from "@/application/editing-service";
import { parseEditingCommand } from "@/application/editing-command-schemas";
import { editingResponse, validateEditingWriteRequest } from "@/application/editing-http";
import { workspaceId } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(_request: Request, context: { params: Promise<{ projectId: string }> }) {
  return editingResponse(async () => new EditingQueries(getDatabase()).snapshot(workspaceId.parse((await context.params).projectId)));
}

async function handlePOST(request: Request, context: { access: Access; params: Promise<{ projectId: string }> }) {
  return editingResponse(async () => {
    validateEditingWriteRequest(request);
    const projectId = workspaceId.parse((await context.params).projectId);
    const command = parseEditingCommand(await readJsonBody(request, EDITING_BODY_LIMIT));
    const database = getDatabase();
    return new EditingService(database, { access: context.access }).execute(projectId, command, await requestActor(database, request));
  });
}

export const GET = withDiagnostics("/api/projects/[projectId]/editing", withProjectAccess("read", handleGET));

export const POST = withDiagnostics("/api/projects/[projectId]/editing", withProjectAccess("write", handlePOST));
