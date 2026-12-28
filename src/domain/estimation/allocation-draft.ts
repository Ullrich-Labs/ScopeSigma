import { decimal, ExactDecimal } from "@/domain/decimal";

const decimalDraft = /^\d+(?:\.\d+)?$/;
const allocationScale = 6;

export function allocationHoursFromRate(rate: string, expected: string): string | null {
  if (!decimalDraft.test(rate)) return null;
  return decimal(rate).times(expected).toDecimalPlaces(allocationScale).toFixed();
}

export function allocationRate(hours: string, expected: string): string {
  if (!decimalDraft.test(hours) || decimal(expected).isZero()) return "";
  // NumericInput presents this rate as a percentage with up to six decimal places.
  return decimal(hours).div(expected).toDecimalPlaces(8).toFixed();
}

export function allocationBalance(hours: readonly string[], expected: string | null) {
  if (hours.some(value => value !== "" && !decimalDraft.test(value))) return null;
  const allocated = hours.reduce((sum, value) => sum.plus(value || "0"), decimal("0"));
  return { allocated: allocated.toFixed(), remaining: expected === null ? null : decimal(expected).minus(allocated).toFixed() };
}

export function splitAllocationEvenly(total: string, count: number): string[] {
  const expected = decimal(total);
  // Earlier rows get a whole number of microhours. The last row absorbs the remainder.
  const share = expected.div(count).toDecimalPlaces(allocationScale, ExactDecimal.ROUND_DOWN);
  const lastShare = expected.minus(share.times(count - 1));
  return Array.from({ length: count }, (_, index) => (index === count - 1 ? lastShare : share).toFixed());
}
