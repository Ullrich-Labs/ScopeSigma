import { listAccess, shareAccess } from "@/application/project-access-http";
import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";

export const GET = withDiagnostics("/api/projects/[projectId]/access", withProjectAccess("share", listAccess("owner"), undefined, "entra-only"));
export const POST = withDiagnostics("/api/projects/[projectId]/access", withProjectAccess("share", shareAccess("owner"), undefined, "entra-only"));
