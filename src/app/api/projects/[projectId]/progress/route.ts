import { z } from "zod";
import { withDiagnostics } from "@/application/diagnostics/http";
import { jsonResponse } from "@/application/http-error-envelope";
import { withProjectAccess } from "@/application/project-access";
import { readProjectProgress } from "@/application/progress-service";
import { workspaceId } from "@/application/workspace-http";
import { progressContractTypes } from "@/contracts/progress";
import type { ScopeSigmaDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const timeZone = z.string().min(1).max(100).refine(zone => {
  if (/^[+-]/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
});

const querySchema = z.object({
  today: z.tuple([z.iso.date()]).transform(([date]) => date),
  baselineId: z.tuple([]).or(z.tuple([workspaceId])).transform(ids => ids[0]?.toLowerCase()),
  timeZone: z.tuple([]).or(z.tuple([timeZone])).transform(zones => zones[0] ?? "UTC"),
  contractType: z.tuple([]).or(z.tuple([z.enum(progressContractTypes)])).transform(types => types[0]),
});

async function handleGET(request: Request, context: { projectId: string; db: ScopeSigmaDatabase }) {
  return jsonResponse(async () => {
    const projectId = workspaceId.parse(context.projectId);
    const params = new URL(request.url).searchParams;
    const query = querySchema.parse({ today: params.getAll("today"), baselineId: params.getAll("baselineId"),
      timeZone: params.getAll("timeZone"), contractType: params.getAll("contract") });
    return readProjectProgress(context.db, projectId, query);
  }, {
    invalid: "Could not read the Progress settings in this link. Reload the page and try again.",
    details: false,
    unavailable: { code: "PROGRESS_UNAVAILABLE", message: "Check the database connection and try again." },
  });
}

export const GET = withDiagnostics("/api/projects/[projectId]/progress", withProjectAccess("read", handleGET));
