import { z } from "zod";
import type { ScopeSigmaDatabase } from "@/db/client";
import { guardWriteRequest } from "./http-request-guard";
import { jsonResponse } from "./http-error-envelope";
import { readTransferBody, transferErrors } from "./project-import-http";
import { previewJiraEffort } from "./jira-logged-effort-preview";
import { ProjectService } from "./project-service";
import { type Access } from "./project-access";
import { requestActor, requireSignedInActor } from "./request-actor";
import { weeklyTimeZone } from "./weekly-hours-service";

const previewSchema = z.strictObject({ content: z.string(), timeZone: weeklyTimeZone.optional() });
const commitSchema = previewSchema.extend({
  observedSequence: z.number().int().nonnegative(),
  fileDigest: z.string().regex(/^[a-f0-9]{64}$/),
  changeSetId: z.uuid(),
  requestId: z.uuid(),
  selectedIds: z.array(z.uuid()),
  coveredWeek: z.iso.date().optional(),
});

export function handleJiraEffort(database: () => ScopeSigmaDatabase, request: Request, projectId: string, access: Access, action: "preview" | "commit") {
  return jsonResponse(async () => {
    guardWriteRequest(request, "jiraEffort");
    z.uuid().parse(projectId);
    const body = await readTransferBody(request, "jiraEffort");
    if (action === "preview") {
      const { content, timeZone } = previewSchema.parse(body);
      await requireSignedInActor(request, database);
      return previewJiraEffort(database(), access, projectId, content, timeZone ?? "UTC");
    }
    const input = commitSchema.parse(body);
    const db = database();
    return new ProjectService(db, { access }).commitJiraEffort({ ...input, projectId, actor: await requestActor(db, request) });
  }, { ...transferErrors("jiraEffort"), invalidIssues: false, invalid: "Provide a valid Jira logged-effort request." });
}
