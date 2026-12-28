import { guardWriteRequest } from "./http-request-guard";
import { jsonResponse } from "./http-error-envelope";

/** Prevent a foreign browser page from triggering local attributed baseline operations. */
export function validateBaselineWriteRequest(request: Request): void {
  guardWriteRequest(request, "baseline");
}

/** Neutral 22/23 text for every baseline-family route; baseline creation passes its own field-specific text. */
export function baselineResponse(action: () => Promise<unknown>,
  validationMessage = "The request conflicts with the project rules. Check the submitted values, then retry."): Promise<Response> {
  return jsonResponse(action, {
    invalid: "Provide valid baseline identifiers, name, metric, and preflight sequence.",
    validation: validationMessage,
    unavailable: { code: "BASELINES_UNAVAILABLE", message: "Baselines are unavailable. Check the database connection and retry." },
  });
}
