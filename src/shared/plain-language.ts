import { bufferPercentageLabel, percentageFromRate } from "./percentage";
import { calculatorInputLabels } from "./calculator-input-labels";
import { changeReasonCodes, type ChangeSourceType, type LifecycleState, type RetiredReason, type ScopeNodeType, contractTypeLabels } from "./enumerations";
import type { NumericalDriver, ScopeClassification } from "@/contracts/baseline-delta";

/**
 * The display-language module (#729): every code-to-words table and humaniser lives here.
 * Presentation only. Stored codes and exported evidence keep their original values.
 */
export const customerMetrics = { EXPECTED_EFFORT: "Expected effort", CONTINGENCY: "Contingency", EXPECTED_PLUS_CONTINGENCY: "Expected effort plus contingency", COMMERCIAL_BUFFER: "Commercial buffer", QUOTED_EFFORT: "Quoted effort" };
export const drivers: Record<NumericalDriver, string> = {
  ADDED_SCOPE: "New work packages", REMOVED_SCOPE: "Removed work packages", ESTIMATE_ADDED: "Estimates added", ESTIMATE_REMOVED: "Estimates removed",
  INPUT_CHANGE: "Changed estimate inputs", MODEL_CHANGE: "Updated calculation method", LOOKUP_CHANGE: "Updated reference values", OVERRIDE_CHANGE: "Changed manual adjustment",
  COMBINED_ESTIMATE_CHANGE: "Several estimate changes together", ROUNDING_ADJUSTMENT: "Rounding", STORED_VALUE_CHANGE: "Unexplained stored change",
  HISTORICAL_QUOTED_TOTAL: "Older quoted total compared as stored", UNCHANGED_VALUE: "Unchanged value",
};
export const classifications: Record<ScopeClassification, string> = { ADDED: "Added", REMOVED: "Removed", MOVED: "Moved", RENAMED: "Renamed", RENUMBERED: "Renumbered", MODIFIED: "Details changed", UNCHANGED: "Unchanged" };
export const estimateWords: Record<string, string> = { ...drivers, ESTIMATE_REPLACED: "Estimate replaced", PHASE_ALLOCATION_CHANGED: "Phase allocation changed", COMPONENT_ADDED: "Estimate breakdown changed", COMPONENT_REMOVED: "Estimate breakdown changed", COMPONENT_VALUE_CHANGED: "Estimate breakdown changed" };

/** Words for the stored enumerations; keyed by the single lists so a new value fails typecheck. */
const nodeTypeLabels: Record<ScopeNodeType, string> = { GROUP: "Group", WORK_PACKAGE: "Work package" };
const lifecycleStateLabels: Record<LifecycleState, string> = { ACTIVE: "Active", RETIRED: "Retired" };
const retiredReasonLabels: Record<RetiredReason, string> = { CREATED_IN_ERROR: "Created in error", SCOPE_REMOVED: "Scope removed", REPLACED: "Replaced" };
const changeSourceTypeLabels: Record<ChangeSourceType, string> = { MANUAL: "Entered manually", LEGACY_IMPORT: "Spreadsheet import", SYSTEM: "System" };

/** `DIRECT_INPUT` -> `DIRECT INPUT`: separators only, case kept. */
export const codeWords = (code: string) => code.replaceAll("_", " ");
/** `NEW_CUSTOMER_REQUIREMENT` -> `New customer requirement`. */
export const humaniseCustomerCode = (value: string) => codeWords(value).toLowerCase().replace(/^./, letter => letter.toUpperCase());
/** User-typed labels stay as entered; only code-style values (with underscores, e.g. legacy_mvp) are turned into words. */
export const customerLabel = (value: string) => /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/.test(value) ? humaniseCustomerCode(value) : value;
/**
 * `camelCase` or `snake_case` identifier -> `Camel case`. The calculator catalogue keeps
 * its historical rule of no word break after a digit (`breakAfterDigit: false`).
 */
export function fieldLabel(value: string, { breakAfterDigit = true }: { breakAfterDigit?: boolean } = {}): string {
  return codeWords(value.replace(breakAfterDigit ? /([a-z0-9])([A-Z])/g : /([a-z])([A-Z])/g, "$1 $2")).replace(/^./, letter => letter.toUpperCase());
}
/** Estimate-editor allocation target: the last key segment in words, first letter capitalised. */
export const allocationTargetName = (key: string) => key === "EXPECTED_TOTAL" ? "Expected effort total" : codeWords(key.split("/").at(-1)!).replace(/^./, value => value.toUpperCase());

