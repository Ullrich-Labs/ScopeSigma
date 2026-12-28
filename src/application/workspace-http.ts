import { z } from "zod";
import { ApplicationError } from "@/application/errors";
import { jsonResponse } from "./http-error-envelope";

export const workspaceId = z.string().uuid();
const sequenceValue = z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER));
export function readSequence(url: string, required = false): number | undefined {
  const values = new URL(url).searchParams.getAll("sequence");
  if (values.length > 1 || (required && values.length === 0)) {
    throw new ApplicationError({ code: "INVALID_REQUEST", message: "Provide one committed sequence.", httpStatus: 400 });
  }
  return values.length ? sequenceValue.parse(values[0]) : undefined;
}

export function workspaceResponse(read: () => Promise<unknown>): Promise<Response> {
  return jsonResponse(read, {
    invalid: "Invalid project, scope item, or sequence.", syntax: null, details: false,
    unavailable: { code: "WORKSPACE_UNAVAILABLE", message: "The workspace is unavailable. Check the database connection and retry." },
  });
}
