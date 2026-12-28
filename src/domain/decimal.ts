import Decimal from "decimal.js";

export const ExactDecimal = Decimal.clone({
  precision: 40,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -30,
  toExpPos: 30,
});

export function decimal(value: string): Decimal {
  return new ExactDecimal(value);
}

export function fixedDecimal(value: Decimal.Value, scale: number): string {
  return new ExactDecimal(value).toFixed(scale);
}
