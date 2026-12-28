import { requestAccess } from "./project-access";
import { requestActor } from "@/application/request-actor";
import { noteDiagnosticError } from "@/application/diagnostics/context";
import { PRODUCT_NAME } from "@/shared/product-name";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { guardWriteRequest } from "@/application/http-request-guard";
import { jsonResponse } from "@/application/http-error-envelope";
import { ApplicationError } from "@/application/errors";
import { editingErrors } from "@/application/editing-http";
import { ProjectService } from "@/application/project-service";
import { projectIdentitySchema } from "@/domain/project-creation-schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { projectMutationRequests, projects } from "@/db/schema";
import { normalizeControlledName } from "@/domain/project-vocabulary";

export const projectCreateSchema = projectIdentitySchema.extend({ requestId: z.uuid(), templateProjectId: z.uuid().optional() });
export function validateProjectCreateRequest(request: Request) {
  guardWriteRequest(request, "projectCreate");
}
function codeCollision(error: unknown): boolean {
  const visited = new Set<unknown>();
  while (error && typeof error === "object" && !visited.has(error)) {
    visited.add(error);
    if ("constraint" in error && error.constraint === "projects_code_unique") return true;
    error = "cause" in error ? error.cause : undefined;
  }
  return false;
}
function duplicateCode(code: string) {
  return new ApplicationError({ code: "PROJECT_CODE_EXISTS", httpStatus: 409, message: `A project with code “${code}” already exists. Choose a different code.` });
}
export async function createProjectFromRequest(database: ScopeSigmaDatabase, request: Request, input: z.output<typeof projectCreateSchema>) {
  // Preserve the read-only fast rejection before persisting an actor. The service
  // repeats this check under the shared advisory lock. Template creation checks source access under that lock first.
  const existing = input.templateProjectId ? [] : await database.select({ code: projects.code }).from(projects);
  if (existing.some(row => normalizeControlledName(row.code) === normalizeControlledName(input.code))) {
    const [receipt] = await database.select({ requestId: projectMutationRequests.requestId }).from(projectMutationRequests)
      .where(eq(projectMutationRequests.requestId, input.requestId)).limit(1);
    if (!receipt) throw duplicateCode(input.code);
  }
  const actor = await requestActor(database, request);
  const access = await requestAccess(database, request);
  try { return await new ProjectService(database, { access }).createProject({ ...input, actor }); }
  catch (error) {
    noteDiagnosticError(error);
    if (error instanceof ApplicationError && error.code === "IDEMPOTENCY_KEY_REUSED") throw new ApplicationError({
      code: error.code, httpStatus: 409, message: `This form already created a project. Reload ${PRODUCT_NAME}.`, details: error.details,
    });
    if (codeCollision(error)) throw duplicateCode(input.code);
    throw error;
  }
}
// Project creation keeps its messages independent of the editing surface. A PostgreSQL
// data/constraint/size rejection is not retryable: it is answered as a 422, never the 503.
export function projectCreateResponse(action: () => Promise<unknown>) {
  return jsonResponse(action, {
    ...editingErrors, syntax: "The project creation request is not valid JSON.",
    validation: "The project could not be created with these values. Check the code and name, then retry.",
    unavailable: { code: "PROJECT_CREATE_UNAVAILABLE", message: "The project could not be created. Check the database connection and retry with the same form." },
  });
}
