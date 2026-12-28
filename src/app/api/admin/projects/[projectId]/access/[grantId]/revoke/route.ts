import { revokeAccess } from "@/application/project-access-http";
import { withSystemAdmin } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";

export const POST = withDiagnostics("/api/admin/projects/[projectId]/access/[grantId]/revoke", withSystemAdmin(revokeAccess("admin"), undefined, "entra-only"));
