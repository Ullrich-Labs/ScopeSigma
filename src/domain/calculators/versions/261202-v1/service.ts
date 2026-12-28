import { z } from "zod";
import type { CalculatorResult } from "../../types";
import { assertStorageBounds } from "../260722-v2/input-schemas";
import {
  ADR108_VERSION, Adr108Decimal, adr108ComponentManifest, adr108Storage, boundedDecimal, commercialFields, commercialTotals,
  fixed6, parseAdr108Input, positiveBoundedDecimal, requireRateForFixed,
} from "./shared";

export const SERVICE_VERSION = ADR108_VERSION;
export const serviceComplexities = ["HIGH", "MEDIUM", "LOW"] as const;
/** Experience and complexity factor from the UNIMA PSP IS-Service sheet (ADR-108 decision 1). */
export const SERVICE_FACTORS = {
  HIGH: { notExperienced: "1.4", experienced: "1.2" },
  MEDIUM: { notExperienced: "1.2", experienced: "1" },
  LOW: { notExperienced: "1.1", experienced: "0.8" },
} as const;

export const serviceInputsSchema = z.strictObject({
  baseHours: boundedDecimal(100000, "Enter base hours from 0 to 100,000."),
  complexity: z.enum(serviceComplexities, { error: "Choose High, Medium or Low complexity." }),
  experienced: z.boolean({ error: "Choose whether the team is experienced." }),
  fteCount: positiveBoundedDecimal(100, "Enter an FTE count above 0 and at most 100."),
  machineTimeNeeded: z.boolean({ error: "Choose whether machine time is needed." }),
  ...commercialFields,
}).superRefine(requireRateForFixed);
export type ServiceInputs = z.output<typeof serviceInputsSchema>;

export const serviceComponentManifest = adr108ComponentManifest("service");
export const serviceRoundingManifest = {
  arithmetic: "DECIMAL_EXACT", rounding: "STORAGE_HALF_UP_6", factors: SERVICE_FACTORS, storage: adr108Storage,
  machineTime: "Information only: base hours × factor × (1 + commercial buffer rate) when needed; FTE count not applied.",
} as const;

export function calculateService(input: Record<string, unknown>): CalculatorResult<"service", typeof SERVICE_VERSION> {
  const inputs = parseAdr108Input(serviceInputsSchema, input);
  const factor = SERVICE_FACTORS[inputs.complexity][inputs.experienced ? "experienced" : "notExperienced"];
  const adjustedRaw = new Adr108Decimal(inputs.baseHours).times(factor);
  const expectedRaw = adjustedRaw.times(inputs.fteCount);
  const totals = commercialTotals("service", expectedRaw, inputs.commercialMode, inputs.commercialBufferRate);
  const machineTimeRaw = inputs.machineTimeNeeded ? adjustedRaw.times(totals.rate.plus(1)) : new Adr108Decimal(0);
  return assertStorageBounds({
    calculatorFamily: "service", calculatorVersion: SERVICE_VERSION, lookupVersions: [],
    inputs: {
      baseHours: fixed6(inputs.baseHours), complexity: inputs.complexity, experienced: inputs.experienced,
      fteCount: fixed6(inputs.fteCount), machineTimeNeeded: inputs.machineTimeNeeded,
      commercialMode: inputs.commercialMode, commercialBufferRate: totals.normalizedRate,
    },
    expectedEffortHours: totals.expectedEffortHours, contingencyHours: totals.contingencyHours,
    commercialBufferHours: totals.commercialBufferHours, quotedEffortHours: totals.quotedEffortHours,
    components: totals.components,
    trace: {
      modelVersion: `service/${SERVICE_VERSION}`,
      arithmetic: serviceRoundingManifest.arithmetic, rounding: serviceRoundingManifest.rounding, storageRounding: adr108Storage,
      factor, adjustedHoursRaw: adjustedRaw.toFixed(), ...totals.trace,
      machineTimeHours: fixed6(machineTimeRaw), machineTimeRaw: machineTimeRaw.toFixed(),
    },
    warnings: [], overrideSummary: null,
  }) as CalculatorResult<"service", typeof SERVICE_VERSION>;
}
