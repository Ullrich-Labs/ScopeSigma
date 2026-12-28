import { withSystemAdmin } from "@/application/project-access";
import { withSignedInActor } from "@/application/request-actor";
import { withDiagnostics } from "@/application/diagnostics/http";
import { requestClientKey } from "@/config/client-address";
import { adminResponse, readAdminLogin, validateAdminRequest } from "@/application/admin-http";
import { getAdminAccess, requireAdminSession } from "@/application/admin-session";
export const runtime = "nodejs";
async function handlePOST(request: Request) {
  return adminResponse(async () => { validateAdminRequest(request, true); return getAdminAccess().login(await readAdminLogin(request), requestClientKey(request)); });
}
async function handleDELETE(request: Request) {
  return adminResponse(async () => { validateAdminRequest(request, true); requireAdminSession(request).revoke(); return { revoked: true }; });
}

export const POST = withDiagnostics("/api/admin/session", withSystemAdmin(withSignedInActor(handlePOST)));

export const DELETE = withDiagnostics("/api/admin/session", withSystemAdmin(withSignedInActor(handleDELETE)));
