import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { JiraExportService, jiraExportRequest, jiraExportResponse } from "@/application/jira-export-service";
import { guardWriteRequest } from "@/application/http-request-guard";
import { readJsonBody } from "@/application/json-body";
import { requireSignedInActor } from "@/application/request-actor";
import { workspaceId } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/**
 * Read-only Jira export package (D-198 / ADR-103, #744, modes #745); everyone who may read the project may export. POST only
 * so that up to 1,000 ticked groups fit in the body; it writes nothing. A successful export leaves no diagnosis
 * record (the dialog promises no record of the export); a failure is recorded without the project.
 */
async function handlePOST(request: Request, context: { params: Promise<{ projectId: string }> }) {
  return jiraExportResponse(async () => {
    // Same-origin JSON like every POST; signed in, the session is the actor. A local browser needs no profile.
    guardWriteRequest(request, "jiraExport");
    await requireSignedInActor(request);
    const projectId = workspaceId.parse((await context.params).projectId);
    // Validate the body before the export reads the project (signed in, the session and project access are checked first).
    const body = jiraExportRequest.parse(await readJsonBody(request));
    return new JiraExportService(getDatabase()).export(projectId, body);
  });
}

export const POST = withDiagnostics("/api/projects/[projectId]/export/jira", withProjectAccess("read", handlePOST), { private: true });