const plainTerms: Record<string, string> = {
  ...customerMetrics, ...classifications, ...estimateWords,
  ...nodeTypeLabels, SCOPE: "Scope", ESTIMATE: "Estimate", PHASE: "Phase",
  ...lifecycleStateLabels, ARCHIVED: "Archived", READY: "Ready", DRAFT: "Draft",
  ...retiredReasonLabels,
  NON_ADDITIVE: "Overlapping (do not add up)", ADDITIVE: "Rows add up to the total",
  BASE_HOURS: "Base hours",
  EXPECTED: "Expected effort", EXPECTED_TOTAL: "Expected effort total", QUOTED: "Quoted effort",
  VALUE_CHANGED: "Value changed", LOCAL_UNVERIFIED: "", UNVERIFIED: "",
  ...changeSourceTypeLabels, IMPORT: "Imported",
  LEGACY_PINNED: "Saved phase versions", CAPTURED_PHASE: "Phases saved with the baseline", WORKING: "Current phase versions",
  DIRECT: "Entered hours", DIRECT_INPUT: "Entered hours", DIRECT_FORMULA: "Source formula", CALCULATED: "Calculated",
  MANUAL_OVERRIDE: "Approved manual adjustment", HOURS: "Hours", PERCENT: "Percentage", EXPORT: "Exported project",
  DIRECT_HOURS: "Direct hours", direct_hours: "Direct Hours", legacy_psp: "Legacy PSP", pert: "PERT", service: "Service", admin_duration: "Admin duration",
  PERT: "Weighted expected effort (PERT)", LIKELY: "Likely effort", OVERRIDE: "Approved manual adjustment",
  UNRECORDED: "Not recorded", UNKNOWN: "Unknown", UNAVAILABLE: "Unavailable", INVALID: "Invalid",
  TRUE: "Yes", FALSE: "No", INCOMPLETE: "Incomplete", CHANGED: "Changed",
};

/** Lookups must not accept inherited properties from user-controlled keys. */
export function ownLabel(table: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

export function plainLabel(value: string): string {
  return ownLabel(plainTerms, value) ?? value;
}

const reasonLabels = Object.fromEntries(changeReasonCodes.map(code => [code, humaniseCustomerCode(code)]));
export const reasonLabel = (code: string) => ownLabel(reasonLabels, code) ?? code;

export function commercialModeLabel(mode: string, modelFamily?: string): string {
  if (mode !== "EFFORT_DRIVEN" && mode !== "FIXED") return mode;
  if (modelFamily === "legacy_psp") return mode === "FIXED" ? "PERT effort + buffer" : "Likely effort · no buffer";
  if (modelFamily === "direct_hours") return mode === "FIXED" ? "Entered effort + buffer" : "Entered effort · no buffer";
  if (modelFamily === "service" || modelFamily === "admin_duration") return mode === "FIXED" ? "Expected effort + buffer" : "Expected effort · no buffer";
  return mode === "FIXED" ? "Buffer mode (rate may be 0)" : "No-buffer mode";
}

/** Only complete historical inputs identify a model; partial history uses neutral wording. */
export function historicalModelFamily(inputs: unknown): string | undefined {
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) return undefined;
  const direct = Object.hasOwn(inputs, "directEffortHours");
  const legacy = Object.hasOwn(inputs, "workPackageType");
  return direct === legacy ? undefined : direct ? "direct_hours" : "legacy_psp";
}

const fieldTerms: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  nodeType: nodeTypeLabels,
  contractType: contractTypeLabels,
  lifecycleState: lifecycleStateLabels,
  retiredReason: retiredReasonLabels,
  sourceType: changeSourceTypeLabels,
  sourceKind: { DIRECT: "Entered hours", DIRECT_FORMULA: "Source formula", DIRECT_INPUT: "Entered hours", CALCULATED: "Calculated", MANUAL_OVERRIDE: "Approved manual adjustment", IMPORTED: "Imported" },
  complexity: { HIGH: "High", MEDIUM: "Medium", LOW: "Low" },
  selectedBy: { LIKELY: "Likely effort", PERT: "Weighted expected effort (PERT)", MANUAL_OVERRIDE: "Approved manual adjustment" },
};
export function plainFieldValue(field: string, value: string, modelFamily?: string): string {
  const name = field.split(".").at(-1) ?? field;
  if (name === "commercialBufferRate") return bufferPercentageLabel(value);
  if (name === "shareRatio") return /^\d+(?:\.\d+)?$/.test(value) ? `${percentageFromRate(value)} %` : value;
  if (name === "experienced" || name === "machineTimeNeeded") return value === "true" ? "Yes" : value === "false" ? "No" : value;
  if (name === "commercialMode") return commercialModeLabel(value, modelFamily);
  if (name === "reasonCode") return reasonLabel(value);
  const terms = Object.hasOwn(fieldTerms, name) ? fieldTerms[name] : undefined;
  return terms ? ownLabel(terms, value) ?? value : value;
}

