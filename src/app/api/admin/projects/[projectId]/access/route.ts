import { listAccess, shareAccess } from "@/application/project-access-http";
import { withSystemAdmin } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";

export const GET = withDiagnostics("/api/admin/projects/[projectId]/access", withSystemAdmin(listAccess("admin"), undefined, "entra-only"));
export const POST = withDiagnostics("/api/admin/projects/[projectId]/access", withSystemAdmin(shareAccess("admin"), undefined, "entra-only"));
