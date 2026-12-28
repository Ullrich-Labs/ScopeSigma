import { changeAccessRole } from "@/application/project-access-http";
import { withSystemAdmin } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";

export const POST = withDiagnostics("/api/admin/projects/[projectId]/access/[grantId]/role", withSystemAdmin(changeAccessRole("admin"), undefined, "entra-only"));
