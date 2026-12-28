import { requestAccess, withSystemAdmin } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { adminResponse, validateAdminRequest } from "@/application/admin-http";
import { requireAdminSession } from "@/application/admin-session";
import { readAdminDirectory } from "@/application/admin-purge-service";
import { getDatabase, getDatabasePool } from "@/db/client";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(request: Request) {
  return adminResponse(async () => {
    validateAdminRequest(request); const session = requireAdminSession(request);
    try { return await readAdminDirectory(getDatabasePool(), await requestAccess(getDatabase, request)); }
    finally { session.complete(); }
  });
}

export const GET = withDiagnostics("/api/admin/projects", withSystemAdmin(handleGET));
