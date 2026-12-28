import { withProjectAccess, type Access } from "@/application/project-access";
import { requestActor } from "@/application/request-actor";
import { withDiagnostics } from "@/application/diagnostics/http";
import { readJsonBody } from "@/application/json-body";
import { z } from "zod";
import { BaselineQueries } from "@/application/baseline-queries";
import { BaselineService } from "@/application/baseline-service";
import { baselineResponse, validateBaselineWriteRequest } from "@/application/baseline-http";
import { workspaceId } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const createBody = z.object({ name: z.string().trim().min(1).max(300),
  versionLabel: z.string().trim().min(1).max(100).nullable().optional(),
  observedSequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict();

async function handleGET(_request: Request, context: { params: Promise<{ projectId: string }> }) {
  return baselineResponse(async () => new BaselineQueries(getDatabase()).list(workspaceId.parse((await context.params).projectId)));
}

async function handlePOST(request: Request, context: { access: Access; params: Promise<{ projectId: string }> }) {
  return baselineResponse(async () => {
    validateBaselineWriteRequest(request);
    const projectId = workspaceId.parse((await context.params).projectId);
    const body = createBody.parse(await readJsonBody(request));
    const database = getDatabase();
    return new BaselineService(database).createBaseline({ ...body, projectId, actor: await requestActor(database, request) }, context.access);
  }, "The submitted values conflict with the project rules. Check the name and version label, then retry.");
}

export const GET = withDiagnostics("/api/projects/[projectId]/baselines", withProjectAccess("read", handleGET));

export const POST = withDiagnostics("/api/projects/[projectId]/baselines", withProjectAccess("write", handlePOST));
