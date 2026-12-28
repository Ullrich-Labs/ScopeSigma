import { describe, expect, it } from "vitest";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { calculateDirectHours, calculateLegacyPsp } from "./index";
import { calculateVersionedModel } from "./registry";

describe("v2 storage and replay contract", () => {
  it("rejects excess precision in a numeric legacy size", () => {
    expect(() => calculateLegacyPsp({
      workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "1.0000004",
      commercialMode: "EFFORT_DRIVEN",
    })).toThrow(/6 decimal places/);
  });

  it("replays stored inputs and reconciles all metrics across accepted fractional boundary cases", () => {
    for (const effort of ["0", "0.000001", "0.999999", "1.000001", "15.123456", "1000.333333"]) {
      for (const rate of ["0", "0.000001", "0.333333", "0.999999", "1", "2"]) {
        const result = calculateDirectHours({
          directEffortHours: effort, commercialMode: "FIXED", commercialBufferRate: rate,
          sourceFormula: null, sourceKind: "DIRECT",
        });
        expect(calculateVersionedModel(result.calculatorFamily, result.calculatorVersion, result.inputs)).toEqual(result);
        expect(fixedDecimal(decimal(result.expectedEffortHours!).add(result.commercialBufferHours!),6)).toBe(result.quotedEffortHours);
      }
    }
    for (const mode of ["FIXED", "EFFORT_DRIVEN"] as const) {
      for (const rate of ["0.000001", "0.2", "0.333333"]) {
        const result = calculateLegacyPsp({
          workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "1.000001",
          novelty: "0.333333", integration: "0.666667", safety: "0.000001", reusePercent: "33.333333",
          commercialMode: mode, commercialBufferRate: rate, riskLikelihood: "1", riskImpact: "2",
          selectedEffortOverride: { hours: "2.123456", reason: "Explicit synthetic override", sourceFormula: null },
        });
        expect(calculateVersionedModel(result.calculatorFamily, result.calculatorVersion, result.inputs)).toEqual(result);
        const components = result.components.filter(row => row.metricCategory === "EXPECTED").reduce((sum,row) => sum.add(row.hours), decimal("0"));
        expect(fixedDecimal(components,6)).toBe(result.expectedEffortHours);
        expect(fixedDecimal(decimal(result.expectedEffortHours!).add(result.commercialBufferHours!),6)).toBe(result.quotedEffortHours);
      }
    }
  });
});
