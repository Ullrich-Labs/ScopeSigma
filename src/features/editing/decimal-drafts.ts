import { decimal } from "@/domain/decimal";
import { significantDecimal } from "@/shared/decimal-text";
import type { EditingEstimateValues, EditingPhaseValues, EditingScopeValues } from "@/contracts/editing";

/** Normalize saved plain decimals only. Never coerce blanks, nulls or invalid input. */
export function normalizeDecimalInput(value: string): string {
  return significantDecimal(value);
}

const decimalInputs = new Set(["directEffortHours", "sizeOrDirectHours", "novelty", "integration", "safety", "reusePercent", "overheadHours",
  "documentationHours", "officeTestingHours", "machineTestingHours", "riskLikelihood", "riskImpact", "commercialBufferRate",
  "baseHours", "fteCount", "hoursPerWeek", "durationWorkingDays", "shareRatio", "contingencyPercent"]);
const pertHourInputs = ["optimisticHours", "mostLikelyHours", "pessimisticHours"] as const;
/** Whether a saved calculator input is a plain decimal field, shown with its significant digits only (#925). */
export function isDecimalInputKey(key: string): boolean {
  return decimalInputs.has(key);
}
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
export function estimateDraft(values: EditingEstimateValues): EditingEstimateValues {
  const draft = structuredClone(values);
  for (const [key, value] of Object.entries(draft.inputsJson)) {
    if (decimalInputs.has(key) && typeof value === "string") draft.inputsJson[key] = normalizeDecimalInput(value);
  }
  // PERT line hours and configured-calculator quantities are prefilled inputs too (#925).
  if (Array.isArray(draft.inputsJson.lines)) for (const line of draft.inputsJson.lines) {
    if (isRecord(line)) for (const key of pertHourInputs) if (typeof line[key] === "string") line[key] = normalizeDecimalInput(line[key]);
  }
  if (isRecord(draft.inputsJson.components)) for (const component of Object.values(draft.inputsJson.components)) {
    if (isRecord(component) && typeof component.quantity === "string") component.quantity = normalizeDecimalInput(component.quantity);
  }
  const override = draft.inputsJson.selectedEffortOverride;
  if (override && typeof override === "object" && "hours" in override && typeof override.hours === "string") override.hours = normalizeDecimalInput(override.hours);
  draft.allocations = draft.allocations.map(row => ({ ...row, hours: normalizeDecimalInput(row.hours) }));
  return draft;
}
/** Saved assignment units ("0.2000") compare equal to the same value typed again ("20" % → "0.2"), so an unchanged
 * form stays clean (#925). Actual effort and completion already arrive without trailing zeros. */
export function scopeDraft(values: EditingScopeValues): EditingScopeValues {
  const draft = structuredClone(values);
  for (const row of draft.resourceAssignments) if (row.assignmentUnits !== null) row.assignmentUnits = normalizeDecimalInput(row.assignmentUnits);
  return draft;
}
export function phaseDraft(values: EditingPhaseValues): EditingPhaseValues {
  return { ...values, workingDurationMinutes: values.workingDurationMinutes === null ? null : normalizeDecimalInput(values.workingDurationMinutes) };
}
export function assignmentPercentage(units: string): string {
  try { return units === "" ? "" : decimal(units).times(100).toFixed(); } catch { return units; }
}
export function assignmentUnits(percentage: string): string {
  // Preserve invalid text so it cannot silently become a different valid proposal.
  return /^\d+(?:\.\d+)?$/.test(percentage) ? decimal(percentage).div(100).toFixed() : percentage;
}

export function assignmentPercentageError(percentage: string): string | null {
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(percentage) || !decimal(percentage).greaterThan("0")) {
    return "Enter a percentage above 0, with up to 2 decimal places (up to 9999999.99%).";
  }
  return null;
}

/** The mixed size/hour control keeps size codes; changed numeric hours use two decimals. */
export function numericSizeError(value: unknown, saved: unknown): string | null {
  const text = value == null ? "" : String(value);
  if (!text || !/^[\d.+-]/.test(text.trimStart())) return null;
  if (typeof saved === "string" && text === normalizeDecimalInput(saved)) return null;
  return /^\d{1,12}(?:\.\d{1,2})?$/.test(text) ? null : "Enter 0 or more hours (up to 2 decimal places using a dot), or a size code (XS, S, M, L, XL).";
}
export function savedOverrideHours(values: Record<string, unknown> | undefined): string | undefined {
  const override = values?.selectedEffortOverride;
  return override && typeof override === "object" && "hours" in override && typeof override.hours === "string" ? normalizeDecimalInput(override.hours) : undefined;
}
