import { ValidationError } from "./errors";
import { legacyInputGuard } from "@/domain/calculators/legacy-input-guard";

export function assertNewLegacyInput(family: string, inputs: Record<string, unknown>, reference: Record<string, unknown> = {}) {
  const issue = family === "legacy_psp" ? legacyInputGuard(inputs) : null;
  if (issue) throw new ValidationError(issue.message, {
    ...reference, calculationCode: issue.code, issues: [{ path: issue.path, code: issue.code, message: issue.message }],
  });
}
