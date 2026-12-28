import { COPY_BODY_LIMIT } from "@/contracts/request-body-limits";
import type { ScopeSigmaDatabase } from "@/db/client";
import { editingResponse, validateEditingWriteRequest } from "./editing-http";
import { readJsonBody } from "./json-body";
import type { Access } from "./project-access";
import { copyCommitSchema, copyId, copyPreviewSchema, ProjectCopyService } from "./project-copy-service";
import { requestActor } from "./request-actor";

export function handleProjectCopy(database: () => ScopeSigmaDatabase, request: Request, projectId: string, phase: "preview" | "commit",
  access: Access) {
  return editingResponse(async () => {
    validateEditingWriteRequest(request);
    const targetProjectId = copyId.parse(projectId);
    const raw = await readJsonBody(request, COPY_BODY_LIMIT);
    const input = phase === "commit"
      ? { phase, command: copyCommitSchema.parse(raw) }
      : { phase, command: copyPreviewSchema.parse(raw) };
    const db = database(), actor = await requestActor(db, request);
    const service = new ProjectCopyService(db, access);
    if (input.phase === "commit") return service.commit(targetProjectId, input.command, actor);
    return db.transaction(tx => service.preview(tx, targetProjectId, input.command),
      { isolationLevel: "repeatable read", accessMode: "read only" });
  });
}
