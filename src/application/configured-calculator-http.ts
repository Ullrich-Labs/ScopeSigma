import { ApplicationError } from "./errors";
import { configuredCommandSchema } from "@/contracts/configured-calculators";
import { parseJsonBytes, readRequestBytes } from "./json-body";

/** Bound streamed bodies before parsing, including requests without Content-Length. */
export async function readConfiguredCommand(request: Request) {
  if (!request.body) throw new ApplicationError({ code: "INVALID_REQUEST", httpStatus: 400, message: "Provide a calculator command." });
  const bytes = await readRequestBytes(request, { limit: 262144,
    tooLarge: () => new ApplicationError({ code: "CALCULATOR_TOO_LARGE", httpStatus: 413, message: "Calculator request exceeds 256 KiB. Reduce its examples or text." }) });
  return configuredCommandSchema.parse(parseJsonBytes(bytes));
}
