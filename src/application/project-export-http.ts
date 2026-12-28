import { noteDiagnosticError } from "@/application/diagnostics/context";
import { diagnostics } from "@/application/diagnostics";
import { z } from "zod";
import { ApplicationError, NotFoundError } from "@/application/errors";
import { classifyHttpError, httpErrorResponse, type HttpErrorPolicy } from "@/application/http-error-envelope";
import type { ProjectExportService } from "@/application/project-export-service";
import { projectExportDisposition } from "@/shared/project-export-filename";

const exportErrors: HttpErrorPolicy = {
  timeout: "The export took longer than the server allows. Try again later or ask the operator to check the server.",
  unavailable: { code: "PROJECT_EXPORT_UNAVAILABLE", message: "The project could not be exported. Check the connection and try again." },
};

export async function projectExportResponse(projectId: string, prepare: ProjectExportService["export"]): Promise<Response> {
  try {
    if (!z.uuid().safeParse(projectId).success) throw new NotFoundError("Project was not found.");
    diagnostics.info({ action: "export.started", subject_project_id: projectId });
    const { document, warnings } = await prepare(projectId);
    diagnostics.info({ action: "export.finished", subject_project_id: projectId, outcome: "ok" });
    return new Response(JSON.stringify(document, null, 2) + "\n", { headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": projectExportDisposition(document.project.code, document.source!.changeSequence!),
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      ...(warnings.length ? { "X-ScopeSigma-Export-Warnings": JSON.stringify(warnings) } : {}),
    } });
  } catch (error) {
    noteDiagnosticError(error);
    const rejected = error instanceof ApplicationError && error.httpStatus < 500;
    diagnostics[rejected ? "warn" : "error"]({ action: "export.finished", subject_project_id: projectId, outcome: rejected ? "rejected" : "failed", error });
    return httpErrorResponse(classifyHttpError(error, exportErrors));
  }
}
