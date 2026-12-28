import { z } from "zod";
import { withDiagnostics } from "@/application/diagnostics/http";
import { jsonResponse } from "@/application/http-error-envelope";
import { withProjectAccess } from "@/application/project-access";
import { readWeeklyHours } from "@/application/weekly-hours-service";
import { workspaceId } from "@/application/workspace-http";
import { progressContractTypes } from "@/contracts/progress";
import type { ScopeSigmaDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const optionalDate = z.tuple([]).or(z.tuple([z.iso.date()])).transform(dates => dates[0]);
const querySchema = z.object({
  today: z.tuple([z.iso.date()]).transform(([date]) => date),
  fromWeek: optionalDate,
  toWeek: optionalDate,
  level: z.tuple([]).or(z.tuple([z.enum(["2", "3"])])).transform(levels => (levels[0] === "3" ? 3 : 2) as 2 | 3),
  contractType: z.tuple([]).or(z.tuple([z.enum(progressContractTypes)])).transform(types => types[0]),
});

/** Hours by week (D-219 / ADR-116): read-only; takes no project lock and writes nothing. */
async function handleGET(request: Request, context: { projectId: string; db: ScopeSigmaDatabase }) {
  return jsonResponse(async () => {
    const projectId = workspaceId.parse(context.projectId);
    const params = new URL(request.url).searchParams;
    const query = querySchema.parse({ today: params.getAll("today"), fromWeek: params.getAll("from"), toWeek: params.getAll("to"),
      level: params.getAll("level"), contractType: params.getAll("contract") });
    return readWeeklyHours(context.db, projectId, {
      today: query.today, level: query.level,
      ...(query.fromWeek ? { fromWeek: query.fromWeek } : {}), ...(query.toWeek ? { toWeek: query.toWeek } : {}),
      ...(query.contractType ? { contractType: query.contractType } : {}),
    });
  }, {
    invalid: "Could not read the Hours by week settings in this link. Reload the page and try again.",
    details: false,
    unavailable: { code: "WEEKLY_HOURS_UNAVAILABLE", message: "Check the database connection and try again." },
  });
}

export const GET = withDiagnostics("/api/projects/[projectId]/weekly-hours", withProjectAccess("read", handleGET));