export const phaseResolutionText = (mode: string | undefined) => mode === "CAPTURED_PHASE" ? "Phases saved with the baseline" : "Older baseline: saved phase versions";
const allocationTerms: Record<string, string> = {
  EXPECTED_TOTAL: "Expected effort total", "direct_hours/direct_effort": "Direct effort",
  "legacy_psp/selected_expected_effort": "Selected expected effort", "pert/expected": "Expected effort",
  "service/expected": "Expected effort", "admin_duration/expected": "Expected effort",
};
export const allocationLabel = (target: string) => ownLabel(allocationTerms, target) ?? target;

/** Disclose identifiers by field position, never by the contents of free text. */
export function hasTechnicalValue(value: unknown, field?: string): boolean {
  return typeof value === "object" && value !== null || !!field && /^(?:id|.*Ids?)$/.test(field.split(".").at(-1) ?? field);
}

/** Human sentences are evidence too. No token or identifier substitutions. */
export const plainMessage = (message: string): string => codeOnly(message) ? plainError({ message }) : message;

const errorMessages: Record<string, string> = {
  VALIDATION_FAILED: "Check the values you entered and try again.",
  SIZE_LIMIT_EXCEEDED: "The file is too large.",
  ADMIN_SESSION_EXPIRED: "Your admin session ended. Enter the admin password again.",
  LOCK_TIMEOUT: "The project is busy. Try again in a moment.",
  PROJECT_LOCK_TIMEOUT: "The project is busy. Try again in a moment.",
  PROJECT_BUSY: "The project is busy. Try again in a moment.",
  BACKUP_RATE_LIMITED: "Wait one minute between backup downloads.",
  REQUEST_BODY_TOO_LARGE: "The request is too large for this operation.",
  DATABASE_TIMEOUT: "That took longer than the 15-second database limit. Try again later.",
  BACKUP_BUSY: "Another backup is being created. Try again in a moment.",
  PURGE_BACKUP_STORAGE_FULL: "Not enough free disk space to create the safety backup first. Nothing was deleted. Free up backup space and try again.",
  INTERNAL_ERROR: "The request could not be completed. Try again.",
  INVALID_INPUT: "Check the values you entered and try again.",
};
/** Calculator diagnostics have known codes and a system input field in first position. */
export function calculatorMessage(message: string, code?: string): string {
  if (code !== "INVALID_DECIMAL" && code !== "DECIMAL_OUT_OF_RANGE") return message;
  const match = /^(\S+)( (?:must be a non-negative decimal\.|exceeds its maximum\.))$/.exec(message);
  if (!match) return message;
  const key = match[1] === "selectedEffortOverride.hours" ? "overrideHours" : match[1]!;
  // These diagnostics also describe raw machine-import rates.
  const label = key === "commercialBufferRate" ? "Commercial buffer rate" : ownLabel(calculatorInputLabels, key);
  return label ? label + match[2] : message;
}

const codeOnly = (message: string) => /^[A-Z][A-Z0-9_]*$/.test(message);
export function plainError(failure: { code?: string; message?: string; retryable?: boolean; details?: Readonly<Record<string, unknown>> } | undefined | null, status?: number, fallback = "The request could not be completed. Try again."): string {
  const busyCode = failure?.code ?? failure?.message;
  if (busyCode === "LOCK_TIMEOUT" || busyCode === "PROJECT_LOCK_TIMEOUT" || busyCode === "PROJECT_BUSY") return errorMessages.PROJECT_BUSY!;
  if (failure?.message && !codeOnly(failure.message)) return calculatorMessage(failure.message, typeof failure.details?.calculationCode === "string" ? failure.details.calculationCode : failure.code);
  const code = failure?.message || failure?.code;
  const mapped = code ? ownLabel(errorMessages, code) : undefined;
  if (mapped) return mapped;
  if (status === 409) return "Someone else changed this item since you opened it. Review the current values and try again.";
  return fallback;
}

export const tagsOverlapNote = "An item can have more than one tag, so these rows overlap. Do not add them together.";
export const changesOverlapNote = "Net change of the work packages in or under the items a Change Set touched, from all causes, not only this Change Set. Several Change Sets can cover the same work, so do not add these rows up.";

const totalMetrics: Record<string, keyof typeof customerMetrics> = { expectedEffortHours: "EXPECTED_EFFORT", contingencyHours: "CONTINGENCY", commercialBufferHours: "COMMERCIAL_BUFFER", quotedEffortHours: "QUOTED_EFFORT" };
export function metricTotalLabel(key: string): string {
  const metric = Object.hasOwn(totalMetrics, key) ? totalMetrics[key] : undefined;
  return metric ? `${ownLabel(customerMetrics, metric)} · h` : key;
}

export { vocabularyComparisonLabel, vocabularyRenameHelp, vocabularyRetireHelp, vocabularyChoiceLabel } from "./vocabulary-language";
