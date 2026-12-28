import { readJsonBody } from "@/application/json-body";
import { z } from "zod";
import { baselineResponse, validateBaselineWriteRequest } from "@/application/baseline-http";

const body = z.object({}).strict();
export function tourPracticeResponse(request: Request, create: () => Promise<{ projectId: string; code: string }>) {
  return baselineResponse(async () => {
    validateBaselineWriteRequest(request);
    body.parse(await readJsonBody(request));
    return create();
  });
}
