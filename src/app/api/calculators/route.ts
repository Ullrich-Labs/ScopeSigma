import { requestActor } from "@/application/request-actor";
import { withDiagnostics } from "@/application/diagnostics/http";
import { workspaceId, workspaceResponse } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";
import { ConfiguredCalculatorService } from "@/application/configured-calculator-service";
import { readConfiguredCommand } from "@/application/configured-calculator-http";
import { editingResponse, validateEditingWriteRequest } from "@/application/editing-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handlePOST(request: Request) {
  return editingResponse(async () => {
    validateEditingWriteRequest(request);
    const command = await readConfiguredCommand(request), database = getDatabase();
    return new ConfiguredCalculatorService(database).execute(command, await requestActor(database, request));
  });
}

// Like calculator details, outcome inspection is read-only and requires no profile.
async function handleGET(request: Request) {
  return workspaceResponse(async () => new ConfiguredCalculatorService(getDatabase()).readRequest(
    workspaceId.parse(new URL(request.url).searchParams.get("requestId"))));
}

export const POST = withDiagnostics("/api/calculators", handlePOST);

export const GET = withDiagnostics("/api/calculators", handleGET);
