/**
 * Estimate coverage for the summary bar (D-137 / ADR-075 §2): the share of matching work packages that have
 * an estimate, rounded down to a whole percent so an incomplete project never shows 100%. Integer arithmetic
 * avoids binary floating-point error (29 of 50 is 58%, not 57%). Null when there are no work packages.
 */
export function coveragePercent(estimated: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.floor((estimated * 100) / total);
}
