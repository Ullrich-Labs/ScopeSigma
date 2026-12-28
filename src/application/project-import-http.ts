import { requestAccess } from "./project-access";
import { requestActor, requireSignedInActor } from "@/application/request-actor";
import { ApplicationError } from "@/application/errors";
import { editingErrors } from "@/application/editing-http";
import { jsonResponse, type HttpErrorPolicy } from "@/application/http-error-envelope";
import { guardWriteRequest } from "@/application/http-request-guard";
import { parseJsonBytes, readRequestBytes } from "@/application/json-body";
import { importCommitSchema, importPreviewSchema, ProjectImportService } from "@/application/project-import-service";
import { FILE_UPLOAD_BODY_LIMIT, FILE_UPLOADS, fileUploadBodyTooLarge } from "@/contracts/request-body-limits";
export { IMPORT_BODY_LIMIT } from "@/domain/project-transfer/transport";
import type { ScopeSigmaDatabase } from "@/db/client";

/** File uploads share the bounded JSON transport. */
const invalidUpload = {
  import: "Provide a valid UTF-8 JSON import request.",
  refresh: "Provide a valid UTF-8 JSON refresh request.",
  jiraEffort: "Provide a valid UTF-8 JSON request for the Jira file.",
} as const satisfies Record<keyof typeof FILE_UPLOADS, string>;

/** A transfer upload must declare Content-Length; it is bounded and parsed as strict UTF-8 JSON. */
export async function readTransferBody(request: Request, kind: keyof typeof FILE_UPLOADS): Promise<unknown> {
  const upload = FILE_UPLOADS[kind];
  const { prefix, noun } = upload;
  try {
    return parseJsonBytes(await readRequestBytes(request, { limit: FILE_UPLOAD_BODY_LIMIT,
      lengthRequired: () => new ApplicationError({ code: `${prefix}_LENGTH_REQUIRED`, httpStatus: 411,
        message: `${noun} requests require Content-Length. Send the file with a known request size.` }),
      tooLarge: () => new ApplicationError({ ...fileUploadBodyTooLarge(upload), httpStatus: 413 }) }));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) throw new ApplicationError({ code: "INVALID_REQUEST", httpStatus: 400, message: invalidUpload[kind] });
    throw error;
  }
}
export const readImportBody = (request: Request) => readTransferBody(request, "import");

/** Editing wording for schema and 22/23 failures; transfer wording for size and the final 503/500. */
export function transferErrors(kind: keyof typeof FILE_UPLOADS): HttpErrorPolicy {
  const { prefix, noun } = FILE_UPLOADS[kind];
  return {
    ...editingErrors, syntax: null, tooLong: "A value in the file is too long to store.",
    unavailable: { code: `${prefix}_UNAVAILABLE`, message: `${noun} could not finish. Retry with the same form.` },
    unexpected: { code: `${prefix}_FAILED`, message: `${noun} could not finish because of an unexpected error.` },
  };
}

export function projectImportResponse(action: () => Promise<unknown>) {
  return jsonResponse(action, transferErrors("import"));
}
export function handleProjectImport(database: () => ScopeSigmaDatabase, request: Request, command: "preview" | "commit") {
  return projectImportResponse(async () => {
    guardWriteRequest(request, "import");
    const body = await readTransferBody(request, "import");
    if (command === "preview") {
      await requireSignedInActor(request, database);
      const input = importPreviewSchema.parse(body);
      const db = database();
      return new ProjectImportService(db).preview(input, await requestAccess(db, request));
    }
    const input = importCommitSchema.parse(body);
    const db = database();
    return new ProjectImportService(db).commit({ ...input, actor: await requestActor(db, request) }, await requestAccess(db, request));
  });
}
