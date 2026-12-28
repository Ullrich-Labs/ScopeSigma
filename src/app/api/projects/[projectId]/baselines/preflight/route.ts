import { withProjectAccess } from "@/application/project-access";
import { requireSignedInActor } from "@/application/request-actor";
import { withDiagnostics } from "@/application/diagnostics/http";
import { BaselineService } from "@/application/baseline-service";
import { baselineResponse, validateBaselineWriteRequest } from "@/application/baseline-http";
import { workspaceId } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handlePOST(request: Request, context: { params: Promise<{ projectId: string }> }) {
  return baselineResponse(async () => {
    validateBaselineWriteRequest(request);
    await requireSignedInActor(request);
    return new BaselineService(getDatabase()).preflight(workspaceId.parse((await context.params).projectId));
  });
}

export const POST = withDiagnostics("/api/projects/[projectId]/baselines/preflight", withProjectAccess("write", handlePOST));
