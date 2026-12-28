import { z } from "zod";
import { ApplicationError } from "@/application/errors";
import { guardRequestHost, guardWriteRequest } from "./http-request-guard";
import { jsonResponse } from "./http-error-envelope";
import { parseJsonBytes, readRequestBytes } from "./json-body";

export function validateAdminRequest(request: Request, write = false) {
  if (write) guardWriteRequest(request, "admin");
  else guardRequestHost(request, "admin");
}

const adminText = "The admin request could not be completed. Check the request and refresh.";
export function adminResponse(action: () => Promise<unknown>): Promise<Response> {
  return jsonResponse(action, {
    invalid: adminText, unavailable: { code: "ADMIN_UNAVAILABLE", message: adminText },
    headers: failure => failure.httpStatus === 429 ? { "Retry-After": String(failure.details?.retryAfter ?? 900) } : undefined,
  });
}

/** Count bytes while streaming; Content-Length is neither required nor trusted. */
export async function readAdminLogin(request: Request): Promise<string> {
  const bytes = await readRequestBytes(request, { limit: 4096,
    tooLarge: () => new ApplicationError({ code: "ADMIN_BODY_TOO_LARGE", httpStatus: 413, message: "Admin login body exceeds 4 KiB." }) });
  // Never log parse errors: SyntaxError may contain the submitted password.
  const body = parseJsonBytes(bytes);
  return z.object({ password: z.string().transform(value => value.normalize("NFC")).refine(value => [...value].length >= 15 && [...value].length <= 256) }).strict().parse(body).password;
}
