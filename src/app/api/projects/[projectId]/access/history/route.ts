import { listAccessHistory } from "@/application/project-access-http";
import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";

export const GET = withDiagnostics("/api/projects/[projectId]/access/history", withProjectAccess("share", listAccessHistory("owner"), undefined, "entra-only"));
