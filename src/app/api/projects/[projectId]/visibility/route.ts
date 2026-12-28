import { withProjectAccess, type Access } from "@/application/project-access";
import { requestActor } from "@/application/request-actor";
import { withDiagnostics } from "@/application/diagnostics/http";
import { readJsonBody } from "@/application/json-body";
import { z } from "zod";
import { editingResponse, validateEditingWriteRequest } from "@/application/editing-http";
import { readProjectVisibilityHistory, setProjectHidden, visibilityRequestSchema } from "@/application/project-visibility-service";
import { getDatabase } from "@/db/client";
export const runtime = "nodejs";
async function handlePOST(request: Request, context: { access: Access; params: Promise<{ projectId: string }> }) {
  return editingResponse(async () => {
    validateEditingWriteRequest(request);
    const projectId = z.uuid().parse((await context.params).projectId);
    const input = visibilityRequestSchema.parse(await readJsonBody(request));
    const database = getDatabase();
    return setProjectHidden(database, { ...input, projectId, actor: await requestActor(database, request) }, { access: context.access });
  });
}

async function handleGET(_request: Request, context: { params: Promise<{ projectId: string }> }) {
  return editingResponse(async () => {
    const projectId = z.uuid().parse((await context.params).projectId);
    return readProjectVisibilityHistory(getDatabase(), projectId);
  });
}

export const POST = withDiagnostics("/api/projects/[projectId]/visibility", withProjectAccess("share", handlePOST));

export const GET = withDiagnostics("/api/projects/[projectId]/visibility", withProjectAccess("read", handleGET));
