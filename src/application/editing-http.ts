import { guardWriteRequest } from "./http-request-guard";
import { jsonResponse, type HttpErrorPolicy } from "./http-error-envelope";

export function validateEditingWriteRequest(request: Request): void {
  guardWriteRequest(request, "editing");
}

export const editingErrors = {
  invalid: "Check the highlighted values and retry.", invalidIssues: true,
  syntax: "The editing request is not valid JSON.",
  validation: "The proposed values conflict with the project rules. Reload the current item and check its references, dates, and quantities.",
  unavailable: { code: "EDITING_UNAVAILABLE", message: "Changes could not be saved. Check the database connection and retry with the same request." },
} as const satisfies HttpErrorPolicy;

export function editingResponse(action: () => Promise<unknown>): Promise<Response> {
  return jsonResponse(action, editingErrors);
}
