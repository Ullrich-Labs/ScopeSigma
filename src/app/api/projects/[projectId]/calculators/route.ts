import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { getDatabase } from "@/db/client";
import { CalculatorCatalogueQueries } from "@/application/calculator-catalogue-queries";
import { workspaceId, workspaceResponse } from "@/application/workspace-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(_request: Request, context: { params: Promise<{ projectId: string }> }) {
  return workspaceResponse(async () => {
    const { projectId } = await context.params;
    const id = workspaceId.parse(projectId);
    return new CalculatorCatalogueQueries(getDatabase()).snapshot(id);
  });
}

export const GET = withDiagnostics("/api/projects/[projectId]/calculators", withProjectAccess("read", handleGET));
