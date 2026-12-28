import { withDiagnostics } from "@/application/diagnostics/http";
import { getDatabase } from "@/db/client";
import { ConfiguredCalculatorService } from "@/application/configured-calculator-service";
import { workspaceId, workspaceResponse } from "@/application/workspace-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(_request: Request, context: { params: Promise<{ calculatorId: string }> }) {
  return workspaceResponse(async () => new ConfiguredCalculatorService(getDatabase()).read(workspaceId.parse((await context.params).calculatorId)));
}

export const GET = withDiagnostics("/api/calculators/[calculatorId]", handleGET);
