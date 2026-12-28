import { listAdminProjects } from "@/application/project-access-http";
import { withSystemAdmin } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";

export const GET = withDiagnostics("/api/admin/access", withSystemAdmin(listAdminProjects, undefined, "entra-only"));
