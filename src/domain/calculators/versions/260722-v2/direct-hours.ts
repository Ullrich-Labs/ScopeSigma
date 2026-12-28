import { decimal, fixedDecimal } from "@/domain/decimal";
import { CalculatorInputError, type CalculatorResult } from "../../types";

import { assertStorageBounds, directHoursInputSchema, parseCalculationInput } from "./input-schemas";

const NON_NEGATIVE = /^\d+(?:\.\d+)?$/;

export interface DirectHoursInput {
  directEffortHours: string;
  commercialMode: "EFFORT_DRIVEN" | "FIXED";
  commercialBufferRate?: string | null;
  sourceFormula: string | null;
  sourceKind: "DIRECT" | "DIRECT_FORMULA";
}

function value(value: string, field: string) {
  const normalized = value.trim();
  if (!NON_NEGATIVE.test(normalized)) {
    throw new CalculatorInputError("INVALID_DECIMAL", `${field} must be a non-negative decimal.`, {
      field,
      value,
    });
  }
  return decimal(normalized);
}

export function calculateDirectHours(input: DirectHoursInput): CalculatorResult {
  input = parseCalculationInput(directHoursInputSchema, input);
  const effort = value(input.directEffortHours, "directEffortHours");
  if (input.commercialMode === "FIXED" && (input.commercialBufferRate == null || input.commercialBufferRate.trim() === "")) {
    throw new CalculatorInputError("MISSING_COMMERCIAL_BUFFER", "Fixed commercial mode requires a buffer rate.");
  }
  const rate = input.commercialMode === "FIXED"
    ? value(input.commercialBufferRate ?? "", "commercialBufferRate")
    : decimal("0");
  const buffer = effort.mul(rate);
  const quoted = effort.add(buffer);
  const effort6 = fixedDecimal(effort, 6);
  const buffer6 = fixedDecimal(buffer, 6);

  return assertStorageBounds({
    calculatorFamily: "direct_hours",
    calculatorVersion: "260722-v2",
    lookupVersions: [],
    inputs: {
      ...input,
      directEffortHours: effort6,
      commercialBufferRate: input.commercialMode === "FIXED" ? fixedDecimal(rate, 6) : null,
    },
    expectedEffortHours: effort6,
    contingencyHours: "0.000000",
    commercialBufferHours: buffer6,
    quotedEffortHours: fixedDecimal(quoted, 6),
    components: [
      {
        componentKey: "direct_hours/direct_effort",
        label: "Direct effort",
        metricCategory: "EXPECTED",
        hours: effort6,
        sourceKind: "DIRECT_INPUT",
        isOverridden: false,
        overrideReason: null,
        traceJson: { sourceFormula: input.sourceFormula, sourceKind: input.sourceKind },
        sortOrder: 0,
      },
      {
        componentKey: "direct_hours/commercial_buffer",
        label: "Commercial buffer",
        metricCategory: "COMMERCIAL_BUFFER",
        hours: buffer6,
        sourceKind: "CALCULATED",
        isOverridden: false,
        overrideReason: null,
        traceJson: null,
        sortOrder: 1,
      },
    ],
    trace: {
      modelVersion: "direct_hours/260722-v2",
      sourceFormula: input.sourceFormula,
      sourceKind: input.sourceKind,
      arithmetic: "DECIMAL_EXACT",
      rounding: "STORAGE_HALF_UP_6",
      storageRounding: { scale: 6, mode: "HALF_UP" },
    },
    warnings: [],
    overrideSummary: null,
  });
}

export const directHoursComponentManifest = {
  components: [
    { key: "direct_hours/direct_effort", label: "Direct effort", metricCategory: "EXPECTED" },
    { key: "direct_hours/commercial_buffer", label: "Commercial buffer", metricCategory: "COMMERCIAL_BUFFER" },
  ],
  allocationTargets: [
    { key: "direct_hours/direct_effort", label: "Direct effort", metricCategory: "EXPECTED", policy: "REQUIRED" },
  ],
} as const;
