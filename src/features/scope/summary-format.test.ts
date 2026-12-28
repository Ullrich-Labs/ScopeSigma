import { describe, expect, it } from "vitest";
import { coveragePercent } from "@/features/scope/summary-format";

describe("estimate coverage percentage", () => {
  it("shows exact percentages exactly", () => {
    expect(coveragePercent(29, 50)).toBe(58);
    expect(coveragePercent(24, 25)).toBe(96);
    expect(coveragePercent(1, 4)).toBe(25);
    expect(coveragePercent(12, 12)).toBe(100);
    expect(coveragePercent(0, 7)).toBe(0);
  });
  it("rounds fractional percentages down, so incomplete coverage never reads 100%", () => {
    expect(coveragePercent(1, 3)).toBe(33);
    expect(coveragePercent(2, 3)).toBe(66);
    expect(coveragePercent(5, 6)).toBe(83);
    expect(coveragePercent(999, 1000)).toBe(99);
    expect(coveragePercent(2999, 3000)).toBe(99);
  });
  it("has no percentage without work packages", () => {
    expect(coveragePercent(0, 0)).toBeNull();
  });
});
