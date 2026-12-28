import { withDiagnostics } from "@/application/diagnostics/http";
import { adminResponse, validateAdminRequest } from "@/application/admin-http";
import { getAdminAccess } from "@/application/admin-session";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(request: Request) {
  return adminResponse(async () => { validateAdminRequest(request); return getAdminAccess().status; });
}

export const GET = withDiagnostics("/api/admin/status", handleGET);
