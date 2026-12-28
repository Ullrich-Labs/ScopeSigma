import Decimal from "decimal.js";
import { z } from "zod";
import { CalculatorInputError, type CalculatorComponent } from "../../types";
import { exactInputDecimal, storedDecimalPattern } from "../260722-v2/input-schemas";

/** Shared by the Service and Admin duration calculators (ADR-108). */
export const ADR108_VERSION = "261202-v1";
export const Adr108Decimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export const adr108Storage = { scale: 6, mode: "HALF_UP", inputPrecision: "6 decimal places" } as const;

export const boundedDecimal = (max: number, message: string) => exactInputDecimal.refine(
  value => !storedDecimalPattern.test(value) || new Adr108Decimal(value).lte(max), message);
export const positiveBoundedDecimal = (max: number, message: string) => exactInputDecimal.refine(
  value => !storedDecimalPattern.test(value) || (new Adr108Decimal(value).gt(0) && new Adr108Decimal(value).lte(max)), message);

export const commercialFields = {
  commercialMode: z.enum(["EFFORT_DRIVEN", "FIXED"], { error: "Choose a commercial mode." }),
  commercialBufferRate: boundedDecimal(10, "Use a commercial buffer rate from 0 to 10 (1,000%).").nullable().optional().default(null),
};

export function requireRateForFixed(value: { commercialMode: string; commercialBufferRate?: string | null }, context: z.RefinementCtx) {
  if (value.commercialMode === "FIXED" && (value.commercialBufferRate == null || value.commercialBufferRate === "")) {
    context.addIssue({ code: "custom", path: ["commercialBufferRate"], message: "Fixed commercial mode requires a buffer rate." });
  }
}

export function parseAdr108Input<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new CalculatorInputError("INVALID_INPUT", parsed.error.issues.map(issue => issue.message).join(" "), { issues: parsed.error.issues });
  }
  return parsed.data;
}

export const fixed6 = (value: Decimal.Value) => new Adr108Decimal(value).toFixed(adr108Storage.scale);

/** Expected effort and the commercial buffer, both from the unrounded expected effort as in the workbook. */
export function commercialTotals(family: string, expectedRaw: Decimal, commercialMode: "EFFORT_DRIVEN" | "FIXED", commercialBufferRate: string | null) {
  const rate = commercialMode === "FIXED" ? new Adr108Decimal(commercialBufferRate!) : new Adr108Decimal(0);
  const bufferRaw = expectedRaw.times(rate);
  const expectedEffortHours = fixed6(expectedRaw);
  const commercialBufferHours = fixed6(bufferRaw);
  const components: CalculatorComponent[] = [
    { componentKey: `${family}/expected`, label: "Expected effort", metricCategory: "EXPECTED", hours: expectedEffortHours,
      sourceKind: "CALCULATED", isOverridden: false, overrideReason: null, traceJson: null, sortOrder: 0 },
    { componentKey: `${family}/commercial_buffer`, label: "Commercial buffer", metricCategory: "COMMERCIAL_BUFFER", hours: commercialBufferHours,
      sourceKind: "CALCULATED", isOverridden: false, overrideReason: null, traceJson: null, sortOrder: 1 },
  ];
  return {
    rate,
    normalizedRate: commercialMode === "FIXED" ? fixed6(rate) : null,
    expectedEffortHours, contingencyHours: "0.000000", commercialBufferHours,
    quotedEffortHours: fixed6(new Adr108Decimal(expectedEffortHours).plus(commercialBufferHours)),
    components,
    trace: {
      expectedRaw: expectedRaw.toFixed(), commercialBufferRaw: bufferRaw.toFixed(),
      roundingResidual: { expected: expectedRaw.minus(expectedEffortHours).toFixed(), commercialBuffer: bufferRaw.minus(commercialBufferHours).toFixed() },
    },
  };
}

export function adr108ComponentManifest<F extends string>(family: F) {
  return {
    components: [
      { key: `${family}/expected`, label: "Expected effort", metricCategory: "EXPECTED" },
      { key: `${family}/commercial_buffer`, label: "Commercial buffer", metricCategory: "COMMERCIAL_BUFFER" },
    ],
    allocationTargets: [{ key: `${family}/expected`, label: "Expected effort", metricCategory: "EXPECTED", policy: "REQUIRED" }],
  } as const;
}
