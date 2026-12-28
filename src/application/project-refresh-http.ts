import type { Access } from "./project-access";
import { requestActor, requireSignedInActor } from "@/application/request-actor";
import { z } from "zod";
import { jsonResponse } from "./http-error-envelope";
import { guardWriteRequest } from "./http-request-guard";
import { readTransferBody, transferErrors } from "./project-import-http";
import { ProjectRefreshService, refreshCommitSchema, refreshPreviewSchema } from "./project-refresh-service";
import type { ScopeSigmaDatabase } from "@/db/client";

export function projectRefreshResponse(action: () => Promise<unknown>) {
  return jsonResponse(action, transferErrors("refresh"));
}
export function handleProjectRefresh(database: () => ScopeSigmaDatabase, request: Request, projectId: string, command: "preview" | "commit", access?: Access) {
  return projectRefreshResponse(async () => {
    guardWriteRequest(request, "refresh");
    z.uuid().parse(projectId);
    const body = await readTransferBody(request, "refresh");
    if (command === "preview") {
      await requireSignedInActor(request, database);
      return new ProjectRefreshService(database()).preview(projectId, refreshPreviewSchema.parse(body));
    }
    const input = refreshCommitSchema.parse(body), db = database();
    return new ProjectRefreshService(db, { access }).commit({ ...input, projectId, actor: await requestActor(db, request) });
  });
}
