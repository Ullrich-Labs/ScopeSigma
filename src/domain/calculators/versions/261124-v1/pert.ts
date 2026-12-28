import Decimal from "decimal.js";
import { z } from "zod";
import { CalculatorInputError, type CalculatorResult } from "../../types";
import { assertStorageBounds, exactInputDecimal, storedDecimalPattern } from "../260722-v2/input-schemas";

export const PERT_VERSION = "261124-v1";
export const PERT_MAX_LINES = 20;
const PertDecimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const zTable = { P50: "0", P80: "0.8416", P90: "1.2816" } as const;
export const pertConfidenceLevels = ["P50", "P80", "P90"] as const;
const hours = exactInputDecimal.regex(/^(?:0*\d{1,5}(?:\.\d{1,6})?|0*100000(?:\.0{1,6})?)$/, "Enter at most 100,000 hours.");
const lineSchema = z.strictObject({
  label: z.string().trim().min(1, "Enter a line label.").max(200, "Use at most 200 characters."),
  optimisticHours: hours,
  mostLikelyHours: hours,
  pessimisticHours: hours,
}).superRefine((line, context) => {
  if (![line.optimisticHours, line.mostLikelyHours, line.pessimisticHours].every(value => storedDecimalPattern.test(value))) return;
  if (new PertDecimal(line.optimisticHours).gt(line.mostLikelyHours) || new PertDecimal(line.mostLikelyHours).gt(line.pessimisticHours)) {
    context.addIssue({ code: "custom", path: ["mostLikelyHours"], message: "Optimistic ≤ most likely ≤ pessimistic." });
  }
});

export const pertInputsSchema = z.strictObject({
  confidenceLevel: z.enum(pertConfidenceLevels, { error: "Choose P50, P80 or P90." }).default("P80"),
  lines: z.array(lineSchema).min(1, "Add at least one line.").max(PERT_MAX_LINES, "Use at most 20 lines."),
});
export type PertLine = z.output<typeof lineSchema>;

export const pertComponentManifest = {
  components: [
    { key: "pert/expected", label: "Expected effort", metricCategory: "EXPECTED" },
    { key: "pert/contingency", label: "Contingency", metricCategory: "CONTINGENCY" },
  ],
  allocationTargets: [{ key: "pert/expected", label: "Expected effort", metricCategory: "EXPECTED", policy: "REQUIRED" }],
} as const;

const storage = { scale: 6, mode: "HALF_UP", inputPrecision: "6 decimal places, up to 100000 hours per value" } as const;
export const pertRoundingManifest = {
  arithmetic: "DECIMAL_EXACT", rounding: "STORAGE_HALF_UP_6", sqrt: "DECIMALJS_40_SIG_HALF_UP", zTable, storage,
} as const;

export function calculatePert(input: Record<string, unknown>): CalculatorResult<"pert", typeof PERT_VERSION> {
  const parsed = pertInputsSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(({ path, message }) => {
      const index = path[0] === "lines" && typeof path[1] === "number" ? path[1] : undefined;
      if (index === undefined) return { path, message };
      const line: unknown = Array.isArray(input.lines) ? input.lines[index] : undefined;
      const label = line && typeof line === "object" && "label" in line && typeof line.label === "string" ? line.label.trim().slice(0, 200) : "";
      return { path, message: `Line ${index + 1}${label ? ` “${label}”` : ""}: ${message}` };
    });
    throw new CalculatorInputError("INVALID_INPUT", issues.map(issue => issue.message).join(" "), { issues });
  }
  const { confidenceLevel, lines } = parsed.data;
  let sumWeighted = new PertDecimal(0);
  let sumSquaredRanges = new PertDecimal(0);
  const normalizedLines: PertLine[] = [];
  const traceLines = lines.map((line, index) => {
    const optimistic = new PertDecimal(line.optimisticHours);
    const mostLikely = new PertDecimal(line.mostLikelyHours);
    const pessimistic = new PertDecimal(line.pessimisticHours);
    const weighted = optimistic.plus(mostLikely.times(4)).plus(pessimistic);
    const range = pessimistic.minus(optimistic);
    sumWeighted = sumWeighted.plus(weighted);
    sumSquaredRanges = sumSquaredRanges.plus(range.times(range));
    normalizedLines.push({
      label: line.label,
      optimisticHours: optimistic.toFixed(storage.scale),
      mostLikelyHours: mostLikely.toFixed(storage.scale),
      pessimisticHours: pessimistic.toFixed(storage.scale),
    });
    return { index: String(index + 1), label: line.label, weighted: weighted.toFixed(), range: range.toFixed() };
  });
  const z = zTable[confidenceLevel];
  const sqrtS = sumSquaredRanges.sqrt();
  const sigma = sqrtS.div(6);
  const expectedRaw = sumWeighted.div(6);
  const contingencyRaw = sqrtS.times(z).div(6);
  const expectedEffortHours = expectedRaw.toFixed(storage.scale);
  const contingencyHours = contingencyRaw.toFixed(storage.scale);
  const result: CalculatorResult<"pert", typeof PERT_VERSION> = {
    calculatorFamily: "pert", calculatorVersion: PERT_VERSION, lookupVersions: [],
    inputs: { confidenceLevel, lines: normalizedLines },
    expectedEffortHours, contingencyHours, commercialBufferHours: "0.000000",
    quotedEffortHours: new PertDecimal(expectedEffortHours).plus(contingencyHours).toFixed(storage.scale),
    components: pertComponentManifest.components.map(({ key, label, metricCategory }, sortOrder) => ({
      componentKey: key, label, metricCategory, sortOrder,
      hours: metricCategory === "EXPECTED" ? expectedEffortHours : contingencyHours,
      sourceKind: "CALCULATED", isOverridden: false, overrideReason: null, traceJson: null,
    })),
    trace: {
      modelVersion: `pert/${PERT_VERSION}`,
      arithmetic: pertRoundingManifest.arithmetic, rounding: pertRoundingManifest.rounding, storageRounding: storage,
      confidenceLevel, z, sumWeighted: sumWeighted.toFixed(), sumSquaredRanges: sumSquaredRanges.toFixed(),
      sqrtS: sqrtS.toFixed(), sigma: sigma.toFixed(), expectedRaw: expectedRaw.toFixed(), contingencyRaw: contingencyRaw.toFixed(),
      roundingResidual: {
        expected: expectedRaw.minus(expectedEffortHours).toFixed(),
        contingency: contingencyRaw.minus(contingencyHours).toFixed(),
      },
      lines: traceLines,
    },
    warnings: [], overrideSummary: null,
  };
  assertStorageBounds(result);
  return result;
}
