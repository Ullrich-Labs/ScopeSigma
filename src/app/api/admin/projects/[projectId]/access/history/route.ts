import { listAccessHistory } from "@/application/project-access-http";
import { withSystemAdmin } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";

export const GET = withDiagnostics("/api/admin/projects/[projectId]/access/history", withSystemAdmin(listAccessHistory("admin"), undefined, "entra-only"));
