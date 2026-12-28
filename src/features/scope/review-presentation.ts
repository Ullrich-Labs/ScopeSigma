import { legacyInputNotice } from "@/domain/calculators/legacy-input-guard";
import { displayReviewValue, type ReviewColumn } from "@/domain/workspace/calculation-review";
import type { DailyRow } from "@/domain/workspace/project-view";
import { plainFieldValue, plainMessage } from "@/shared/plain-language";

/** Screen wording only: reviewColumns/reviewCsv remain exact evidence. */
export function reviewCellText(column: ReviewColumn, row: DailyRow): string {
  if (column.key === "review:status" && row.item.estimate) {
    const estimate = row.item.estimate;
    return [legacyInputNotice(estimate.modelFamilyKey, estimate.review.inputs) ?? "",
      estimate.overrideSummary ? `Override: ${estimate.overrideSummary}` : "",
      ...estimate.warnings.map(warning => plainMessage(warning.message))].filter(Boolean).join("; ") || "No overrides or warnings";
  }
  const value = displayReviewValue(column.value(row));
  if (column.key === "input:selectedEffortOverride" && value.startsWith("{")) return "Approved override (open details)";
  return plainFieldValue(column.key.split(":").at(-1) ?? column.key, value, row.item.estimate?.modelFamilyKey);
}
