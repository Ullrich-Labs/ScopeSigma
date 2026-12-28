import { describe, expect, it } from "vitest";
import { decimal } from "@/domain/decimal";
import { analyzeProjectTransfer, largestRemainderHours } from "./analyze";
import { transferFixture } from "./fixtures";
import type { TransferWorkPackage } from "@/contracts/project-transfer";

describe("largest remainder microhour allocation", () => {
  it.each([
    ["0", [], []], ["0", ["0", "0"], ["0.000000", "0.000000"]],
    ["0.0000005", ["1", "1"], ["0.000001", "0.000000"]],
    ["0.000002", ["1", "1", "1"], ["0.000001", "0.000001", "0.000000"]],
    ["0.3", ["0.1", "0.2"], ["0.100000", "0.200000"]],
    ["1", ["0", "100"], ["0.000000", "1.000000"]],
  ] as const)("allocates %s with deterministic file-order ties", (total, weights, expected) => {
    expect(largestRemainderHours(total, weights)).toEqual(expected);
  });
  it.each([
    ["-0.000001", ["1"]], ["1", ["-1", "2"]], ["1", ["0"]], ["1", []],
  ] as const)("rejects negative effort or unusable weights: %s / %j", (total, weights) => {
    expect(() => largestRemainderHours(total, weights)).toThrow("non-negative, nonzero allocation weights");
  });
  it("conserves effort across many unequal small shares with no float residual", () => {
    const fractionalWeights = ["33.333333", "33.333333", "33.333334"];
    expect(largestRemainderHours("0.000002", fractionalWeights)).toEqual(["0.000001", "0.000000", "0.000001"]);
    // Exhaustive small deterministic weights give useful conservation coverage
    // without another property-test dependency or random timing variability.
    for (let count = 1; count <= 30; count++) {
      const weights = Array.from({ length: count }, (_, i) => String(i + 1));
      const rows = largestRemainderHours("0.123457", weights);
      expect(rows.reduce((sum, row) => sum.plus(row), decimal("0")).toFixed(6)).toBe("0.123457");
      expect(rows.every(row => /^\d+\.\d{6}$/.test(row))).toBe(true);
      expect(largestRemainderHours("0.123457", weights)).toEqual(rows);
    }
  });
  it.each(["99.999999", "100.000001"])("rejects percentage totals of %s instead of normalizing them", percent => {
    const d = transferFixture(), work = d.scope!.children![0] as TransferWorkPackage;
    work.estimate!.phaseAllocation = { mode: "PERCENT", rows: [{ phase: "design", value: percent }] };
    const result = analyzeProjectTransfer(JSON.stringify(d), "sha");
    expect(result.errors).toContainEqual(expect.objectContaining({ rule: "E8", message: expect.stringContaining("exactly 100") }));
    expect(result.plan).toBeNull();
  });
});
