import { z } from "zod";
import { withDiagnostics } from "@/application/diagnostics/http";
import { editingResponse, validateEditingWriteRequest } from "@/application/editing-http";
import { readJsonBody } from "@/application/json-body";
import { withProjectAccess } from "@/application/project-access";
import { setProjectTemplate, templateSettingRequest } from "@/application/project-template-service";
import { requestActor } from "@/application/request-actor";

export const runtime = "nodejs";

export const POST = withDiagnostics("/api/projects/[projectId]/template",
  withProjectAccess("share", (request, context) => editingResponse(async () => {
    validateEditingWriteRequest(request);
    const id = z.uuid().parse(context.projectId);
    const input = templateSettingRequest.parse(await readJsonBody(request));
    const { db, access } = context;
    return setProjectTemplate(db, access, { ...input, projectId: id, actor: await requestActor(db, request) });
  })));
