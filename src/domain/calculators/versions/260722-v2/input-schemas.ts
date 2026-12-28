import { z } from "zod";
import { CalculatorInputError, type CalculatorResult } from "../../types";

export const storedDecimalPattern = /^\d{1,12}(?:\.\d{1,6})?$/;
const optionalDecimalPattern = /^(?:\d{1,12}(?:\.\d{1,6})?)?$/;
export const exactInputDecimal = z.string().trim().regex(storedDecimalPattern, "Use a non-negative decimal with at most 12 integer digits and 6 decimal places.");
const optionalDecimal = z.string().trim().regex(optionalDecimalPattern, "Use a non-negative decimal with at most 12 integer digits and 6 decimal places.").optional().default("");
const nullableDecimal = z.string().trim().regex(optionalDecimalPattern, "Use a non-negative decimal with at most 12 integer digits and 6 decimal places.").nullable().optional().default(null);

export const legacyPspInputSchema = z.strictObject({
  workPackageType: z.string().trim().max(200),
  sizeOrDirectHours: z.string().trim().max(100),
  novelty: optionalDecimal,
  integration: optionalDecimal,
  safety: optionalDecimal,
  reusePercent: optionalDecimal,
  overheadHours: optionalDecimal,
  documentationHours: optionalDecimal,
  officeTestingHours: optionalDecimal,
  machineTestingHours: optionalDecimal,
  riskLikelihood: nullableDecimal,
  riskImpact: nullableDecimal,
  commercialMode: z.enum(["EFFORT_DRIVEN", "FIXED"]),
  commercialBufferRate: nullableDecimal,
  selectedEffortOverride: z.strictObject({
    hours: exactInputDecimal,
    reason: z.string().trim().min(1),
    sourceFormula: z.string().nullable(),
  }).nullable().optional().default(null),
});

export const directHoursInputSchema = z.strictObject({
  directEffortHours: exactInputDecimal,
  commercialMode: z.enum(["EFFORT_DRIVEN", "FIXED"]),
  commercialBufferRate: nullableDecimal,
  sourceFormula: z.string().nullable(),
  sourceKind: z.enum(["DIRECT", "DIRECT_FORMULA"]),
});

export function parseCalculationInput<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new CalculatorInputError("INVALID_INPUT", result.error.issues.map(issue => issue.message).join("; "), {
      issues: result.error.issues,
    });
  }
  return result.data;
}

export function assertStorageBounds(result: CalculatorResult): CalculatorResult {
  const values = [
    ["expectedEffortHours", result.expectedEffortHours],
    ["commercialBufferHours", result.commercialBufferHours],
    ["quotedEffortHours", result.quotedEffortHours],
    ...result.components.map(component => [component.componentKey, component.hours]),
  ];
  for (const [field, value] of values) {
    if (value != null && !/^-?\d{1,12}\.\d{6}$/.test(value)) {
      throw new CalculatorInputError("STORAGE_RANGE_EXCEEDED", "Calculation exceeds the approved NUMERIC(18,6) storage range.", { field, value });
    }
  }
  return result;
}
