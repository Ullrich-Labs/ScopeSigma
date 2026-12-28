import type { TransferIssue, TransferPreview } from "@/domain/project-transfer/analyze";

type WarningPreview = Pick<TransferPreview, "sha256" | "warnings" | "calculationDifferences" | "hoursPerPhase">;
const warningContent = (warning: TransferIssue) => JSON.stringify([
  warning.rule, warning.message, warning.path, warning.paths, warning.messages, warning.truncatedMessageCount,
]);

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key)
    && sameJson((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

/** An acknowledgement applies only to the exact warning reviewed in the same file. */
export function carryImportAcknowledgements(previous: WarningPreview | null, next: WarningPreview, acknowledged: readonly string[]): string[] {
  if (!previous || previous.sha256 !== next.sha256) return [];
  const reviewed = new Map(previous.warnings.map(warning => [warning.id, warningContent(warning)]));
  const accepted = new Set(acknowledged);
  const sameCalculations = sameJson(previous.calculationDifferences, next.calculationDifferences) && sameJson(previous.hoursPerPhase, next.hoursPerPhase);
  return next.warnings.filter(warning => accepted.has(warning.id) && reviewed.get(warning.id) === warningContent(warning)
    && (warning.rule !== "W3" || sameCalculations)).map(warning => warning.id);
}
