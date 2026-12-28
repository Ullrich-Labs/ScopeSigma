import { commercialModeLabel, fieldLabel } from "@/shared/plain-language";
import { calculatorInputLabels } from "@/shared/calculator-input-labels";

export const storedDefinitionHint = "See stored definition";
export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
const words: Record<string, string> = {
  PUBLISHED: "Published", RETIRED: "Retired", DRAFT: "Draft", EXPECTED: "Expected effort",
  CONTINGENCY: "Contingency", COMMERCIAL_BUFFER: "Commercial buffer", NONE: "No phase allocation",
  OPTIONAL: "Optional phase allocation", REQUIRED: "Required phase allocation",
  DIRECT: "Entered hours", DIRECT_FORMULA: "Source formula", DECIMAL_EXACT: "Exact decimal arithmetic", DECIMALJS_40_SIG_HALF_UP: "Decimal.js square root, half up to 40 significant digits",
  EXCEL_ROUNDUP_0: "Round up to whole hours (Excel ROUNDUP)", STORAGE_HALF_UP_6: "Half up to 6 decimal places", HALF_UP: "Half up",
  HIGH: "High", MEDIUM: "Medium", LOW: "Low",
};
export function plainValue(value: unknown): string {
  if (typeof value === "string") return Object.hasOwn(words, value) ? words[value]! : value;
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
export function inputLabel(key: string): string {
  return Object.hasOwn(calculatorInputLabels, key) ? calculatorInputLabels[key as keyof typeof calculatorInputLabels] : key;
}
export function wordLabel(key: string): string {
  const known: Record<string, string> = { hours: "Hours", size: "Size", inputPrecision: "Input precision", scale: "Decimal places" };
  return Object.hasOwn(known, key) ? known[key]! : fieldLabel(key, { breakAfterDigit: false });
}
export interface InputRow { key: string; label: string; type: string; required: boolean; allowed: string }

/** Presentation only: preserve unrecognised schemas in the JSON disclosure instead of guessing. */
export function schemaInputRows(schema: unknown, familyKey?: string): InputRow[] {
  const root = record(schema), properties = record(root?.properties);
  if (!properties || (root?.type !== undefined && root.type !== "object") || ["$ref", "oneOf", "anyOf", "allOf"].some(key => key in (root ?? {}))) return [
    { key: "", label: storedDefinitionHint, type: storedDefinitionHint, required: false, allowed: storedDefinitionHint },
  ];
  const required = Array.isArray(root?.required) ? root.required : [];
  return Object.entries(properties).map(([key, raw]) => {
    let field = record(raw);
    let nullable = false;
    // The stored built-in schemas use nullable anyOf for optional decimal strings.
    if (Array.isArray(field?.anyOf)) {
      const nonNull = field.anyOf.filter(value => record(value)?.type !== "null");
      nullable = nonNull.length !== field.anyOf.length;
      field = nullable && nonNull.length === 1 ? record(nonNull[0]) : null;
    }
    if (familyKey === "pert" && key === "lines" && field?.type === "array"
      && typeof field.minItems === "number" && typeof field.maxItems === "number") {
      return { key, label: inputLabel(key), required: required.includes(key), type: "List",
        allowed: `${field.minItems} to ${field.maxItems} entries` };
    }
    const types: Record<string, string> = { string: "Text", number: "Number", integer: "Whole number", boolean: "Yes/no" };
    const known = field && typeof field.type === "string" && Object.hasOwn(types, field.type) && !["$ref", "oneOf", "allOf", "not", "if"].some(key => key in (field ?? {}));
    const choices = field?.enum;
    const decimal = known && field?.type === "string" && typeof field.pattern === "string" ? decimalPatternText(field.pattern) : null;
    const type = known ? Array.isArray(choices) ? "Choice" : decimal ? "Decimal number" : types[field?.type as string]! : storedDefinitionHint;
    const constraints: string[] = [];
    if (known && field) {
      if (Array.isArray(choices)) constraints.push(choices.map(value => key === "commercialMode" && typeof value === "string" ? commercialModeLabel(value, familyKey) : plainValue(value)).join(", "));
      const min = field.minimum, max = field.maximum;
      if (typeof min === "number" && typeof max === "number") constraints.push(`${min} to ${max}`);
      else if (typeof min === "number") constraints.push(`≥ ${min}`);
      else if (typeof max === "number") constraints.push(`≤ ${max}`);
      if (typeof field.exclusiveMinimum === "number") constraints.push(`> ${field.exclusiveMinimum}`);
      if (typeof field.exclusiveMaximum === "number") constraints.push(`< ${field.exclusiveMaximum}`);
      if (typeof field.minLength === "number") constraints.push(`Minimum length: ${field.minLength}`);
      if (typeof field.maxLength === "number") constraints.push(`Maximum length: ${field.maxLength}`);
      if (decimal) constraints.push(decimal.text);
      else if (typeof field.pattern === "string") constraints.push(`Pattern: ${field.pattern}`);
      if (typeof field.format === "string") constraints.push(`Format: ${field.format}`);
      if (nullable || decimal?.allowsEmpty) constraints.push("May be empty");
    }
    return { key, label: inputLabel(key), required: required.includes(key), type,
      allowed: known ? constraints.join(" · ") || "—" : storedDefinitionHint };
  });
}

/** Exact decimal-string patterns of the stored built-in schemas, e.g. ^\d{1,12}(?:\.\d{1,6})?$ (optionally wrapped to allow empty). */
const decimalPattern = /^\^(\(\?:)?\\d\{1,(\d+)\}\(\?:\\\.\\d\{1,(\d+)\}\)\?(\)\?)?\$$/;
export function decimalPatternText(pattern: string): { text: string; allowsEmpty: boolean } | null {
  const match = decimalPattern.exec(pattern);
  if (!match || !!match[1] !== !!match[4]) return null;
  return { text: `≥ 0, up to ${match[2]} digits before and ${match[3]} after the decimal point`, allowsEmpty: !!match[1] };
}

export function roundingRows(value: unknown, prefix = ""): Array<{ label: string; value: unknown }> {
  if (!record(value)) return [{ label: storedDefinitionHint, value }];
  return Object.entries(record(value)!).flatMap(([key, item]) => {
    const label = `${prefix}${wordLabel(key)}`;
    return record(item) ? roundingRows(record(item)!, `${label} · `) : [{ label, value: item }];
  });
}

/** Draft/custom JSON may not have the maintained manifest shape. Never fabricate a rule. */
export function componentManifestRows(value: unknown) {
  const manifest = record(value);
  const rawComponents = manifest?.components, rawTargets = manifest?.allocationTargets;
  const components: Array<{ key: string; label: string; metricCategory: string }> = [];
  const allocationTargets: Array<{ key: string; label: string; metricCategory: string; policy: string }> = [];
  let complete = Array.isArray(rawComponents) && Array.isArray(rawTargets);
  if (Array.isArray(rawComponents)) for (const raw of rawComponents) {
    const row = record(raw);
    if (row && typeof row.key === "string" && typeof row.label === "string" && typeof row.metricCategory === "string") {
      components.push({ key: row.key, label: row.label, metricCategory: row.metricCategory });
    } else complete = false;
  }
  if (Array.isArray(rawTargets)) for (const raw of rawTargets) {
    const row = record(raw);
    if (row && typeof row.key === "string" && typeof row.label === "string" && typeof row.metricCategory === "string" && typeof row.policy === "string") {
      allocationTargets.push({ key: row.key, label: row.label, metricCategory: row.metricCategory, policy: row.policy });
    } else complete = false;
  }
  return { components, allocationTargets, complete };
}
