import { requestAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { readJsonBody } from "@/application/json-body";
import { createProjectFromRequest, projectCreateResponse, projectCreateSchema, validateProjectCreateRequest } from "@/application/project-create-http";
import { getDatabase } from "@/db/client";
import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { workspaceResponse } from "@/application/workspace-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(request: Request) {
  return workspaceResponse(async () => {
    const db = getDatabase();
    return new ScopeWorkspaceQueries(db).projects(await requestAccess(db, request));
  });
}

async function handlePOST(request: Request) {
  return projectCreateResponse(async () => {
    validateProjectCreateRequest(request);
    const input = projectCreateSchema.parse(await readJsonBody(request));
    return createProjectFromRequest(getDatabase(), request, input);
  });
}

export const GET = withDiagnostics("/api/projects", handleGET);

export const POST = withDiagnostics("/api/projects", handlePOST);
