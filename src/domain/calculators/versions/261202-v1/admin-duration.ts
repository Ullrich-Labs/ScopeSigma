import { z } from "zod";
import type { CalculatorResult } from "../../types";
import { assertStorageBounds } from "../260722-v2/input-schemas";
import {
  ADR108_VERSION, Adr108Decimal, adr108ComponentManifest, adr108Storage, boundedDecimal, commercialFields, commercialTotals,
  fixed6, parseAdr108Input, positiveBoundedDecimal, requireRateForFixed,
} from "./shared";

export const ADMIN_DURATION_VERSION = ADR108_VERSION;

export const adminDurationInputsSchema = z.strictObject({
  hoursPerWeek: boundedDecimal(168, "Enter hours per week from 0 to 168."),
  durationWorkingDays: boundedDecimal(10000, "Enter a duration from 0 to 10,000 working days."),
  fteCount: positiveBoundedDecimal(100, "Enter an FTE count above 0 and at most 100."),
  shareRatio: boundedDecimal(1, "Enter a share from 0% to 100%."),
  ...commercialFields,
}).superRefine(requireRateForFixed);
export type AdminDurationInputs = z.output<typeof adminDurationInputsSchema>;

export const adminDurationComponentManifest = adr108ComponentManifest("admin_duration");
export const adminDurationRoundingManifest = {
  arithmetic: "DECIMAL_EXACT", rounding: "STORAGE_HALF_UP_6", workingDaysPerWeek: "5", storage: adr108Storage,
} as const;

export function calculateAdminDuration(input: Record<string, unknown>): CalculatorResult<"admin_duration", typeof ADMIN_DURATION_VERSION> {
  const inputs = parseAdr108Input(adminDurationInputsSchema, input);
  const hoursPerDayRaw = new Adr108Decimal(inputs.hoursPerWeek).div(5);
  const expectedRaw = hoursPerDayRaw.times(inputs.durationWorkingDays).times(inputs.fteCount).times(inputs.shareRatio);
  const totals = commercialTotals("admin_duration", expectedRaw, inputs.commercialMode, inputs.commercialBufferRate);
  return assertStorageBounds({
    calculatorFamily: "admin_duration", calculatorVersion: ADMIN_DURATION_VERSION, lookupVersions: [],
    inputs: {
      hoursPerWeek: fixed6(inputs.hoursPerWeek), durationWorkingDays: fixed6(inputs.durationWorkingDays),
      fteCount: fixed6(inputs.fteCount), shareRatio: fixed6(inputs.shareRatio),
      commercialMode: inputs.commercialMode, commercialBufferRate: totals.normalizedRate,
    },
    expectedEffortHours: totals.expectedEffortHours, contingencyHours: totals.contingencyHours,
    commercialBufferHours: totals.commercialBufferHours, quotedEffortHours: totals.quotedEffortHours,
    components: totals.components,
    trace: {
      modelVersion: `admin_duration/${ADMIN_DURATION_VERSION}`,
      arithmetic: adminDurationRoundingManifest.arithmetic, rounding: adminDurationRoundingManifest.rounding, storageRounding: adr108Storage,
      workingDaysPerWeek: adminDurationRoundingManifest.workingDaysPerWeek, hoursPerDayRaw: hoursPerDayRaw.toFixed(), ...totals.trace,
    },
    warnings: [], overrideSummary: null,
  }) as CalculatorResult<"admin_duration", typeof ADMIN_DURATION_VERSION>;
}
