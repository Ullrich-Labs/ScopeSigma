import { withSystemAdmin, authorizeSystemAdmin, requestAccess } from "@/application/project-access";
import { requestActor, assertActorPresent } from "@/application/request-actor";
import { withDiagnostics } from "@/application/diagnostics/http";
import { readJsonBody } from "@/application/json-body";
import { z } from "zod";
import { adminResponse, validateAdminRequest } from "@/application/admin-http";
import { requireAdminSession } from "@/application/admin-session";
import { purgeProject } from "@/application/admin-purge-service";
import { purgeRequestSchema } from "@/contracts/admin";
import { getDatabase, getDatabasePool } from "@/db/client";
export const runtime = "nodejs";
async function handlePOST(request: Request, context: { params: Promise<{ projectId: string }> }) {
  return adminResponse(async () => {
    validateAdminRequest(request, true);
    const session = requireAdminSession(request);
    try {
      assertActorPresent(request);
      const projectId = z.uuid().parse((await context.params).projectId);
      const input = purgeRequestSchema.parse(await readJsonBody(request));
      const pool = getDatabasePool();
      const access = await requestAccess(getDatabase, request);
      return await purgeProject(pool, projectId, input, async () => {
        session.assertValid();
        if (access.mode === "entra") await authorizeSystemAdmin(getDatabase(), access);
      }, () => requestActor(getDatabase(), request), undefined, undefined, access);
    } finally { session.complete(); }
  });
}

export const POST = withDiagnostics("/api/admin/projects/[projectId]/purge", withSystemAdmin(handlePOST));
