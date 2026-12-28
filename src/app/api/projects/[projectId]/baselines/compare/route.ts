import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { comparisonParameters } from "@/application/baseline-comparison-parameters";
import { BaselineQueries } from "@/application/baseline-queries";
import { baselineResponse } from "@/application/baseline-http";
import { workspaceId } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(request: Request, context: { params: Promise<{ projectId: string }> }) {
  return baselineResponse(async () => {
    const projectId = workspaceId.parse((await context.params).projectId);
    const params = new URL(request.url).searchParams;
    const values = comparisonParameters.parse({ a: params.get("a"), b: params.get("b"), metric: params.get("metric") ?? undefined });
    return new BaselineQueries(getDatabase()).compare(projectId, values.a, values.b, values.metric);
  });
}

export const GET = withDiagnostics("/api/projects/[projectId]/baselines/compare", withProjectAccess("read", handleGET));
