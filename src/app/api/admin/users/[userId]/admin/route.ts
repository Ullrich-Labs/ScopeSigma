import { changeAdminAccess } from "@/application/project-access-http";
import { withSystemAdmin } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";

export const POST = withDiagnostics("/api/admin/users/[userId]/admin", withSystemAdmin(changeAdminAccess, undefined, "entra-only"));
