import { changeAccessRole } from "@/application/project-access-http";
import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";

export const POST = withDiagnostics("/api/projects/[projectId]/access/[grantId]/role", withProjectAccess("share", changeAccessRole("owner"), undefined, "entra-only"));
