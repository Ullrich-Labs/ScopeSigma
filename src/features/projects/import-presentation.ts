import type { TransferIssue, TransferPreview } from "@/domain/project-transfer/analyze";
import { calculatorMessage, plainMessage } from "@/shared/plain-language";

/** The preview carries references but no item names: numbered labels stay unambiguous. */
export function recalculationLabels(preview: Pick<TransferPreview, "calculationDifferences">): Map<string, string> {
  return new Map(preview.calculationDifferences.map((row, index, rows) => [row.ref, `Recalculated estimate ${index + 1} of ${rows.length}`]));
}
export function importWarningLabel(warning: TransferIssue, warnings: TransferIssue[], labels: ReadonlyMap<string, string>): string {
  if (warning.rule !== "W3") {
    // Per-item warnings repeat one sentence; number them so each acknowledgement has a distinct name.
    const same = warnings.filter(row => row.rule === warning.rule && row.message === warning.message);
    const text = plainMessage(warning.message);
    return same.length > 1 ? `${text} (${same.indexOf(warning) + 1} of ${same.length})` : text;
  }
  const matched = warning.id.startsWith("W3:scope:") ? labels.get(warning.id.slice("W3:scope:".length)) : undefined;
  const recalculations = matched ? [] : warnings.filter(row => row.rule === "W3");
  const label = matched ?? `Recalculated estimate ${recalculations.indexOf(warning) + 1} of ${recalculations.length}`;
  return `${label}: ${plainMessage(warning.message)}`;
}
/** E10 carries the calculator's own input diagnostic; translate only its leading field name. */
export function importErrorLabel(issue: TransferIssue): string {
  const text = plainMessage(issue.message);
  return issue.rule === "E10" ? calculatorMessage(calculatorMessage(text, "INVALID_DECIMAL"), "DECIMAL_OUT_OF_RANGE") : text;
}
