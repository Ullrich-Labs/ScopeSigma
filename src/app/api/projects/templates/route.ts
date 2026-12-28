import { withDiagnostics } from "@/application/diagnostics/http";
import { requestAccess } from "@/application/project-access";
import { readTemplateLibrary } from "@/application/project-template-service";
import { workspaceResponse } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";

export const GET = withDiagnostics("/api/projects/templates", (request: Request) => workspaceResponse(async () => {
  const db = getDatabase();
  await requestAccess(db, request);
  return readTemplateLibrary(db);
}));
